"""
End-to-end tests for the Clang-instrumented tracer.

    python -m unittest tracer.tests.test_tracer -v

Each program is traced once (about a second each) and the canonical frames are checked.
"""
from __future__ import annotations

import json
import os
import unittest
from functools import lru_cache
from typing import Any, Dict, List, Optional

from tracer.cli import trace_program

HERE = os.path.dirname(os.path.abspath(__file__))
PROGRAMS = os.path.join(HERE, "programs")

Json = Dict[str, Any]


@lru_cache(maxsize=None)
def traced(name: str, stdin: str = "") -> Json:
    with open(os.path.join(PROGRAMS, name), encoding="utf-8") as handle:
        return trace_program(handle.read(), stdin, name=name)


def stdout_of(payload: Json) -> str:
    return "".join(frame["stdout_delta"] for frame in payload["frames"])


def var(frame: Json, name: str) -> Optional[str]:
    hits = [v["value"] for v in frame["stack_vars"] if v["name"] == name]
    return hits[-1] if hits else None


def walk(frame: Json, start: Optional[str], field: str = "next") -> List[str]:
    """Data values along a chain of `field` edges."""
    edges = {(e["from"], e["field"]): e["to"] for e in frame["edges"]}
    nodes = {n["id"]: n for n in frame["nodes"]}
    out, seen = [], set()
    while start and start in nodes and start not in seen:
        seen.add(start)
        out.append(next(f["value"] for f in nodes[start]["fields"] if not f["pointer"]))
        start = edges.get((start, field))
    return out


def inorder(frame: Json, root: Optional[str]) -> List[str]:
    edges = {(e["from"], e["field"]): e["to"] for e in frame["edges"]}
    nodes = {n["id"]: n for n in frame["nodes"]}
    if not root or root not in nodes:
        return []
    key = next(f["value"] for f in nodes[root]["fields"] if not f["pointer"])
    return inorder(frame, edges.get((root, "left"))) + [key] + inorder(frame, edges.get((root, "right")))


class FrameContract(unittest.TestCase):
    """Every frame follows the address-keyed schema."""

    def test_schema(self) -> None:
        payload = traced("list_push_front.c")
        self.assertTrue(payload["success"], payload.get("error"))
        self.assertEqual(payload["engine"], "clang-instrumented")
        for index, frame in enumerate(payload["frames"]):
            self.assertEqual(frame["step"], index)
            for key in ("line_number", "event", "stack_vars", "nodes", "edges", "cursors", "stdout_delta", "annotation", "call_stack"):
                self.assertIn(key, frame)
            ids = {n["id"] for n in frame["nodes"]}
            self.assertEqual(len(ids), len(frame["nodes"]), "node ids must be unique addresses")
            for node in frame["nodes"]:
                self.assertRegex(node["id"], r"^0x[0-9a-f]+$")
            for edge in frame["edges"]:
                self.assertIn(edge["from"], ids)
                self.assertTrue(edge["to"] is None or edge["to"] in ids)
        self.assertEqual(len(payload["trace"]), len(payload["frames"]), "legacy steps mirror frames")

    def test_deterministic(self) -> None:
        with open(os.path.join(PROGRAMS, "list_reverse.c"), encoding="utf-8") as handle:
            source = handle.read()
        first = trace_program(source)
        second = trace_program(source)
        self.assertEqual(json.dumps(first["frames"], sort_keys=True), json.dumps(second["frames"], sort_keys=True))


