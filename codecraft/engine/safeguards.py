"""
CodeCraft Engine - Safeguards Module
Single Responsibility: Enforce resource limits, step count guards, and execution timeouts.
"""

import time
from typing import Optional


class SafeguardException(Exception):
    """Base exception for engine security and resource limits."""
    pass


class StepLimitExceeded(SafeguardException):
    """Raised when execution exceeds the maximum allowed trace steps."""
    def __init__(self, limit: int = 500):
        super().__init__(f"Execution halted: Maximum step limit of {limit} reached (infinite loop guard).")
        self.limit = limit


class ExecutionTimeout(SafeguardException):
    """Raised when execution exceeds the timeout threshold."""
    def __init__(self, timeout_sec: float = 3.0):
        super().__init__(f"Execution timeout: Program exceeded {timeout_sec:.1f} seconds execution limit.")
        self.timeout_sec = timeout_sec


class StepGuard:
    """Tracks and enforces step limits during tracing."""
    def __init__(self, max_steps: int = 500):
        self.max_steps = max_steps
        self.current_step = 0

    def record_step(self) -> int:
        self.current_step += 1
        if self.current_step > self.max_steps:
            raise StepLimitExceeded(self.max_steps)
        return self.current_step

    def reset(self):
        self.current_step = 0


class TimeoutGuard:
    """Enforces execution timeouts."""
    def __init__(self, timeout_sec: float = 3.0):
        self.timeout_sec = timeout_sec
        self.start_time: Optional[float] = None

    def start(self):
        self.start_time = time.monotonic()

    def check(self):
        if self.start_time is not None:
            elapsed = time.monotonic() - self.start_time
            if elapsed > self.timeout_sec:
                raise ExecutionTimeout(self.timeout_sec)

    @property
    def remaining(self) -> float:
        if self.start_time is None:
            return self.timeout_sec
        elapsed = time.monotonic() - self.start_time
        return max(0.1, self.timeout_sec - elapsed)
