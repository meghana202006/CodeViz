"""
CodeCraft Engine - State Extraction & Serialization Module
Single Responsibility: Parses raw GDB/runtime output, extracts stack frames,
variables, pointer relationships, and heap allocations, serializing them into
the Universal JSON Trace format expected by the frontend.
"""

import json
import re
from dataclasses import dataclass, field, asdict
from typing import List, Dict, Any, Optional

TRACE_START_TAG = "__CODECRAFT_TRACE_START__"
TRACE_END_TAG = "__CODECRAFT_TRACE_END__"


@dataclass
class VarState:
    name: str
    type: str
    value: str
    addr: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class FrameState:
    fn: str
    vars: List[VarState] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "fn": self.fn,
            "vars": [v.to_dict() for v in self.vars]
        }


@dataclass
class HeapNodeState:
    addr: str
    data: str
    next: str
    links: List[Dict[str, str]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"addr": self.addr, "data": self.data, "next": self.next}
        if self.links:
            payload["links"] = self.links
        return payload


@dataclass
class StepState:
    line: int
    title: str
    detail: str
    frames: List[FrameState] = field(default_factory=list)
    heap: List[HeapNodeState] = field(default_factory=list)
    out: List[str] = field(default_factory=list)
    active: Optional[str] = None
    hint: Optional[str] = None
    err: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        d: Dict[str, Any] = {
            "line": self.line,
            "title": self.title,
            "detail": self.detail,
            "frames": [f.to_dict() for f in self.frames],
            "heap": [h.to_dict() for h in self.heap],
            "out": self.out
        }
        if self.active:
            d["active"] = self.active
        if self.hint:
            d["hint"] = self.hint
        if self.err:
            d["err"] = self.err
        return d


class StateParser:
    """Parses raw debugger outputs and memory inspections into typed snapshots."""

    @staticmethod
    def parse_variable_assignment(line_text: str) -> Dict[str, str]:
        """
        Parses variable name and value from lines like 'head = 0x8000' or 'i = 1'.
        """
        line_text = line_text.strip()
        if "=" in line_text:
            parts = line_text.split("=", 1)
            var_name = parts[0].strip()
            var_val = parts[1].strip().strip('"').strip("'")
            return {var_name: var_val}
        return {}

    @staticmethod
    def parse_gdb_locals(raw_locals_text: str) -> List[Dict[str, str]]:
        """
        Parses output from GDB 'info locals' or 'info args'.
        Input example:
          head = (Node *) 0x8000
          value = 10
          i = 2
        """
        vars_found: List[Dict[str, str]] = []
        if not raw_locals_text:
            return vars_found

        lines = raw_locals_text.splitlines()
        for line in lines:
            line = line.strip()
            if not line or line.startswith("No locals") or line.startswith("No arguments"):
                continue

            match = re.match(r"^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.*)$", line)
            if match:
                name = match.group(1)
                raw_val = match.group(2).strip()

                # Detect type and clean value
                var_type = "int"
                clean_val = raw_val

                if raw_val.startswith("(") and ")" in raw_val:
                    # e.g. (Node *) 0x8000 or (struct Node *) 0x0
                    type_part, val_part = raw_val.split(")", 1)
                    var_type = type_part.lstrip("(").strip()
                    clean_val = val_part.strip()
                    if clean_val == "0x0" or clean_val == "0":
                        clean_val = "NULL"
                elif raw_val.startswith("0x"):
                    var_type = "void *"
                    if raw_val == "0x0":
                        clean_val = "NULL"
                elif raw_val in ("true", "false"):
                    var_type = "bool"
                elif re.match(r"^-?\d+$", raw_val):
                    var_type = "int"

                vars_found.append({
                    "name": name,
                    "type": var_type,
                    "value": clean_val
                })

        return vars_found

    @staticmethod
    def parse_gdb_struct_print(raw_print_text: str) -> Optional[Dict[str, str]]:
        """
        Parses output from GDB 'print *ptr' for linked list nodes:
        Input: $1 = {data = 10, next = 0x8000} or {data = 20, next = 0x0}
        """
        if not raw_print_text:
            return None

        data_match = re.search(r"data\s*=\s*(-?\d+)", raw_print_text)
        next_match = re.search(r"next\s*=\s*(0x[0-9a-fA-F]+|\(struct Node \*\)\s*0x[0-9a-fA-F]+|0x0|NULL)", raw_print_text)

        if data_match:
            data_val = data_match.group(1)
            next_val = "NULL"
            if next_match:
                raw_next = next_match.group(1)
                if "(struct Node *)" in raw_next:
                    raw_next = raw_next.split(")")[-1].strip()
                next_val = "NULL" if raw_next in ("0x0", "NULL", "0") else raw_next
            return {"data": data_val, "next": next_val}

        return None

    @staticmethod
    def snapshots_to_steps(raw_steps: List[Dict[str, Any]], source_lines: Optional[List[str]] = None) -> List[StepState]:
        """
        Turn raw GDB snapshots into the Universal JSON trace.

        Addresses that point at heap structs are rewritten to stable short values
        (0x8000, 0x8020, ...) so every reference in a step agrees.
        The locked graph view reads frames[0].vars for a variable named head, so a
        NULL head is added when the program does not have one.
        """
        source_lines = source_lines or []
        builder = _TraceBuilder()
        steps: List[StepState] = []
        previous: Optional[StepState] = None
        for raw in raw_steps:
            step = builder.build(raw, source_lines, previous)
            steps.append(step)
            previous = step
        return steps


