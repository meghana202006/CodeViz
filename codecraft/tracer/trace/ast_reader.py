"""
Reads `clang -Xclang -ast-dump=json` output and keeps only what the instrumenter needs.

Clang's JSON omits `file` on a location when it equals the previously printed one,
so the file of every node must be tracked statefully in dump order
(loc -> range.begin -> range.end -> children). Offsets are byte offsets into the
file that the location belongs to; we only trust offsets that resolve to the user file.
"""
from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

Node = Dict[str, Any]


@dataclass
class Loc:
    file: Optional[str]
    offset: Optional[int]
    tok_len: int = 0
    macro: bool = False


class FileTracker:
    """Replays clang's 'only print what changed' location encoding."""

    def __init__(self) -> None:
        self.current: Optional[str] = None

    def _plain(self, loc: Dict[str, Any]) -> Tuple[Optional[str], Optional[int], int]:
        if "file" in loc:
            self.current = loc["file"]
        return self.current, loc.get("offset"), int(loc.get("tokLen", 0))

    def read(self, loc: Optional[Dict[str, Any]]) -> Loc:
        if not loc:
            return Loc(self.current, None)
        if "spellingLoc" in loc or "expansionLoc" in loc:
            if "spellingLoc" in loc:
                self._plain(loc["spellingLoc"])
            file, offset, tok = self._plain(loc.get("expansionLoc", {}))
            return Loc(file, offset, tok, macro=True)
        file, offset, tok = self._plain(loc)
        return Loc(file, offset, tok)


@dataclass
class Span:
    begin: Loc
    end: Loc
    loc: Loc

    def in_file(self, path: str) -> bool:
        return self.loc.file == path or self.begin.file == path


@dataclass
class AstIndex:
    """Annotated AST: every node gets `_span` with resolved file locations."""

    root: Node
    user_file: str
    typedefs: Dict[str, str] = field(default_factory=dict)
    typedef_records: Dict[str, str] = field(default_factory=dict)  # typedef name -> record id
    records: Dict[str, Node] = field(default_factory=dict)  # record id -> RecordDecl
    record_names: Dict[str, str] = field(default_factory=dict)  # "struct Node" -> record id
    functions: List[Node] = field(default_factory=list)
    globals: List[Node] = field(default_factory=list)


def dump_ast(clang: str, source_path: str, timeout: float = 20.0) -> Node:
    proc = subprocess.run(
        [clang, "-Xclang", "-ast-dump=json", "-fsyntax-only", "-std=gnu11", "-w", source_path],
        capture_output=True,
        timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if not proc.stdout:
        raise RuntimeError("clang produced no AST: " + proc.stderr.decode("utf-8", "replace")[-800:])
    return json.loads(proc.stdout.decode("utf-8", "replace"))


def _annotate(node: Node, tracker: FileTracker) -> None:
    loc = tracker.read(node.get("loc"))
    rng = node.get("range") or {}
    begin = tracker.read(rng.get("begin"))
    end = tracker.read(rng.get("end"))
    node["_span"] = Span(begin, end, loc)
    for child in node.get("inner", []) or []:
        if isinstance(child, dict) and child:
            _annotate(child, tracker)


def _same_file(a: Optional[str], b: str) -> bool:
    if not a:
        return False
    return a.replace("\\", "/").lower() == b.replace("\\", "/").lower()


def _find_record_id(node: Node) -> Optional[str]:
    """Walks a typedef's type tree to the RecordType it names."""
    stack = list(node.get("inner", []) or [])
    while stack:
        item = stack.pop()
        if not isinstance(item, dict):
            continue
        if item.get("kind") == "RecordType" and isinstance(item.get("decl"), dict):
            return item["decl"].get("id")
        stack.extend(item.get("inner", []) or [])
    return None


def index_ast(root: Node, user_file: str) -> AstIndex:
    tracker = FileTracker()
    _annotate(root, tracker)
    index = AstIndex(root=root, user_file=user_file)

    for decl in root.get("inner", []) or []:
        kind = decl.get("kind")
        span: Span = decl.get("_span")
        user = span is not None and (_same_file(span.loc.file, user_file) or _same_file(span.begin.file, user_file))
        if kind == "TypedefDecl":
            name = decl.get("name")
            qual = (decl.get("type") or {}).get("qualType", "")
            if name:
                index.typedefs[name] = qual
                rid = _find_record_id(decl)
                if rid:
                    index.typedef_records[name] = rid
        elif kind == "RecordDecl":
            if decl.get("completeDefinition"):
                index.records[decl["id"]] = decl
                if decl.get("name"):
                    index.record_names[f"{decl.get('tagUsed', 'struct')} {decl['name']}"] = decl["id"]
        elif kind == "FunctionDecl" and user:
            body = [c for c in decl.get("inner", []) or [] if isinstance(c, dict) and c.get("kind") == "CompoundStmt"]
            if body:
                index.functions.append(decl)
        elif kind == "VarDecl" and user and decl.get("storageClass") != "extern":
            index.globals.append(decl)
    return index


def user_offsets(node: Node, user_file: str) -> Optional[Tuple[int, int]]:
    """(begin, end_exclusive) byte offsets of a node in the user file, or None if not resolvable."""
    span: Optional[Span] = node.get("_span")
    if not span or span.begin.offset is None or span.end.offset is None:
        return None
    if not (_same_file(span.begin.file, user_file) and _same_file(span.end.file, user_file)):
        return None
    return span.begin.offset, span.end.offset + span.end.tok_len


def begin_offset(node: Node, user_file: str) -> Optional[int]:
    span: Optional[Span] = node.get("_span")
    if not span or span.begin.offset is None or not _same_file(span.begin.file, user_file):
        return None
    return span.begin.offset


def is_macro(node: Node) -> bool:
    span: Optional[Span] = node.get("_span")
    return bool(span and (span.begin.macro or span.end.macro))
