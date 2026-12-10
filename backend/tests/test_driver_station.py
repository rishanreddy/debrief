"""Driver Station telemetry and event decoding, and the import of a pair into one record stream."""

import json
import struct
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import pyarrow.parquet as pq
import pytest

from backend.app.services import driver_station as ds
from backend.app.services.dslog_import import SILENT, parse_driver_station
from backend.app.services.wpilog_import import ImportCancelled

FIXTURES = Path(__file__).parent / "fixtures/ds"
BROWNOUT = "2026_02_28 16_31_26 Sat"
COMMS_LOST = "2026_07_06 19_13_18 Mon"
MATCH = "2026_03_21 11_16_10 Sat"
CTRE = "2026_02_07 11_33_16 Sat"
CAN_ERRORS = "2025_08_07 18_25_32 Thu"
BOARD_CHANGE = "2026_07_14 14_45_46 Tue"
HEALTHY = "2026_01_28 12_42_22 Wed"


def pair(stem: str) -> dict[str, Path]:
    return {"dslog": FIXTURES / f"{stem}.dslog", "dsevents": FIXTURES / f"{stem}.dsevents"}


def importing(files: dict[str, Path], tmp_path: Path, **options):
    output = tmp_path / "records.parquet"
    result = parse_driver_station(files, output, cancelled=options.pop("cancelled", lambda: False))
    return result, pq.read_table(output).to_pylist()


# ---- Hand-built files, so the decoder's arithmetic is checked without real data ---------------

START = datetime(2026, 3, 1, 12, 0, 0, tzinfo=UTC)


def header(start: datetime = START, version: int = 4) -> bytes:
    seconds = int((start - ds.LABVIEW_EPOCH).total_seconds())
    return struct.pack(">iqQ", version, seconds, 0)


def pack_currents(
    values: list[float], group_bytes: int, per_group: int, *, big_endian=False
) -> bytes:
    """The inverse of the decoder's unpacking: ten-bit eighths of an amp, little-endian words."""
    packed = bytearray()
    for first in range(0, len(values), per_group):
        word = 0
        for slot, amps in enumerate(values[first : first + per_group]):
            shift = group_bytes * 8 - 10 * (slot + 1) if big_endian else 10 * slot
            word |= round(amps * 8) << shift
        packed += word.to_bytes(group_bytes, "big" if big_endian else "little")
    return bytes(packed)


def record(
    *,
    trip=20,
    loss=0,
    battery=3100,
    cpu=60,
    status=0xFF,
    can=40,
    wifi=100,
    bandwidth=512,
    board=None,
    currents=(),
) -> bytes:
    fixed = struct.pack(">BbHBBBBH", trip, loss, battery, cpu, status, can, wifi, bandwidth)
    if board == "rev":
        main = pack_currents(list(currents[:20]), 4, 3)[:27].ljust(27, b"\0")
        low = bytes(round(amps * 16) for amps in currents[20:24]).ljust(4, b"\0")
        return fixed + b"\0\0\0" + bytes([33]) + bytes([7]) + main + low + b"\0"
    if board == "ctre":
        return (
            fixed
            + b"\0\0\0"
            + bytes([25])
            + bytes([9])
            + pack_currents(list(currents), 8, 6, big_endian=True)[:21].ljust(21, b"\0")
            + b"\0\0\0"
        )
    return fixed + b"\0\0\0\0"


def event(text: str, seconds: int = 0) -> bytes:
    when = int((START - ds.LABVIEW_EPOCH).total_seconds()) + seconds
    encoded = text.encode()
    return struct.pack(">qQi", when, 0, len(encoded)) + encoded


