"""
CodeCraft Modular Execution Engine - Orchestration Entrypoint
Single Responsibility: Wires compiler.py -> gdb_controller.py -> parser.py with safeguards.py.
Outputs cleanly delimited Universal JSON Trace to stdout.
"""

import sys
import os
import tempfile
import argparse

from compiler import compile_c_source
from gdb_controller import GdbController
from parser import StateParser, TraceSerializer
from safeguards import StepLimitExceeded, ExecutionTimeout, SafeguardException


def run_pipeline(source_code: str, max_steps: int = 500, timeout_sec: float = 3.0, stdin_text: str = "") -> None:
    temp_dir = tempfile.mkdtemp(prefix="codecraft-run-")
    source_path = os.path.join(temp_dir, "input.c")
    binary_path = os.path.join(temp_dir, "input.exe")

    try:
        # Write user source code
        with open(source_path, "w", encoding="utf-8") as f:
            f.write(source_code)

        # 1. Compilation Module: Invoke gcc -g -O0
        compile_res = compile_c_source(source_path, binary_path, timeout_sec=timeout_sec)
        if not compile_res.success:
            diag_dicts = [d.to_dict() for d in compile_res.diagnostics]
            err_json = TraceSerializer.serialize_diagnostics(
                error_msg=compile_res.error_message or "Compilation failed",
                diagnostics=diag_dicts
            )
            print(err_json)
            sys.exit(1)

        # 2. Process & Stepping Module (GDB Controller) with Safeguards
        controller = GdbController(max_steps=max_steps, timeout_sec=timeout_sec)
        raw_steps = controller.collect_raw(binary_path, source_path, stdin_text)
        if len(raw_steps) >= max_steps and not (raw_steps and raw_steps[-1].get("exited")):
            raise StepLimitExceeded(max_steps)

        # 3. State Extraction & Serialization Module
        source_lines = source_code.splitlines()
        steps = StateParser.snapshots_to_steps(raw_steps, source_lines)
        warnings = [item.to_dict() for item in compile_res.diagnostics if item.severity == "warning"]
        print(TraceSerializer.serialize_success(steps, warnings))

    except StepLimitExceeded as e:
        err_json = TraceSerializer.serialize_diagnostics(
            error_msg=str(e),
            diagnostics=[{"line": 1, "severity": "error", "message": str(e), "token": ""}]
        )
        print(err_json)
        sys.exit(1)

    except ExecutionTimeout as e:
        err_json = TraceSerializer.serialize_diagnostics(
            error_msg=str(e),
            diagnostics=[{"line": 1, "severity": "error", "message": str(e), "token": ""}]
        )
        print(err_json)
        sys.exit(1)

    except Exception as e:
        err_json = TraceSerializer.serialize_diagnostics(
            error_msg=f"Engine runtime error: {str(e)}",
            diagnostics=[{"line": 1, "severity": "error", "message": str(e), "token": ""}]
        )
        print(err_json)
        sys.exit(1)

    finally:
        # Guarantee cleanup of temporary build directory
        try:
            import shutil
            shutil.rmtree(temp_dir, ignore_errors=True)
        except Exception:
            pass


def main():
    parser = argparse.ArgumentParser(description="CodeCraft Modular Execution Engine")
    parser.add_argument("source_file", nargs="?", help="Path to C source file to trace")
    parser.add_argument("--max-steps", type=int, default=500, help="Maximum execution steps guard (default: 500)")
    parser.add_argument("--timeout", type=float, default=3.0, help="Subprocess timeout guard in seconds (default: 3.0)")
    parser.add_argument("--stdin", dest="stdin_file", default=None, help="File whose contents become the program's standard input")

    args = parser.parse_args()

    if args.source_file and os.path.exists(args.source_file):
        with open(args.source_file, "r", encoding="utf-8", errors="ignore") as f:
            code = f.read()
    else:
        # Read from stdin
        code = sys.stdin.read()

    if not code.strip():
        print(TraceSerializer.serialize_diagnostics("Empty source code provided", []))
        sys.exit(1)

    stdin_text = ""
    if args.stdin_file and os.path.exists(args.stdin_file):
        with open(args.stdin_file, "r", encoding="utf-8", errors="ignore") as f:
            stdin_text = f.read()

    run_pipeline(code, max_steps=args.max_steps, timeout_sec=args.timeout, stdin_text=stdin_text)


if __name__ == "__main__":
    main()
