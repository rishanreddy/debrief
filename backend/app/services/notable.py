"""Choose what an AI is shown from a log far too large to show whole.

A match log has millions of readings, and a model can read a few hundred. Showing it the first
few hundred would mean showing it the robot booting, so it would never see the fault. Instead the
whole log is scored once, as it is read: what changed or went wrong counts, what was merely
recorded does not. Nothing here claims a problem exists. It only decides what the AI sees, and the
report says how much of the log that was."""

import heapq
import math
import re
from dataclasses import dataclass, field

from ..import_models import LogRecord, LogSignal

# Per section, as before: a model reply must stay small enough to be reviewed and validated.
SECTION_RECORDS = 96
SECTION_WEIGHT = 24000

TEXT = frozenset({"string", "string[]", "json"})
NUMBER = frozenset({"double", "float", "int64"})
MESSAGE = re.compile(r"\b(timeout|disconnected|brownout|overcurrent|overheat|error|fault)\b", re.I)
NEGATIVE = re.compile(r"\b(no|without|not an?)\s+(active\s+)?(errors?|faults?|brownouts?)\b", re.I)
DS_MESSAGE = re.compile(
    r"\bCAN\b|timed out|overrun|not available|exception|not found|disk space|free space|"
    r"no robot code|lost communication|Voltage Brownouts: [1-9]|Rail Faults:[^\n]*?- [1-9]",
    re.I,
)
# A fault count that keeps rising is one thing to look at, so its number is not part of its text.
FAULT_COUNTS = re.compile(r"Voltage Brownouts|Rail Faults")
VOLATILE_DECIMAL = re.compile(r"\b\d+\.\d+(?:[eE][+-]?\d+)?\b")
WHOLE_NUMBER = re.compile(r"\d+")
COMMS_COUNT = re.compile(r"Communications Timeout: \d+")
HEALTHY_WHEN_TRUE = re.compile(
    r"connected|valid|healthy|\bok\b|ready|present|alive|calibrated|online", re.I
)
FAULT_WHEN_TRUE = re.compile(
    r"fault|error|brownout|alert|stall|trip|overcurrent|overheat|timeout|disconnect|lost|warning",
    re.I,
)
COUNTS_FAILURES = re.compile(r"error|fault|fail|timeout|reset|drop|overrun|missed|lost|retry", re.I)

# What each kind of change is worth. Only their order matters: higher ones are shown first.
FAULT_MESSAGE = 10
WRONG_WAY_FLIP = 8
FAILURE_COUNT_GREW = 6
UNUSUAL_READING = 4
STATUS_FLIP = 3
NEW_TEXT = 1

WARMUP_READINGS = 50
UNUSUAL_DEVIATIONS = 6.0
# One incident should not fill the review. A signal is flagged again only after this long.
QUIET_US = 1_000_000


def weight(record: LogRecord, include_metadata: bool = False) -> int:
    return min(len(record.value), 800) + 300 + (len(record.metadata) if include_metadata else 0)


def chunk(records: list[LogRecord], *, include_metadata: bool = False) -> list[list[LogRecord]]:
    """Split in log order. A section ends at its record count or its text size."""
    sections: list[list[LogRecord]] = []
    current: list[LogRecord] = []
    size = 0
    for record in records:
        if current and (
            len(current) >= SECTION_RECORDS
            or size + weight(record, include_metadata) > SECTION_WEIGHT
        ):
            sections.append(current)
            current, size = [], 0
        current.append(record)
        size += weight(record, include_metadata)
    if current:
        sections.append(current)
    return sections


@dataclass
class Spread:
    """A running mean and spread, so a reading can be compared with its own usual value."""

    count: int = 0
    mean: float = 0.0
    squares: float = 0.0

    def add(self, value: float) -> None:
        self.count += 1
        step = value - self.mean
        self.mean += step / self.count
        self.squares += step * (value - self.mean)

    def deviations(self, value: float) -> float:
        # A steady signal has no spread, so a floor keeps its first real change measurable.
        spread = max(math.sqrt(self.squares / max(self.count - 1, 1)), abs(self.mean) * 0.01, 1e-6)
        return abs(value - self.mean) / spread