def test_ctre_current_bytes_use_big_endian_ten_bit_fields_including_the_last_five_bytes():
    # Fixed bytes, independent of the test packer: full-scale channel 0, 40 A on 6,
    # 80 A on 12, and the low bit of channel 15. CTRE and REV have different packing.
    payload = bytes.fromhex("ffc0000000000000 5000000000000000 a000000001")
    telemetry = record()[:13] + bytes([25, 9]) + payload + bytes(3)
    [row], warnings = ds.read_telemetry(header() + telemetry)
    assert warnings == []
    expected = [0.0] * 16
    expected[0], expected[6], expected[12], expected[15] = 127.875, 40.0, 80.0, 0.125
    assert list(row.currents) == expected


def test_event_decoding_checks_limits_between_batches_and_preserves_earlier_events():
    calls = 0

    def checkpoint():
        nonlocal calls
        calls += 1
        return calls < 2

    events, warnings = ds.read_events(header() + event("message") * 300, checkpoint=checkpoint)
    assert len(events) == 128 and any("time limit" in note for note in warnings)


def test_events_only_import_can_be_cancelled_during_decoding(tmp_path):
    path = tmp_path / "many.dsevents"
    path.write_bytes(header() + event("message") * 300)
    calls = 0

    def cancelled():
        nonlocal calls
        calls += 1
        return calls >= 3

    with pytest.raises(ImportCancelled):
        importing({"dsevents": path}, tmp_path, cancelled=cancelled)


def test_every_field_is_scaled_and_every_inverted_status_bit_is_read_as_a_set_condition():
    data = header() + record(
        trip=20, loss=5, battery=3100, cpu=60, status=0xFF, can=40, wifi=100, bandwidth=512
    )
    [first], notes = ds.read_telemetry(data)
    assert notes == []
    assert (first.trip_ms, first.packet_loss_percent, first.battery_volts) == (10.0, 20, 12.109375)
    assert (first.cpu_percent, first.can_percent, first.radio_db, first.bandwidth_mbps) == (
        30.0,
        20.0,
        50.0,
        2.0,
    )
    assert not any(
        [first.brownout, first.watchdog, first.ds_teleop, first.ds_disabled, first.robot_teleop]
        + [first.robot_auto, first.robot_disabled]
    )
    for bit, name in (
        (0x80, "brownout"),
        (0x40, "watchdog"),
        (0x20, "ds_teleop"),
        (0x08, "ds_disabled"),
        (0x04, "robot_teleop"),
        (0x02, "robot_auto"),
        (0x01, "robot_disabled"),
    ):
        [only], _ = ds.read_telemetry(header() + record(status=0xFF & ~bit))
        assert getattr(only, name) is True
        assert (
            sum(
                getattr(only, other)
                for other in ("brownout", "watchdog", "ds_teleop", "ds_disabled")
                + ("robot_teleop", "robot_auto", "robot_disabled")
            )
            == 1
        )


def test_packet_loss_is_clamped_and_a_missing_battery_is_not_a_voltage():
    [lost, loss_low, loss_high], _ = ds.read_telemetry(
        header() + record(battery=0xFFFF) + record(loss=-2) + record(loss=60)
    )
    assert lost.battery_volts is None
    assert loss_low.packet_loss_percent == 0 and loss_high.packet_loss_percent == 100


def test_power_distribution_currents_decode_for_both_boards_and_a_board_may_change_midway():
    rev = [i + 0.125 * (i % 8) for i in range(20)] + [0.0, 1.5, 7.25, 15.0]
    ctre = [3.125 * (i % 7) for i in range(16)]
    data = (
        header()
        + record()
        + record(board="rev", currents=rev)
        + record(board="ctre", currents=ctre)
    )
    none, board, panel = ds.read_telemetry(data)[0]
    assert none.board == "none" and none.currents == () and none.length == 14
    assert board.board == "rev" and board.board_can_id == 7 and board.length == 47
    assert list(board.currents) == pytest.approx(rev, abs=1 / 16)
    assert panel.board == "ctre" and panel.board_can_id == 9 and panel.length == 39
    assert list(panel.currents) == pytest.approx(ctre)
    # Records are contiguous, so a changing record size cannot misalign the ones after it.
    assert none.offset == 20 and board.offset == 34 and panel.offset == 81


