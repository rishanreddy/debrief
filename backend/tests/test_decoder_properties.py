"""Property tests for the binary readers.

Uploaded logs are untrusted bytes. Whatever a file contains, a reader must either decode records
that account for real bytes of the file or say why it stopped. These tests generate damaged and
well-formed files in bulk. The named examples in test_driver_station.py check the arithmetic.
"""

import struct
import tempfile
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path

from hypothesis import given
from hypothesis import strategies as st

from backend.app.services import driver_station as ds
from backend.app.services.wpilog_import import TruncatedLog, frames

START_SECONDS = int((datetime(2026, 3, 1, 12, tzinfo=UTC) - ds.LABVIEW_EPOCH).total_seconds())
HEADER = struct.pack(">iqQ", ds.VERSION, START_SECONDS, 0)
BOARD_NAMES = {0: "none", ds.BOARD_REV: "rev", ds.BOARD_CTRE: "ctre"}
BOARD_BYTES = {0: 0, ds.BOARD_REV: ds.REV_BYTES, ds.BOARD_CTRE: ds.CTRE_BYTES}
CURRENT_COUNT = {0: 0, ds.BOARD_REV: 24, ds.BOARD_CTRE: 16}
MAX_PACKED_AMPS = 0x3FF / 8
TAGS = ["<TagVersion>", "<time>", "<count>", "<flags>", "<Code>", "<details>", "<location>"]
TAGS += ["<stack>", "<message>", "0", "1", "-", ":", ".", " ", "\n"]


# ---- Header ------------------------------------------------------------------------------------


@given(st.binary(max_size=64))
def test_any_bytes_are_a_header_or_the_documented_error(data):
    try:
        started = ds.read_header(data)
    except ds.NotADriverStationLog:
        return
    assert 2000 <= started.year <= 2100


@given(st.binary(min_size=16, max_size=16))
def test_any_start_time_is_accepted_or_the_documented_error(timestamp):
    try:
        started = ds.read_header(struct.pack(">i", ds.VERSION) + timestamp)
    except ds.NotADriverStationLog:
        return
    assert 2000 <= started.year <= 2100


# ---- Telemetry ---------------------------------------------------------------------------------


@st.composite
def telemetry_records(draw):
    """A well-formed record, and the fields it was built from."""
    fixed = draw(st.binary(min_size=10, max_size=10))
    unused = draw(st.binary(min_size=3, max_size=3))
    board_type = draw(st.sampled_from(sorted(BOARD_BYTES)))
    board = draw(st.binary(min_size=BOARD_BYTES[board_type], max_size=BOARD_BYTES[board_type]))
    return fixed, board_type, board, fixed + unused + bytes([board_type]) + board


def check_accounting(data: bytes, records, warnings):
    """Records follow each other from the header and never claim bytes the file does not have."""
    position = ds.HEADER_BYTES
    for index, item in enumerate(records):
        assert item.index == index and item.offset == position and item.length > 0
        assert item.time_us == index * ds.PERIOD_US
        position += item.length
    assert position <= len(data)
    assert all(isinstance(message, str) and message for message in warnings)
    if position < len(data):
        assert warnings, "Bytes were left over without saying why reading stopped."


@given(st.binary(max_size=1500))
def test_telemetry_from_any_bytes_never_crashes_and_accounts_for_its_bytes(tail):
    data = HEADER + tail
    records, warnings = ds.read_telemetry(data)
    check_accounting(data, records, warnings)


@given(st.lists(telemetry_records(), max_size=25))
def test_well_formed_telemetry_decodes_every_record_with_its_own_size(records):
    data = HEADER + b"".join(raw for *_, raw in records)
    decoded, warnings = ds.read_telemetry(data)
    assert warnings == [] and len(decoded) == len(records)
    check_accounting(data, decoded, warnings)
    for item, (fixed, board_type, board, raw) in zip(decoded, records, strict=True):
        loss = fixed[1] - 256 if fixed[1] > 127 else fixed[1]
        battery = int.from_bytes(fixed[2:4], "big")
        assert item.length == len(raw)
        assert item.trip_ms == fixed[0] / 2 and item.cpu_percent == fixed[4] / 2
        assert item.can_percent == fixed[6] / 2 and item.radio_db == fixed[7] / 2
        assert item.bandwidth_mbps == int.from_bytes(fixed[8:10], "big") / 256
        assert item.packet_loss_percent == min(max(loss * 4, 0), 100)
        assert item.battery_volts == (None if battery == ds.NO_BATTERY else battery / 256)
        # Each status bit is stored inverted: a clear bit means the condition holds.
        status = fixed[5]
        assert item.brownout == (status & 0x80 == 0) and item.watchdog == (status & 0x40 == 0)
        assert item.ds_teleop == (status & 0x20 == 0) and item.ds_disabled == (status & 0x08 == 0)
        assert item.robot_teleop == (status & 0x04 == 0) and item.robot_auto == (status & 2 == 0)
        assert item.robot_disabled == (status & 0x01 == 0)
        assert item.board == BOARD_NAMES[board_type]
        assert item.board_can_id == (board[0] if board_type else None)
        assert len(item.currents) == CURRENT_COUNT[board_type]
        assert all(0 <= amps <= MAX_PACKED_AMPS for amps in item.currents[:20])
        if board_type == ds.BOARD_REV:
            assert item.currents[20:] == tuple(value / 16 for value in board[28:32])


