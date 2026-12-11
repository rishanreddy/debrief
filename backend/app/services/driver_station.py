"""Decode FRC Driver Station logs: `.dslog` telemetry and `.dsevents` event text, format version 4.

This follows the community documentation (frcture.readthedocs.io, "Driver Station Logging")
and the WPILib Driver Station log viewer guide. The importer has been exercised
against thousands of real team pairs. Header and fixed telemetry numbers are big-endian;
packed channel currents use board-specific byte and bit order.

A telemetry file is a 20-byte header (version, then a LabVIEW timestamp) followed by one record
every 20 ms. A record is 10 fixed bytes, a 4-byte power-distribution header whose last byte names
the board, and board data. The board can change inside one file (a robot that connects late starts
with no board data), so each record's own size is read from that record.

An events file has the same header, then records of a timestamp, a length, and text. The
Driver Station batches what it hears into one record: text it wrote itself, then each robot message
as a `<TagVersion>` run, newest first. One record therefore holds many messages.
"""

import re
import struct
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path

VERSION = 4
HEADER_BYTES = 20
PERIOD_US = 20_000
LABVIEW_EPOCH = datetime(1904, 1, 1, tzinfo=UTC)

FIXED = struct.Struct(">BbHBBBBH")  # trip, loss, battery, cpu, status, can, wifi, bandwidth
PD_HEADER_BYTES = 4  # three bytes this decoder does not use, then the board type
BOARD_REV, BOARD_CTRE = 33, 25
REV_BYTES = 1 + 27 + 4 + 1  # CAN id, 20 packed channels, 4 low-current channels, one spare
CTRE_BYTES = 1 + 21 + 3  # CAN id, 16 packed channels, three spare
NO_BATTERY = 0xFFFF  # the Driver Station writes this before the robot has reported anything


class NotADriverStationLog(ValueError):
    pass