def test_a_damaged_end_keeps_every_complete_record_and_says_so():
    full = header() + record(board="rev") * 3
    records, notes = ds.read_telemetry(full[:-10])
    assert len(records) == 2 and "end of the log is incomplete" in notes[0]
    records, notes = ds.read_telemetry(full[: 20 + 47 * 2 + 5])
    assert len(records) == 2 and notes
    # A board this decoder does not know cannot be skipped safely, so reading stops there.
    odd = header() + record() + record()[:13] + bytes([77]) + record()
    records, notes = ds.read_telemetry(odd)
    assert len(records) == 1 and "unfamiliar power distribution board" in notes[0]


def test_files_that_are_not_driver_station_logs_are_refused_with_a_plain_reason():
    with pytest.raises(ds.NotADriverStationLog, match="too short"):
        ds.read_header(b"short")
    with pytest.raises(ds.NotADriverStationLog, match="version 3"):
        ds.read_header(header(version=3))
    with pytest.raises(ds.NotADriverStationLog, match="not plausible"):
        ds.read_header(struct.pack(">iqQ", 4, 0, 0))
    with pytest.raises(ds.NotADriverStationLog):
        ds.read_header(b"WPILOG\x00\x01" + b"\0" * 20)
    assert ds.read_header(header()) == START


def test_events_are_read_in_order_with_their_positions_and_a_cut_tail_is_reported():
    data = header() + event("first", 1) + event("second ünïcode", 2) + event("third", 3)
    events, notes = ds.read_events(data)
    assert [item.text for item in events] == ["first", "second ünïcode", "third"] and notes == []
    assert events[0].offset == 20 and events[1].offset == 20 + 20 + 5
    assert sum(item.length for item in events) == len(data) - 20
    events, notes = ds.read_events(data[:-2])
    assert len(events) == 2 and "event log is incomplete" in notes[0]
    events, notes = ds.read_events(header() + struct.pack(">qQi", 3_000_000_000, 0, -5))
    assert events == [] and notes
    events, notes = ds.read_events(header() + b"short")
    assert events == [] and notes


def tagged(seconds: str, body: str) -> str:
    return f"<TagVersion>1 <time> {seconds} {body}"


def report(seconds: str, flags: int, code: int, details: str, where: str, stack: str = "") -> str:
    fields = f"<count> 1 <flags> {flags} <Code> {code} <details> {details} <location> {where}"
    return tagged(seconds, f"{fields} <stack> {stack}")


def test_text_is_classified_by_how_it_was_reported():
    [error] = ds.split_event(
        report(
            "12.345", 1, -1003, "CAN frame not received", 'talon fx 31 ("") Status Signal Velocity'
        ).encode()
    )
    assert (error.kind, error.code, error.flags, error.robot_seconds) == ("error", -1003, 1, 12.345)
    assert error.location == 'talon fx 31 ("") Status Signal Velocity'
    assert error.text == (
        'Error -1003 at talon fx 31 ("") Status Signal Velocity: CAN frame not received'
    )
    [warning] = ds.split_event(
        report(
            "3.0", 0, 1, "Loop time of 0.02s overrun", "frc.robot.Robot.periodic(Robot.java:9)"
        ).encode()
    )
    assert (warning.kind, warning.code) == ("warning", 1)
    [driver] = ds.split_event(
        report(
            "1.0",
            2,
            44004,
            "FRC: The Driver Station has lost communication with the robot.",
            "Driver Station",
        ).encode()
    )
    assert driver.kind == "warning" and driver.flags == 2 and driver.location == "Driver Station"
    [console] = ds.split_event(tagged("00.032", "<message> NT: Listening on NT3 port").encode())
    assert (console.kind, console.text, console.robot_seconds) == (
        "console",
        "NT: Listening on NT3 port",
        0.032,
    )
    [status] = ds.split_event(b"Info roboRIO: Disk Free 9 MB, Memory Free 5 MB.\n")
    assert (status.kind, status.text) == (
        "status",
        "Info roboRIO: Disk Free 9 MB, Memory Free 5 MB.",
    )
    # Text that merely looks like a report is never trusted as one.
    [broken] = ds.split_event(b"<TagVersion>1 <time> x <Code> abc <details> odd")
    assert broken.kind == "console" and broken.code is None and broken.robot_seconds is None
    # A printed line is everything after its tag, even text that looks like a tag.
    [printed] = ds.split_event(tagged("5.0", "<message> see <time> 5 and <Code> 7 here").encode())
    assert (printed.kind, printed.text) == ("console", "see <time> 5 and <Code> 7 here")


