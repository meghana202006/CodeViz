"""
Raw runtime snapshots -> canonical TraceFrames (+ the legacy Step shape the current UI reads).

TraceFrame (address-keyed, see CLAUDE.md):
  { step, line_number, event, stack_vars[], nodes[], edges[], cursors[], checkpoint_tag?,
    stdout_delta, issue?, annotation{title, explanation} }
"""
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple

Json = Dict[str, Any]

CURSOR_NAMES = {"i", "j", "k", "lo", "hi", "low", "high", "mid", "front", "rear", "top", "start", "end", "idx", "pos", "head", "tail", "size", "count"}
INDEX_ONLY = CURSOR_NAMES - {"head", "tail", "size", "count"}
HEX = re.compile(r"^0x[0-9a-f]+$")
# Fields of a struct that say how many cells of the one array it owns are in use (`mh->size`).
SIZE_NAMES = ("size", "count", "n", "len", "length", "used")


def _used_count(fields: List[Json], name_key: str, value_key: str, cells: int) -> Optional[int]:
    """The owner's size-like int field, when it fits the array: cells [0, used) are live.
    Queues and stacks (front/rear/top) keep their own live range, so they get none."""
    if any(f[name_key] in ("front", "rear", "top") for f in fields):
        return None
    for name in SIZE_NAMES:
        for f in fields:
            if f[name_key] == name and re.fullmatch(r"\d+", f[value_key]) and int(f[value_key]) <= cells:
                return int(f[value_key])
    return None


def parse_lines(text: str) -> Tuple[List[Json], Json]:
    """Splits runtime output into step records and terminal markers."""
    steps: List[Json] = []
    meta: Json = {}
    for raw in text.splitlines():
        raw = raw.strip()
        if not raw:
            continue
        try:
            item = json.loads(raw)
        except json.JSONDecodeError:
            meta["truncated"] = True
            break
        if "i" in item:
            steps.append(item)
        else:
            meta.update(item)
    return steps, meta


# ---------------------------------------------------------------- frames

def _region(frame_name: str) -> str:
    return "global" if frame_name == "global" else "stack"


def _resolver(nodes: List[Json]):
    """Maps any virtual address to the node that contains it."""
    exact: Dict[str, str] = {}
    spans: List[Tuple[int, int, str]] = []
    for node in nodes:
        exact[node["id"]] = node["id"]
        for f in node["fields"]:
            if HEX.match(f.get("address", "")):
                exact.setdefault(f["address"], node["id"])
        if node.get("size") and HEX.match(node["id"]):
            start = int(node["id"], 16)
            spans.append((start, start + max(1, node["size"]), node["id"]))

    def resolve(value: str) -> Optional[str]:
        if value in exact:
            return exact[value]
        if HEX.match(value):
            addr = int(value, 16)
            for start, end, nid in spans:
                if start <= addr < end:
                    return nid
        return None

    return resolve


def _avl_imbalance(nodes: List[Json], edges: List[Json]) -> Optional[str]:
    children: Dict[str, Dict[str, Optional[str]]] = {}
    for node in nodes:
        names = {f["name"] for f in node["fields"] if f["pointer"]}
        if {"left", "right"} <= names and node["region"] == "heap" and not node["freed"]:
            children[node["id"]] = {"left": None, "right": None}
    for edge in edges:
        if edge["from"] in children and edge["field"] in ("left", "right"):
            children[edge["from"]][edge["field"]] = edge["to"]
    heights: Dict[str, int] = {}

    def height(nid: Optional[str], guard: set) -> int:
        if not nid or nid not in children or nid in guard:
            return 0
        if nid in heights:
            return heights[nid]
        guard.add(nid)
        h = 1 + max(height(children[nid]["left"], guard), height(children[nid]["right"], guard))
        guard.discard(nid)
        heights[nid] = h
        return h

    for nid in children:
        balance = height(children[nid]["left"], set()) - height(children[nid]["right"], set())
        if abs(balance) >= 2:
            return f"avl_imbalance:{nid}:{balance:+d}"
    return None


