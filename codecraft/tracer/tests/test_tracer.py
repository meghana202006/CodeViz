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
        self.assertNotIn("used", arr)  # a queue keeps front..rear as its live range

    def test_owner_size_field_gives_the_array_its_live_count(self) -> None:
        payload = traced("heap_used.c")
        self.assertEqual(stdout_of(payload), "2 2\n")
        last = payload["frames"][-2]
        heap_arr = next(n for n in last["nodes"] if n["region"] == "heap" and len(n["fields"]) == 5)
        self.assertEqual(heap_arr["used"], 2)  # size went 3 -> 2; cell [2] still holds a stale pointer
        self.assertTrue(heap_arr["fields"][2]["pointer"] and heap_arr["fields"][2]["value"] not in ("NULL", "?"))
        items = next(n for n in last["nodes"] if n.get("label") == "bag.items")
        self.assertEqual(items["used"], 2)
        self.assertTrue(all("used" not in n for n in last["nodes"] if n.get("label") == "q.items"))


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


class ProblemFindings(unittest.TestCase):
    """What the Problems tab explains: the cause of a run-time mistake, and GCC's corrections."""

    def run_main(self, body: str, before: str = "") -> Json:
        return trace_program("#include <stdio.h>\n#include <stdlib.h>\n%sint main(void) {\n%s\nreturn 0;\n}\n" % (before, body), "")

    def findings(self, body: str, before: str = "") -> List[str]:
        return [f["ub_warning"] for f in self.run_main(body, before)["frames"] if f.get("ub_warning")]

    def test_index_past_the_end(self) -> None:
        found = self.findings("int a[3] = {1, 2, 3}; int s = 0;\nfor (int i = 0; i <= 3; i++)\ns += a[i];")
        self.assertIn("Index 3 is outside the array 'a' (valid: 0 to 2)", found)

    def test_address_one_past_the_end_is_allowed(self) -> None:
        self.assertEqual(self.findings("int a[3] = {1, 2, 3}; int s = 0;\nfor (int *p = a; p < &a[3]; p++)\ns += *p;"), [])

    def test_null_pointer_is_named_on_the_crash(self) -> None:
        payload = self.run_main("struct N *n = malloc(sizeof *n);\nn->next = NULL;\nn->next->v = 1;", "struct N { int v; struct N *next; };\n")
        last = payload["frames"][-1]
        self.assertEqual(last["checkpoint_tag"], "crash:SIGSEGV")
        self.assertEqual(last["ub_warning"], "Following the NULL pointer 'n->next'")

    def test_write_after_free(self) -> None:
        self.assertIn("Using freed memory through 'p'", self.findings("int *p = malloc(8);\nfree(p);\np[0] = 4;"))

    def test_stopped_runs_say_which_limit(self) -> None:
        self.assertEqual(traced("infinite_loop.c")["frames"][-1]["checkpoint_tag"], "limit:steps")
        payload = self.run_main("f(1);", "int f(int n) { return n + f(n + 1); }\n")
        self.assertEqual(payload["frames"][-1]["checkpoint_tag"], "limit:depth")

    def test_linker_errors_are_diagnostics(self) -> None:
        payload = trace_program("int helper(int);\nint main(void) {\n    return helper(2);\n}\n", "")
        self.assertFalse(payload["success"])
        self.assertIn((3, "undefined reference to 'helper'"), [(d["line"], d["message"]) for d in payload["diagnostics"]])

    def test_compiler_correction_is_passed_on(self) -> None:
        payload = self.run_main('Printf("hi");')
        self.assertIn('printf("hi");', [(d.get("suggestion") or "").strip() for d in payload["diagnostics"]])


if __name__ == "__main__":
    unittest.main()