def test_a_batch_is_split_into_its_messages_oldest_first_each_with_its_own_bytes():
    stack = "a.B.c(B.java:1)\nd.E.f(E.java:2)\n"
    raw = (
        "Info roboRIO: Disk Free 9 MB, Memory Free 5 MB. "
        + report("1:02.500", 1, -1003, "CAN frame not received", "talon fx 31", stack)
        + tagged("1:02.400", "<message> second line  ")
        + tagged("1:02.300", "<message> first line")
    ).encode()
    messages = ds.split_event(raw, 1000)
    # The Driver Station writes the newest robot message first; the status text it wrote leads.
    assert [(m.kind, m.text) for m in messages] == [
        ("status", "Info roboRIO: Disk Free 9 MB, Memory Free 5 MB."),
        ("console", "first line"),
        ("console", "second line"),
        ("error", "Error -1003 at talon fx 31: CAN frame not received"),
    ]
    assert [m.robot_seconds for m in messages[1:]] == [62.3, 62.4, 62.5]
    assert messages[3].stack == ("a.B.c(B.java:1)", "d.E.f(E.java:2)")
    # Taken together, the messages' bytes are exactly the record's text, none shared or missing.
    by_position = sorted(messages, key=lambda m: m.offset)
    assert by_position[0].offset == 1000
    assert all(
        a.offset + a.length == b.offset for a, b in zip(by_position, by_position[1:], strict=False)
    )
    assert by_position[-1].offset + by_position[-1].length == 1000 + len(raw)
    for message in messages[1:]:
        piece = raw[message.offset - 1000 : message.offset - 1000 + message.length]
        assert piece.startswith(b"<TagVersion>")


def test_message_bytes_stay_exact_when_the_text_is_not_valid_utf8_or_is_blank():
    raw = b"\xff\xfe " + tagged("1.0", "<message> caf\u00e9").encode()
    status, console = ds.split_event(raw, 50)
    assert status.kind == "status" and (status.offset, status.length) == (50, 3)
    assert console.text == "caf\u00e9" and console.offset == 53
    assert raw[console.offset - 50 : console.offset - 50 + console.length].startswith(b"<Tag")
    assert ds.split_event(b"  \n ") == () and ds.split_event(b"") == ()


@pytest.mark.parametrize(
    ("written", "seconds"),
    [
        ("12.345", 12.345),
        ("00.032", 0.032),
        ("06:18.993", 378.993),
        ("1:02:03.456", 3723.456),
        ("-2.523", -2.523),
        ("7", 7.0),
        ("x", None),
        ("", None),
        ("1:", None),
        ("1.2.3", None),
    ],
)
def test_the_robots_clock_is_read_in_every_form_the_driver_station_writes(written, seconds):
    assert ds.robot_clock(written) == (pytest.approx(seconds) if seconds is not None else None)