def _indexed_pairs(source: str) -> set:
    """(array, index variable) pairs the source actually uses, e.g. queue[front++] -> (queue, front)."""
    pairs = set()
    for match in re.finditer(r"\b([A-Za-z_]\w*)\s*\[([^\]]*)\]", source):
        for var in re.findall(r"[A-Za-z_]\w*", match.group(2)):
            pairs.add((match.group(1), var))
    return pairs


def _init_state(value: str, freed: bool = False) -> str:
    """The runtime prints "?" for bytes nobody wrote (a local without an initializer, fresh malloc)."""
    if freed:
        return "freed"
    return "uninitialized" if value == "?" else "initialized"


def _field(f: Json, freed: bool = False) -> Json:
    return {"name": f["n"], "value": f["v"], "pointer": bool(f["p"]), "address": f["a"], "init_state": _init_state(f["v"], freed)}


def build_frames(records: List[Json], stdout: bytes, source: str = "", stdin: bytes = b"") -> List[Json]:
    indexed = _indexed_pairs(source)
    frames: List[Json] = []
    prev_out = 0
    prev_in = 0
    prev_tag_base: Optional[str] = None
    for index, rec in enumerate(records):
        stack_vars: List[Json] = []
        nodes: List[Json] = []
        call_stack: List[str] = []
        depth = -1
        for frame in rec.get("frames", []):
            fn = frame["fn"]
            if fn != "global":
                call_stack.append(fn)
                depth += 1
            for var in frame.get("vars", []):
                stack_vars.append({"frame": fn, "frame_depth": depth if fn != "global" else -1, "name": var["n"],
                                   "type": var["t"], "address": var["a"], "value": var["v"], "init_state": _init_state(var["v"])})
                if "fields" in var:
                    nodes.append({
                        "id": var["a"], "type": var["t"], "region": _region(fn), "freed": False, "label": var["n"],
                        "fields": [_field(f) for f in var["fields"]],
                    })
        for block in rec.get("heap", []):
            nodes.append({
                "id": block["a"], "type": block["type"] or "void", "region": "heap", "freed": bool(block["freed"]),
                "size": block["size"], "alloc_line": block["line"], "count": block.get("count", 1),
                "fields": [_field(f, bool(block["freed"])) for f in block["fields"]],
            })

        # Arrays inside structs (q.items in a queue) become their own cell nodes, with the struct's
        # integer fields (front, rear, top...) available as cursors for them.
        struct_index: Dict[str, List[Tuple[str, int]]] = {}
        raw_sources = [(var, _region(fr["fn"]), var["n"]) for fr in rec.get("frames", []) for var in fr.get("vars", []) if "fields" in var]
        raw_sources += [(block, "heap", "") for block in rec.get("heap", [])]
        taken = {node["id"] for node in nodes}
        for raw, region, owner_label in raw_sources:
            ints = [(f["n"], int(f["v"])) for f in raw["fields"] if f["n"] in INDEX_ONLY and re.fullmatch(r"-?\d+", f["v"])]
            # A size field is only unambiguous when the struct owns exactly one array.
            only_array = sum(1 for f in raw["fields"] if f.get("elems")) == 1
            for f in raw["fields"]:
                if not f.get("elems") or not HEX.match(f["a"]):
                    continue
                child = int(f["a"], 16)
                while hex(child) in taken:  # the first member shares the struct's address
                    child += 1
                cid = hex(child)
                taken.add(cid)
                owner = owner_label or f"[{raw['a']}]"
                nodes.append({
                    "id": cid, "type": f.get("t", "array"), "region": region, "freed": False,
                    "label": f"{owner}.{f['n']}", "_index_name": f["n"],
                    "fields": [{"name": f"[{i}]", "value": e["v"], "pointer": bool(e["p"]), "address": e["a"], "init_state": _init_state(e["v"])}
                               for i, e in enumerate(f["elems"])],
                })
                used = _used_count(raw["fields"], "n", "v", len(f["elems"])) if only_array else None
                if used is not None:
                    nodes[-1]["used"] = used
                struct_index[cid] = ints

        resolve = _resolver(nodes)
        edges: List[Json] = []
        for node in nodes:
            for f in node["fields"]:
                if not f["pointer"]:
                    continue
                if f["value"] == "NULL":
                    edges.append({"from": node["id"], "field": f["name"], "to": None})
                else:
                    target = resolve(f["value"])
                    if target:
                        edges.append({"from": node["id"], "field": f["name"], "to": target})

        # A struct that holds a pointer to a heap array (`q->arr` beside `q->front`, `q->rear`)
        # lends that array its integer fields as cursors, named after the pointer field.
        by_id = {node["id"]: node for node in nodes}
        owned_name: Dict[str, str] = {}
        for edge in edges:
            owner_node, target = by_id.get(edge["from"]), by_id.get(edge["to"] or "")
            if not owner_node or not target or target["region"] != "heap":
                continue
            if not target["fields"] or not all(re.fullmatch(r"\[\d+\]", f["name"]) for f in target["fields"]):
                continue
            ints = [(f["name"], int(f["value"])) for f in owner_node["fields"]
                    if f["name"] in INDEX_ONLY and not f["pointer"] and re.fullmatch(r"-?\d+", f["value"])]
            if ints:
                struct_index.setdefault(target["id"], []).extend(ints)
                owned_name.setdefault(target["id"], edge["field"])
            arrays_held = [e for e in edges if e["from"] == owner_node["id"] and e["to"] in by_id
                           and by_id[e["to"]]["region"] == "heap"
                           and all(re.fullmatch(r"\[\d+\]", f["name"]) for f in by_id[e["to"]]["fields"] or [{"name": ""}])]
            if len(arrays_held) == 1 and "used" not in target:
                used = _used_count(owner_node["fields"], "name", "value", len(target["fields"]))
                if used is not None:
                    target["used"] = used

        cursors: List[Json] = []
        top_frame = rec.get("frames", [{}])[-1].get("fn") if rec.get("frames") else None
        index_vars = [v for v in stack_vars if v["name"] in INDEX_ONLY and re.fullmatch(r"-?\d+", v["value"]) and v["frame"] in (top_frame, "global")]
        for node in nodes:
            if not node["fields"] or not all(re.fullmatch(r"\[\d+\]", f["name"]) for f in node["fields"]):
                continue
            array_name = (node.pop("_index_name", None) or node.get("label") or owned_name.get(node["id"])
                          or next((v["name"] for v in stack_vars if v["value"] == node["id"]), ""))
            candidates = [(v["name"], int(v["value"])) for v in index_vars] + struct_index.get(node["id"], [])
            for name, pos in candidates:
                if (array_name, name) not in indexed:
                    continue
                if -1 <= pos <= len(node["fields"]) and not any(c["array"] == node["id"] and c["name"] == name for c in cursors):
                    cursors.append({"name": name, "array": node["id"], "index": pos})

        # Input consumed by this step (echoed in the console like a terminal would).
        # A terminal shows the whole typed line (with its Enter) as soon as the program starts
        # reading it, even though scanf("%d") stops before the newline.
        consumed = rec.get("in", prev_in)
        if not isinstance(consumed, int) or consumed < prev_in:
            consumed = prev_in
        echo_end = prev_in
        if consumed > prev_in:
            newline = stdin.find(b"\n", consumed - 1)
            echo_end = len(stdin) if newline < 0 else newline + 1
        stdin_delta = stdin[prev_in:echo_end].decode("utf-8", "replace").replace("\r\n", "\n")
        prev_in = max(prev_in, echo_end)

        out = rec.get("out", prev_out)
        if not isinstance(out, int) or out < prev_out:
            out = prev_out
        delta = stdout[prev_out:out].decode("utf-8", "replace").replace("\r\n", "\n")
        prev_out = out

        tag = rec.get("tag")
        avl = _avl_imbalance(nodes, edges)
        avl_base = avl.split(":")[1] if avl else None
        if avl and avl_base != prev_tag_base:
            tag = tag or avl
        prev_tag_base = avl_base

        frame: Json = {
            "step": index,
            "line_number": max(1, int(rec.get("line") or 1)),
            "event": rec.get("event", "stmt"),
            "depth": rec.get("depth", 0),
            "call_stack": call_stack,
            "stack_vars": stack_vars,
            "nodes": nodes,
            "edges": edges,
            "cursors": cursors,
            "stdout_delta": delta,
            "stdin_delta": stdin_delta,
        }
        if tag:
            frame["checkpoint_tag"] = tag
        if isinstance(rec.get("ret"), str) and rec["ret"]:
            frame["return_value"] = rec["ret"]
        if rec.get("ub"):
            frame["ub_warning"] = rec["ub"]
        if rec.get("error"):
            kind, _, line = rec["error"].partition("@")
            frame["issue"] = {"kind": kind, "line": int(line or 0)}
        frames.append(frame)
    return frames


