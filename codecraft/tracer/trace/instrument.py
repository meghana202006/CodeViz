"""
Source-to-source instrumentation driven by clang's AST.

Every edit is an insertion at a byte offset of the original file, and no edit
contains a newline, so line numbers (and `__LINE__`) stay identical after the
`#line 1` directive at the end of the prelude.

Injected hooks (see runtime/cc_runtime.h):
  __CC_FN("f", line)       first thing in every function body (frame push/pop via cleanup)
  __CC_SCOPE               first thing in every nested block (locals pop on any exit)
  __CC_RET(e)              wraps `return e;` in non-void functions so the frame's return value is recorded
  __cc_step(line, kind)    before every statement, inside every if/while/for/do condition,
                           and inside every for-loop increment
  __cc_local(...)          right after each declaration, and for parameters
  __cc_read(&x, size, "x") right after a statement's step, for each local or heap location the
                           statement reads, so a read of uninitialized or freed memory is noted
                           (non-fatal `ub_warning` on that frame)
  __cc_bounds(a, i, ...)   with the reads: `a[i]` (read or written) is checked against the array's size
  __cc_deref(p, ...)       with the reads: `p->x` and `*p` are checked for a NULL or freed pointer
  malloc/calloc/realloc/free are macros that route to the tracking allocator
"""
from __future__ import annotations

import bisect
import re
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .ast_reader import AstIndex, Node, begin_offset, is_macro, user_offsets
from .ctypes_table import TypeTable

STMT, COND_IF, COND_LOOP, LOOP_INC = 0, 1, 2, 3
CONTROL = {"IfStmt", "WhileStmt", "ForStmt", "DoStmt"}
LABELS = {"LabelStmt", "CaseStmt", "DefaultStmt"}
# Statements nested in an expression's subtree get their own hooks.
NESTED = CONTROL | LABELS | {"CompoundStmt", "SwitchStmt", "ReturnStmt", "DeclStmt", "BreakStmt", "ContinueStmt", "GotoStmt"}
# Re-evaluating these in `&(expr)` would change behaviour (side effects or calls).
UNSAFE_READ = re.compile(r"\+\+|--|[^=!<>]=[^=]|,|[A-Za-z_]\w*\s*\(|\n")
MAX_READS = 4
MAX_CHECKS = 8
STEPPED_INDEX = re.compile(r"^(\+\+|--)?\s*([A-Za-z_]\w*)\s*(\+\+|--)?$")


def _label(text: str) -> str:
    return text.replace("\\", "").replace('"', "'")


PRELUDE = """#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stddef.h>
#if defined(__has_include)
#if __has_include(<malloc.h>)
#include <malloc.h>
#endif
#endif
#include "cc_runtime.h"
#define malloc(n) __cc_malloc((n), __LINE__)
#define calloc(n, m) __cc_calloc((n), (m), __LINE__)
#define realloc(p, n) __cc_realloc((p), (n), __LINE__)
#define free(p) __cc_free((p), __LINE__)
#define CC_CHECKPOINT(tag) __cc_checkpoint(tag)
#undef getchar
#undef getc
#define scanf(...) __cc_scanf(__LINE__, __VA_ARGS__)
#define getchar() __cc_getchar(__LINE__)
#define getc(f) __cc_fgetc((f), __LINE__)
#define fgetc(f) __cc_fgetc((f), __LINE__)
#define fgets(b, n, f) __cc_fgets((b), (n), (f), __LINE__)
#define __CC_SCOPE __attribute__((cleanup(__cc_scope_exit), unused)) int __cc_scope_mark = __cc_scope_enter()
#define __CC_FN(name, line) __attribute__((cleanup(__cc_leave), unused)) int __cc_fn_token = __cc_enter(name, line)
#define __CC_RET(e) ({ __auto_type __cc_rv = (e); __cc_ret_value(_Generic((__cc_rv), \
  _Bool: 5, char: 3, signed char: 1, short: 1, int: 1, long: 1, long long: 1, \
  unsigned char: 2, unsigned short: 2, unsigned int: 2, unsigned long: 2, unsigned long long: 2, \
  float: 6, double: 7, long double: 8, default: (__builtin_classify_type(__cc_rv) == 5 ? 4 : 0)), \
  (const void *)&__cc_rv, sizeof __cc_rv); __cc_rv; })
"""