_POISON_WORDS = ("baadf00d", "cdcdcdcd", "fdfdfdfd", "cccccccc", "deadbeef", "deadc0de")
_POISON_INTS = {0xBAADF00D, 0xCDCDCDCD, 0xFDFDFDFD, 0xCCCCCCCC, 0xDEADBEEF}


def _is_poison_hex(text: str) -> bool:
    lowered = text.lower()
    return any(word in lowered for word in _POISON_WORDS)


def _is_poison_int(text: str) -> bool:
    try:
        number = int(text, 0)
    except ValueError:
        return False
    return (number & 0xFFFFFFFF) in _POISON_INTS


def _hex_addr(text: str) -> Optional[str]:
    match = re.search(r"0x[0-9a-fA-F]+", text or "")
    if not match:
        return None
    return match.group(0).lower()


def _is_null_addr(addr: Optional[str]) -> bool:
    return addr is None or addr in ("0x0", "0x00", "0")


def _pointer_target(value: str) -> Optional[str]:
    """Classify a struct field as NULL, '?', a real address, or not a pointer."""
    stripped = (value or "").strip()
    if stripped == "NULL":
        return "NULL"
    addr = _hex_addr(stripped)
    if addr is None:
        return None
    if _is_null_addr(addr):
        return "NULL"
    if _is_poison_hex(addr):
        return "?"
    return addr


def _split_fields(body: str) -> List[tuple]:
    fields: List[tuple] = []
    depth = 0
    current: List[str] = []
    for ch in body:
        if ch in "{(":
            depth += 1
        elif ch in "})":
            depth = max(0, depth - 1)
        if ch == "," and depth == 0:
            fields.append("".join(current))
            current = []
            continue
        current.append(ch)
    if current:
        fields.append("".join(current))
    parsed: List[tuple] = []
    for part in fields:
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        parsed.append((name.strip(), value.strip()))
    return parsed


def _parse_struct_fields(raw_print: str) -> List[tuple]:
    match = re.search(r"\{(.*)\}", raw_print or "", re.S)
    if not match:
        return []
    return _split_fields(match.group(1))


