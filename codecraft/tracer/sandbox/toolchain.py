"""Locates the compilers the tracer needs."""
from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from typing import Optional

MSYS_ROOTS = [r"D:\msys64", r"C:\msys64"]
ENVIRONMENTS = ["ucrt64", "clang64", "mingw64"]


def _find(tool: str, env_var: str) -> Optional[str]:
    override = os.environ.get(env_var)
    if override and os.path.exists(override):
        return override
    found = shutil.which(tool)
    if found:
        return found
    for root in MSYS_ROOTS:
        for env in ENVIRONMENTS:
            candidate = os.path.join(root, env, "bin", tool + (".exe" if os.name == "nt" else ""))
            if os.path.exists(candidate):
                return candidate
    return None


@dataclass
class Toolchain:
    clang: str
    gcc: Optional[str]


def detect() -> Toolchain:
    clang = _find("clang", "CODECRAFT_CLANG")
    if not clang:
        raise RuntimeError("clang was not found. Install it (MSYS2: mingw-w64-ucrt-x86_64-clang) or set CODECRAFT_CLANG.")
    return Toolchain(clang=clang, gcc=_find("gcc", "CODECRAFT_GCC"))
