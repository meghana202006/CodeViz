"""
CodeCraft Engine - GDB Controller Module
Single Responsibility: Manages the GDB process lifecycle, breakpoint injection,
step-by-step execution control, and runtime symbol table queries.

Parsing of the captured text happens in parser.py. This module only collects
raw frame, pointer, and stdout snapshots.
"""

import os
import shutil
import subprocess
import tempfile
import json
from typing import List, Dict, Any, Optional

from safeguards import TimeoutGuard, ExecutionTimeout


def find_gdb_executable() -> str:
    """Locates GDB in PATH or standard MSYS2/MinGW toolchain directories."""
    which_gdb = shutil.which("gdb")
    if which_gdb:
        return which_gdb

    known_paths = [
        r"D:\msys64\ucrt64\bin\gdb.exe",
        r"C:\msys64\ucrt64\bin\gdb.exe",
        r"D:\msys64\mingw64\bin\gdb.exe",
        r"C:\msys64\mingw64\bin\gdb.exe",
    ]
    for path in known_paths:
        if os.path.exists(path):
            return path

    return "gdb"


# Placeholders are replaced so the driver does not fight Python format braces.
_GDB_DRIVER = r'''import gdb
import json
import os
import re

gdb.execute("set pagination off")
gdb.execute("set confirm off")
gdb.execute("set print pretty off")
gdb.execute("set print elements 12")
gdb.execute("set print repeats 8")

USER_BASE = __USER_BASE__
STDOUT_PATH = __STDOUT_PATH__
STDIN_PATH = __STDIN_PATH__
MAX_STEPS = __MAX_STEPS__

def frame_file(frame):
    try:
        sal = frame.find_sal()
        if sal.symtab and sal.symtab.filename:
            return os.path.basename(sal.symtab.filename).lower()
    except Exception:
        pass
    return ""

def in_user(frame):
    try:
        name = frame.name() or ""
    except Exception:
        return False
    if not name or name.startswith("__"):
        return False
    base = frame_file(frame)
    return bool(base) and base in (USER_BASE, "user_code.c")

def read_stdout(flush):
    if flush:
        try:
            gdb.execute("call (void)fflush(0)", to_string=True)
        except Exception:
            pass
    if not os.path.exists(STDOUT_PATH):
        return ""
    try:
        with open(STDOUT_PATH, "r", encoding="utf-8", errors="ignore") as handle:
            return handle.read()
    except Exception:
        return ""

def symbol_names(text):
    names = []
    for line in (text or "").splitlines():
        match = re.match(r"\s*([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if match and match.group(1) not in names:
            names.append(match.group(1))
    return names

freed = set()

def source_text():
    try:
        frame = gdb.selected_frame()
        sal = frame.find_sal()
        path = sal.symtab.fullname() if sal.symtab else ""
        number = sal.line or 0
        if not path or number <= 0:
            return ""
        with open(path, "r", encoding="utf-8", errors="ignore") as handle:
            lines = handle.readlines()
        if number > len(lines):
            return ""
        return lines[number - 1]
    except Exception:
        return ""

def free_args(text):
    args = []
    index = 0
    source = text or ""
    while True:
        match = re.search(r"\bfree\s*\(", source[index:])
        if not match:
            break
        start = index + match.end()
        depth = 1
        cursor = start
        while cursor < len(source) and depth:
            if source[cursor] == "(":
                depth += 1
            elif source[cursor] == ")":
                depth -= 1
            cursor += 1
        if depth == 0:
            arg = source[start:cursor - 1].strip()
            if arg:
                args.append(arg)
        index = max(cursor, start + 1)
    return args

def pointer_addr(expr):
    try:
        printed = gdb.execute("print (" + expr + ")", to_string=True)
    except Exception:
        return ""
    match = re.search(r"0x[0-9a-fA-F]+", printed or "")
    if not match:
        return ""
    addr = match.group(0)
    if addr.lower() in ("0x0", "0x00"):
        return ""
    return addr.lower()

def pending_frees():
    found = []
    for arg in free_args(source_text()):
        addr = pointer_addr(arg)
        if addr and addr not in found:
            found.append(addr)
    return found

def walk_chain(type_expr, addr, heap_raw, seen):
    if not addr or not type_expr or len(heap_raw) >= 64:
        return
    key = addr.lower()
    if key in freed or key in seen or key in ("0x0", "0x00"):
        return
    if "baad" in key or "cdcd" in key or "fdfd" in key:
        return
    seen.add(key)
    try:
        raw = gdb.execute("print *((" + type_expr + ")" + addr + ")", to_string=True)
    except Exception:
        return
    heap_raw.append({"addr": addr, "raw": raw})
    match = re.search(r"\bnext\s*=\s*(?:\([^)]*\)\s*)?(0x[0-9a-fA-F]+)", raw)
    if not match:
        return
    nxt = match.group(1)
    if nxt.lower() in ("0x0", "0x00"):
        return
    walk_chain(type_expr, nxt, heap_raw, seen)

def collect_frames(entered_new):
    saved = None
    try:
        saved = gdb.selected_frame()
    except Exception:
        return [], []
    chain = []
    try:
        current = gdb.newest_frame()
    except Exception:
        current = saved
    while current:
        if in_user(current):
            chain.append(current)
        try:
            current = current.older()
        except Exception:
            break
    chain.reverse()
    frames = []
    heap_raw = []
    seen_heap = set()
    newest_name = chain[-1].name() if chain else ""
    try:
        for frame in chain:
            try:
                frame.select()
            except Exception:
                continue
            try:
                args = gdb.execute("info args", to_string=True)
            except Exception:
                args = ""
            try:
                locals_text = gdb.execute("info locals", to_string=True)
            except Exception:
                locals_text = ""
            arg_names = set(symbol_names(args))
            # Locals in a frame we just entered have not executed yet.
            entry_frame = entered_new and (frame.name() or "") == newest_name
            symbols = []
            for name in symbol_names(args + "\n" + locals_text):
                uninitialized = entry_frame and name not in arg_names
                try:
                    whatis = gdb.execute("whatis " + name, to_string=True)
                except Exception:
                    whatis = ""
                try:
                    printed = gdb.execute("print " + name, to_string=True)
                except Exception:
                    printed = ""
                deref = ""
                type_expr = whatis.replace("type =", "").strip()
                pointer = (not uninitialized) and "*" in type_expr and "char" not in type_expr.split("*")[0]
                if pointer:
                    try:
                        deref = gdb.execute("print *" + name, to_string=True)
                    except Exception:
                        deref = ""
                    addr_match = re.search(r"0x[0-9a-fA-F]+", printed)
                    if addr_match and addr_match.group(0).lower() not in ("0x0", "0x00",) and addr_match.group(0).lower() not in freed:
                        walk_chain(type_expr, addr_match.group(0), heap_raw, seen_heap)
                symbols.append({
                    "name": name,
                    "whatis": whatis,
                    "print": printed,
                    "deref": deref,
                    "uninitialized": uninitialized,
                })
            frames.append({
                "fn": frame.name() or "function",
                "args": args,
                "locals": locals_text,
                "symbols": symbols,
            })
    finally:
        if saved is not None:
            try:
                saved.select()
            except Exception:
                pass
    return frames, heap_raw

def safe_execute(command):
    try:
        return gdb.execute(command, to_string=True) or ""
    except Exception as exc:
        return str(exc)

gdb.execute("break main")
try:
    # stdin always comes from a file (empty when none was given) so scanf never blocks on the debugger.
    gdb.execute('run < "' + STDIN_PATH + '" > "' + STDOUT_PATH + '"')
except Exception:
    pass

steps = []
while len(steps) < MAX_STEPS:
    try:
        frame = gdb.selected_frame()
    except Exception:
        break
    if not in_user(frame):
        back = safe_execute("finish")
        if "exited" in back.lower() or not back:
            break
        continue
    sal = frame.find_sal()
    line = sal.line or 0
    fn = frame.name() or ""
    if line <= 0:
        break
    releasing = pending_frees()
    step_out = safe_execute("step")
    exited = "exited" in step_out.lower()
    hops = 0
    while not exited and hops < 8:
        try:
            landed = gdb.selected_frame()
        except Exception:
            exited = True
            break
        if in_user(landed):
            break
        hops += 1
        back = safe_execute("finish")
        step_out += "\n" + back
        if "exited" in back.lower():
            exited = True
    landed_fn = ""
    landed_line = 0
    alive = not exited
    if alive:
        try:
            landed = gdb.selected_frame()
            landed_fn = landed.name() or ""
            landed_line = landed.find_sal().line or 0
        except Exception:
            alive = False
            exited = True
    for addr in releasing:
        freed.add(addr)
    frames, heap_raw = ([], [])
    if alive:
        frames, heap_raw = collect_frames(bool(landed_fn) and landed_fn != fn)
    steps.append({
        "line": line,
        "fn": fn,
        "landed_fn": landed_fn,
        "landed_line": landed_line,
        "step_out": step_out,
        "frames": frames,
        "heap_raw": heap_raw,
        "stdout": read_stdout(alive),
        "exited": exited,
    })
    if exited:
        break

print("__CODECRAFT_TRACE_START__")
print(json.dumps(steps))
print("__CODECRAFT_TRACE_END__")
'''