def labview_time(seconds: int, fraction: int) -> datetime:
    """A LabVIEW timestamp is whole seconds since 1904-01-01 UTC plus a 64-bit binary fraction."""
    return LABVIEW_EPOCH + timedelta(seconds=seconds, microseconds=fraction * 1_000_000 // 2**64)


def read_header(data: bytes | memoryview) -> datetime:
    if len(data) < HEADER_BYTES:
        raise NotADriverStationLog("This file is too short to be a Driver Station log.")
    version, seconds, fraction = struct.unpack_from(">iqQ", data, 0)
    if version != VERSION:
        raise NotADriverStationLog(
            f"This Driver Station log is format version {version}. Version {VERSION} is supported."
        )
    try:
        started = labview_time(seconds, fraction)
    except OverflowError:
        raise NotADriverStationLog("This file's start time is not a valid date.") from None
    if not 2000 <= started.year <= 2100:
        raise NotADriverStationLog("This file's start time is not plausible for a robot log.")
    return started


@dataclass(frozen=True)
class Telemetry:
    index: int
    offset: int
    length: int
    trip_ms: float
    packet_loss_percent: float
    battery_volts: float | None
    cpu_percent: float
    can_percent: float
    radio_db: float
    bandwidth_mbps: float
    brownout: bool
    watchdog: bool
    ds_teleop: bool
    ds_disabled: bool
    robot_teleop: bool
    robot_auto: bool
    robot_disabled: bool
    board: str  # "rev", "ctre", or "none"
    board_can_id: int | None
    currents: tuple[float, ...]

    @property
    def time_us(self) -> int:
        return self.index * PERIOD_US


def packed_currents(
    data: memoryview, group_bytes: int, per_group: int, count: int, *, big_endian=False
) -> list[float]:
    """Ten-bit eighth-amp readings: REV packs low bits first; CTRE packs high bits first."""
    currents: list[float] = []
    for channel in range(count):
        group, slot = divmod(channel, per_group)
        start = group * group_bytes
        block = data[start : start + group_bytes]
        word = int.from_bytes(block, "big" if big_endian else "little")
        shift = len(block) * 8 - 10 * (slot + 1) if big_endian else 10 * slot
        currents.append(((word >> shift) & 0x3FF) / 8)
    return currents


def read_telemetry(data: bytes) -> tuple[list[Telemetry], list[str]]:
    """Every complete record, and what went wrong if the end of the file did not parse."""
    warnings: list[str] = []
    return list(iter_telemetry(data, warnings)), warnings


def iter_telemetry(data: bytes, warnings: list[str]) -> Iterator[Telemetry]:
    """Decode one record at a time. A problem with the end of the file is added to `warnings`."""
    view = memoryview(data)
    position = HEADER_BYTES
    index = 0
    while position < len(data):
        start = position
        if position + FIXED.size + PD_HEADER_BYTES > len(data):
            warnings.append("The end of the log is incomplete. Earlier records are available.")
            break
        trip, loss, battery, cpu, status, can, wifi, bandwidth = FIXED.unpack_from(data, position)
        board_type = data[position + FIXED.size + PD_HEADER_BYTES - 1]
        position += FIXED.size + PD_HEADER_BYTES
        currents: list[float] = []
        board, can_id = "none", None
        if board_type == BOARD_REV:
            if position + REV_BYTES > len(data):
                warnings.append("The end of the log is incomplete. Earlier records are available.")
                break
            board, can_id = "rev", data[position]
            currents = packed_currents(view[position + 1 : position + 28], 4, 3, 20)
            currents += [data[position + 28 + slot] / 16 for slot in range(4)]
            position += REV_BYTES
        elif board_type == BOARD_CTRE:
            if position + CTRE_BYTES > len(data):
                warnings.append("The end of the log is incomplete. Earlier records are available.")
                break
            board, can_id = "ctre", data[position]
            currents = packed_currents(
                view[position + 1 : position + 22], 8, 6, 16, big_endian=True
            )
            position += CTRE_BYTES
        elif board_type:
            # A board this decoder does not know has a layout it cannot skip safely.
            warnings.append(
                "An unfamiliar power distribution board interrupted the log. "
                "Earlier records are available."
            )
            break
        yield Telemetry(
            index=index,
            offset=start,
            length=position - start,
            trip_ms=trip * 0.5,
            packet_loss_percent=min(max(loss * 4, 0), 100),
            battery_volts=None if battery == NO_BATTERY else battery / 256,
            cpu_percent=cpu * 0.5,
            can_percent=can * 0.5,
            radio_db=wifi * 0.5,
            bandwidth_mbps=bandwidth / 256,
            # Each status bit is stored inverted: a clear bit means the condition holds.
            brownout=not status & 0x80,
            watchdog=not status & 0x40,
            ds_teleop=not status & 0x20,
            ds_disabled=not status & 0x08,
            robot_teleop=not status & 0x04,
            robot_auto=not status & 0x02,
            robot_disabled=not status & 0x01,
            board=board,
            board_can_id=can_id,
            currents=tuple(currents),
        )
        index += 1


@dataclass(frozen=True)
class Message:
    """One report, console line, or line of Driver Station text, with the bytes it came from.

    `kind` is how it was reported: "error" or "warning" for a structured report, "console" for a
    line the robot printed, and "status" for text the Driver Station wrote itself.
    """

    kind: str
    text: str
    offset: int
    length: int
    code: int | None = None
    flags: int | None = None
    location: str = ""
    robot_seconds: float | None = None
    stack: tuple[str, ...] = ()


@dataclass(frozen=True)
class Event:
    offset: int
    length: int
    time: datetime
    text: str
    messages: tuple[Message, ...]


EVENT_HEADER_BYTES = 20  # a 16-byte LabVIEW time and a 4-byte text length


def read_events(
    data: bytes, *, checkpoint: Callable[[], bool] | None = None
) -> tuple[list[Event], list[str]]:
    events: list[Event] = []
    warnings: list[str] = []
    position = HEADER_BYTES
    while position < len(data):
        if len(events) % 128 == 0 and checkpoint and not checkpoint():
            warnings.append("Reading reached the time limit. Earlier events are available.")
            break
        if position + EVENT_HEADER_BYTES > len(data):
            warnings.append("The end of the event log is incomplete. Earlier events are available.")
            break
        seconds, fraction, length = struct.unpack_from(">qQi", data, position)
        end = position + EVENT_HEADER_BYTES + length
        if length < 0 or end > len(data):
            warnings.append("The end of the event log is incomplete. Earlier events are available.")
            break
        try:
            when = labview_time(seconds, fraction)
        except OverflowError:
            warnings.append("An event with an invalid time interrupted the event log.")
            break
        if not 2000 <= when.year <= 2100:
            warnings.append("An event with an invalid time interrupted the event log.")
            break
        raw = data[position + EVENT_HEADER_BYTES : end]
        messages = split_event(raw, position + EVENT_HEADER_BYTES)
        events.append(
            Event(position, end - position, when, raw.decode("utf-8", "replace"), messages)
        )
        position = end
    return events, warnings


MARK = re.compile(rb"<TagVersion>")
TAG = re.compile(r"<(TagVersion|time|count|flags|Code|details|location|stack|message)>")
ROBOT_CLOCK = re.compile(r"(-?)((?:\d+:)*\d+)(?:\.(\d+))?")


def robot_clock(text: str) -> float | None:
    """Seconds on the robot's own clock, written `ss.fff`, `mm:ss.fff`, or `h:mm:ss.fff`."""
    if len(text) > 80:
        return None
    match = ROBOT_CLOCK.fullmatch(text.strip())
    if not match:
        return None
    seconds = 0
    for part in match.group(2).split(":"):
        seconds = seconds * 60 + int(part)
    value = seconds + (float(f"0.{match.group(3)}") if match.group(3) else 0.0)
    return -value if match.group(1) else value


def split_event(raw: bytes, base: int = 0) -> tuple[Message, ...]:
    """The messages in one event record's text, oldest first. `base` is where `raw` starts."""
    starts = [match.start() for match in MARK.finditer(raw)]
    head = raw[: starts[0]] if starts else raw
    messages: list[Message] = []
    if text := head.decode("utf-8", "replace").strip():
        messages.append(Message("status", text, base, len(head)))
    tagged = [
        read_tagged(raw[start:stop].decode("utf-8", "replace"), base + start, stop - start)
        for start, stop in pairwise([*starts, len(raw)])
    ]
    # The Driver Station writes the newest message first.
    messages.extend(reversed(tagged))
    return tuple(messages)


def read_tagged(chunk: str, offset: int, length: int) -> Message:
    """A robot message is `<tag> value` runs: a console line, or a report with a code and flags."""
    at_message, at_code = chunk.find("<message>"), chunk.find("<Code>")
    parts = TAG.split(chunk)
    fields: dict[str, str] = {}
    for index in range(1, len(parts) - 1, 2):
        fields.setdefault(parts[index], parts[index + 1].strip())
    seconds = robot_clock(fields["time"]) if "time" in fields else None
    if at_message != -1 and (at_code == -1 or at_message < at_code):
        line = chunk[at_message + len("<message>") :].strip()
        return Message("console", line, offset, length, robot_seconds=seconds)
    if "Code" in fields:
        try:
            code, flags = int(fields["Code"]), int(fields.get("flags", "0"))
        except ValueError:
            return Message(
                "console", " ".join(chunk.split()), offset, length, robot_seconds=seconds
            )
        details = fields.get("details", "").strip()
        where = fields.get("location", "").strip()
        label = "Error" if flags & 1 else "Warning"
        head = f"{label} {code}" + (f" at {where}" if where else "")
        frames = tuple(
            line.strip() for line in fields.get("stack", "").splitlines() if line.strip()
        )
        return Message(
            "error" if flags & 1 else "warning",
            f"{head}: {details}" if details else head,
            offset,
            length,
            code,
            flags,
            where,
            seconds,
            frames,
        )
    return Message("console", " ".join(chunk.split()), offset, length, robot_seconds=seconds)


def iter_pairs(directory: Path) -> Iterator[tuple[Path, Path | None]]:
    """Telemetry files with their matching event files, in time order."""
    for telemetry in sorted(directory.glob("*.dslog")):
        events = telemetry.with_suffix(".dsevents")
        yield telemetry, events if events.exists() else None
