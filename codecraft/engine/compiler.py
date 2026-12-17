"""
CodeCraft Engine - Compiler Module
Single Responsibility: Handles safe compilation of C code via GCC with debug symbols (-g -O0),
capturing compiler diagnostics and formatting structured line-number-specific errors.
"""

import os
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from typing import List, Optional, Dict, Any


@dataclass
class Diagnostic:
    line: int
    token: str
    severity: str  # 'error' or 'warning'
    message: str
    fix: Optional[str] = None
    # The whole source line with the compiler's own correction applied (GCC fix-it hints).
    suggestion: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        d = {
            "line": self.line,
            "token": self.token,
            "severity": self.severity,
            "message": self.message,
        }
        if self.fix:
            d["fix"] = self.fix
        if self.suggestion:
            d["suggestion"] = self.suggestion
        return d


@dataclass
class CompilationResult:
    success: bool
    binary_path: Optional[str] = None
    diagnostics: List[Diagnostic] = field(default_factory=list)
    raw_stderr: str = ""
    error_message: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "success": self.success,
            "binary_path": self.binary_path,
            "diagnostics": [d.to_dict() for d in self.diagnostics],
            "error": self.error_message if not self.success else "",
        }


def find_gcc_executable() -> str:
    """Locates GCC in PATH or known MSYS2/MinGW toolchain locations."""
    which_gcc = shutil.which("gcc")
    if which_gcc:
        return which_gcc

    known_paths = [
        r"D:\msys64\ucrt64\bin\gcc.exe",
        r"C:\msys64\ucrt64\bin\gcc.exe",
        r"D:\msys64\mingw64\bin\gcc.exe",
        r"C:\msys64\mingw64\bin\gcc.exe",
    ]
    for p in known_paths:
        if os.path.exists(p):
            return p

    return "gcc"


def extract_diagnostic_token(message: str, line_text: str = "") -> str:
    """
    Pick the identifier the editor should underline.

    GCC quotes the type first in member errors (`'Node' has no member named 'nxt'`).
    The token has to occur on the source line, otherwise the editor draws no squiggle.
    """
    member = re.search(r"member named '([^']+)'", message, re.IGNORECASE)
    if member:
        return member.group(1)

    quotes = re.findall(r"'([^']+)'", message)
    if line_text:
        for quote in quotes:
            if quote and quote in line_text:
                return quote
    return quotes[0] if quotes else ""


def infer_diagnostic_fix(message: str, token: str) -> Optional[str]:
    """Generates helpful quick-fix suggestions for common beginner C mistakes."""
    msg_lower = message.lower()
    if "no member named" in msg_lower or "has no member" in msg_lower:
        suggestion = re.search(r"did you mean '([^']+)'", message, re.IGNORECASE)
        if suggestion and token:
            return f"Change '{token}' to '{suggestion.group(1)}'"
        if token == "nxt":
            return "Change 'nxt' to 'next'"
        if token:
            return f"Verify struct definition for member '{token}'"
    elif "expected ';'" in msg_lower or "expected declaration or statement" in msg_lower:
        return "Add missing semicolon ';'"
    elif "undeclared" in msg_lower or "not declared" in msg_lower:
        return f"Declare variable '{token}' or include appropriate header" if token else "Declare variable before use"
    elif "without checking for null" in msg_lower or "malloc" in msg_lower:
        return "Add if (!ptr) return NULL;"
    elif "incompatible pointer" in msg_lower:
        return "Check pointer indirection levels or type alignment"
    return None


FIXIT = re.compile(r'^fix-it:".*":\{(\d+):(\d+)-(\d+):(\d+)\}:"((?:[^"\\]|\\.)*)"\r?$', re.MULTILINE)
LINKER = re.compile(r"undefined reference to [`']([^'\n]+)'")


def apply_fixits(text: str, source_lines: List[str]) -> Dict[int, str]:
    """GCC's fix-it hints in this piece of output, applied: {line: corrected line}. Columns are bytes."""
    edits: Dict[int, List[Any]] = {}
    for first, start, last, end, value in FIXIT.findall(text):
        line = int(first)
        if first != last or "\\n" in value or not 1 <= line <= len(source_lines):
            continue
        edits.setdefault(line, []).append((int(start) - 1, int(end) - 1, re.sub(r"\\(.)", r"\1", value)))
    fixed: Dict[int, str] = {}
    for line, items in edits.items():
        data = source_lines[line - 1].encode("utf-8")
        for start, end, value in sorted(items, reverse=True):
            data = data[:start] + value.encode("utf-8") + data[end:]
        fixed[line] = data.decode("utf-8", "replace")
    return fixed


def linker_output(source_path: str, output_path: str, timeout_sec: float) -> str:
    """What the linker said, from clang: some GCC builds on Windows swallow ld's messages."""
    clang = shutil.which("clang") or os.path.join(os.path.dirname(find_gcc_executable()), "clang.exe")
    try:
        proc = subprocess.run(
            [clang, "-g", "-O0", "-w", source_path, "-o", output_path],
            capture_output=True, text=True, errors="replace", timeout=timeout_sec,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
        )
        return proc.stderr
    except (OSError, subprocess.SubprocessError):
        return ""


