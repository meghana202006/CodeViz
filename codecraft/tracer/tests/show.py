"""Developer helper: trace a C file and print one line per frame.

    python -m tracer.tests.show path/to/program.c [--stdin text] [--frames]
"""
from __future__ import annotations

import argparse
import io
import json
import sys

from tracer.cli import trace_program


def main() -> int:
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("--stdin", default="")
    parser.add_argument("--frames", action="store_true", help="dump the last frame as JSON")
    args = parser.parse_args()
    with open(args.source, encoding="utf-8") as handle:
        payload = trace_program(handle.read(), args.stdin.replace("\\n", "\n"))
    print({k: payload.get(k) for k in ("success", "engine", "error", "stats")})
    for frame in payload.get("frames", []):
        tag = f"  [{frame['checkpoint_tag']}]" if frame.get("checkpoint_tag") else ""
        print(f"{frame['step']:>3} L{frame['line_number']:<3} {frame['event']:<8} {frame['annotation']['title'][:52]:<52} | {frame['annotation']['explanation'][:80]}{tag}")
    if args.frames and payload.get("frames"):
        last = payload["frames"][-1]
        print(json.dumps({k: last[k] for k in ("nodes", "edges", "cursors")}, indent=1)[:4000])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
