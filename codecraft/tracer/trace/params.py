"""
Function signatures from clang's AST, for running one function on its own.

    describe_functions(index) -> [{name, line, end_line, returns, params: [Param]}]

Each Param says what sample data it needs (`kind`): a number, a char, a string, an int array,
a linked list / doubly linked list / binary tree of a struct (with the struct's key field and
link fields), one struct, or an unknown pointer.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from .ast_reader import AstIndex, Node, user_offsets

Json = Dict[str, Any]

INT_TYPES = re.compile(r"^(?:(?:un)?signed\s+)?(?:char|short|int|long|long\s+long|size_t)(?:\s+int)?$|^(?:un)?signed$")
FLOAT_TYPES = {"float", "double", "long double"}


def _strip(qual: str) -> str:
    return re.sub(r"\b(?:const|volatile|restrict)\b", "", qual).replace("  ", " ").strip()


def _record(index: AstIndex, base: str) -> Optional[Node]:
    base = _strip(base)
    rid = index.record_names.get(base) or index.record_names.get(f"struct {base}") or index.typedef_records.get(base)
    if not rid and base in index.typedefs:
        target = _strip(index.typedefs[base])
        rid = index.record_names.get(target)
    return index.records.get(rid) if rid else None


def _resolve(index: AstIndex, qual: str) -> str:
    """Follows typedefs of scalar names (`typedef int Item;`)."""
    seen = set()
    qual = _strip(qual)
    while qual in index.typedefs and qual not in seen:
        seen.add(qual)
        target = _strip(index.typedefs[qual])
        if target.startswith("struct ") or "{" in target:
            break
        qual = target
    return qual


def _struct_info(index: AstIndex, record: Node, base: str) -> Json:
    fields = [f for f in record.get("inner", []) or [] if isinstance(f, dict) and f.get("kind") == "FieldDecl"]
    names = {f.get("name") for f in fields}
    own = {_strip(base), f"struct {record.get('name')}", record.get("name") or "\0"}

    def is_self_ptr(f: Node) -> bool:
        q = _strip((f.get("type") or {}).get("qualType", ""))
        return q.endswith("*") and _strip(q[:-1]) in own | {_strip(base)}

    links = [f.get("name") for f in fields if is_self_ptr(f)]
    key = next((f.get("name") for f in fields
                if INT_TYPES.match(_resolve(index, (f.get("type") or {}).get("qualType", ""))) and f.get("name")), None)
    if "left" in links and "right" in links:
        shape = "tree"
    elif "next" in links and "prev" in links:
        shape = "dlist"
    elif "next" in links or len(links) == 1:
        shape = "list"
    else:
        shape = "struct"
    return {
        "struct": base,
        "key": key,
        "links": links,
        "shape": shape,
        "fields": [{"name": f.get("name"), "type": (f.get("type") or {}).get("qualType", "")} for f in fields if f.get("name") in names],
    }


def describe_param(index: AstIndex, name: str, qual: str) -> Json:
    out: Json = {"name": name, "type": qual}
    q = _resolve(index, qual)
    if q in FLOAT_TYPES:
        out["kind"] = "float"
    elif q in ("char", "signed char", "unsigned char"):
        out["kind"] = "char"
    elif q in ("_Bool", "bool"):
        out["kind"] = "bool"
    elif INT_TYPES.match(q):
        out["kind"] = "int"
    elif q.endswith("**"):
        # `Node **head` (push(&head, v)): the address of a seeded list / tree head.
        inner = describe_param(index, name, q[:-1].strip())
        if inner.get("kind") in ("list", "dlist", "tree", "struct_ptr"):
            inner.update({"type": qual, "ref": True})
            return inner
        out["kind"] = "pointer"
    elif q.endswith("*") or q.endswith("]"):
        base = _resolve(index, re.sub(r"\s*(\*|\[[^\]]*\])$", "", q))
        if base in ("char", "signed char", "unsigned char"):
            out["kind"] = "string"
        elif INT_TYPES.match(base) or base in FLOAT_TYPES:
            out["kind"] = "array"
            out["elem"] = base
        else:
            record = _record(index, base)
            if record and not base.endswith("*"):
                info = _struct_info(index, record, base)
                out["kind"] = info["shape"] if info["shape"] != "struct" else "struct_ptr"
                out.update(info)
            else:
                out["kind"] = "pointer"
    else:
        record = _record(index, q)
        if record:
            out["kind"] = "struct"
            out.update(_struct_info(index, record, q))
        else:
            out["kind"] = "unknown"
    return out


def describe_functions(index: AstIndex, source: bytes) -> List[Json]:
    newlines = [i for i, b in enumerate(source) if b == 0x0A]

    def line_of(offset: int) -> int:
        import bisect
        return bisect.bisect_right(newlines, offset - 1) + 1

    out: List[Json] = []
    for fn in index.functions:
        span = user_offsets(fn, index.user_file)
        qual = (fn.get("type") or {}).get("qualType", "")
        params = [p for p in fn.get("inner", []) or [] if isinstance(p, dict) and p.get("kind") == "ParmVarDecl"]
        out.append({
            "name": fn.get("name"),
            "line": line_of(span[0]) if span else 0,
            "end_line": line_of(span[1] - 1) if span else 0,
            "returns": qual.split("(", 1)[0].strip(),
            "params": [describe_param(index, p.get("name") or f"arg{i}", (p.get("type") or {}).get("qualType", ""))
                       for i, p in enumerate(params)],
        })
    return out