# ---------------------------------------------------------------- events and narration

def _values(frame: Json) -> Dict[Tuple[str, str], str]:
    # Keyed by virtual address, so recursive calls of one function never collide.
    return {(v["address"], v["name"]): v["value"] for v in frame["stack_vars"]}


def _field_values(frame: Json) -> Dict[Tuple[str, str], str]:
    out = {}
    for node in frame["nodes"]:
        for f in node["fields"]:
            out[(node["id"], f["name"])] = f["value"]
    return out


def _field_label(frame: Json, node_id: str, field: str) -> str:
    holders = [v["name"] for v in frame["stack_vars"] if v["value"] == node_id]
    owner = holders[-1] if holders else f"[{node_id}]"
    if field.startswith("["):
        return f"{owner}{field}"
    return f"{owner}->{field}" if holders else f"{owner}.{field}"


def _condition(text: str) -> str:
    match = re.search(r"\((.*)\)", text)
    inner = (match.group(1) if match else text).strip()
    if text.lstrip().startswith("for"):
        parts = inner.split(";")
        if len(parts) == 3:
            return parts[1].strip() or "(always true)"
    return inner


def classify_and_describe(frames: List[Json], source_lines: List[str]) -> None:
    """Fills `event` (canonical) and `annotation` on every frame."""
    prev: Optional[Json] = None
    for frame in frames:
        raw = frame["event"]
        line_text = source_lines[frame["line_number"] - 1].strip() if 0 < frame["line_number"] <= len(source_lines) else ""
        prev_heap = {n["id"]: n for n in prev["nodes"] if n["region"] == "heap"} if prev else {}
        heap = {n["id"]: n for n in frame["nodes"] if n["region"] == "heap"}
        new_blocks = [n for nid, n in heap.items() if nid not in prev_heap and not n["freed"]]
        freed = [n for nid, n in heap.items() if n["freed"] and not prev_heap.get(nid, {}).get("freed")]
        freed += [n for nid, n in prev_heap.items() if nid not in heap and not n["freed"]]
        before_vars = _values(prev) if prev else {}
        after_vars = _values(frame)
        var_changes = [(k, before_vars.get(k), v) for k, v in after_vars.items() if before_vars.get(k) != v]
        new_vars = [k for k in after_vars if k not in before_vars]
        before_fields = _field_values(prev) if prev else {}
        field_changes = [(k, before_fields.get(k), v) for k, v in _field_values(frame).items()
                         if k in before_fields and before_fields.get(k) != v and k[0] in heap]

        changes: List[str] = []
        for (_addr, name), old, new in var_changes:
            if (_addr, name) in new_vars and old is None:
                continue
            changes.append(f"{name}: {old} → {new}")
        for (nid, fname), old, new in field_changes:
            changes.append(f"{_field_label(frame, nid, fname)}: {old} → {new}")
        stack = frame.get("call_stack") or ["main"]
        fn = stack[-1]

        if raw == "input":
            event = "io"
            title = f"Waiting for input on line {frame['line_number']}"
            detail = "The program is reading input that has not been typed yet. Enter a value in the console to continue."
        elif raw == "call":
            event = "call"
            top_depth = len(stack) - 1
            params = [f"{v['name']} = {v['value']}" for v in frame["stack_vars"] if v.get("frame_depth") == top_depth]
            title = f"Call {fn}"
            detail = f"{fn} gets a new stack frame" + (f" holding {', '.join(params[:4])}." if params else ".")
        elif raw in ("return", "exit"):
            event = "return"
            ret = frame.get("return_value")
            caller = stack[-2] if len(stack) > 1 else None
            title = "Program finished" if raw == "exit" else (f"{fn} returns {ret}" if ret else f"Return from {fn}")
            if raw == "exit":
                detail = "main has returned. Heap blocks that were never freed are still listed: those are leaks."
            elif ret and caller:
                top_depth = len(stack) - 1
                params = [f"{v['name']} = {v['value']}" for v in frame["stack_vars"] if v.get("frame_depth") == top_depth][:3]
                detail = (f"{fn}({', '.join(params)}) hands {ret} back to {caller}. "
                          "Its stack frame disappears and the caller continues with that value.")
            else:
                detail = f"{fn} is done. Its stack frame and local variables disappear; the caller continues."
        elif new_blocks:
            event = "alloc"
            block = new_blocks[0]
            holders = [v["name"] for v in frame["stack_vars"] if v["value"] == block["id"]]
            title = f"malloc reserves {block.get('size', '?')} bytes at {block['id']}"
            detail = (f"{holders[-1]} now points to the new block. " if holders else "") + "Its fields are uninitialised (?) until written."
        elif freed:
            event = "free"
            block = freed[0]
            dangling = [v["name"] for v in frame["stack_vars"] if v["value"] == block["id"]]
            title = f"free releases {block['id']}"
            detail = "The block goes back to the allocator." + (
                f" {', '.join(dangling)} still {'holds' if len(dangling) == 1 else 'hold'} this address: "
                f"{'a dangling pointer' if len(dangling) == 1 else 'dangling pointers'}." if dangling else "")
        elif frame["stdout_delta"]:
            event = "io"
            shown = frame["stdout_delta"].replace("\n", "\\n")
            title = f'Output: "{shown[:40]}"'
            detail = "printf wrote to standard output."
        elif raw in ("branch", "loop"):
            event = raw
            cond = _condition(line_text)
            title = f"Check {cond[:60]}" if cond else "Check the condition"
            detail = "The condition decides which line runs next." if raw == "branch" else "The loop condition decides whether the body runs again."
            if changes:
                detail = "Updated " + "; ".join(changes[:3]) + ". " + detail
        elif new_vars and not field_changes and all(k in new_vars for k, _, _ in var_changes):
            event = "declare"
            title = line_text[:70] or "Declare a variable"
            names = ", ".join(f"{name} = {after_vars[(a, name)]}" for a, name in new_vars[:3])
            detail = f"New variable{'s' if len(new_vars) > 1 else ''} on the stack: {names}."
        else:
            event = "assign"
            title = line_text[:70] or f"Line {frame['line_number']}"
            detail = ("Changed " + "; ".join(changes[:4]) + ".") if changes else "This line ran without changing memory."
        if frame.get("issue"):
            kind = frame["issue"]["kind"].replace("_", " ")
            detail += f" Warning: {kind} on line {frame['issue']['line']} was ignored by the tracer."
        frame["event"] = event
        frame["annotation"] = {"title": title, "explanation": detail}
        frame["_changed_nodes"] = [n["id"] for n in new_blocks] + [k[0] for k, _, _ in field_changes]
        frame["_hint"] = changes[0] if changes else ""
        prev = frame