# ---- Real logs -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "stem", [BROWNOUT, COMMS_LOST, MATCH, CTRE, CAN_ERRORS, BOARD_CHANGE, HEALTHY]
)
def test_real_logs_decode_completely_with_contiguous_records(stem):
    data = (FIXTURES / f"{stem}.dslog").read_bytes()
    records, notes = ds.read_telemetry(data)
    assert notes == [] and records
    assert records[0].offset == ds.HEADER_BYTES
    assert all(a.offset + a.length == b.offset for a, b in zip(records, records[1:], strict=False))
    assert records[-1].offset + records[-1].length == len(data)
    events, event_notes = ds.read_events((FIXTURES / f"{stem}.dsevents").read_bytes())
    assert event_notes == [] and events
    assert all(a.offset + a.length == b.offset for a, b in zip(events, events[1:], strict=False))


def test_a_log_whose_power_board_appears_partway_changes_record_size_inside_the_file():
    records, _ = ds.read_telemetry((FIXTURES / f"{BOARD_CHANGE}.dslog").read_bytes())
    assert [(r.board, r.length) for r in records[:2]] == [("none", 14), ("rev", 47)]
    assert {len(r.currents) for r in records[1:]} == {24} and records[0].currents == ()
    ctre, _ = ds.read_telemetry((FIXTURES / f"{CTRE}.dslog").read_bytes())
    assert {len(r.currents) for r in ctre} == {16} and {r.length for r in ctre} == {39}


def test_a_pair_becomes_one_ordered_stream_whose_rows_point_at_exact_original_bytes(tmp_path):
    files = pair(BROWNOUT)
    result, rows = importing(files, tmp_path)
    assert result.warnings == [] and result.sample_count == len(rows) == 79
    assert [row["ordinal"] for row in rows] == list(range(1, 80))
    times = [row["timestamp_us"] for row in rows]
    assert times == sorted(times) and times[0] >= 0
    by_id = {signal.id: signal for signal in result.signals}
    sizes = {role: path.stat().st_size for role, path in files.items()}
    events = ds.read_events(files["dsevents"].read_bytes())[0]
    for row in rows:
        source = by_id[row["signal_id"]].source
        assert source in sizes and row["byte_length"] > 0
        assert row["byte_offset"] + row["byte_length"] <= sizes[source]
        if source == "dslog":
            assert (row["byte_offset"] - ds.HEADER_BYTES) % 47 == 0
        else:
            # An event row cites its own message, which lies inside one record's text.
            end = row["byte_offset"] + row["byte_length"]
            assert any(
                e.offset + ds.EVENT_HEADER_BYTES <= row["byte_offset"]
                and end <= e.offset + e.length
                for e in events
            )
    assert {signal.source for signal in result.signals} == {"dslog", "dsevents"}
    # The session starts at the earlier of the two files, in UTC.
    assert result.started_at == "2026-02-28T21:31:26.251355Z"
    assert result.first_time_us == 0


def test_stored_values_are_exactly_what_the_original_record_says(tmp_path):
    files = pair(HEALTHY)
    result, rows = importing(files, tmp_path)
    data = files["dslog"].read_bytes()
    battery = next(s for s in result.signals if s.name == "DriverStation/BatteryVoltage")
    first = next(row for row in rows if row["signal_id"] == battery.id)
    raw = struct.unpack_from(">H", data, first["byte_offset"] + 2)[0]
    assert first["value"] == str(raw / 256) and first["number_value"] == raw / 256
    assert battery.unit == "V" and battery.data_type == "double"
    # A reading is stored when it changes, so no two rows in a row repeat a value.
    for signal in result.signals:
        if signal.source == "dslog":
            values = [row["value"] for row in rows if row["signal_id"] == signal.id]
            assert all(a != b for a, b in zip(values, values[1:], strict=False))