class ScanError(Exception):
    pass



class Source:
    """Byte-level scanner aware of strings, char literals and comments."""


    def __init__(self, data: bytes) -> None:
        self.data = data
        self.newlines = [i for i, b in enumerate(data) if b == 0x0A]


    def line_of(self, offset: int) -> int:
        return bisect.bisect_right(self.newlines, offset - 1) + 1


    def skip_ws(self, i: int) -> int:
        d = self.data
        while i < len(d):
            c = d[i]
            if c in b" \t\r\n\f\v":
                i += 1
            elif d.startswith(b"//", i):
                j = d.find(b"\n", i)
                i = len(d) if j < 0 else j + 1
            elif d.startswith(b"/*", i):
                j = d.find(b"*/", i + 2)
                i = len(d) if j < 0 else j + 2
            else:
                break
        return i


    def _skip_literal(self, i: int) -> int:
        d, quote = self.data, self.data[i]
        i += 1
        while i < len(d) and d[i] != quote:
            i += 2 if d[i] == 0x5C else 1
        return i + 1


    def match(self, open_i: int) -> int:
        """Index of the bracket that closes the one at open_i."""
        d = self.data
        pairs = {0x28: 0x29, 0x5B: 0x5D, 0x7B: 0x7D}
        if d[open_i] not in pairs:
            raise ScanError(f"no bracket at {open_i}")
        stack = [pairs[d[open_i]]]
        i = open_i + 1
        while i < len(d):
            c = d[i]
            if c in (0x22, 0x27):
                i = self._skip_literal(i)
                continue
            if d.startswith(b"//", i) or d.startswith(b"/*", i):
                i = self.skip_ws(i)
                continue
            if c in pairs:
                stack.append(pairs[c])
            elif stack and c == stack[-1]:
                stack.pop()
                if not stack:
                    return i
            i += 1
        raise ScanError("unbalanced brackets")


    def statement_end(self, i: int) -> int:
        """Offset just after the ';' that ends the statement starting at i (depth 0)."""
        d = self.data
        while i < len(d):
            c = d[i]
            if c in (0x22, 0x27):
                i = self._skip_literal(i)
                continue
            if d.startswith(b"//", i) or d.startswith(b"/*", i):
                i = self.skip_ws(i)
                continue
            if c in (0x28, 0x5B, 0x7B):
                i = self.match(i) + 1
                continue
            if c == 0x3B:
                return i + 1
            i += 1
        raise ScanError("statement has no ';'")


    def paren_after(self, i: int) -> Tuple[int, int]:
        """(open, close) of the first '(' at or after i, skipping a keyword."""
        d = self.data
        while i < len(d) and (chr(d[i]).isalnum() or d[i] == 0x5F):
            i += 1
        i = self.skip_ws(i)
        if i >= len(d) or d[i] != 0x28:
            raise ScanError(f"expected '(' at {i}")
        return i, self.match(i)


    def split_top(self, start: int, end: int, sep: int) -> List[Tuple[int, int]]:
        d, parts, i, last = self.data, [], start, start
        while i < end:
            c = d[i]
            if c in (0x22, 0x27):
                i = self._skip_literal(i)
                continue
            if c in (0x28, 0x5B, 0x7B):
                i = self.match(i) + 1
                continue
            if c == sep:
                parts.append((last, i))
                last = i + 1
            i += 1
        parts.append((last, end))
        return parts


    def is_blank(self, start: int, end: int) -> bool:
        return self.skip_ws(start) >= end