def _describe_line(source: str, fn: str, landed_fn: str) -> tuple:
    text = (source or "").strip()
    if not text:
        return f"In {fn}", f"Execution is inside {fn}.", None
    if re.search(r"\bprintf\s*\(", text):
        return "Print a value", f"{fn} writes to standard output.", None
    if "malloc" in text:
        assigned = re.search(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*=", text)
        return "Allocate memory", "malloc reserves a block on the heap.", assigned.group(1) if assigned else None
    freed = re.search(r"\bfree\s*\(([^)]*)\)", text)
    if freed:
        name = re.sub(r"\s+", "", freed.group(1)) or "the block"
        return "Free memory", f"free releases {name}. That block is no longer on the heap.", None
    if text.startswith("return"):
        return f"Return from {fn}", f"{fn} returns to its caller.", None
    if re.match(r"for\s*\(|for\s+|while\s*\(", text):
        return "Loop", text, None
    if re.match(r"if\s*\(", text):
        return "Check a condition", text, None
    call = re.search(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*\(", text)
    if call and call.group(1) not in ("if", "for", "while", "switch", "sizeof", "return") and landed_fn and landed_fn != fn:
        name = call.group(1)
        return f"Call {name}", f"{fn} calls {name}.", None
    assign = re.search(
        r"((?:[A-Za-z_][A-Za-z0-9_]*\s*(?:->|\.)\s*)*[A-Za-z_][A-Za-z0-9_]*)\s*=",
        text,
    )
    if assign and assign.group(1) not in ("if", "for", "while"):
        name = re.sub(r"\s+", "", assign.group(1))
        return f"Update {name}", text, name
    if text in ("{", "}"):
        return f"In {fn}", f"Execution is inside {fn}.", None
    return (text[:72], f"Running in {fn}.", None)


class _TraceBuilder:
    def __init__(self) -> None:
        self.heap_addrs: Dict[str, str] = {}
        self.stack_addrs: Dict[tuple, str] = {}

    def heap_addr(self, real: str) -> str:
        key = real.lower()
        if _is_null_addr(key):
            return "NULL"
        if _is_poison_hex(key):
            return "?"
        if key not in self.heap_addrs:
            self.heap_addrs[key] = f"0x{0x8000 + len(self.heap_addrs) * 0x20:x}"
        return self.heap_addrs[key]

    def stack_addr(self, fn: str, name: str) -> str:
        key = (fn, name)
        if key not in self.stack_addrs:
            self.stack_addrs[key] = f"0x{0x7ffd40 - len(self.stack_addrs) * 4:x}"
        return self.stack_addrs[key]

    def build(self, raw: Dict[str, Any], source_lines: List[str], previous: Optional[StepState]) -> StepState:
        line = int(raw.get("line") or 1)
        fn = str(raw.get("fn") or "main")
        landed = str(raw.get("landed_fn") or "")
        landed_line = int(raw.get("landed_line") or 0)
        source = source_lines[line - 1] if 1 <= line <= len(source_lines) else ""
        # Stepping off a closing brace finishes the caller's statement.
        if source.strip() == "}" and 1 <= landed_line <= len(source_lines) and landed_line != line:
            line = landed_line
            fn = landed or fn
            source = source_lines[line - 1]

        title, detail, assign_name = _describe_line(source, fn, landed)

        exited = bool(raw.get("exited"))
        if exited and previous is not None:
            frames = previous.frames
            heap = previous.heap
            title, detail, assign_name = "Program finished", "The process has exited.", None
        else:
            heap = self._heap_nodes(raw.get("heap_raw") or [])
            known = {node.addr for node in heap}
            frames = self._frames(raw.get("frames") or [], known)
            self._ensure_head(frames)

        hint = self._hint(raw.get("step_out") or "", assign_name, frames, heap, source)
        active = self._active(frames, heap, previous)
        stdout = raw.get("stdout") or ""
        out = [part.rstrip("\r") for part in str(stdout).splitlines() if part.strip()]
        err = None
        step_out = str(raw.get("step_out") or "")
        if re.search(r"SIGSEGV|SIGABRT|SIGILL|received signal", step_out, re.IGNORECASE):
            err = "The program crashed while running this line."

        return StepState(
            line=line,
            title=title,
            detail=detail,
            frames=frames,
            heap=heap,
            out=out,
            active=active,
            hint=hint,
            err=err,
        )

    def _heap_nodes(self, heap_raw: List[Dict[str, Any]]) -> List[HeapNodeState]:
        parsed: List[tuple] = []
        for item in heap_raw:
            real = _hex_addr(str(item.get("addr") or ""))
            fields = _parse_struct_fields(str(item.get("raw") or ""))
            if not real or not fields:
                continue
            data_val = "?"
            next_real = "NULL"
            named_next = False
            links: List[tuple] = []
            for name, value in fields:
                stripped = value.strip()
                if name == "data" or (data_val == "?" and re.fullmatch(r"-?\d+", stripped)):
                    data_val = "?" if _is_poison_int(stripped) else stripped
                target = _pointer_target(stripped)
                if target is None or name == "data":
                    continue
                links.append((name, target))
                if name == "next":
                    next_real = target
                    named_next = True
                elif not named_next and next_real == "NULL" and target not in ("NULL",):
                    next_real = target
            if data_val == "?" and fields:
                first = fields[0][1].strip()
                data_val = "?" if _is_poison_int(first) else first[:32]
            parsed.append((real, data_val, next_real, links))

        nodes: List[HeapNodeState] = []
        seen = set()
        for real, data_val, next_real, links in parsed:
            virt = self.heap_addr(real)
            if virt in seen or virt in ("NULL", "?"):
                continue
            seen.add(virt)
            next_virt = next_real if next_real in ("NULL", "?") else self.heap_addr(next_real)
            virtual_links = [
                {"field": name, "target": target if target in ("NULL", "?") else self.heap_addr(target)}
                for name, target in links
                if target != "?"
            ]
            nodes.append(HeapNodeState(addr=virt, data=data_val, next=next_virt, links=virtual_links))
        return nodes

    def _frames(self, raw_frames: List[Dict[str, Any]], known_heap: set) -> List[FrameState]:
        frames: List[FrameState] = []
        for raw_frame in raw_frames:
            fn = str(raw_frame.get("fn") or "function")
            symbols = raw_frame.get("symbols") or []
            variables: List[VarState] = []
            seen_names = set()
            for symbol in symbols:
                name = str(symbol.get("name") or "").strip()
                if not name or name in seen_names:
                    continue
                seen_names.add(name)
                var_type, value = self._symbol_value(symbol, known_heap)
                variables.append(VarState(name=name, type=var_type, value=value, addr=self.stack_addr(fn, name)))
            if not variables:
                for parsed in StateParser.parse_gdb_locals(
                    f"{raw_frame.get('args') or ''}\n{raw_frame.get('locals') or ''}"
                ):
                    if parsed["name"] in seen_names:
                        continue
                    seen_names.add(parsed["name"])
                    value = parsed["value"]
                    addr = _hex_addr(value)
                    if addr and addr in self.heap_addrs:
                        value = self.heap_addrs[addr]
                    variables.append(VarState(
                        name=parsed["name"],
                        type=parsed["type"],
                        value=value,
                        addr=self.stack_addr(fn, parsed["name"]),
                    ))
            frames.append(FrameState(fn=fn, vars=variables))
        return frames

    def _symbol_value(self, symbol: Dict[str, Any], known_heap: set) -> tuple:
        whatis = str(symbol.get("whatis") or "")
        var_type = whatis.replace("type =", "").strip() or "int"
        if symbol.get("uninitialized"):
            return var_type, "?"
        printed = str(symbol.get("print") or "").strip()
        last_line = printed.splitlines()[-1] if printed else ""
        match = re.search(r"=\s*(.*)$", last_line)
        raw_value = match.group(1).strip() if match else last_line.strip()
        if not raw_value or "<optimized out>" in raw_value:
            return var_type or "int", "?"
        addr = _hex_addr(raw_value)
        is_pointer = "*" in var_type or (addr is not None and not re.fullmatch(r"-?\d+", raw_value))
        if is_pointer:
            if _is_null_addr(addr) or raw_value in ("0x0", "0"):
                return var_type or "void *", "NULL"
            if addr and _is_poison_hex(addr):
                return var_type or "void *", "?"
            if addr and addr in self.heap_addrs:
                return var_type or "void *", self.heap_addrs[addr]
            if addr:
                return var_type or "void *", addr
        if re.fullmatch(r"-?\d+", raw_value):
            if _is_poison_int(raw_value):
                return var_type or "int", "?"
            return var_type or "int", raw_value
        return var_type or "int", raw_value[:48]

    def _ensure_head(self, frames: List[FrameState]) -> None:
        if not frames:
            frames.append(FrameState(
                fn="main",
                vars=[VarState(name="head", type="void *", value="NULL", addr=self.stack_addr("main", "head"))],
            ))
            return
        if any(var.name == "head" for var in frames[0].vars):
            return
        frames[0].vars.append(VarState(
            name="head",
            type="void *",
            value="NULL",
            addr=self.stack_addr(frames[0].fn, "head"),
        ))

    def _hint(self, step_out: str, assign_name: Optional[str], frames: List[FrameState], heap: List[HeapNodeState], source: str) -> Optional[str]:
        returned = re.search(r"Value returned is \$\d+\s*=\s*(.+)", step_out)
        if returned and source.strip().startswith("return"):
            value = returned.group(1).strip()
            addr = _hex_addr(value)
            if addr and addr in self.heap_addrs:
                value = self.heap_addrs[addr]
            elif _is_null_addr(addr):
                value = "NULL"
            return f"returns {value}"
        if not assign_name:
            return None
        if "->" in assign_name or "." in assign_name:
            base, _, field = assign_name.replace(".", "->").partition("->")
            for frame in reversed(frames):
                for var in frame.vars:
                    if var.name == base:
                        for node in heap:
                            if node.addr == var.value and field in ("data", "next"):
                                shown = node.data if field == "data" else node.next
                                return f"{assign_name} = {shown}"
                        return f"{base} = {var.value}"
        for frame in reversed(frames):
            for var in frame.vars:
                if var.name == assign_name:
                    return f"{assign_name} = {var.value}"
        return None

    def _active(self, frames: List[FrameState], heap: List[HeapNodeState], previous: Optional[StepState]) -> Optional[str]:
        if previous is None:
            return heap[-1].addr if heap else None
        old_heap = {
            node.addr: (node.data, node.next, tuple((link["field"], link["target"]) for link in node.links))
            for node in previous.heap
        }
        for node in heap:
            signature = (node.data, node.next, tuple((link["field"], link["target"]) for link in node.links))
            if old_heap.get(node.addr) != signature:
                return node.addr
        old_vars = {
            (frame.fn, var.name): var.value
            for frame in previous.frames
            for var in frame.vars
        }
        for frame in frames:
            for var in frame.vars:
                if var.value.startswith("0x") and old_vars.get((frame.fn, var.name)) != var.value:
                    return var.value
        return None


class TraceSerializer:
    """Serializes StepState collections into Universal JSON format."""

    @staticmethod
    def serialize_trace(steps: List[StepState], pretty: bool = True) -> str:
        """Serializes steps into delimited JSON string."""
        trace_dicts = [s.to_dict() for s in steps]
        indent = 2 if pretty else None
        json_body = json.dumps(trace_dicts, indent=indent)
        return f"{TRACE_START_TAG}\n{json_body}\n{TRACE_END_TAG}"

    @staticmethod
    def serialize_success(steps: List[StepState], diagnostics: Optional[List[Dict[str, Any]]] = None, pretty: bool = True) -> str:
        """Serializes a finished trace plus any compiler warnings."""
        payload = {
            "success": True,
            "trace": [step.to_dict() for step in steps],
            "diagnostics": diagnostics or [],
        }
        indent = 2 if pretty else None
        json_body = json.dumps(payload, indent=indent)
        return f"{TRACE_START_TAG}\n{json_body}\n{TRACE_END_TAG}"

    @staticmethod
    def serialize_diagnostics(error_msg: str, diagnostics: List[Dict[str, Any]]) -> str:
        """Serializes compilation errors into delimited JSON."""
        payload = {
            "success": False,
            "error": error_msg,
            "diagnostics": diagnostics
        }
        json_body = json.dumps(payload, indent=2)
        return f"{TRACE_START_TAG}\n{json_body}\n{TRACE_END_TAG}"
