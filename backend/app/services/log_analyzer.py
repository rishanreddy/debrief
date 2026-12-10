"""Integration contract for future local log analysis. No parsing is implemented.

Implementations must use the operator's configured directory, validate logical
component IDs, and separate observed evidence from suspected causes. Optional AI
explanations belong after deterministic detection and must retain this schema.
"""

from pathlib import Path
from typing import Protocol

from ..models import DiagnosticReport


class LogAnalyzer(Protocol):
    def analyze(self, *, configured_directory: Path) -> DiagnosticReport: ...
