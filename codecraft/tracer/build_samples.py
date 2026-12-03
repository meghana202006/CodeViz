"""
Pre-traces the sample programs so picking a preset in the UI is instant.

    python -m tracer.build_samples            # every lib/samples/*.c
    python -m tracer.build_samples avl stack-array

Each `lib/samples/<id>.c` becomes `public/samples/<id>.json` (fetched by `loadPreset()` in lib/presets.ts):
    { version: 1, file_name, source, payload: { success, trace, frames, diagnostics, error? } }
`payload` is exactly what /api/run-trace returns for that source, so the UI reads it with the
same parser. Re-run this after editing a sample (or the tracer); the UI re-traces on Run anyway.
"""
from __future__ import annotations

import json
import os
import sys

from .cli import trace_program

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLES = os.path.join(ROOT, "lib", "samples")
OUT = os.path.join(ROOT, "public", "samples")


def build(sample_id: str) -> str:
    with open(os.path.join(SAMPLES, f"{sample_id}.c"), encoding="utf-8") as handle:
        source = handle.read()
    name = f"{sample_id}.c"
    payload = trace_program(source, "", name=name)
    if not payload.get("success"):
        raise SystemExit(f"{name}: {payload.get('error')}")
    if any(step.get("needsInput") for step in payload.get("trace", [])):
        raise SystemExit(f"{name}: samples must not read stdin")
    keep = {key: payload[key] for key in ("success", "trace", "frames", "diagnostics", "error") if key in payload}
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, f"{sample_id}.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump({"version": 1, "file_name": name, "source": source, "payload": keep}, handle, separators=(",", ":"))
    warnings = [d for d in payload.get("diagnostics", []) if d.get("severity") == "warning"]
    note = f", {len(warnings)} warning(s)" if warnings else ""
    return f"{name}: {len(payload['frames'])} frames{note}" + (f" ({payload['error']})" if payload.get("error") else "")


def main(argv: list[str]) -> int:
    ids = argv or sorted(file[:-2] for file in os.listdir(SAMPLES) if file.endswith(".c"))
    for sample_id in ids:
        print(build(sample_id), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
