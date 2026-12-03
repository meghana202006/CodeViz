"""
Turns clang `qualType` strings into runtime type descriptors (see cc_runtime.h).

Descriptors are emitted as C so the compiler fills in real sizes and offsets:
    {"struct Node", CC_K_STRUCT, sizeof(struct Node), -1, 0, __cc_f2, 2}
    {"data", offsetof(struct Node, data), 1}
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from .ast_reader import AstIndex

QUALIFIERS = re.compile(r"\b(const|volatile|restrict|__restrict|_Atomic|register|static)\b")

SIGNED = {
    "signed char": "CHAR", "char": "CHAR",
    "short": "INT", "short int": "INT", "signed short": "INT", "signed short int": "INT",
    "int": "INT", "signed": "INT", "signed int": "INT",
    "long": "INT", "long int": "INT", "signed long": "INT", "signed long int": "INT",
    "long long": "INT", "long long int": "INT", "signed long long": "INT", "signed long long int": "INT",
}
UNSIGNED = {
    "unsigned char", "unsigned short", "unsigned short int", "unsigned", "unsigned int",
    "unsigned long", "unsigned long int", "unsigned long long", "unsigned long long int",
}
FLOATS = {"float": "FLOAT", "double": "DOUBLE", "long double": "DOUBLE"}


@dataclass
class CType:
    id: int
    kind: str  # INT UINT CHAR BOOL FLOAT DOUBLE PTR ARRAY STRUCT FNPTR UNKNOWN
    name: str  # display name
    spelling: Optional[str]  # valid C type for sizeof(), None if unknown
    elem: int = -1
    length: int = 0
    fields: List[Tuple[str, int]] = field(default_factory=list)  # (field name, type id)
    record: Optional[str] = None  # C spelling used inside offsetof()


class TypeTable:
    def __init__(self, index: AstIndex) -> None:
        self.index = index
        self.types: List[CType] = []
        self.by_key: Dict[str, int] = {}

    # ------------------------------------------------------------ parsing
    def id_for(self, qual_type: str) -> int:
        key = self._normalise(qual_type)
        if key in self.by_key:
            return self.by_key[key]
        return self._build(key)

    @staticmethod
    def _normalise(qual: str) -> str:
        # "const struct Node * *" -> "struct Node **", "char*" -> "char *", "int (*)[3]" kept.
        text = QUALIFIERS.sub(" ", qual or "")
        text = re.sub(r"\s+", " ", text).strip()
        text = re.sub(r"\s*\*\s*", "*", text)
        text = re.sub(r"([^\s*(])\*", r"\1 *", text)
        return text.strip()

    def _new(self, key: str, **kwargs) -> CType:
        ctype = CType(id=len(self.types), **kwargs)
        self.types.append(ctype)
        self.by_key[key] = ctype.id
        return ctype

    def _build(self, key: str) -> int:
        text = key

        # Function pointers and pointers to arrays.
        if "(" in text:
            if "(*)[" in text:
                inner = text.replace("(*)", "", 1)
                placeholder = self._new(key, kind="PTR", name=key, spelling="void *")
                placeholder.elem = self.id_for(inner)
                return placeholder.id
            if "(*)" in text:
                return self._new(key, kind="FNPTR", name=key, spelling="void *").id
            return self._new(key, kind="UNKNOWN", name=key, spelling=None).id

        array = re.match(r"^(.*?)\s*\[(\d*)\](.*)$", text)
        if array:
            base, length, rest = array.group(1).strip(), array.group(2), array.group(3)
            elem_key = (base + rest).strip()
            ctype = self._new(key, kind="ARRAY", name=key, spelling=key if length else None, length=int(length or 0))
            ctype.elem = self.id_for(elem_key)
            if not length:
                ctype.kind = "PTR"  # unsized arrays (parameters) behave like pointers
                ctype.spelling = "void *"
            return ctype.id

        if text.endswith("*"):
            ctype = self._new(key, kind="PTR", name=key, spelling="void *")
            ctype.elem = self.id_for(text[:-1].strip())
            return ctype.id

        base = re.sub(r"\s+", " ", text)
        if base in SIGNED:
            return self._new(key, kind=SIGNED[base], name=base, spelling=base).id
        if base in UNSIGNED:
            kind = "UINT"
            return self._new(key, kind=kind, name=base, spelling=base).id
        if base in FLOATS:
            return self._new(key, kind=FLOATS[base], name=base, spelling=base).id
        if base in ("_Bool", "bool"):
            return self._new(key, kind="BOOL", name=base, spelling="_Bool").id
        if base == "void":
            return self._new(key, kind="UNKNOWN", name="void", spelling=None).id
        if base.startswith("enum "):
            return self._new(key, kind="INT", name=base, spelling=base).id
        if base.startswith(("struct ", "union ")):
            rid = self.index.record_names.get(base)
            return self._record(key, base, rid, spelling=base)

        # Typedef names.
        if base in self.index.typedef_records:
            return self._record(key, base, self.index.typedef_records[base], spelling=base)
        if base in self.index.typedefs:
            underlying = self._normalise(self.index.typedefs[base])
            if underlying == key:
                return self._new(key, kind="UNKNOWN", name=base, spelling=None).id
            target = self.types[self.id_for(underlying)]
            clone = self._new(key, kind=target.kind, name=base, spelling=base if target.spelling else None,
                              elem=target.elem, length=target.length, fields=list(target.fields), record=target.record)
            return clone.id
        return self._new(key, kind="UNKNOWN", name=base, spelling=None).id

    def _record(self, key: str, name: str, rid: Optional[str], spelling: str) -> int:
        decl = self.index.records.get(rid) if rid else None
        if not decl:
            return self._new(key, kind="UNKNOWN", name=name, spelling=None).id
        ctype = self._new(key, kind="STRUCT", name=name, spelling=spelling, record=spelling)
        for member in decl.get("inner", []) or []:
            if member.get("kind") != "FieldDecl" or member.get("isBitfield") or not member.get("name"):
                continue
            ctype.fields.append((member["name"], self.id_for((member.get("type") or {}).get("qualType", ""))))
        return ctype.id

    # ------------------------------------------------------------ emission
    def emit_c(self) -> str:
        lines: List[str] = []
        for ctype in self.types:
            if ctype.kind == "STRUCT" and ctype.fields and ctype.record:
                items = ", ".join(
                    f'{{"{name}", offsetof({ctype.record}, {name}), {tid}}}' for name, tid in ctype.fields
                )
                lines.append(f"static const cc_field __cc_f{ctype.id}[] = {{ {items} }};")
        rows = []
        for ctype in self.types:
            size = f"sizeof({ctype.spelling})" if ctype.spelling else "0"
            fields = f"__cc_f{ctype.id}" if ctype.kind == "STRUCT" and ctype.fields and ctype.record else "0"
            nfields = len(ctype.fields) if fields != "0" else 0
            name = ctype.name.replace("\\", "\\\\").replace('"', '\\"')
            rows.append(f'  {{"{name}", CC_K_{ctype.kind}, {size}, {ctype.elem}, {ctype.length}, {fields}, {nfields}}}')
        if not rows:
            rows.append('  {"?", CC_K_UNKNOWN, 0, -1, 0, 0, 0}')
        lines.append("const cc_type __cc_types[] = {\n" + ",\n".join(rows) + "\n};")
        lines.append(f"const int __cc_ntypes = {max(1, len(self.types))};")
        return "\n".join(lines)