class LinkedLists(unittest.TestCase):
    def test_push_front(self) -> None:
        payload = traced("list_push_front.c")
        last = payload["frames"][-1]
        self.assertEqual(stdout_of(payload), "head = 30\nsecond = 20\n")
        heap = [n for n in last["nodes"] if n["region"] == "heap"]
        self.assertEqual([n["id"] for n in heap], ["0x8000", "0x8020", "0x8040"])
        alloc = next(f for f in payload["frames"] if f["event"] == "alloc")
        self.assertIn("fields are uninitialised", alloc["annotation"]["explanation"])
        self.assertTrue(any(f["value"] == "?" for n in alloc["nodes"] if n["region"] == "heap" for f in n["fields"]))

    def test_reverse(self) -> None:
        payload = traced("list_reverse.c")
        before = next(f for f in payload["frames"] if var(f, "prev") == "NULL")
        self.assertEqual(walk(before, var(before, "head")), ["10", "20", "30"])
        last = payload["frames"][-2]
        self.assertEqual(walk(last, var(last, "head")), ["30", "20", "10"])
        self.assertEqual(stdout_of(payload).strip(), "30 20 10")

    def test_delete_bypass_and_free(self) -> None:
        payload = traced("list_delete.c")
        self.assertEqual(stdout_of(payload).strip(), "10 20 40")
        freed_step = next(f for f in payload["frames"] if f["event"] == "free")
        freed = [n for n in freed_step["nodes"] if n["freed"]]
        self.assertEqual(len(freed), 1, "the freed node stays visible while curr dangles")
        self.assertIn("dangling", freed_step["annotation"]["explanation"])


class ArraysAndQueues(unittest.TestCase):
    def test_array_cursor(self) -> None:
        payload = traced("array_search.c")
        self.assertEqual(stdout_of(payload), "found at 3\n")
        with_cursor = [f for f in payload["frames"] if any(c["name"] == "i" for c in f["cursors"])]
        self.assertTrue(with_cursor)
        array = next(n for n in with_cursor[0]["nodes"] if n.get("label") == "a")
        self.assertEqual([f["value"] for f in array["fields"]], ["12", "7", "31", "4", "19", "8"])
        self.assertEqual(array["fields"][1]["address"], hex(int(array["id"], 16) + 4))

    def test_circular_queue_struct(self) -> None:
        payload = traced("queue_circular.c")
        self.assertEqual(stdout_of(payload), "10\n20\n")
        queue = next(n for n in payload["frames"][-2]["nodes"] if n.get("label") == "q")
        self.assertEqual([f["name"] for f in queue["fields"]], ["items", "front", "rear", "count"])

    def test_array_inside_struct_becomes_cells_with_cursors(self) -> None:
        payload = traced("queue_circular.c")
        last = payload["frames"][-2]
        items = next(n for n in last["nodes"] if n.get("label") == "q.items")
        self.assertEqual([f["value"] for f in items["fields"]], ["50", "20", "30", "40"])
        cursors = {c["name"]: c["index"] for c in last["cursors"] if c["array"] == items["id"]}
        self.assertEqual(cursors, {"front": 2, "rear": 0})  # rear wrapped around

    def test_heap_array_owned_by_struct_gets_its_cursors(self) -> None:
        payload = traced("queue_heap_struct.c")
        self.assertEqual(stdout_of(payload), "5\n")
        last = payload["frames"][-2]
        arr = next(n for n in last["nodes"] if n["region"] == "heap" and n["fields"][0]["name"] == "[0]")
        cursors = {c["name"]: c["index"] for c in last["cursors"] if c["array"] == arr["id"]}
        self.assertEqual(cursors, {"front": 1, "rear": 2})


class Trees(unittest.TestCase):
    def test_bst_inorder(self) -> None:
        payload = traced("bst_insert.c")
        last = payload["frames"][-2]
        self.assertEqual(inorder(last, var(last, "root")), ["20", "30", "40", "50", "70"])

    def test_avl_checkpoint_and_rotation(self) -> None:
        payload = traced("avl_insert.c")
        tags = [f["checkpoint_tag"] for f in payload["frames"] if f.get("checkpoint_tag")]
        self.assertTrue(any(t.startswith("avl_imbalance:") and t.endswith(":-2") for t in tags), tags)
        self.assertEqual(stdout_of(payload), "root = 20\n")
        last = payload["frames"][-2]
        self.assertEqual(inorder(last, var(last, "root")), ["10", "20", "30"])


class Graphs(unittest.TestCase):
    def test_adjacency_list(self) -> None:
        payload = traced("graph_adjacency.c")
        self.assertEqual(stdout_of(payload).strip(), "0 2 1 3")
        last = payload["frames"][-2]
        adj = next(n for n in last["nodes"] if n.get("label") == "adj")
        self.assertEqual(adj["region"], "global")
        out_edges = [e for e in last["edges"] if e["from"] == adj["id"] and e["to"]]
        self.assertEqual(len(out_edges), 3)
        self.assertTrue(all(c["array"] != adj["id"] for c in last["cursors"]), "front/rear only index the queue")


