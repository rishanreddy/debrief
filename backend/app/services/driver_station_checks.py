"""Conservative, grouped checks on decoded Driver Station observations.

Values are stored on change. Time between two readings is a held value, not missing samples.
The communications check describes the absence of battery/status reports, not a failed radio.
No check assigns a physical component without a confirmed mapping.

An event file, the only kind the app accepts for upload, has no enabled or battery readings. What
it does have is used instead: the fault counts the Driver Station writes into its own text, and
messages that robot code can only send while enabled.
"""

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field

from ..import_models import LogRecord
from . import dslog_import as ds

PATTERNS = (
    (
        "crash",
        re.compile(
            r"unhandled exception|exception in thread|robot program quit unexpectedly"
            r"|could not instantiate robot|startCompetition\(\) method",
            re.I,
        ),
    ),
    (
        "can",
        re.compile(
            r"\bCAN\b.*(?:not found|not received|stale|timeout|timed out|error)|CAN Receive"
            r"|\[Spark .*timed out|could not transmit CAN|device firmware could not be retrieved"
            r"|unable to retrieve SPARK firmware",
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
            r"(?:disk space|free space).*?(?:low|below|less than)|less than .*free space"
            r"|could not start log",
            re.I,
        ),
    ),
    ("color_sensor", re.compile(r"could not find REV color sensor", re.I)),
    ("radio_firmware", re.compile(r"please update radio firmware", re.I)),
)
# The radio's version number arrives coded as an error. It reports no problem.
NOT_A_PROBLEM = re.compile(r"Radio Version:.*<available>|TCP CommsFRC: <available>", re.S)
# WPILib checks motor safety only while enabled, and the Driver Station says so itself.
PROVES_ENABLED = re.compile(r"Output not updated often enough|while the robot was enabled", re.I)
# The list of slow steps under a loop overrun names the mode the robot was in.
ENABLED_STEP = re.compile(r"\b(?:teleop|autonomous)Periodic\(\):")
STEP = re.compile(r"^\s*(?:.*?: )?([\w$.()]+): (\d+\.\d+)s\s*$", re.M)
# The code, level, and Java location in front of a report. The evidence keeps the whole text.
REPORT_PREFIX = re.compile(
    r"^(?:Error|Warning)(?: -?\d+)?(?: at (?:Driver Station|[\w$./<>]+\([^()\n]*\)))?:\s*"
)
# Printed at most once a second, so this many means overruns went on for a while.
REPEATED_OVERRUNS = 10
EXCEPTION = re.compile(
    r"(?:unhandled exception|exception in thread).*?"
    r"\b(?:[\w$]+\.)+([A-Z][\w$]*(?:Exception|Error))\b",
    re.I,
)
# Counts the Driver Station keeps from when it connected, written into its own text.
BROWNOUT_COUNT = re.compile(r"Input Voltage Brownouts: (\d+)")
RAIL_COUNTS = re.compile(r"Rail Faults: 12V - (\d+), 5V - (\d+), 3\.3V - (\d+)")
RAILS = ("12V", "5V", "3.3V")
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
    "color_sensor": (
        "The color sensor did not respond",
        (
            "The sensor may be unplugged or unpowered, or the code may expect a sensor that is "
            "not on this robot."
        ),
        [
            "With the robot disabled, check the sensor's cable and power.",
            "If the robot has no such sensor, remove it from the robot code.",
        ],
    ),
    "radio_firmware": (
        "The robot radio firmware is out of date",
        "The radio has not been updated since a newer firmware was released.",
        ["Update the radio firmware before competing, then confirm the robot connects."],
    ),
    "rail": (
        "A roboRIO power rail reported faults",
        "A short circuit or too much load on something powered from that rail may explain it.",
        [
            "Disable the robot, then inspect sensor and servo wiring connected to the roboRIO.",
            "Unplug devices on that rail one at a time and watch whether the count still rises.",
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
# For a count that was already there and did not rise while this log was recorded.
EARLIER_TITLES = {
    "brownout": "Brownouts had already been counted",
    "rail": "Power rail faults had already been counted",
}


@dataclass
class Group:
    count: int = 0
    first_us: int = 0
    last_us: int = 0
    critical: bool = False
    examples: list[LogRecord] = field(default_factory=list)
    last: LogRecord | None = None
    exceptions: dict[str, str] = field(default_factory=dict)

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
class Tally:
    """One count from the Driver Station's text: what it first read and how far it rose."""

    first: int | None = None
    latest: int = 0
    rose: int = 0
    records: list[LogRecord] = field(default_factory=list)

    def see(self, value: int, record: LogRecord) -> None:
        if self.first is None:
            self.first = value
        elif value == self.latest:
            return
        else:
            # A smaller number means the count started again, so all of it is new.
            self.rose += value - self.latest if value > self.latest else value
        self.latest = value
        if value and len(self.records) < 8:
            self.records.append(record)
        elif value:
            self.records[-1] = record


def team_frame(record: LogRecord) -> str:
    """The first place in the team's own code that a report's stack trace names."""
    try:
        details = json.loads(record.metadata) if record.metadata else {}
    except ValueError:
        return ""
    frames = [*details.get("stack", []), details.get("location") or ""]
    return next((item.removeprefix("at ") for item in frames if "frc." in item), "")


@dataclass
class Span:
    start: int
    evidence: list[LogRecord]
    critical: bool


def said(value: str) -> str:
    """A report's own words, on one line."""
    return " ".join(REPORT_PREFIX.sub("", value).split())[:300]


def describe_crash(title: str, observation: str, exceptions: dict[str, str]) -> tuple[str, str]:
    """Name what was thrown and where, as the reports recorded them."""
    if not exceptions:
        return title, observation
    if len(exceptions) == 1:
        kind = next(iter(exceptions))
        title = f"Robot code reported {'an' if kind[0] in 'AEIOU' else 'a'} {kind}"
    thrown = "; ".join(
        f"{kind} at {place}" if place else kind for kind, place in list(exceptions.items())[:4]
    )
    return title, f"Thrown: {thrown}. {observation}"


class DriverStationChecks:
    def __init__(self, names: dict[int, str], emit: Callable[..., None]):
        self.names, self.emit = names, emit
        self.values: dict[str, LogRecord] = {}
        self.groups: dict[str, Group] = {}
        self.spans: dict[str, Span] = {}
        self.last_us = 0
        self.first_telemetry_us: int | None = None
        self.tallies: dict[str, Tally] = {}
        self.slow_loops = Group()
        self.slowest: tuple[float, str] = (0.0, "")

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
        if name == ds.STATUS:
            self.read_counts(record)
            return
        if name not in (ds.ERRORS, ds.WARNINGS, ds.CONSOLE):
            return
        # Console echoes of structured reports must not double the counts.
        if name == ds.CONSOLE and not PATTERNS[0][1].search(record.value):
            return
        if NOT_A_PROBLEM.search(record.value):
            return
        if name == ds.WARNINGS and ENABLED_STEP.search(record.value):
            self.slow_loops.add([record], now, now, False)
            for step, seconds in STEP.findall(record.value):
                self.slowest = max(self.slowest, (float(seconds), step))
        key = next((key for key, pattern in PATTERNS if pattern.search(record.value)), None)
        if (
            key in ("overrun", "motor_safety", "joystick")
            and self.value(ds.ENABLED) != "true"
            and not PROVES_ENABLED.search(record.value)
        ):
            # Common startup and disabled messages are only a finding when the robot is known to
            # be enabled. Otherwise they stay in the evidence browser and AI input.
            return
        if key is None and name == ds.ERRORS:
            key = "error"
        if key:
            group = self.groups.setdefault(key, Group())
            group.add([record], now, now, key == "crash")
            if key == "crash" and (match := EXCEPTION.search(record.value)):
                kind, place = match.group(1), team_frame(record)
                if place or kind not in group.exceptions:
                    group.exceptions[kind] = place

    def read_counts(self, record: LogRecord) -> None:
        # One record can repeat a count, so its largest value is the one it reports.
        found: dict[str, int] = {}
        for match in BROWNOUT_COUNT.finditer(record.value):
            found["brownout"] = max(found.get("brownout", 0), int(match.group(1)))
        for match in RAIL_COUNTS.finditer(record.value):
            for rail, value in zip(RAILS, match.groups(), strict=True):
                found[rail] = max(found.get(rail, 0), int(value))
        for key, value in found.items():
            self.tallies.setdefault(key, Tally()).see(value, record)

    def report_counts(self) -> None:
        brownouts = self.tallies.get("brownout")
        # A telemetry brownout flag already made this finding, with its times.
        if brownouts and "brownout" not in self.groups:
            self.report_tally("brownout", brownouts, "input voltage brownouts", "critical")
        for rail in RAILS:
            if tally := self.tallies.get(rail):
                self.report_tally("rail", tally, f"faults on the {rail} rail", "warning")

    def report_tally(self, key: str, tally: Tally, noun: str, severity: str) -> None:
        if not tally.records:
            return
        title, hypothesis, checks = DESCRIPTIONS[key]
        if tally.rose:
            observation = (
                f"The Driver Station's count of {noun} rose by {tally.rose} during this log, "
                f"to {tally.latest}."
            )
        else:
            severity = "info"
            title = EARLIER_TITLES[key]
            observation = (
                f"The count of {noun} was already {tally.first} at the first report in this "
                "log, counted since the Driver Station connected to the robot. It did not rise "
                "afterwards."
            )
        self.emit(
            records=tally.records,
            category=f"driver_station_{key}",
            severity=severity,
            title=title,
            observation=observation,
            hypotheses=[hypothesis],
            checks=checks,
            limitations=[
                "The count says that this happened, not when within the interval between reports.",
                "Driver Station data does not prove a particular physical component failed.",
            ],
        )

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
        self.report_counts()
        if "overrun" not in self.groups and self.slow_loops.count >= REPEATED_OVERRUNS:
            self.groups["overrun"] = self.slow_loops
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
            observation = (
                f"{group.count} recorded {noun}{'' if group.count == 1 else 's'} between "
                f"{group.first_us / 1e6:.3f} and {group.last_us / 1e6:.3f} seconds. "
            )
            if group is self.slow_loops:
                seconds, step = self.slowest
                observation += "Each lists a robot loop that ran while enabled."
                if step:
                    observation += f" Longest step listed: {step} took {seconds:.3f} seconds."
            elif noun == "message":
                quotes = list(dict.fromkeys(said(item.value) for item in records))
                if key == "crash":
                    # The thrown message says more than the notices that follow it.
                    quotes.sort(key=lambda quote: "exception:" not in quote.lower())
                observation += "; ".join(quotes[:2])
            else:
                distinct = list({(item.signal_id, item.value): item for item in records}.values())
                observation += "; ".join(
                    f"{self.names[item.signal_id]}: {item.value[:500]}" for item in distinct[:2]
                )
            if key == "crash":
                title, observation = describe_crash(title, observation, group.exceptions)
            self.emit(
                records=records,
                category=f"driver_station_{key}",
                severity="critical"
                if group.critical
                else "info"
                if key in ("storage", "radio_firmware")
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
