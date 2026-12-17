"""
Sample stdin for programs that read input nobody typed (Visualize Selection, run-one-function).

The tracer pauses at the first read past the end of stdin and reports its line. `next_value`
looks at the read on that line (scanf / fscanf(stdin) format, fgets, getchar) and returns one
line of input that satisfies it, so the caller can append it and run again.
"""
from __future__ import annotations

import re
from typing import List, Optional

# The first number read is often a count, so it is small and the rest look like data.
SAMPLE_INTS = [5, 3, 8, 1, 4, 7, 2, 6, 9, 10]
SAMPLE_WORDS = ["hello", "world", "code", "craft"]

_SCANF = re.compile(r'\b(?:scanf|fscanf\s*\(\s*stdin\s*,)\s*\(?\s*"((?:[^"\\]|\\.)*)"')
_SPEC = re.compile(r"%(\*?)\d*(?:hh|h|ll|l|L|z|j|t)?([diouxXfFeEgGaAcs]|\[[^\]]*\])")
_LINE_READ = re.compile(r"\b(?:fgets|gets_s|gets|getline)\s*\(")
_CHAR_READ = re.compile(r"\b(?:getchar|getc|fgetc)\s*\(")


class MockInput:
    """Hands out sample values in order, so a count read first and the items after it agree."""

    def __init__(self) -> None:
        self.ints = 0
        self.words = 0
        self.tokens: List[str] = []

    def _int(self) -> str:
        value = SAMPLE_INTS[self.ints % len(SAMPLE_INTS)]
        self.ints += 1
        return str(value)

    def _word(self) -> str:
        value = SAMPLE_WORDS[self.words % len(SAMPLE_WORDS)]
        self.words += 1
        return value

    def next_value(self, source_line: str) -> str:
        """One line of input for the read on `source_line` (always ends with a newline)."""
        parts: List[str] = []
        match = _SCANF.search(source_line)
        if match:
            for skip, conv in _SPEC.findall(match.group(1)):
                if skip:
                    continue
                if conv in "diouxX":
                    parts.append(self._int())
                elif conv in "fFeEgGaA":
                    parts.append("2.5")
                elif conv == "c":
                    parts.append("a")
                else:  # %s and %[...]
                    parts.append(self._word())
            if not parts:  # A format with no conversions still waits for a line.
                parts.append(self._int())
        elif _LINE_READ.search(source_line):
            parts.append(self._word())
        elif _CHAR_READ.search(source_line):
            parts.append("a")
        else:
            parts.append(self._int())
        self.tokens.extend(parts)
        return " ".join(parts) + "\n"

    def summary(self) -> Optional[str]:
        return f"stdin = {' '.join(self.tokens)}" if self.tokens else None