def test_what_the_page_says_about_a_log_is_read_from_the_log(tmp_path):
    brownout, _ = importing(pair(BROWNOUT), tmp_path)
    assert brownout.summary["brownouts"] == 1 and brownout.summary["board"] == "REV PDH"
    assert brownout.summary["duration_seconds"] == 2.1
    assert brownout.summary["driver_station_version"] == "26.0"
    match, _ = importing(pair(MATCH), tmp_path)
    assert match.summary["title"] == "Qualification match 2"
    lost, _ = importing(pair(COMMS_LOST), tmp_path)
    assert lost.summary["comms_drops_enabled"] == 1 and lost.summary["board"] is None
    healthy, _ = importing(pair(HEALTHY), tmp_path)
    assert healthy.summary["brownouts"] == 0 and healthy.summary["comms_drops"] == 0
    assert healthy.summary["errors"] == 0 and healthy.summary["enabled_seconds"] == 22.0
    assert healthy.summary["minimum_battery_volts"] == 10.2578125
    # Ten robot error reports, in eight Driver Station records (several arrive in one batch).
    errors, _ = importing(pair(CAN_ERRORS), tmp_path)
    assert errors.summary["errors"] == 10 and errors.summary["warnings"] == 3
    assert healthy.summary["warnings"] == 46


def test_a_dropped_link_is_stored_as_a_state_change_and_a_missing_battery_is_not_a_reading(
    tmp_path,
):
    result, rows = importing(pair(COMMS_LOST), tmp_path)
    ids = {s.name: s.id for s in result.signals}

    def states(name):
        return [(r["timestamp_us"], r["value"]) for r in rows if r["signal_id"] == ids[name]]

    assert states("DriverStation/RobotLink") == [(0, "true"), (7_400_000, "false")]
    # Enabled at 5.48 s, and the link was lost 1.92 s later while it was still enabled.
    assert states("DriverStation/Enabled") == [
        (0, "false"),
        (5_480_000, "true"),
        (7_400_000, "false"),
    ]
    # No robot code answered from the start of the log, which is what the events also say.
    assert states("DriverStation/RobotSilent") == [
        (0, "false"),
        (480_000, "true"),
        (7_400_000, "false"),
    ]
    battery = [r for r in rows if r["signal_id"] == ids["DriverStation/BatteryVoltage"]]
    assert battery and all(r["quality"] == "decoded" for r in battery)
    assert max(r["timestamp_us"] for r in battery) < 7_400_000
    assert not any(s.name.startswith("PowerDistribution") for s in result.signals)


def test_sustained_silence_from_the_robot_is_marked_but_lost_packets_are_not(tmp_path):
    cycle_silent = record(status=0xFF)  # the robot reports no mode this cycle
    cycle_disabled = record(status=0xFF & ~0x01 & ~0x08)
    data = (
        header() + cycle_disabled * 3 + cycle_silent * 10 + cycle_disabled * 3 + cycle_silent * 30
    )
    path = tmp_path / "session.dslog"
    path.write_bytes(data)
    result, rows = importing({"dslog": path}, tmp_path)
    silent = next(s for s in result.signals if s.name == SILENT)
    marks = [(r["timestamp_us"], r["value"]) for r in rows if r["signal_id"] == silent.id]
    # Ten quiet cycles are lost packets. Thirty are half a second without a word from the robot.
    assert [value for _, value in marks] == ["false", "true"]
    assert marks[1][0] == (3 + 10 + 3 + 24) * 20_000


def test_events_alone_and_telemetry_alone_each_make_a_session(tmp_path):
    events, rows = importing({"dsevents": pair(MATCH)["dsevents"]}, tmp_path)
    assert {s.source for s in events.signals} == {"dsevents"} and len(rows) == 4
    assert (
        events.summary["title"] == "Qualification match 2"
        and events.summary["duration_seconds"] is None
    )
    telemetry, _ = importing({"dslog": pair(MATCH)["dslog"]}, tmp_path)
    assert {s.source for s in telemetry.signals} == {"dslog"}
    assert telemetry.summary["errors"] == 0