@given(st.lists(telemetry_records(), min_size=1, max_size=10), st.data())
def test_a_cut_off_last_record_is_dropped_with_a_warning(records, data):
    last = records[-1][3]
    kept = data.draw(st.integers(min_value=1, max_value=len(last) - 1))
    content = HEADER + b"".join(raw for *_, raw in records[:-1]) + last[:kept]
    decoded, warnings = ds.read_telemetry(content)
    assert len(decoded) == len(records) - 1 and warnings


# ---- Events ------------------------------------------------------------------------------------

event_text = st.lists(st.one_of(st.text(max_size=30), st.sampled_from(TAGS)), max_size=14).map(
    lambda pieces: "".join(pieces).encode()
)


@st.composite
def event_records(draw):
    text = draw(event_text)
    seconds = START_SECONDS + draw(st.integers(min_value=0, max_value=10**6))
    fraction = draw(st.integers(min_value=0, max_value=2**64 - 1))
    return text, struct.pack(">qQi", seconds, fraction, len(text)) + text


def check_event_framing(data: bytes, events):
    position = ds.HEADER_BYTES
    for event in events:
        assert event.offset == position and event.length >= ds.EVENT_HEADER_BYTES
        position += event.length
        first, last = event.offset + ds.EVENT_HEADER_BYTES, event.offset + event.length
        spans = sorted((item.offset, item.offset + item.length) for item in event.messages)
        for start, stop in spans:
            assert first <= start <= stop <= last
        # Two messages never claim the same bytes, so evidence points at one place.
        assert all(before[1] <= after[0] for before, after in pairwise(spans))
    assert position <= len(data)


@given(st.binary(max_size=1500))
def test_events_from_any_bytes_never_crash_and_account_for_their_bytes(tail):
    data = HEADER + tail
    events, warnings = ds.read_events(data)
    check_event_framing(data, events)
    if events and events[-1].offset + events[-1].length < len(data) or not events and tail:
        assert warnings


@given(st.lists(event_records(), max_size=12))
def test_well_formed_events_keep_every_message_inside_its_record(records):
    data = HEADER + b"".join(raw for _, raw in records)
    events, warnings = ds.read_events(data)
    assert warnings == [] and len(events) == len(records)
    check_event_framing(data, events)
    for event, (text, _) in zip(events, records, strict=True):
        assert event.text == text.decode("utf-8", "replace")
        tagged = [message for message in event.messages if message.kind != "status"]
        assert len(tagged) == text.count(b"<TagVersion>")


@given(st.text(max_size=120))
def test_robot_clock_is_a_finite_number_or_nothing(text):
    seconds = ds.robot_clock(text)
    assert seconds is None or seconds - seconds == 0  # not infinite and not NaN


@given(
    st.integers(min_value=0, max_value=99),
    st.integers(min_value=0, max_value=59),
    st.integers(min_value=0, max_value=59),
    st.integers(min_value=0, max_value=999),
)
def test_robot_clock_reads_each_documented_layout(hours, minutes, seconds, millis):
    expected = hours * 3600 + minutes * 60 + seconds + millis / 1000
    assert ds.robot_clock(f"{hours}:{minutes:02d}:{seconds:02d}.{millis:03d}") == expected
    assert ds.robot_clock(f"{minutes}:{seconds:02d}.{millis:03d}") == minutes * 60 + seconds + (
        millis / 1000
    )
    assert ds.robot_clock(f"-{seconds}.{millis:03d}") == -(seconds + millis / 1000)


# ---- WPILOG framing ----------------------------------------------------------------------------


@st.composite
def wpilog_records(draw):
    entry_size, length_size = draw(st.integers(1, 4)), draw(st.integers(1, 4))
    timestamp_size = draw(st.integers(1, 8))
    payload = draw(st.binary(max_size=min(300, 256**length_size - 1)))
    bits = (entry_size - 1) | ((length_size - 1) << 2) | ((timestamp_size - 1) << 4)
    return (
        bytes([bits])
        + draw(st.binary(min_size=entry_size, max_size=entry_size))
        + len(payload).to_bytes(length_size, "little")
        + draw(st.binary(min_size=timestamp_size, max_size=timestamp_size))
        + payload
    )


def wpilog_prefix(extra: bytes) -> bytes:
    return b"WPILOG" + struct.pack("<HI", 0x0100, len(extra)) + extra


def read_frames(content: bytes):
    """The frames read, and whether the reader stopped on damage rather than on the end."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "robot.wpilog"
        path.write_bytes(content)
        found, damaged = [], False
        try:
            for frame in frames(path):
                found.append(frame)
        except TruncatedLog:
            damaged = True
        return found, damaged


@given(st.binary(max_size=32), st.binary(max_size=600))
def test_wpilog_framing_from_any_bytes_raises_only_its_own_errors(extra, body):
    content = wpilog_prefix(extra) + body
    try:
        found, _ = read_frames(content)
    except ValueError:
        return  # TruncatedLog is a ValueError; so is "this is not a WPILOG file"
    position = 12 + len(extra)
    for frame in found:
        assert frame.offset == position and frame.length > 0
        position += frame.length
    assert position <= len(content)


@given(st.lists(wpilog_records(), max_size=30), st.binary(max_size=16))
def test_wpilog_reads_every_well_formed_record(records, extra):
    content = wpilog_prefix(extra) + b"".join(records)
    found, damaged = read_frames(content)
    assert not damaged and [frame.length for frame in found] == [len(raw) for raw in records]
    assert [frame.ordinal for frame in found] == list(range(1, len(records) + 1))