@dataclass
class Insert:
    offset: int
    priority: int  # 0 closers first, 1 openers after, at the same offset
    seq: int
    text: str



class Instrumenter:
    def __init__(self, index: AstIndex, source: bytes, types: TypeTable) -> None:
        self.index = index
        self.src = Source(source)
        self.types = types
        self.inserts: List[Insert] = []
        self.skipped: List[str] = []
        # Whether the function being instrumented returns a value (`return e;` gets __CC_RET).
        self.returns_value = False
        # Locals of the function being instrumented whose reads are checked (VarDecl ids).
        self.read_ids: set = set()
        self.bitfields = {
            f.get("id") for rec in index.records.values() for f in rec.get("inner", []) or []
            if isinstance(f, dict) and f.get("kind") == "FieldDecl" and f.get("isBitfield")
        }


    # ------------------------------------------------------------ edits
    def _add(self, offset: int, text: str, priority: int = 1) -> None:
        self.inserts.append(Insert(offset, priority, len(self.inserts), text))


    def _hook(self, offset: int, kind: int = STMT, reads: str = "") -> None:
        self._add(offset, f"__cc_step({self.src.line_of(offset)}, {kind}); {reads}")


    # ------------------------------------------------------------ reads
    def _text(self, node: Node) -> str:
        """Source text of an expression that is safe to evaluate an extra time, else ''."""
        while node.get("kind") == "ImplicitCastExpr" and node.get("inner"):
            node = node["inner"][0]
        span = user_offsets(node, self.index.user_file)
        if not span or is_macro(node):
            return ""
        text = self.src.data[span[0]:span[1]].decode("utf-8", "replace").strip()
        return text if text and len(text) <= 60 and not UNSAFE_READ.search(text) else ""


    def _index_text(self, node: Node) -> str:
        """Like `_text`, for an index: `top++` and `++top` become the value they use."""
        text = self._text(node)
        if text:
            return text
        span = user_offsets(node, self.index.user_file)
        raw = self.src.data[span[0]:span[1]].decode("utf-8", "replace") if span and not is_macro(node) else ""
        step = STEPPED_INDEX.match(raw.strip())
        if not step:
            return ""
        before, name, after = step.groups()
        if bool(before) == bool(after):
            return ""
        return name if after else f"{name} {before[0]} 1"


    def _pointer_calls(self, *roots: Node) -> Tuple[List[str], List[str]]:
        """Checks on array indexes and followed pointers: (before the reads, after them).


        NULL comes first because evaluating a read of `p->next->x` would itself crash; freed memory
        comes last so a plain read keeps its more precise message."""
        first: List[str] = []
        last: List[str] = []


        def visit(node: Node, top: bool, address: bool, scans: bool) -> None:
            if not isinstance(node, dict) or not node or len(first) >= MAX_CHECKS:
                return
            kind = node.get("kind")
            if not top and kind in NESTED:
                return
            span = node.get("_span")
            if kind in ("UnaryExprOrTypeTraitExpr", "StmtExpr") or (span is not None and span.begin.macro):
                return
            inner = [c for c in node.get("inner", []) or [] if isinstance(c, dict) and c]
            if (kind == "BinaryOperator" and node.get("opcode") in ("&&", "||")) or kind in ("ConditionalOperator", "BinaryConditionalOperator"):
                inner = inner[:1]
            if kind == "CallExpr" and inner:
                scans = "scanf" in self._text(inner[0])
            takes_address = kind == "UnaryOperator" and node.get("opcode") == "&"
            for child in inner:
                visit(child, False, takes_address or (address and kind == "ParenExpr"), scans)
            if len(first) >= MAX_CHECKS:
                return
            if kind == "ArraySubscriptExpr" and len(inner) == 2:
                base, index = self._text(inner[0]), self._index_text(inner[1])
                if base and index:
                    array = inner[0]
                    while array.get("kind") in ("ImplicitCastExpr", "ParenExpr") and array.get("inner"):
                        if array.get("castKind") == "ArrayToPointerDecay":
                            break
                        array = array["inner"][0]
                    known = False
                    if array.get("castKind") == "ArrayToPointerDecay":
                        # `T a[]` and the old `T a[1]` tail are sized by their block, not by their type.
                        size = re.search(r"\[([^\]]*)\]", ((array["inner"][0].get("type") or {}).get("qualType", "")))
                        known = bool(size) and size.group(1) not in ("", "0", "1")
                    extent = f"sizeof({base})" if known else "0"
                    slack = 1 if address and not scans else 0
                    first.append(f'__cc_bounds((const void *)({base}), (long long)({index}), sizeof(({base})[0]), {extent}, {slack}, "{_label(base)}")')
                    if not known:
                        last.append(f'__cc_deref((const void *)({base}), 1, "{_label(base)}")')
            elif not address and ((kind == "MemberExpr" and node.get("isArrow")) or (kind == "UnaryOperator" and node.get("opcode") == "*")) and inner:
                pointer = self._text(inner[0])
                if pointer:
                    first.append(f'__cc_deref((const void *)({pointer}), 0, "{_label(pointer)}")')
                    last.append(f'__cc_deref((const void *)({pointer}), 1, "{_label(pointer)}")')


        for root in roots:
            visit(root, True, False, False)
        return list(dict.fromkeys(first)), list(dict.fromkeys(last))


    def _read_calls(self, *roots: Node) -> List[str]:
        """Every check for the statement about to run: indexes, followed pointers and reads."""
        first, last = self._pointer_calls(*roots)
        return first + self._load_calls(*roots) + last


    def _load_calls(self, *roots: Node) -> List[str]:
        """`__cc_read(...)` calls for the values these expressions read (lvalue-to-rvalue loads).


        Only the left side of `&&`, `||` and `?:` is followed, so a read that short-circuiting
        skips is never reported."""
        calls: List[str] = []
        seen = set()


        def add(text: str, label: str) -> None:
            if text in seen or len(calls) >= MAX_READS:
                return
            seen.add(text)
            safe = label.replace("\\", "").replace('"', "'")
            calls.append(f'__cc_read((const void *)&({text}), sizeof({text}), "{safe}")')


        def visit(node: Node, top: bool) -> None:
            if not isinstance(node, dict) or not node:
                return
            kind = node.get("kind")
            if not top and kind in NESTED:
                return
            span = node.get("_span")
            if kind in ("UnaryExprOrTypeTraitExpr", "StmtExpr") or (span is not None and span.begin.macro):
                return
            inner = [c for c in node.get("inner", []) or [] if isinstance(c, dict) and c]
            if kind == "BinaryOperator" and node.get("opcode") in ("&&", "||"):
                inner = inner[:1]
            elif kind in ("ConditionalOperator", "BinaryConditionalOperator"):
                inner = inner[:1]
            # Loads: `x` used as a value, and the left side of `x += 1`, `x++` (read before written).
            load = (
                (kind == "ImplicitCastExpr" and node.get("castKind") == "LValueToRValue")
                or kind == "CompoundAssignOperator"
                or (kind == "UnaryOperator" and node.get("opcode") in ("++", "--"))
            )
            if load and inner:
                target = inner[0]
                while target.get("kind") == "ParenExpr" and target.get("inner"):
                    target = target["inner"][0]
                tkind = target.get("kind")
                if tkind == "DeclRefExpr":
                    ref = target.get("referencedDecl") or {}
                    if ref.get("id") in self.read_ids and ref.get("name"):
                        add(ref["name"], ref["name"])
                elif tkind in ("MemberExpr", "ArraySubscriptExpr") and target.get("referencedMemberDecl") not in self.bitfields:
                    span = user_offsets(target, self.index.user_file)
                    if span and not is_macro(target):
                        text = self.src.data[span[0]:span[1]].decode("utf-8", "replace").strip()
                        if text and len(text) <= 60 and not UNSAFE_READ.search(text):
                            add(text, text)
            for child in inner:
                visit(child, False)


        for root in roots:
            visit(root, True)
        return calls


    def _reads_stmt(self, *roots: Node) -> str:
        return "".join(call + "; " for call in self._read_calls(*roots))


    def _reads_expr(self, *roots: Node) -> str:
        return "".join(call + ", " for call in self._read_calls(*roots))


    def _register(self, var: Node, has_init: Optional[bool] = None) -> str:
        name = var.get("name")
        if not name or var.get("storageClass") in ("extern", "register"):
            return ""
        qual = (var.get("type") or {}).get("qualType", "")
        tid = self.types.id_for(qual)
        init = has_init if has_init is not None else ("init" in var or var.get("storageClass") == "static")
        return f'__cc_local("{name}", (void *)&{name}, {tid}, {1 if init else 0}); '


    # ------------------------------------------------------------ structure
    def run(self) -> None:
        for fn in self.index.functions:
            try:
                self._function(fn)
            except ScanError as exc:
                self.skipped.append(f"{fn.get('name')}: {exc}")


    def _function(self, fn: Node) -> None:
        user = self.index.user_file
        body = next(c for c in fn.get("inner", []) if isinstance(c, dict) and c.get("kind") == "CompoundStmt")
        open_brace = begin_offset(body, user)
        name_offset = fn["_span"].loc.offset if fn["_span"].loc.offset is not None else begin_offset(fn, user)
        if open_brace is None or name_offset is None:
            raise ScanError("function body outside the user file")
        qual = (fn.get("type") or {}).get("qualType", "")
        self.returns_value = qual.split("(", 1)[0].strip() not in ("", "void")
        self.read_ids = set()
        stack = [body]
        while stack:
            item = stack.pop()
            if not isinstance(item, dict):
                continue
            if item.get("kind") == "VarDecl" and item.get("storageClass") not in ("static", "extern", "register"):
                vqual = (item.get("type") or {}).get("qualType", "")
                if "[" not in vqual:
                    self.read_ids.add(item.get("id"))
            stack.extend(item.get("inner", []) or [])
        params = "".join(
            self._register(p, True) for p in fn.get("inner", []) if isinstance(p, dict) and p.get("kind") == "ParmVarDecl"
        )
        self._add(open_brace + 1, f'__CC_FN("{fn["name"]}", {self.src.line_of(name_offset)}); {params}')
        self._children(body)


    def _children(self, compound: Node) -> None:
        for child in compound.get("inner", []) or []:
            if isinstance(child, dict) and child:
                self._statement(child)


    def _compound(self, node: Node, prefix: str = "") -> None:
        start = begin_offset(node, self.index.user_file)
        if start is None:
            return
        self._add(start + 1, "__CC_SCOPE; " + prefix)
        self._children(node)


    def _statement(self, stmt: Node) -> None:
        kind = stmt.get("kind")
        if kind in LABELS:
            inner = [c for c in stmt.get("inner", []) or [] if isinstance(c, dict) and c]
            if inner:
                self._statement(inner[-1])
            return
        start = begin_offset(stmt, self.index.user_file)
        if start is None or kind == "NullStmt":
            return
        if kind in CONTROL:
            self._control(stmt)
            return
        reads = ""
        if kind == "DeclStmt":
            # The hook runs before the declaration: names it declares do not exist yet.
            declared = [v for v in stmt.get("inner", []) or [] if isinstance(v, dict) and v.get("kind") == "VarDecl"]
            names = {v.get("name") for v in declared}
            saved = self.read_ids
            self.read_ids = saved - {v.get("id") for v in declared}
            calls = self._read_calls(stmt)
            self.read_ids = saved
            reads = "".join(c + "; " for c in calls if not names & set(re.findall(r"[A-Za-z_]\w*", c.split("sizeof", 1)[0])))
        elif kind not in ("CompoundStmt", "SwitchStmt"):
            reads = self._reads_stmt(stmt)
        self._hook(start, STMT, reads)
        if kind == "ReturnStmt":
            self._return(stmt, start)
        elif kind == "DeclStmt":
            end = self.src.statement_end(start)
            regs = "".join(self._register(v) for v in stmt.get("inner", []) or [] if v.get("kind") == "VarDecl")
            if regs:
                self._add(end, " " + regs)
        elif kind == "CompoundStmt":
            self._compound(stmt)
        elif kind == "SwitchStmt":
            body = (stmt.get("inner") or [{}])[-1]
            # No __CC_SCOPE here: case labels may not jump past a cleanup variable.
            if body.get("kind") == "CompoundStmt":
                self._children(body)


    def _body(self, body: Node, prefix: str = "") -> None:
        kind = body.get("kind")
        if not kind or kind == "NullStmt":
            return
        if kind == "CompoundStmt":
            self._compound(body, prefix)
            return
        start = begin_offset(body, self.index.user_file)
        if start is None:
            return
        end = self._end_of(body)
        if kind in CONTROL:
            if prefix:
                self._add(start, "{ " + prefix)
                self._add(end, " }", priority=0)
            self._control(body)
            return
        self._add(start, "{ " + prefix + f"__cc_step({self.src.line_of(start)}, {STMT}); " + self._reads_stmt(body))
        if kind == "ReturnStmt":
            self._return(body, start)
        self._add(end, " }", priority=0)


    def _return(self, stmt: Node, start: int) -> None:
        """`return e;` -> `return __CC_RET(e);` so the trace knows what each call gave back."""
        if not self.returns_value or not stmt.get("inner") or is_macro(stmt):
            return
        if not self.src.data.startswith(b"return", start):
            return
        expr = start + len(b"return")
        semi = self.src.statement_end(start) - 1
        if self.src.is_blank(expr, semi):
            return
        self._add(expr, " __CC_RET(")
        self._add(semi, ")", priority=0)


    def _end_of(self, stmt: Node) -> int:
        """Offset just past a statement, including its ';'."""
        kind = stmt.get("kind")
        inner = [c for c in stmt.get("inner", []) or [] if isinstance(c, dict)]
        if kind == "IfStmt":
            return self._end_of(inner[2] if stmt.get("hasElse") and len(inner) > 2 else inner[1])
        if kind in ("WhileStmt", "ForStmt"):
            return self._end_of(inner[-1])
        if kind == "DoStmt":
            body_end = self._end_of(inner[0])
            _, close = self.src.paren_after(self.src.skip_ws(body_end))
            return self.src.statement_end(close)
        if kind in LABELS:
            return self._end_of(inner[-1])
        if kind == "CompoundStmt" and not is_macro(stmt):
            span = user_offsets(stmt, self.index.user_file)
            if span:
                return span[1]
        start = begin_offset(stmt, self.index.user_file)
        if start is None:
            raise ScanError("statement outside the user file")
        if kind == "CompoundStmt":
            return self.src.match(start) + 1
        return self.src.statement_end(start)


    def _wrap(self, start: int, end: int, line_offset: int, kind: int, prefix: str = "", reads: str = "") -> None:
        """Turn `cond` into `(__cc_step(L, kind), prefix (cond))`.


        The step fires first so the frame for the previous line does not yet show
        variables declared in this header (e.g. a for-loop's `int i`).
        """
        line = self.src.line_of(line_offset)
        prefix += reads
        if self.src.is_blank(start, end):
            self._add(start, f"(__cc_step({line}, {kind}), {prefix}1)")
            return
        self._add(start, f"(__cc_step({line}, {kind}), {prefix}(")
        self._add(end, "))", priority=0)


    def _control(self, stmt: Node) -> None:
        kind = stmt["kind"]
        start = begin_offset(stmt, self.index.user_file)
        inner = [c for c in stmt.get("inner", []) or [] if isinstance(c, dict)]
        if kind == "IfStmt":
            open_p, close_p = self.src.paren_after(start)
            self._wrap(open_p + 1, close_p, start, COND_IF, reads=self._reads_expr(inner[0]) if inner else "")
            self._body(inner[1])
            if stmt.get("hasElse") and len(inner) > 2:
                self._body(inner[2])
        elif kind == "WhileStmt":
            open_p, close_p = self.src.paren_after(start)
            self._wrap(open_p + 1, close_p, start, COND_LOOP, reads=self._reads_expr(inner[0]) if len(inner) > 1 else "")
            self._body(inner[-1])
        elif kind == "DoStmt":
            self._body(inner[0])
            body_end = self._end_of(inner[0])
            while_at = self.src.skip_ws(body_end)
            open_p, close_p = self.src.paren_after(while_at)
            self._wrap(open_p + 1, close_p, while_at, COND_LOOP, reads=self._reads_expr(inner[-1]) if len(inner) > 1 else "")
        elif kind == "ForStmt":
            open_p, close_p = self.src.paren_after(start)
            parts = self.src.split_top(open_p + 1, close_p, 0x3B)
            if len(parts) != 3:
                raise ScanError("for header without two ';'")
            (_, _), (c0, c1), (i0, i1) = parts
            init = inner[0] if inner else {}
            regs = ""
            if init.get("kind") == "DeclStmt":
                regs = "".join(self._register(v) for v in init.get("inner", []) or [] if v.get("kind") == "VarDecl")
            cond = inner[2] if len(inner) == 5 else {}
            inc = inner[3] if len(inner) == 5 else {}
            self._wrap(c0, c1, start, COND_LOOP, prefix=regs.replace("; ", ", ").rstrip(", ") + ", " if regs else "",
                       reads=self._reads_expr(cond) if cond else "")
            if not self.src.is_blank(i0, i1):
                self._wrap(i0, i1, start, LOOP_INC, reads=self._reads_expr(inc) if inc else "")
            if regs:
                # Scope the loop variable to the loop.
                self._add(start, "{ __CC_SCOPE; ")
                self._add(self._end_of(stmt), " }", priority=0)
            self._body(inner[-1])


    # ------------------------------------------------------------ output
    def globals_c(self) -> str:
        regs = []
        for var in self.index.globals:
            name = var.get("name")
            if not name:
                continue
            tid = self.types.id_for((var.get("type") or {}).get("qualType", ""))
            regs.append(f'  __cc_global("{name}", (void *)&{name}, {tid});')
        return "void __cc_register_globals(void) {\n" + "\n".join(regs) + "\n}"


    def output(self, display_name: str) -> str:
        data = self.src.data
        pieces: List[bytes] = []
        last = 0
        for item in sorted(self.inserts, key=lambda ins: (ins.offset, ins.priority, ins.seq)):
            pieces.append(data[last:item.offset])
            pieces.append(item.text.encode("utf-8"))
            last = item.offset
        pieces.append(data[last:])
        body = b"".join(pieces).decode("utf-8", "replace")
        name = display_name.replace("\\", "/").replace('"', "")
        globals_fn = self.globals_c()  # may register new types, so build it before the type table
        epilogue = "\n\n/* ---- generated by the CodeCraft tracer ---- */\n" + self.types.emit_c() + "\n" + globals_fn + "\n"
        return PRELUDE + f'#line 1 "{name}"\n' + body + epilogue



def instrument(index: AstIndex, source: bytes, display_name: str) -> Tuple[str, List[str]]:
    types = TypeTable(index)
    inst = Instrumenter(index, source, types)
    inst.run()
    return inst.output(display_name), inst.skipped