@dataclass
class Notable:
    signals: list[LogSignal]
    # With room for everything there is nothing to choose, so every reading is kept in order.
    keep_everything: bool = False
    kept: int = 4608
    total: int = 0
    last: dict[int, str] = field(default_factory=dict)
    spread: dict[int, Spread] = field(default_factory=dict)
    quiet_until: dict[int, int] = field(default_factory=dict)
    heap: list[tuple[int, int, LogRecord, str | None]] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.names = {item.id: item.name for item in self.signals}
        self.types = {item.id: item.data_type for item in self.signals}
        self.sources = {item.id: item.source for item in self.signals}
        self.include_metadata = any(item.source == "dsevents" for item in self.signals)
        self.ds_patterns: set[tuple[int, str]] = set()

    def score(self, record: LogRecord) -> tuple[int, str | None]:
        kind = self.types.get(record.signal_id)
        name = self.names.get(record.signal_id, "")
        value = record.value
        before = self.last.get(record.signal_id)
        self.last[record.signal_id] = value
        if kind in TEXT:
            if self.sources.get(record.signal_id) == "dsevents":
                important = name == "Events/Errors" or bool(DS_MESSAGE.search(value))
                if name == "Events/Console" and not important:
                    return 0, None
                if important:
                    volatile = WHOLE_NUMBER if FAULT_COUNTS.search(value) else VOLATILE_DECIMAL
                    signature = (record.signal_id, volatile.sub("<reading>", value))
                    if signature in self.ds_patterns:
                        return 0, None
                    if len(self.ds_patterns) < self.kept:
                        self.ds_patterns.add(signature)
                    return (
                        FAULT_MESSAGE,
                        "Driver Station report; repeated text patterns are sampled once",
                    )
            # The routine timeout count would otherwise make every status line look like a fault.
            said = COMMS_COUNT.sub("", value)
            if MESSAGE.search(said) and not NEGATIVE.search(said) and value != before:
                return FAULT_MESSAGE, None
            # A first message is context, not a change, just as a flag's first value is.
            return (
                (NEW_TEXT, None) if value and before is not None and value != before else (0, None)
            )
        if kind == "boolean":
            if (
                self.sources.get(record.signal_id) == "dslog"
                and value == "true"
                and before is None
                and name
                in ("DriverStation/Brownout", "DriverStation/Watchdog", "DriverStation/RobotSilent")
            ):
                return WRONG_WAY_FLIP, "flag was already active at the first recorded value"
            if before is None or value == before:
                return 0, None
            wrong_way = (
                value == "false"
                and (HEALTHY_WHEN_TRUE.search(name) or name == "DriverStation/RobotLink")
            ) or (value == "true" and FAULT_WHEN_TRUE.search(name))
            return (WRONG_WAY_FLIP if wrong_way else STATUS_FLIP), f"changed from {before}"
        if kind in NUMBER:
            try:
                number = float(value)
            except ValueError:
                return 0, None
            if not math.isfinite(number):
                return 0, None
            history = self.spread.setdefault(record.signal_id, Spread())
            result = (0, None)
            if kind == "int64" and COUNTS_FAILURES.search(name) and before is not None:
                try:
                    if number > float(before):
                        result = (FAILURE_COUNT_GREW, f"increased from {before}")
                except ValueError:
                    pass
            if (
                result[0] == 0
                and history.count >= WARMUP_READINGS
                and record.timestamp_us >= self.quiet_until.get(record.signal_id, 0)
                and history.deviations(number) >= UNUSUAL_DEVIATIONS
            ):
                result = (UNUSUAL_READING, f"far from its usual value, near {history.mean:.3g}")
                self.quiet_until[record.signal_id] = record.timestamp_us + QUIET_US
            history.add(number)
            return result
        return 0, None

    def consume(self, record: LogRecord) -> None:
        if record.quality != "decoded":
            return
        score, note = self.score(record)
        if score:
            self.total += 1
        if self.keep_everything:
            score += 1
        if not score:
            return
        # Ties go to the earlier reading, so a log with nothing notable still shows its start.
        item = (score, -record.ordinal, record, note)
        if len(self.heap) < self.kept:
            heapq.heappush(self.heap, item)
        else:
            heapq.heappushpop(self.heap, item)

    def sections(self, count: int) -> list[list[tuple[LogRecord, str | None]]]:
        """The most notable readings in log order, as at most `count` sections."""
        ranked = sorted(self.heap, key=lambda item: (-item[0], -item[1]))
        chosen = ranked[: count * SECTION_RECORDS]
        while True:
            ordered = sorted(chosen, key=lambda item: item[2].ordinal)
            sections = chunk([item[2] for item in ordered], include_metadata=self.include_metadata)
            if len(sections) <= count or not chosen:
                break
            # Long text can fill a section early. Give up the least notable reading and try again.
            chosen = chosen[:-1]
        notes = {item[2].ordinal: item[3] for item in ordered}
        return [[(record, notes[record.ordinal]) for record in section] for section in sections]