class UninitializedState(unittest.TestCase):
    """init_state on every variable and slot, ub_warning on reads of unwritten or freed memory."""

    def setUp(self) -> None:
        self.payload = traced("uninit_reads.c")
        self.assertTrue(self.payload["success"], self.payload.get("error"))
        self.frames = self.payload["frames"]

    def warnings(self) -> List[tuple]:
        return [(f["line_number"], f["ub_warning"]) for f in self.frames if f.get("ub_warning")]

    def test_every_variable_and_slot_has_an_init_state(self) -> None:
        for frame in self.frames:
            for v in frame["stack_vars"]:
                self.assertIn(v["init_state"], ("initialized", "uninitialized"))
            for node in frame["nodes"]:
                for f in node["fields"]:
                    self.assertIn(f["init_state"], ("initialized", "uninitialized", "freed"))

    def test_a_local_without_a_value_is_uninitialized_until_written(self) -> None:
        states = [next(v["init_state"] for v in f["stack_vars"] if v["name"] == "total")
                  for f in self.frames if any(v["name"] == "total" for v in f["stack_vars"])]
        self.assertEqual(states[0], "uninitialized")
        self.assertEqual(states[-1], "initialized")

    def test_fresh_malloc_fields_are_uninitialized(self) -> None:
        alloc = next(f for f in self.frames if f["line_number"] == 12)
        node = next(n for n in alloc["nodes"] if n["region"] == "heap")
        self.assertEqual({f["name"]: f["init_state"] for f in node["fields"]}, {"data": "uninitialized", "next": "uninitialized"})

    def test_reads_of_uninitialized_or_freed_memory_are_warned_not_fatal(self) -> None:
        warnings = self.warnings()
        self.assertIn((15, "Reading uninitialized variable 'total'"), warnings)
        self.assertIn((17, "Reading uninitialized heap memory 'n->data'"), warnings)
        self.assertIn((23, "Reading freed memory 'n->next'"), warnings)
        # Initialized reads (count, copy, i, total after `total = 5`) never warn.
        self.assertFalse([w for w in warnings if w[0] in (11, 18, 19, 20)])
        self.assertEqual(self.frames[-1]["event"], "return")


class FunctionSignatures(unittest.TestCase):
    """`--describe`: what sample data each parameter needs, to run one function on its own."""

    def test_parameter_shapes(self) -> None:
        from tracer.cli import describe_program
        payload = describe_program(os.path.join(PROGRAMS, "signatures.c"))
        self.assertTrue(payload["success"], payload.get("error"))
        kinds = {f["name"]: [(p["name"], p["kind"]) for p in f["params"]] for f in payload["functions"]}
        self.assertEqual(kinds["sum"], [("head", "list")])
        self.assertEqual(kinds["height"], [("root", "tree")])
        self.assertEqual(kinds["bubble"], [("a", "array"), ("n", "int")])
        self.assertEqual(kinds["len"], [("s", "string")])
        self.assertEqual(kinds["avg"], [("x", "float"), ("c", "char"), ("k", "int")])
        self.assertEqual(kinds["walk"], [("d", "dlist"), ("pp", "list")])
        walk = next(f for f in payload["functions"] if f["name"] == "walk")
        self.assertTrue(walk["params"][1]["ref"])
        tree = next(f for f in payload["functions"] if f["name"] == "height")["params"][0]
        self.assertEqual((tree["key"], tree["struct"]), ("key", "struct Tree"))


class AutoSeededInput(unittest.TestCase):
    """`--auto-seed`: reads with no stdin get sample values; `--select-lines` reports the window."""

    def test_scanf_gets_sample_values(self) -> None:
        with open(os.path.join(PROGRAMS, "read_counted.c"), encoding="utf-8") as handle:
            payload = trace_program(handle.read(), "", auto_seed=True, select_lines=(9, 10))
        self.assertTrue(payload["success"], payload.get("error"))
        self.assertNotIn("needsInput", payload)
        self.assertTrue(payload["autoSeeded"])
        # The count comes first, then that many items, then the word.
        self.assertEqual(payload["mockStdin"], "5\n3\n8\n1\n4\n7\nhello\n")
        self.assertEqual(payload["seedSummary"], "stdin = 5 3 8 1 4 7 hello")
        self.assertEqual(stdout_of(payload), "hello 23\n")
        window = payload["window"]
        lines = [step["line"] for step in payload["trace"]]
        self.assertEqual((lines[window["start"]], lines[window["end"]]), (9, 10))
        self.assertFalse([l for l in lines[:window["start"]] if l in (9, 10)])

    def test_endless_reads_stop_at_end_of_input(self) -> None:
        source = "#include <stdio.h>\nint main(void) {\n    int x, s = 0;\n    while (scanf(\"%d\", &x) == 1) {\n        s += x;\n    }\n    return s;\n}\n"
        payload = trace_program(source, "", auto_seed=True)
        self.assertTrue(payload["success"], payload.get("error"))
        self.assertNotIn("needsInput", payload)
        self.assertEqual(len(payload["mockStdin"].split()), 8)

    def test_typed_input_is_left_alone(self) -> None:
        with open(os.path.join(PROGRAMS, "read_counted.c"), encoding="utf-8") as handle:
            payload = trace_program(handle.read(), "1\n", auto_seed=True)
        self.assertTrue(payload["needsInput"])
        self.assertNotIn("autoSeeded", payload)