def collapse(frames: List[Json]) -> List[Json]:
    """Drops a loop/branch frame that repeats the previous line and changes nothing."""
    kept: List[Json] = []
    for frame in frames:
        prev = kept[-1] if kept else None
        redundant = (
            prev is not None
            and frame["line_number"] == prev["line_number"]
            and frame["event"] in ("loop", "branch")
            and prev["event"] in ("loop", "branch")
            and not frame["stdout_delta"]
            and not frame.get("checkpoint_tag")
            and not frame.get("ub_warning")
            and _values(frame) == _values(prev)
            and _field_values(frame) == _field_values(prev)
        )
        if not redundant:
            kept.append(frame)
    for index, frame in enumerate(kept):
        frame["step"] = index
    return kept


# ---------------------------------------------------------------- legacy Step adapter

def to_steps(frames: List[Json]) -> List[Json]:
    steps: List[Json] = []
    out_text = ""
    for frame in frames:
        out_text += frame["stdout_delta"] + frame.get("stdin_delta", "")
        # One group per real frame (recursion keeps separate frames), globals first; empty frames stay visible.
        globals_ = [v for v in frame["stack_vars"] if v.get("frame_depth", -1) < 0]
        groups: List[Json] = [{"fn": "global", "vars": []}] if globals_ else []
        groups += [{"fn": fn, "vars": []} for fn in frame.get("call_stack", [])]
        offset = 1 if globals_ else 0
        for var in frame["stack_vars"]:
            depth = var.get("frame_depth", -1)
            target = groups[0] if depth < 0 else groups[depth + offset]
            target["vars"].append({"name": var["name"], "type": var["type"], "value": var["value"], "addr": var["address"]})

        heap: List[Json] = []
        arrays: List[Json] = []
        owners = {v["value"]: v["name"] for v in frame["stack_vars"]}
        cursors_by_array: Dict[str, List[Json]] = {}
        for c in frame["cursors"]:
            cursors_by_array.setdefault(c["array"], []).append({"name": c["name"], "index": c["index"]})
        edge_target = {(e["from"], e["field"]): e["to"] for e in frame["edges"]}

        for node in frame["nodes"]:
            is_array = node["fields"] and all(re.fullmatch(r"\[\d+\]", f["name"]) for f in node["fields"])
            if is_array and not any(f["pointer"] for f in node["fields"]):
                arrays.append({
                    "name": node.get("label") or owners.get(node["id"], node["id"]),
                    "addr": node["id"],
                    "values": [f["value"] for f in node["fields"]],
                    "cursors": [c for c in cursors_by_array.get(node["id"], []) if 0 <= c["index"] < len(node["fields"])],
                })
                continue
            if node["region"] != "heap" or node["freed"]:
                continue
            scalars = [f for f in node["fields"] if not f["pointer"]]
            pointers = [f for f in node["fields"] if f["pointer"]]

            def target(f: Json) -> str:
                if f["value"] in ("NULL", "?"):
                    return f["value"]
                return edge_target.get((node["id"], f["name"])) or f["value"]

            entry: Json = {
                "addr": node["id"],
                "data": scalars[0]["value"] if scalars else ("?" if not node["fields"] else ""),
                "next": next((target(f) for f in pointers if f["name"] == "next"), ""),
            }
            if pointers:
                entry["links"] = [{"field": f["name"], "target": target(f)} for f in pointers]
            heap.append(entry)

        step: Json = {
            "line": frame["line_number"],
            "title": frame["annotation"]["title"],
            "detail": frame["annotation"]["explanation"],
            "frames": groups,
            "heap": heap,
            "out": [line for line in out_text.split("\n")][:-1] + ([out_text.split("\n")[-1]] if out_text and not out_text.endswith("\n") else []),
        }
        if arrays:
            step["arrays"] = arrays
        changed = frame.get("_changed_nodes") or []
        if changed:
            step["active"] = changed[0]
        if frame.get("_hint"):
            step["hint"] = frame["_hint"]
        if frame.get("checkpoint_tag"):
            step["checkpoint"] = frame["checkpoint_tag"]
        if frame.get("waiting_input"):
            step["needsInput"] = True
        if frame["event"] == "fault":
            step["err"] = frame["annotation"]["explanation"]
        steps.append(step)
    return steps


def strip_private(frames: List[Json]) -> List[Json]:
    for frame in frames:
        frame.pop("_changed_nodes", None)
        frame.pop("_hint", None)
    return frames
