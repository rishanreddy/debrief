"""A log too large to show whole is shown by what changed or went wrong, never by its start."""

import random

from backend.app.import_models import LogRecord, LogSignal
from backend.app.services import notable
from backend.app.services.notable import Notable


def signal(identifier: int, name: str, kind: str) -> LogSignal:
    return LogSignal(
        id=identifier,
        name=name,
        data_type=kind,
        unit=None,
        sample_count=0,
        first_time_us=None,
        last_time_us=None,
    )


def reading(ordinal: int, signal_id: int, value, time_us: int | None = None, quality="decoded"):
    return LogRecord(
        ordinal=ordinal,
        signal_id=signal_id,
        timestamp_us=ordinal * 20_000 if time_us is None else time_us,
        value=str(value),
        quality=quality,
        byte_offset=ordinal * 20,
        byte_length=20,
        metadata="",
    )


SIGNALS = [
    signal(1, "Messages", "string"),
    signal(2, "Intake/ControllerConnected", "boolean"),
    signal(3, "Arm/Enabled", "boolean"),
    signal(4, "Climber/Fault", "boolean"),
    signal(5, "Power/BatteryVoltage", "double"),
    signal(6, "CAN/ReceiveErrors", "int64"),
    signal(7, "Notes", "string"),
]


def scores(*records: LogRecord) -> list[int]:
    chosen = Notable(SIGNALS)
    return [chosen.score(record)[0] for record in records]


def test_fault_messages_outrank_everything_and_negative_phrases_do_not_count():
    assert scores(
        reading(1, 1, "robot telemetry"),
        reading(2, 1, "Intake controller timeout: device 12"),
        reading(3, 1, "Intake controller timeout: device 12"),
        reading(4, 1, "No errors reported"),
    ) == [0, notable.FAULT_MESSAGE, 0, notable.NEW_TEXT]


def test_driver_station_console_noise_and_repeated_overruns_cannot_crowd_out_a_late_can_error():
    signals = [
        signal(1, "Events/Console", "string"),
        signal(2, "Events/Warnings", "string"),
        signal(3, "Events/Errors", "string"),
    ]
    signals = [item.model_copy(update={"source": "dsevents"}) for item in signals]
    digest = Notable(signals, kept=96)
    for i in range(500):
        digest.consume(reading(i * 2 + 1, 1, str(i)))
        digest.consume(reading(i * 2 + 2, 2, f"Warning: Loop time of 0.{i} s overrun"))
    late = reading(1001, 3, "Error: Spark Flex CAN Receive timed out, device 12")
    digest.consume(late)
    selected = [row for section in digest.sections(1) for row, _note in section]
    assert late in selected
    assert len(selected) == 2 and all(row.signal_id != 1 for row in selected)


def test_driver_station_initial_active_flags_are_included_and_small_logs_still_keep_everything():
    flag = signal(1, "DriverStation/Brownout", "boolean").model_copy(update={"source": "dslog"})
    digest = Notable([flag])
    record = reading(1, 1, "true")
    digest.consume(record)
    assert digest.sections(1)[0][0][0] == record
    console = signal(2, "Events/Console", "string").model_copy(update={"source": "dsevents"})
    small = Notable([console], keep_everything=True)
    small.consume(reading(1, 2, "123"))
    assert len(small.sections(1)[0]) == 1


def test_driver_station_stack_details_count_against_the_ai_input_budget():
    report = signal(1, "Events/Errors", "string").model_copy(update={"source": "dsevents"})
    digest = Notable([report])
    for i in range(96):
        item = reading(i + 1, 1, f"Error at device {i}")
        item.metadata = '{"stack":["' + "frame" * 400 + '"]}'
        digest.consume(item)
    sections = digest.sections(2)
    assert len(sections) <= 2
    assert sum(map(len, sections)) < 96
    for section in sections:
        assert sum(notable.weight(row, True) for row, _note in section) <= notable.SECTION_WEIGHT


def test_a_flag_flipping_the_wrong_way_counts_most_and_a_first_sighting_counts_for_nothing():
    assert scores(
        reading(1, 2, "true"),
        reading(2, 2, "false"),
        reading(3, 2, "true"),
        reading(4, 4, "false"),
        reading(5, 4, "true"),
        reading(6, 3, "true"),
        reading(7, 3, "false"),
        reading(8, 3, "false"),
    ) == [
        0,
        notable.WRONG_WAY_FLIP,
        notable.STATUS_FLIP,
        0,
        notable.WRONG_WAY_FLIP,
        0,
        notable.STATUS_FLIP,
        0,
    ]