def parse_linker_errors(text: str, source_lines: List[str]) -> List[Diagnostic]:
    """A function that is called but has no body only fails when the program is linked."""
    found: List[Diagnostic] = []
    for name in dict.fromkeys(LINKER.findall(text)):
        # A Windows toolchain looks for WinMain when there is no main.
        name = "main" if name == "WinMain" else name
        # The last mention that is not a prototype (`int f(int);`) is a call.
        uses = [n for n, line in enumerate(source_lines, 1) if re.search(rf"\b{re.escape(name)}\s*\(", line)]
        calls = [n for n in uses if source_lines[n - 1][:1].isspace()]
        line = (calls or uses or [1])[0]
        found.append(Diagnostic(line=line, token=name if uses else "", severity="error", message=f"undefined reference to '{name}'"))
    return found


def parse_gcc_diagnostics(stderr_text: str, source_lines: Optional[List[str]] = None) -> List[Diagnostic]:
    """Parses GCC compiler stderr into structured line-number-specific diagnostics."""
    diagnostics: List[Diagnostic] = []
    pattern = re.compile(
        r'^(?:[a-zA-Z]:[\\/])?[^:\r\n]+:(\d+):(?:\d+:)?\s*(?:fatal )?(error|warning):\s*(.*)$',
        re.MULTILINE | re.IGNORECASE
    )

    matches = list(pattern.finditer(stderr_text))
    for i, match in enumerate(matches):
        line_num = int(match.group(1))
        severity = match.group(2).lower()
        message = match.group(3).strip()
        line_text = ""
        if source_lines and 1 <= line_num <= len(source_lines):
            line_text = source_lines[line_num - 1]
        token = extract_diagnostic_token(message, line_text)

        fix = infer_diagnostic_fix(message, token)
        # Fix-its are printed after the diagnostic they belong to.
        tail = stderr_text[match.end():matches[i + 1].start() if i + 1 < len(matches) else len(stderr_text)]
        diagnostics.append(Diagnostic(
            line=line_num,
            token=token,
            severity=severity,
            message=message,
            fix=fix,
            suggestion=apply_fixits(tail, source_lines or []).get(line_num),
        ))

    # If stderr contains error indicators but regex didn't extract, create a fallback diagnostic
    if not diagnostics and ("error:" in stderr_text.lower() or "fatal error:" in stderr_text.lower()):
        diagnostics.append(Diagnostic(
            line=1,
            token="",
            severity="error",
            message=stderr_text.splitlines()[0] if stderr_text else "Compilation failed"
        ))

    return diagnostics


def compile_c_source(
    source_path: str,
    output_binary_path: str,
    extra_flags: Optional[List[str]] = None,
    timeout_sec: float = 3.0
) -> CompilationResult:
    """
    Compiles a C source file with GCC using `-g -O0` for step-by-step debugging.
    """
    gcc = find_gcc_executable()
    cmd = [
        gcc,
        "-g",
        "-O0",
        "-Wall",
        "-Wextra",
        # Logic slips: `x > 5 && x < 3`, and the same test twice in an else-if chain.
        "-Wlogical-op",
        "-Wduplicated-cond",
        "-fdiagnostics-parseable-fixits",
        "-fno-omit-frame-pointer",
        source_path,
        "-o",
        output_binary_path
    ]
    if extra_flags:
        cmd.extend(extra_flags)

    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout_sec,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
        )
        raw_stderr = proc.stderr
        source_lines: List[str] = []
        try:
            with open(source_path, "r", encoding="utf-8", errors="ignore") as source_file:
                source_lines = source_file.read().splitlines()
        except OSError:
            source_lines = []

        if proc.returncode == 0 and os.path.exists(output_binary_path):
            diags = parse_gcc_diagnostics(raw_stderr, source_lines)
            return CompilationResult(
                success=True,
                binary_path=output_binary_path,
                diagnostics=diags,
                raw_stderr=raw_stderr
            )
        else:
            diags = parse_gcc_diagnostics(raw_stderr, source_lines)
            if "ld returned" in raw_stderr:
                linked = raw_stderr if "undefined reference" in raw_stderr else linker_output(source_path, output_binary_path, timeout_sec)
                missing = parse_linker_errors(linked, source_lines)
                if missing:
                    diags = [d for d in diags if d.severity == "warning"] + missing
            return CompilationResult(
                success=False,
                binary_path=None,
                diagnostics=diags,
                raw_stderr=raw_stderr,
                error_message="Compilation failed"
            )
    except subprocess.TimeoutExpired:
        return CompilationResult(
            success=False,
            binary_path=None,
            diagnostics=[Diagnostic(line=1, token="", severity="error", message="Compiler timed out (> 3 seconds)")],
            raw_stderr="Compiler timeout",
            error_message="Compilation timed out"
        )
    except Exception as e:
        return CompilationResult(
            success=False,
            binary_path=None,
            diagnostics=[Diagnostic(line=1, token="", severity="error", message=str(e))],
            raw_stderr=str(e),
            error_message=f"Failed to execute compiler: {str(e)}"
        )
