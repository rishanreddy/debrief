"""Conservative, grouped checks on decoded Driver Station observations.

Values are stored on change. Time between two readings is a held value, not missing samples.
The communications check describes the absence of battery/status reports, not a failed radio.
No check assigns a physical component without a confirmed mapping.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, field

from ..import_models import LogRecord
from . import dslog_import as ds

PATTERNS = (
    (
        "crash",
        re.compile(
            r"unhandled exception|exception in thread|robot program quit unexpectedly", re.I
        ),
    ),
    (
        "can",
        re.compile(
            (
                "\\bCAN\\b.*(?:not found|not received|stale|timeout|timed out|error)|CAN "
                "Receive|\\[Spark .*timed out"
            ),
            re.I,
        ),
    ),
    (
        "motor_safety",
        re.compile(r"Output not updated often enough|MotorSafety.*(?:timeout|expired)", re.I),
    ),
    ("overrun", re.compile(r"Loop time of .*overrun", re.I)),
    ("joystick", re.compile(r"Joystick.*(?:not available|disconnected|unplugged)", re.I)),
    (
        "storage",
        re.compile(
            r"(?:disk space|free space).*?(?:low|below|less than)|could not start log", re.I
        ),
    ),
)
# Title, suspected cause, useful next checks. Observations come from the records, separately.
DESCRIPTIONS = {
    "brownout": (
        "The robot reported a brownout",
        "The battery, high current draw, or a power connection may explain the recorded flag.",
        [
            "Disable the robot before inspecting power connections.",
            (
                "Check battery charge, main connectors, and the main breaker; compare "
                "voltage under load."
            ),
        ],
    ),
    "watchdog": (
        "The robot watchdog was triggered",
        "Robot code may have missed a timing deadline. This does not prove a hardware failure.",
        [
            "Inspect robot-code timing and the messages near this interval.",
            "Check for blocking work or an exception in the main loop.",
        ],
    ),
    "voltage": (
        "Battery voltage was low while enabled",
        (
            "The battery may be discharged, the load may be high, or a power connection "
            "may have resistance."
        ),
        [
            "Disable the robot before checking the battery and power connections.",
            "Compare battery voltage under load with the power-distribution readings.",
        ],
    ),
    "link": (
        "Robot communication stopped while enabled",
        (
            "Power loss, the network path, or a controller restart could interrupt the "
            "robot's reports."
        ),
        [
            "Compare nearby power and Driver Station messages.",
            (
                "Check radio power, Ethernet connections, and roboRIO status before deciding "
                "which device failed."
            ),
        ],
    ),
    "silent": (
        "Robot mode reports were missing while enabled",
        (
            "Robot code may not be running or may not report its mode. Missing reports "
            "alone cannot distinguish these cases."
        ),
        [
            "Check the Driver Station robot-code indicator.",
            "Inspect startup messages and exceptions; check whether code reports its mode.",
        ],
    ),
    "crash": (
        "Robot code reported an unhandled exception",
        "A software exception may have interrupted the robot program.",
        [
            "Read the original error and its stack trace.",
            (
                "Inspect the first robot-code location in the trace, fix the cause, and test "
                "with the robot disabled."
            ),
        ],
    ),
    "can": (
        "CAN communication reports need attention",
        (
            "A device may not be responding, the bus may be busy, or robot configuration "
            "may refer to a missing device."
        ),
        [
            "Read the device names and IDs in the original reports.",
            (
                "With the robot disabled, check device power, CAN wiring, IDs, and firmware "
                "using the device tools."
            ),
        ],
    ),
    "motor_safety": (
        "Drive outputs were not updated in time",
        (
            "A MotorSafety timeout may have stopped drive outputs because the control "
            "loop did not feed them in time."
        ),
        [
            "Check loop timing and whether the drive command runs on every expected cycle.",
            "Review nearby exceptions before changing a safety timeout.",
        ],
    ),
    "overrun": (
        "Robot code missed loop deadlines",
        "Blocking work or expensive periodic tasks may delay robot control.",
        [
            "Use the timing messages to find slow periodic tasks.",
            "Move blocking work out of the main loop and measure again.",
        ],
    ),
    "joystick": (
        "A driver control was unavailable while enabled",
        "The controller connection or a configured joystick index may be wrong.",
        ["Check the Driver Station USB list, controller order, and configured button or axis."],
    ),
    "storage": (
        "Robot log storage is running low",
        "The robot's log storage may be nearly full, so additional logs may be missing.",
        [
            "Back up important robot logs, then check available storage.",
            "Review the logging destination and retention settings.",
        ],
    ),
    "error": (
        "Robot software reported errors",
        "The recorded errors need review; they do not identify a failed physical part.",
        [
            "Read the original errors and their code locations.",
            "Compare them with robot behavior and nearby readings.",
        ],
    ),
}


@dataclass
class Group:
    count: int = 0
    first_us: int = 0
    last_us: int = 0
    critical: bool = False
    examples: list[LogRecord] = field(default_factory=list)
    last: LogRecord | None = None

    def add(self, records: list[LogRecord], start: int, end: int, critical: bool) -> None:
        if not self.count:
            self.first_us = start
        self.count += 1
        self.last_us = max(self.last_us, end)
        self.critical |= critical
        for record in records:
            if len(self.examples) < 8 and all(
                (record.signal_id, record.value) != (item.signal_id, item.value)
                for item in self.examples
            ):
                self.examples.append(record)
            self.last = record


@dataclass
class Span:
    start: int
    evidence: list[LogRecord]
    critical: bool


class DriverStationChecks:
    def __init__(self, names: dict[int, str], emit: Callable[..., None]):
        self.names, self.emit = names, emit
        self.values: dict[str, LogRecord] = {}
        self.groups: dict[str, Group] = {}
        self.spans: dict[str, Span] = {}
        self.last_us = 0
        self.first_telemetry_us: int | None = None

    def value(self, name: str) -> str | None:
        item = self.values.get(name)
        return item.value if item else None

    def hold(
        self,
        key: str,
        active: bool,
        time_us: int,
        names: list[str],
        *,
        minimum: int,
        critical=False,
    ) -> None:
        if active:
            if key not in self.spans:
                self.spans[key] = Span(
                    time_us, [self.values[name] for name in names if name in self.values], critical
                )
            self.spans[key].critical |= critical
        elif span := self.spans.pop(key, None):
            if time_us - span.start >= minimum:
                evidence = [
                    *span.evidence,
                    *(self.values[name] for name in names if name in self.values),
                ]
                self.groups.setdefault(key, Group()).add(
                    evidence, span.start, time_us, span.critical
                )

    def consume(self, record: LogRecord) -> None:
        if record.quality != "decoded":
            return
        name = self.names[record.signal_id]
        if name == ds.LINK and self.first_telemetry_us is None:
            self.first_telemetry_us = record.timestamp_us
        self.last_us = max(self.last_us, record.timestamp_us)
        before_link = self.value(ds.LINK)
        enabled_before = self.value(ds.ENABLED) == "true"
        self.values[name] = record
        enabled, link = self.value(ds.ENABLED) == "true", self.value(ds.LINK) == "true"
        now = record.timestamp_us
        # Retain an enabled-at-drop interval even if the DS disables immediately afterwards.
        if name == ds.LINK:
            if record.value == "false" and before_link == "true" and enabled_before:
                self.hold("link", True, now, [ds.LINK, ds.ENABLED], minimum=120_000, critical=True)
            if record.value == "true":
                self.hold("link", False, now, [ds.LINK, ds.ENABLED], minimum=120_000)
        self.hold(
            "brownout",
            link and self.value(ds.BROWNOUT) == "true",
            now,
            [ds.BROWNOUT, ds.BATTERY, ds.ENABLED],
            minimum=20_000,
            critical=enabled,
        )
        self.hold(
            "watchdog",
            link and self.value(ds.WATCHDOG) == "true",
            now,
            [ds.WATCHDOG, ds.ENABLED],
            minimum=20_000,
            critical=enabled,
        )
        self.hold(
            "silent",
            enabled and link and self.value(ds.SILENT) == "true",
            now,
            [ds.SILENT, ds.ENABLED],
            minimum=100_000,
        )
        try:
            low = enabled and link and 0 <= float(self.value(ds.BATTERY) or "nan") <= 7
        except ValueError:
            low = False
        self.hold("voltage", low, now, [ds.BATTERY, ds.ENABLED], minimum=100_000)
        if name not in (ds.ERRORS, ds.WARNINGS, ds.CONSOLE):
            return
        # Console echoes of structured reports must not double the counts.
        if name == ds.CONSOLE and not PATTERNS[0][1].search(record.value):
            return
        key = next((key for key, pattern in PATTERNS if pattern.search(record.value)), None)
        if key in ("overrun", "motor_safety", "joystick") and self.value(ds.ENABLED) != "true":
            # Common startup and disabled messages are only a finding when the robot is known to
            # be enabled. An events-only log cannot say, so they stay in the evidence browser and
            # AI input instead.
            return
        if key is None and name == ds.ERRORS:
            key = "error"
        if key:
            self.groups.setdefault(key, Group()).add([record], now, now, key == "crash")

    def finish(self, telemetry_end_us: int | None) -> None:
        # Never extend a telemetry flag across an events-only tail after telemetry stopped.
        end = telemetry_end_us if telemetry_end_us is not None else self.last_us
        for key in list(self.spans):
            span = self.spans[key]
            self.hold(
                key,
                False,
                max(span.start, end),
                [],
                minimum=120_000
                if key == "link"
                else 100_000
                if key in ("silent", "voltage")
                else 20_000,
            )
        for key, group in self.groups.items():
            title, hypothesis, checks = DESCRIPTIONS[key]
            records = list(
                {
                    item.ordinal: item
                    for item in [*group.examples, *([group.last] if group.last else [])]
                }.values()
            )
            if not records:
                continue
            noun = (
                "interval"
                if key in ("brownout", "watchdog", "link", "silent", "voltage")
                else "message"
            )
            distinct = list({(item.signal_id, item.value): item for item in records}.values())
            observation = (
                f"{group.count} recorded {noun}{'' if group.count == 1 else 's'} between "
                f"{group.first_us / 1e6:.3f} and {group.last_us / 1e6:.3f} seconds. "
            ) + "; ".join(
                f"{self.names[item.signal_id]}: {item.value[:500]}" for item in distinct[:2]
            )
            self.emit(
                records=records,
                category=f"driver_station_{key}",
                severity="critical"
                if group.critical
                else "info"
                if key == "storage"
                else "warning",
                title=title,
                observation=observation,
                interval=(group.first_us, group.last_us),
                hypotheses=[hypothesis],
                checks=checks,
                limitations=[
                    "Driver Station data does not prove a particular physical component failed."
                ],
            )