class GdbController:
    """
    Controls dynamic GDB execution and returns one raw snapshot per source step.
    """

    def __init__(self, max_steps: int = 500, timeout_sec: float = 3.0):
        self.max_steps = max_steps
        self.timeout_sec = timeout_sec
        self.gdb_path = find_gdb_executable()

    def build_driver(self, stdout_log_path: str, user_basename: str, max_steps: int, stdin_path: str) -> str:
        clean_stdout = stdout_log_path.replace("\\", "/")
        clean_stdin = stdin_path.replace("\\", "/")
        return (
            _GDB_DRIVER
            .replace("__USER_BASE__", json.dumps(user_basename.lower()))
            .replace("__STDOUT_PATH__", json.dumps(clean_stdout))
            .replace("__STDIN_PATH__", json.dumps(clean_stdin))
            .replace("__MAX_STEPS__", str(int(max_steps)))
        )

    def collect_raw(self, binary_path: str, source_path: Optional[str] = None, stdin_text: str = "") -> List[Dict[str, Any]]:
        """
        Runs the binary under GDB and returns raw snapshots.
        Raises ExecutionTimeout when the debugger exceeds the execution budget.
        """
        timeout_guard = TimeoutGuard(timeout_sec=self.timeout_sec)
        timeout_guard.start()

        temp_dir = tempfile.mkdtemp(prefix="codecraft-gdb-")
        script_path = os.path.join(temp_dir, "gdb_script.py")
        stdout_log_path = os.path.join(temp_dir, "stdout.log")
        stdin_path = os.path.join(temp_dir, "stdin.txt")
        user_base = os.path.basename(source_path) if source_path else "input.c"

        try:
            with open(stdin_path, "w", encoding="utf-8", newline="") as handle:
                handle.write(stdin_text)
            with open(script_path, "w", encoding="utf-8") as handle:
                handle.write(self.build_driver(stdout_log_path, user_base, self.max_steps, stdin_path))

            proc = subprocess.Popen(
                [self.gdb_path, "-q", "--batch", "-x", script_path, binary_path],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                cwd=temp_dir,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )

            try:
                stdout_data, stderr_data = proc.communicate(timeout=timeout_guard.remaining)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()
                raise ExecutionTimeout(self.timeout_sec)

            timeout_guard.check()

            start_tag = "__CODECRAFT_TRACE_START__"
            end_tag = "__CODECRAFT_TRACE_END__"
            start_idx = stdout_data.find(start_tag)
            end_idx = stdout_data.find(end_tag)
            if start_idx == -1 or end_idx == -1:
                raise RuntimeError(
                    "GDB failed to generate trace markers.\n"
                    f"Output: {stdout_data[-2000:]}\nError: {stderr_data[-2000:]}"
                )

            payload = stdout_data[start_idx + len(start_tag):end_idx].strip()
            raw_steps = json.loads(payload)
            if not isinstance(raw_steps, list):
                raise RuntimeError("GDB trace payload was not a list of steps.")
            return raw_steps
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)
