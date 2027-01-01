"""Import a Driver Station telemetry file and its event file as one time-ordered record stream.

Telemetry arrives every 20 ms, so each signal keeps a value only when it changes, as a WPILOG
does. Anything a rule needs about a moment still holds: a flag stays at its last stored value
until the next row. Event text keeps every message, in time order with the telemetry.
"""

import json
import re
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import datetime
from itertools import chain
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from ..import_models import LogSignal
from . import driver_station as ds
from .wpilog_import import SCHEMA, ImportCancelled, ParsedLog

MAX_PARSE_SECONDS = 120
MAX_TEXT = 20_000
STACK_FRAMES = 12  # frames kept with a report's saved reading; the original has them all
MAX_FRAME = 300
MAX_PAIR_SKEW_SECONDS = 5
SILENT_CYCLES = 25  # 0.5 s of 20 ms cycles
# The roboRIO disables the robot when no Driver Station packet arrives for about 100 ms. A gap of
# six cycles is the shortest one that can have done so; shorter gaps are radio noise.
COMMS_LOSS_CYCLES = 6
BATTERY_CEILING = 20.0  # a 12 V battery never reads this high; such a value is a glitch, not data
BATCH = 4096

LINK = "DriverStation/RobotLink"
ENABLED = "DriverStation/Enabled"
DS_MODE = "DriverStation/Mode"
SILENT = "DriverStation/RobotSilent"
BATTERY = "DriverStation/BatteryVoltage"
BROWNOUT = "DriverStation/Brownout"
WATCHDOG = "DriverStation/Watchdog"
CPU = "RoboRio/CpuUtilization"
CAN = "RoboRio/CanUtilization"
LOSS = "DriverStation/PacketLoss"
TRIP = "DriverStation/TripTime"
RADIO = "DriverStation/RadioSignal"
BANDWIDTH = "DriverStation/Bandwidth"
ERRORS = "Events/Errors"
WARNINGS = "Events/Warnings"
CONSOLE = "Events/Console"
STATUS = "Events/DriverStation"

TELEMETRY_SIGNALS = (
    (LINK, "boolean", None),
    (ENABLED, "boolean", None),
    (DS_MODE, "string", None),
    (SILENT, "boolean", None),
    (BATTERY, "double", "V"),
    (BROWNOUT, "boolean", None),
    (WATCHDOG, "boolean", None),
    (CPU, "double", "%"),
    (CAN, "double", "%"),
    (LOSS, "double", "%"),
    (TRIP, "double", "ms"),
    (RADIO, "double", "dB"),
    (BANDWIDTH, "double", "Mb/s"),
)
EVENT_SIGNALS = {
    "error": ERRORS,
    "warning": WARNINGS,
    "console": CONSOLE,
    "status": STATUS,
}
BOARD_NAMES = {"rev": "REV PDH", "ctre": "CTRE PDP"}
MATCH = re.compile(r"FMS Connected:\s+(Practice|Qualification|Elimination)\s*-\s*(\d+):(\d+)")
VERSION = re.compile(r"FRC Driver Station\s*-\s*Version\s*([\w.]+)")


def match_title(text: str) -> str | None:
    """The match the field announced, such as "Qualification match 2", or None outside a match."""
    found = MATCH.search(text)
    if not found:
        return None
    replay = int(found.group(3))
    title = f"{found.group(1)} match {found.group(2)}"
    return f"{title} (replay {replay})" if replay > 1 else title


def channel(index: int) -> str:
    return f"PowerDistribution/Channel{index:02d}Current"


def mode_of(record: ds.Telemetry) -> str:
    """The mode the Driver Station has commanded. It cannot tell autonomous from test."""
    if record.ds_disabled:
        return "Disabled"
    return "Teleop" if record.ds_teleop else "Autonomous or test"


def reporting(record: ds.Telemetry) -> bool:
    """Whether the robot said which mode it is in during this 20 ms cycle."""
    return record.robot_auto or record.robot_teleop or record.robot_disabled


@dataclass
class ParsedDriverStation(ParsedLog):
    started_at: str
    summary: dict


@dataclass
class Facts:
    """What the saved-log list and page heading say about a session, gathered while reading."""

    records: int = 0
    enabled: int = 0
    battery_minimum: float | None = None
    brownouts: int = 0
    comms_drops: int = 0
    comms_drops_enabled: int = 0
    errors: int = 0
    warnings: int = 0
    title: str | None = None
    version: str | None = None
    boards: dict[str, int] = field(default_factory=dict)
    last_link: bool | None = None
    last_enabled: bool = False
    last_brownout: bool = False
    quiet: int = 0
    down: int = 0
    down_while_enabled: bool = False


