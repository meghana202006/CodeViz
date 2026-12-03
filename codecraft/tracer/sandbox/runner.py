"""
Builds an instrumented program and runs it inside a throwaway directory.

Limits: wall-clock timeout (process killed), step budget and heap budget
(enforced by the runtime), and capped stdout/trace sizes. The program runs with
a minimal environment and its working directory set to the temp folder.
OS-level isolation (containers / job objects) arrives with the Phase 4 gateway.
"""
from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass
from typing import Optional

RUNTIME_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "trace", "runtime")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
MAX_STDOUT = 64 * 1024
MAX_TRACE = 32 * 1024 * 1024


@dataclass
class BuildResult:
    ok: bool
    exe: str
    log: str


@dataclass
class RunResult:
    exit_code: Optional[int]
    timed_out: bool
    stdout: bytes
    trace_text: str


def build(clang: str, instrumented_path: str, exe_path: str, timeout: float = 30.0) -> BuildResult:
    cmd = [
        clang, "-std=gnu11", "-O0", "-g", "-w", "-fno-omit-frame-pointer",
        "-I", RUNTIME_DIR,
        instrumented_path, os.path.join(RUNTIME_DIR, "cc_runtime.c"),
        "-o", exe_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, timeout=timeout, creationflags=NO_WINDOW)
    log = (proc.stdout + proc.stderr).decode("utf-8", "replace")
    return BuildResult(ok=proc.returncode == 0 and os.path.exists(exe_path), exe=exe_path, log=log)


def run(exe_path: str, workdir: str, stdin_text: str, max_steps: int, timeout: float,
        dll_dir: str = "", heap_limit: int = 64 << 20, stdin_eof: bool = False) -> RunResult:
    stdin_path = os.path.join(workdir, "stdin.txt")
    stdout_path = os.path.join(workdir, "stdout.txt")
    trace_path = os.path.join(workdir, "trace.jsonl")
    with open(stdin_path, "w", encoding="utf-8", newline="") as handle:
        handle.write(stdin_text)

    env = {
        "CC_TRACE_PATH": trace_path,
        "CC_MAX_STEPS": str(max_steps),
        "CC_HEAP_LIMIT": str(heap_limit),
        # "End input" pressed: reads past the end return EOF instead of pausing for more input.
        "CC_STDIN_EOF": "1" if stdin_eof else "0",
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", r"C:\Windows"),
        # Only the toolchain's bin folder: the program needs its MinGW runtime DLLs and nothing else.
        "PATH": dll_dir or os.environ.get("PATH", ""),
    }
    timed_out = False
    exit_code: Optional[int] = None
    with open(stdin_path, "rb") as fin, open(stdout_path, "wb") as fout:
        proc = subprocess.Popen([exe_path], stdin=fin, stdout=fout, stderr=subprocess.DEVNULL,
                                cwd=workdir, env=env, creationflags=NO_WINDOW)
        try:
            exit_code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            timed_out = True

    with open(stdout_path, "rb") as handle:
        stdout = handle.read(MAX_STDOUT + 1)
    trace_text = ""
    if os.path.exists(trace_path):
        with open(trace_path, "rb") as handle:
            trace_text = handle.read(MAX_TRACE).decode("utf-8", "replace")
    return RunResult(exit_code=exit_code, timed_out=timed_out, stdout=stdout, trace_text=trace_text)