def test_two_files_from_different_sessions_are_never_joined(tmp_path):
    files = {"dslog": pair(BROWNOUT)["dslog"], "dsevents": pair(MATCH)["dsevents"]}
    with pytest.raises(ValueError, match="different Driver Station sessions"):
        importing(files, tmp_path)


def test_empty_or_unreadable_input_is_refused_not_saved_as_an_empty_log(tmp_path):
    empty = tmp_path / "empty.dslog"
    empty.write_bytes(header())
    with pytest.raises(ValueError, match="no recorded readings"):
        importing({"dslog": empty}, tmp_path)
    broken = tmp_path / "broken.dslog"
    broken.write_bytes(b"\x00" * 64)
    with pytest.raises(ds.NotADriverStationLog):
        importing({"dslog": broken}, tmp_path)


def test_a_damaged_end_still_imports_what_was_readable_and_marks_it_partial(tmp_path):
    cut = tmp_path / "cut.dslog"
    cut.write_bytes((FIXTURES / f"{HEALTHY}.dslog").read_bytes()[:-9])
    result, rows = importing({"dslog": cut}, tmp_path)
    assert rows and any("end of the log is incomplete" in w for w in result.warnings)


def test_cancelling_stops_reading_without_saving_a_partial_session(tmp_path):
    with pytest.raises(ImportCancelled):
        importing(pair(HEALTHY), tmp_path, cancelled=lambda: True)


def test_very_long_event_text_is_shortened_in_the_saved_reading_and_says_so(tmp_path):
    path = tmp_path / "long.dsevents"
    path.write_bytes(header() + event("x" * 30_000, 1) + event("short", 2))
    result, rows = importing({"dsevents": path}, tmp_path)
    assert len(rows[0]["value"]) == 20_003 and rows[0]["value"].endswith("...")
    assert any("shortened" in w for w in result.warnings)
    assert rows[0]["byte_length"] == 30_000


def test_an_event_keeps_its_code_location_and_first_stack_frames_for_later_use(tmp_path):
    result, rows = importing(pair(CAN_ERRORS), tmp_path)
    errors = next(s for s in result.signals if s.name == "Events/Errors")
    row = next(r for r in rows if r["signal_id"] == errors.id)
    details = json.loads(row["metadata"])
    assert details | {"stack": None} == {
        "code": -44087,
        "flags": 1,
        "location": "frc.robot.Main.main(Main.java:23)",
        "robot_seconds": -2.523,
        "stack_frames": 15,
        "stack": None,
    }
    # The saved reading keeps the top of the stack; the original file has all fifteen frames.
    assert len(details["stack"]) == 12
    assert (
        details["stack"][0]
        == "edu.wpi.first.hal.PowerDistributionJNI.getTotalCurrent(Native Method)"
    )
    assert "CAN: Message not found" in row["value"]


def test_every_message_in_a_batch_becomes_its_own_row_at_the_time_the_batch_was_logged(tmp_path):
    files = pair(CAN_ERRORS)
    result, rows = importing(files, tmp_path)
    names = {s.id: s.name for s in result.signals}
    counts = Counter(
        names[row["signal_id"]] for row in rows if names[row["signal_id"]].startswith("Events/")
    )
    assert counts == {
        "Events/DriverStation": 3,
        "Events/Errors": 10,
        "Events/Console": 176,
        "Events/Warnings": 3,
    }
    events = ds.read_events(files["dsevents"].read_bytes())[0]
    batch = max(events, key=lambda e: len(e.messages))
    assert len(batch.messages) > 20
    inside = [
        row
        for row in rows
        if names[row["signal_id"]].startswith("Events/")
        and batch.offset <= row["byte_offset"] < batch.offset + batch.length
    ]
    assert len(inside) == len(batch.messages)
    assert len({row["timestamp_us"] for row in inside}) == 1
    # Oldest first: the robot's clock never runs backwards through the batch.
    clock = [json.loads(row["metadata"])["robot_seconds"] for row in inside if row["metadata"]]
    assert clock == sorted(clock)