def test_a_reading_far_from_its_usual_value_is_flagged_once_for_the_incident():
    random.seed(3)
    steady = [reading(i, 5, 12.4 + random.uniform(-0.01, 0.01)) for i in range(1, 101)]
    dip = [reading(101 + i, 5, 9.3) for i in range(50)]
    chosen = Notable(SIGNALS)
    events = [(record.ordinal, chosen.score(record)) for record in [*steady, *dip]]
    flagged = [(ordinal, result) for ordinal, result in events if result[0]]
    assert [ordinal for ordinal, _ in flagged] == [101]
    assert flagged[0][1][0] == notable.UNUSUAL_READING
    assert "near 12.4" in (flagged[0][1][1] or "")


def test_ordinary_noise_and_a_steady_signal_are_never_unusual():
    random.seed(5)
    noisy = Notable(SIGNALS)
    assert not any(noisy.score(reading(i, 5, random.uniform(10, 14)))[0] for i in range(1, 2000))
    steady = Notable(SIGNALS)
    assert not any(steady.score(reading(i, 5, 12.0))[0] for i in range(1, 500))


def test_failure_counters_are_notable_only_when_they_grow():
    assert scores(
        reading(1, 6, 0),
        reading(2, 6, 0),
        reading(3, 6, 1),
        reading(4, 6, 1),
        reading(5, 6, 4),
    ) == [0, 0, notable.FAILURE_COUNT_GREW, 0, notable.FAILURE_COUNT_GREW]


def test_unreadable_readings_are_never_scored_or_kept():
    chosen = Notable(SIGNALS)
    chosen.consume(reading(1, 1, "device timeout", quality="invalid"))
    assert chosen.total == 0 and chosen.sections(4) == []


def test_the_most_notable_readings_are_kept_in_log_order_and_earlier_wins_a_tie():
    chosen = Notable(SIGNALS, kept=3)
    chosen.consume(reading(1, 7, "alpha"))
    chosen.consume(reading(2, 7, "bravo"))
    chosen.consume(reading(3, 1, "controller timeout"))
    chosen.consume(reading(4, 7, "charlie"))
    chosen.consume(reading(5, 2, "true"))
    chosen.consume(reading(6, 2, "false"))
    assert chosen.total == 4
    [section] = chosen.sections(4)
    # The fault, the flip, and the earliest of the ordinary changes survive, in log order.
    assert [record.ordinal for record, _ in section] == [2, 3, 6]
    assert section[2][1] == "changed from true"


def test_memory_stays_bounded_on_a_huge_log():
    chosen = Notable(SIGNALS, kept=50)
    for ordinal in range(1, 20_001):
        chosen.consume(reading(ordinal, 7, f"text {ordinal}"))
    assert len(chosen.heap) == 50 and chosen.total == 19_999
    [first, *_] = chosen.sections(1)
    assert first[0][0].ordinal == 2


def test_sections_never_exceed_the_requested_count_even_when_text_is_long():
    chosen = Notable(SIGNALS)
    for ordinal in range(1, 400):
        chosen.consume(reading(ordinal, 1, f"fault {ordinal} " + "x" * 900))
    sections = chosen.sections(4)
    assert len(sections) == 4
    assert all(sum(notable.weight(record) for record, _ in part) <= 24000 for part in sections)
    ordinals = [record.ordinal for part in sections for record, _ in part]
    assert ordinals == sorted(ordinals)


def test_a_log_that_fits_is_kept_whole_and_in_order():
    chosen = Notable(SIGNALS, keep_everything=True)
    for ordinal in range(1, 19):
        chosen.consume(reading(ordinal, 5, 12.0 + ordinal / 100))
    [section] = chosen.sections(4)
    assert [record.ordinal for record, _ in section] == list(range(1, 19))
    assert chosen.total == 0


def test_driver_station_fault_counts_reach_the_ai_once_and_zero_counts_do_not_stand_out():
    status = signal(1, "Events/DriverStation", "string").model_copy(update={"source": "dsevents"})
    digest = Notable([status])

    def counted(ordinal: int, brownouts: int) -> int:
        text = f"Info Communications Timeout: 3 Input Voltage Brownouts: {brownouts}."
        return digest.score(reading(ordinal, 1, text))[0]

    assert counted(1, 0) < notable.FAULT_MESSAGE
    assert counted(2, 1) == notable.FAULT_MESSAGE
    assert counted(3, 2) == 0 and counted(4, 40) == 0
