"""
CodeCraft tracer entry point.

    python -m tracer.cli source.c [--stdin input.txt] [--max-steps 500] [--timeout 3] [--name list.c]
                         [--auto-seed] [--select-lines START:END]

--auto-seed: with an empty stdin, reads get sample values (tracer/trace/mock_input.py) instead of
pausing; the payload then carries autoSeeded / seedSummary / mockStdin.
--select-lines: the payload carries `window` {start, end}, the first and last step (0-based) on those lines.

Prints one JSON document between __CODECRAFT_TRACE_START__ / __CODECRAFT_TRACE_END__:
    { success, engine, trace: Step[], frames: TraceFrame[], diagnostics[], error?, internal? }

`internal: true` means the tracer itself failed (not the student's code); callers may
fall back to the GDB engine in that case.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple

from .sandbox import runner, toolchain
from .trace.ast_reader import dump_ast, index_ast
from .trace.instrument import instrument
from .trace.mock_input import MockInput
from .trace.serialize import build_frames, classify_and_describe, collapse, parse_lines, strip_private, to_steps

# Sample input: at most this many values in all, and per reading line (a `while (scanf(...) == 1)`
# loop would read forever); past that, reads see end of input.
MOCK_ROUNDS, MOCK_PER_LINE = 24, 8

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
START, END = "__CODECRAFT_TRACE_START__", "__CODECRAFT_TRACE_END__"


def _gcc_diagnostics(source_path: str, workdir: str, timeout: float):
    """Compile errors and warnings in the format the editor already renders."""
    path = os.path.join(ROOT, "engine", "compiler.py")
    spec = importlib.util.spec_from_file_location("codecraft_compiler", path)
    if not spec or not spec.loader:
        return True, [], ""
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    result = module.compile_c_source(source_path, os.path.join(workdir, "check.exe"), timeout_sec=max(timeout, 5.0))
    return result.success, [d.to_dict() for d in result.diagnostics], result.error_message


def _fault_frame(frames: List[Dict[str, Any]], line: int, signal: str, cause: str = "") -> Dict[str, Any]:
    last = frames[-1] if frames else {"stack_vars": [], "nodes": [], "edges": [], "cursors": [], "depth": 0, "call_stack": []}
    reasons = {
        "SIGSEGV": "The program read or wrote memory it does not own, usually through a NULL, freed or uninitialised pointer.",
        "SIGFPE": "An arithmetic error, usually a division by zero.",
        "SIGABRT": "The program aborted, often from a failed assert or a corrupted heap.",
        "SIGILL": "The CPU met an illegal instruction.",
    }
    return {
        **{k: last.get(k) for k in ("stack_vars", "nodes", "edges", "cursors", "depth", "call_stack")},
        "step": len(frames),
        "line_number": max(1, line),
        "event": "fault",
        "stdout_delta": "",
        "checkpoint_tag": f"crash:{signal}",
        # What the crashing line was doing wrong, when the checks before it saw it.
        **({"ub_warning": cause} if cause else {}),
        "annotation": {"title": f"Crash on line {line} ({signal})", "explanation": reasons.get(signal, "The program stopped on a fatal signal.")},
    }


def selection_window(steps: List[Dict[str, Any]], start: int, end: int) -> Optional[Dict[str, int]]:
    """First and last step (0-based) whose line is in [start, end]; None when the lines never run."""
    hits = [i for i, step in enumerate(steps) if start <= int(step.get("line") or 0) <= end]
    return {"start": hits[0], "end": hits[-1]} if hits else None


def trace_program(source: str, stdin: str = "", max_steps: int = 500, timeout: float = 3.0, name: str = "program.c",
                  stdin_eof: bool = False, auto_seed: bool = False,
                  select_lines: Optional[Tuple[int, int]] = None) -> Dict[str, Any]:
    started = time.perf_counter()
    workdir = tempfile.mkdtemp(prefix="cc-trace-")
    try:
        tools = toolchain.detect()
        source_path = os.path.join(workdir, "source.c")
        with open(source_path, "w", encoding="utf-8", newline="") as handle:
            handle.write(source)

        ok, diagnostics, compile_error = _gcc_diagnostics(source_path, workdir, timeout)
        if not ok:
            return {"success": False, "engine": "clang-instrumented", "error": compile_error or "Compilation failed", "diagnostics": diagnostics}
        warnings = [d for d in diagnostics if d.get("severity") == "warning"]

        index = index_ast(dump_ast(tools.clang, source_path), source_path)
        instrumented, skipped = instrument(index, source.encode("utf-8"), name)
        inst_path = os.path.join(workdir, "instrumented.c")
        with open(inst_path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(instrumented)
        built = runner.build(tools.clang, inst_path, os.path.join(workdir, "program.exe"))
        if not built.ok:
            return {"success": False, "internal": True, "engine": "clang-instrumented",
                    "error": "The tracer could not compile the instrumented program.", "log": built.log[-2000:], "diagnostics": warnings}

        dll_dir = os.path.dirname(tools.clang)
        mock = MockInput() if auto_seed and not stdin and not stdin_eof else None
        per_line: Dict[int, int] = {}
        source_lines = source.splitlines()
        while True:
            result = runner.run(built.exe, workdir, stdin, max_steps, timeout, dll_dir=dll_dir, stdin_eof=stdin_eof)
            records, meta = parse_lines(result.trace_text)
            if not mock or not meta.get("needs_input"):
                break
            # A read ran past the sample input: add a value for it and replay (the run is deterministic).
            line = int(meta.get("line") or 0)
            per_line[line] = per_line.get(line, 0) + 1
            if len(mock.tokens) >= MOCK_ROUNDS or per_line[line] > MOCK_PER_LINE or not 0 < line <= len(source_lines):
                stdin_eof = True
            else:
                stdin += mock.next_value(source_lines[line - 1])
        frames = build_frames(records, result.stdout, source, stdin.encode("utf-8"))
        waiting_line = int(meta.get("line") or 0) if meta.get("needs_input") else 0
        if waiting_line and frames:
            frames[-1]["waiting_input"] = True
        classify_and_describe(frames, source.splitlines())
        frames = collapse(frames)

        error = None
        if "crash" in meta:
            frames.append(_fault_frame(frames, int(meta.get("line") or 1), meta["crash"], str(meta.get("ub") or "")))
            error = frames[-1]["annotation"]["title"]
        elif waiting_line:
            error = None
        elif meta.get("limit") == "steps":
            error = f"Stopped after {max_steps} steps. Is there an infinite loop?"
        elif meta.get("limit") == "depth":
            error = "Stopped: recursion went deeper than 256 calls."
        elif result.timed_out:
            error = f"Stopped after {timeout:g} seconds without finishing (waiting for input, or an infinite loop)."

        # Why the run was cut short travels with its last step, so every consumer of the trace sees it.
        limit = "timeout" if result.timed_out else meta.get("limit")
        if limit and frames and not waiting_line and "crash" not in meta:
            frames[-1]["checkpoint_tag"] = f"limit:{limit}"

        steps = to_steps(frames)
        payload: Dict[str, Any] = {
            "success": bool(steps),
            "engine": "clang-instrumented",
            "trace": steps,
            "frames": strip_private(frames),
            "diagnostics": warnings,
            "stats": {"steps": len(frames), "ms": round((time.perf_counter() - started) * 1000), "skipped": skipped},
        }
        if mock and mock.tokens:
            payload["autoSeeded"] = True
            payload["seedSummary"] = mock.summary()
            payload["mockStdin"] = stdin
        if select_lines:
            payload["window"] = selection_window(steps, *select_lines)
        if waiting_line:
            payload["needsInput"] = True
            payload["inputLine"] = waiting_line
        if error:
            payload["error"] = error
            payload["runtimeError"] = "crash" in meta
        if not steps:
            payload["error"] = error or "The program produced no steps."
        return payload
    except Exception as exc:  # The tracer itself failed: report, so callers can fall back.
        return {"success": False, "internal": True, "engine": "clang-instrumented", "error": f"Tracer error: {exc}", "diagnostics": []}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def describe_program(source_path: str) -> Dict[str, Any]:
    """Functions and parameter shapes, for running one function on its own (no tracing)."""
    from .trace.params import describe_functions
    try:
        tools = toolchain.detect()
        index = index_ast(dump_ast(tools.clang, source_path), source_path)
        with open(source_path, "rb") as handle:
            data = handle.read()
        return {"success": True, "functions": describe_functions(index, data)}
    except Exception as exc:  # noqa: BLE001 - reported to the caller
        return {"success": False, "error": f"Could not read the functions: {exc}", "functions": []}


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CodeCraft Clang-instrumented C tracer")
    parser.add_argument("source")
    parser.add_argument("--stdin", dest="stdin_file")
    parser.add_argument("--max-steps", type=int, default=500)
    parser.add_argument("--timeout", type=float, default=3.0)
    parser.add_argument("--name", default=None, help="File name shown in diagnostics")
    parser.add_argument("--stdin-eof", action="store_true", help="Reads past the end of --stdin return EOF instead of pausing")
    parser.add_argument("--auto-seed", action="store_true", help="With an empty --stdin, reads get sample values instead of pausing")
    parser.add_argument("--select-lines", default=None, help="START:END: report the window of steps on those lines")
    parser.add_argument("--describe", action="store_true", help="Print the functions and their parameters instead of tracing")
    args = parser.parse_args(argv)

    with open(args.source, "r", encoding="utf-8", errors="replace") as handle:
        source = handle.read()
    stdin = ""
    if args.stdin_file and os.path.exists(args.stdin_file):
        with open(args.stdin_file, "r", encoding="utf-8", errors="replace") as handle:
            stdin = handle.read()
    if args.describe:
        payload = describe_program(args.source)
        sys.stdout.buffer.write((START + json.dumps(payload, ensure_ascii=False) + END + "\n").encode("utf-8"))
        sys.stdout.flush()
        return 0
    select = None
    if args.select_lines:
        try:
            first, _, last = args.select_lines.partition(":")
            start, end = int(first), int(last or first)
            select = (min(start, end), max(start, end))
        except ValueError:
            parser.error("--select-lines takes START:END, for example 12:18")
    payload = trace_program(source, stdin, args.max_steps, args.timeout, args.name or os.path.basename(args.source), args.stdin_eof,
                            args.auto_seed, select)
    # Always UTF-8: a Windows pipe would otherwise use cp1252 and choke on "→".
    sys.stdout.buffer.write((START + json.dumps(payload, ensure_ascii=False) + END + "\n").encode("utf-8"))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