def parse_driver_station(
    files: dict[str, Path], output: Path, *, cancelled: Callable[[], bool]
) -> ParsedDriverStation:
    """`files` maps a role ("dslog" or "dsevents") to its saved original."""
    started = time.monotonic()

    def checkpoint() -> bool:
        if cancelled():
            raise ImportCancelled()
        return time.monotonic() - started <= MAX_PARSE_SECONDS

    checkpoint()
    telemetry_bytes = files["dslog"].read_bytes() if "dslog" in files else None
    events_bytes = files["dsevents"].read_bytes() if "dsevents" in files else None
    warnings: set[str] = set()
    records: Iterator[ds.Telemetry] = iter(())
    first_record: ds.Telemetry | None = None
    telemetry_notes: list[str] = []
    events: list[ds.Event] = []
    starts: list[datetime] = []
    if telemetry_bytes is not None:
        starts.append(ds.read_header(telemetry_bytes))
        records = ds.iter_telemetry(telemetry_bytes, telemetry_notes)
        first_record = next(records, None)
    if events_bytes is not None:
        starts.append(ds.read_header(events_bytes))
        events, notes = ds.read_events(events_bytes, checkpoint=checkpoint)
        warnings.update(notes)
    if len(starts) == 2 and abs((starts[0] - starts[1]).total_seconds()) > MAX_PAIR_SKEW_SECONDS:
        raise ValueError(
            "These two files are from different Driver Station sessions. "
            "Choose the .dslog and .dsevents with the same name."
        )
    if first_record is None and not any(event.messages for event in events):
        raise ValueError("This log contains no recorded readings.")
    origin = min([*starts, *(event.time for event in events)])
    events.sort(key=lambda event: (event.time, event.offset))

    signals: dict[str, LogSignal] = {}
    state: dict[str, object] = {}
    facts = Facts()
    batch: list[dict] = []
    ordinal = 0
    first_us: int | None = None
    last_us: int | None = None

    def define(name: str, kind: str, unit: str | None, source: str) -> LogSignal:
        signal = LogSignal(
            id=len(signals) + 1,
            name=name,
            data_type=kind,
            unit=unit,
            sample_count=0,
            first_time_us=None,
            last_time_us=None,
            source=source,
        )
        signals[name] = signal
        return signal

    if first_record is not None:
        for name, kind, unit in TELEMETRY_SIGNALS:
            define(name, kind, unit, "dslog")
    if events:
        for name in EVENT_SIGNALS.values():
            define(name, "string", None, "dsevents")

    def add(
        name: str, value: str, time_us: int, offset: int, length: int, number=None, metadata=""
    ) -> None:
        nonlocal ordinal, first_us, last_us
        signal = signals[name]
        ordinal += 1
        signal.sample_count += 1
        signal.first_time_us = (
            time_us if signal.first_time_us is None else min(signal.first_time_us, time_us)
        )
        signal.last_time_us = (
            time_us if signal.last_time_us is None else max(signal.last_time_us, time_us)
        )
        first_us = time_us if first_us is None else min(first_us, time_us)
        last_us = time_us if last_us is None else max(last_us, time_us)
        batch.append(
            {
                "ordinal": ordinal,
                "signal_id": signal.id,
                "timestamp_us": time_us,
                "value": value,
                "quality": "decoded",
                "byte_offset": offset,
                "byte_length": length,
                "metadata": metadata,
                "number_value": number,
                "integer_value": None,
            }
        )
        if len(batch) >= BATCH:
            writer.write_table(pa.Table.from_pylist(batch, schema=SCHEMA))
            batch.clear()

    def change(name: str, value, record: ds.Telemetry, time_us: int) -> None:
        """Store a telemetry value the first time it is seen and whenever it differs."""
        if state.get(name, object()) == value:
            return
        state[name] = value
        if isinstance(value, bool):
            text, number = str(value).lower(), None
        elif isinstance(value, float):
            text, number = str(value), value
        else:
            text, number = str(value), None
        add(name, text, time_us, record.offset, record.length, number)

    def telemetry_rows(record: ds.Telemetry) -> None:
        time_us = origin_us + record.time_us
        # The robot reports a battery reading only while the Driver Station can hear from it.
        link = record.battery_volts is not None
        enabled = not record.ds_disabled
        change(LINK, link, record, time_us)
        change(ENABLED, enabled, record, time_us)
        change(DS_MODE, mode_of(record), record, time_us)
        # A lost status packet silences the robot for one cycle. Silence that lasts is a finding.
        facts.quiet = facts.quiet + 1 if link and not reporting(record) else 0
        change(SILENT, facts.quiet >= SILENT_CYCLES, record, time_us)
        usable = record.battery_volts is not None and record.battery_volts <= BATTERY_CEILING
        if usable:
            change(BATTERY, record.battery_volts, record, time_us)
        change(BROWNOUT, record.brownout, record, time_us)
        change(WATCHDOG, record.watchdog, record, time_us)
        change(CPU, record.cpu_percent, record, time_us)
        change(CAN, record.can_percent, record, time_us)
        change(LOSS, record.packet_loss_percent, record, time_us)
        change(TRIP, record.trip_ms, record, time_us)
        change(RADIO, record.radio_db, record, time_us)
        change(BANDWIDTH, record.bandwidth_mbps, record, time_us)
        for index, amps in enumerate(record.currents):
            name = channel(index)
            if name not in signals:
                define(name, "double", "A", "dslog")
            change(name, amps, record, time_us)
        # Facts for the saved-log list.
        facts.records += 1
        if record.board in BOARD_NAMES:
            facts.boards[record.board] = facts.boards.get(record.board, 0) + 1
        if link and enabled:
            facts.enabled += 1
        if usable and record.battery_volts is not None:
            facts.battery_minimum = (
                record.battery_volts
                if facts.battery_minimum is None
                else min(facts.battery_minimum, record.battery_volts)
            )
        if record.brownout and not facts.last_brownout:
            facts.brownouts += 1
        facts.last_brownout = record.brownout
        if facts.last_link and not link:
            facts.down, facts.down_while_enabled = 0, facts.last_enabled
        if not link and facts.last_link is not None:
            facts.down += 1
        if link and facts.down:
            close_drop()
        facts.last_link, facts.last_enabled = link, enabled

    def close_drop() -> None:
        if facts.down >= COMMS_LOSS_CYCLES:
            facts.comms_drops += 1
            if facts.down_while_enabled:
                facts.comms_drops_enabled += 1
        facts.down = 0

    def event_rows(event: ds.Event) -> None:
        """One row per message in the record, oldest first, at the time the record was logged."""
        time_us = round((event.time - origin).total_seconds() * 1_000_000)
        for message in event.messages:
            if ordinal % 512 == 0 and not checkpoint():
                warnings.add("Reading reached the time limit. Earlier records are available.")
                return
            text = message.text
            if len(text) > MAX_TEXT:
                text = text[:MAX_TEXT] + "..."
                warnings.add(
                    "Very long event messages were shortened in the saved readings. "
                    "The original file has the full text."
                )
            details = {
                key: value
                for key, value in (
                    ("code", message.code),
                    ("flags", message.flags),
                    ("location", message.location[:MAX_FRAME] or None),
                    ("robot_seconds", message.robot_seconds),
                )
                if value is not None
            }
            if message.stack:
                details["stack_frames"] = len(message.stack)
                details["stack"] = [frame[:MAX_FRAME] for frame in message.stack[:STACK_FRAMES]]
            if len(message.location) > MAX_FRAME:
                details["location_truncated"] = True
            add(
                EVENT_SIGNALS[message.kind],
                text,
                time_us,
                message.offset,
                message.length,
                metadata=json.dumps(details, separators=(",", ":")) if details else "",
            )
            if message.kind == "error":
                facts.errors += 1
            elif message.kind == "warning":
                facts.warnings += 1
            if message.kind == "status":
                facts.title = facts.title or match_title(text)
                if facts.version is None and (match := VERSION.search(text)):
                    facts.version = match.group(1)

    origin_us = round((starts[0] - origin).total_seconds() * 1_000_000) if starts else 0

    with pq.ParquetWriter(output, SCHEMA, compression="zstd") as writer:
        next_event = 0
        steps = 0
        for record in chain([first_record] if first_record else [], records):
            steps += 1
            if steps % 512 == 0:
                if cancelled():
                    raise ImportCancelled()
                if time.monotonic() - started > MAX_PARSE_SECONDS:
                    warnings.add("Reading reached the time limit. Earlier records are available.")
                    break
            moment = origin_us + record.time_us
            # Events that happened before this reading keep their place in time.
            while next_event < len(events):
                when = round((events[next_event].time - origin).total_seconds() * 1_000_000)
                if when >= moment:
                    break
                event_rows(events[next_event])
                next_event += 1
            telemetry_rows(record)
            if len(batch) >= BATCH:
                writer.write_table(pa.Table.from_pylist(batch, schema=SCHEMA))
                batch.clear()
        for event in events[next_event:]:
            event_rows(event)
            if len(batch) >= BATCH:
                writer.write_table(pa.Table.from_pylist(batch, schema=SCHEMA))
                batch.clear()
        if batch:
            writer.write_table(pa.Table.from_pylist(batch, schema=SCHEMA))

    close_drop()
    warnings.update(telemetry_notes)
    kept = [signal for signal in signals.values() if signal.sample_count]
    board = max(facts.boards, key=facts.boards.__getitem__) if facts.boards else None
    summary = {
        "title": facts.title,
        "duration_seconds": round(facts.records * ds.PERIOD_US / 1_000_000, 2)
        if facts.records
        else None,
        "enabled_seconds": round(facts.enabled * ds.PERIOD_US / 1_000_000, 2)
        if facts.records
        else None,
        "minimum_battery_volts": facts.battery_minimum,
        "brownouts": facts.brownouts,
        "comms_drops_enabled": facts.comms_drops_enabled,
        "comms_drops": facts.comms_drops,
        "errors": facts.errors,
        "warnings": facts.warnings,
        "driver_station_version": facts.version,
        "board": BOARD_NAMES.get(board) if board else None,
    }
    return ParsedDriverStation(
        signals=kept,
        warnings=sorted(warnings),
        sample_count=ordinal,
        first_time_us=first_us,
        last_time_us=last_us,
        started_at=origin.isoformat().replace("+00:00", "Z"),
        summary=summary,
    )