class RuntimeBehaviour(unittest.TestCase):
    def test_crash_becomes_fault_frame(self) -> None:
        payload = traced("crash_null.c")
        self.assertTrue(payload["runtimeError"])
        last = payload["frames"][-1]
        self.assertEqual(last["event"], "fault")
        self.assertEqual(last["line_number"], 14)
        self.assertEqual(last["checkpoint_tag"], "crash:SIGSEGV")
        self.assertEqual(stdout_of(payload), "1\n")

    def test_double_free_is_reported_not_fatal(self) -> None:
        payload = traced("dangling_free.c")
        issues = [f["issue"] for f in payload["frames"] if f.get("issue")]
        self.assertEqual(issues, [{"kind": "double_free", "line": 11}])
        self.assertEqual(payload["frames"][-1]["event"], "return")

    def test_step_limit(self) -> None:
        payload = traced("infinite_loop.c")
        self.assertEqual(len(payload["frames"]), 500)
        self.assertIn("500 steps", payload["error"])

    def test_recursion_frames_and_globals(self) -> None:
        payload = traced("globals_recursion.c")
        deepest = max(payload["frames"], key=lambda f: len(f["call_stack"]))
        self.assertEqual(deepest["call_stack"], ["main", "fact", "fact", "fact", "fact"])
        self.assertEqual(var(deepest, "name"), '"fact"')
        self.assertEqual(stdout_of(payload), "fact(4) = 24 after 4 calls\n")

    def test_scanf_pauses_until_input_is_typed(self) -> None:
        with open(os.path.join(PROGRAMS, "scanf_interactive.c"), encoding="utf-8") as handle:
            source = handle.read()
        first = trace_program(source, "")
        self.assertTrue(first["success"])
        self.assertTrue(first["needsInput"])
        self.assertEqual(first["inputLine"], 6)
        self.assertTrue(first["trace"][-1]["needsInput"])
        self.assertIn("Waiting for input", first["trace"][-1]["title"])
        second = trace_program(source, "2\n")
        self.assertEqual(second["inputLine"], 10)
        # Replay is deterministic: everything before the old pause is identical.
        self.assertEqual(second["frames"][: len(first["frames"]) - 1], first["frames"][:-1])
        done = trace_program(source, "2\n5\n7\n")
        self.assertNotIn("needsInput", done)
        self.assertEqual(done["trace"][-1]["out"], ["How many numbers? 2", "Number 1: 5", "Number 2: 7", "Total = 12"])

    def test_end_input_returns_eof(self) -> None:
        with open(os.path.join(PROGRAMS, "getchar_count.c"), encoding="utf-8") as handle:
            source = handle.read()
        self.assertTrue(trace_program(source, "hi\n")["needsInput"])
        closed = trace_program(source, "hi\n", stdin_eof=True)
        self.assertNotIn("needsInput", closed)
        self.assertEqual(closed["trace"][-1]["out"], ["hi", "3 chars"])

    def test_stdin(self) -> None:
        payload = traced("scanf_sum.c", "7 35\n")
        self.assertEqual(stdout_of(payload), "sum = 42\n")

    def test_uninitialised_local_shows_question_mark(self) -> None:
        payload = trace_program("int main(void) {\n    int x;\n    x = 5;\n    return x;\n}\n")
        declared = next(f for f in payload["frames"] if var(f, "x") is not None)
        self.assertEqual(var(declared, "x"), "?")
        self.assertEqual(var(payload["frames"][-2], "x"), "5")

    def test_compile_error_returns_diagnostics(self) -> None:
        payload = trace_program("int main(void) {\n    int x = ;\n    return 0;\n}\n")
        self.assertFalse(payload["success"])
        self.assertTrue(any(d["severity"] == "error" and d["line"] == 2 for d in payload["diagnostics"]))
        self.assertNotIn("internal", payload)


if __name__ == "__main__":
    unittest.main()
