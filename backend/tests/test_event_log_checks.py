"""What can be told from an event file alone: it has no enabled or battery readings."""

import json
import struct
from datetime import timedelta

import pytest

from backend.app.analysis_models import ModelPart
from backend.app.import_models import LogRecord
from backend.app.import_worker import process_one
from backend.app.services import driver_station as ds
from backend.app.services.analysis_engine import Rules, locate_by_issue
from backend.app.services.driver_station_checks import DriverStationChecks
from backend.tests.test_analysis import analyze
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_driver_station import START, header, report
from backend.tests.test_driver_station_api import URL

client = analysis_client

NAMES = {
    1: "DriverStation/Brownout",
    2: "DriverStation/RobotLink",
    3: "Events/DriverStation",
    4: "Events/Errors",
    5: "Events/Warnings",
}
STATUS, ERRORS, WARNINGS = 3, 4, 5


def findings(*readings: tuple) -> list:
    """Each reading is a signal, its text, and optionally a report's details."""
    rules = Rules(None, NAMES, messages=False)
    check = DriverStationChecks(NAMES, rules.emit)
    for number, (signal, value, *details) in enumerate(readings, 1):
        check.consume(
            LogRecord(
                ordinal=number,
                signal_id=signal,
                timestamp_us=number * 1_000_000,
                value=value,
                quality="decoded",
                byte_offset=number * 20,
                byte_length=20,
                metadata=json.dumps(details[0]) if details else "",
            )
        )
    check.finish(None)
    return rules.findings


def counts(brownouts: int, five_volt: int = 0) -> tuple:
    return (
        STATUS,
        f"Info Communications Timeout: 3 Input Voltage Brownouts: {brownouts}. "
        f"Info Rail Faults: 12V - 0, 5V - {five_volt}, 3.3V - 0.",
    )


def test_a_rising_brownout_count_is_a_critical_finding_with_its_readings():
    [finding] = findings(counts(0), counts(2), counts(2), counts(5))
    assert (finding.category, finding.severity) == ("driver_station_brownout", "critical")
    assert "rose by 5 during this log, to 5" in finding.observation
    assert [ref.ordinal for ref in finding.evidence] == [2, 4]


def test_a_count_that_restarts_is_added_rather_than_subtracted():
    [finding] = findings(counts(4), counts(6), counts(1))
    assert "rose by 3 during this log, to 1" in finding.observation


def test_a_count_from_before_the_log_is_reported_as_earlier_and_not_as_new():
    [finding] = findings(counts(7), counts(7))
    assert finding.severity == "info" and "already been counted" in finding.title
    assert "was already 7 at the first report" in finding.observation
    # A count that was there and then restarted at zero still reports what was there.
    [restarted] = findings(counts(5), counts(0))
    assert "was already 5" in restarted.observation


def test_zero_counts_are_not_findings_and_a_rail_is_named():
    assert findings(counts(0), counts(0)) == []
    [rail] = findings(counts(0), counts(0, five_volt=13))
    assert (rail.category, rail.severity) == ("driver_station_rail", "warning")
    assert "5V rail rose by 13" in rail.observation


def test_a_brownout_already_seen_in_telemetry_is_not_listed_twice():
    found = findings((2, "true"), (1, "true"), counts(0), counts(3), (1, "false"))
    assert [item.category for item in found] == ["driver_station_brownout"]


def test_messages_that_only_happen_while_enabled_do_not_need_an_enabled_reading():
    safety = (
        ERRORS,
        "Error 1 at edu.wpi.first.wpilibj.MotorSafety.check(MotorSafety.java:140): "
        "MecanumDrive... Output not updated often enough.",
    )
    joystick = (
        ERRORS,
        "Error -44000 at Driver Station: A joystick was disconnected while the robot was enabled.",
    )
    found = findings(safety, joystick)
    assert [item.category for item in found] == [
        "driver_station_motor_safety",
        "driver_station_joystick",
    ]
    # The level, code, and Java location stay in the evidence, not in the summary.
    assert found[0].observation.endswith("MecanumDrive... Output not updated often enough.")
    assert found[0].evidence[0].value == safety[1]
    # A device named in place of a Java location is what the report is about, so it is kept.
    device = 'Error -1003 at talon fx 31 ("") Status Signal Velocity: CAN frame not received'
    [can] = findings((ERRORS, device))
    assert can.observation.endswith(device)


def slow_loop(number: int, mode: str = "teleopPeriodic") -> tuple:
    return (
        WARNINGS,
        "Warning 1 at edu.wpi.first.wpilibj.Tracer.lambda$printEpochs$0(Tracer.java:62): "
        f"{mode}(): 0.000{number}00s\n\tVision.periodic(): 0.0{number}0000s",
    )


def test_overruns_while_enabled_are_a_finding_only_when_they_keep_happening():
    assert findings(*(slow_loop(number % 9) for number in range(9))) == []
    assert findings(*(slow_loop(number % 9, "disabledPeriodic") for number in range(30))) == []
    [finding] = findings(*(slow_loop(number % 9) for number in range(12)))
    assert finding.category == "driver_station_overrun"
    assert "12 recorded messages" in finding.observation
    assert "Vision.periodic() took 0.080 seconds" in finding.observation


def test_the_radio_version_is_not_a_problem_but_old_firmware_is_worth_knowing():
    version = "Error -44021 at Driver Station: Radio Version:  VH-109_1.3.0-02142025FRC: "
    assert findings((ERRORS, f"{version}<available>")) == []
    [finding] = findings((ERRORS, f"{version}Please update Radio firmware."))
    assert (finding.category, finding.severity) == ("driver_station_radio_firmware", "info")


@pytest.mark.parametrize(
    ("message", "category"),
    [
        ('talon fx 31 (""): Device firmware could not be retrieved.', "driver_station_can"),
        ('talon fx 31 ("") Apply Config: Could not transmit CAN Frame.', "driver_station_can"),
        ("[Spark Max] IDs: 4, Unable to retrieve SPARK firmware version.", "driver_station_can"),
        ("StatusLogger: Log storage device has less than 50 MB of free space remaining.",
         "driver_station_storage"),
        ("Could not find REV color sensor", "driver_station_color_sensor"),
        ("Could not instantiate robot frc.robot.RobotContainer!", "driver_station_crash"),
    ],
)  # fmt: skip
def test_common_reports_have_their_own_finding(message, category):
    [finding] = findings((ERRORS, f"Error 1: {message}"))
    assert finding.category == category


def test_a_crash_names_what_was_thrown_and_where_in_the_teams_code():
    thrown = (
        "Error 1 at frc.robot.vision.Vision.periodic(Vision.java:118): Unhandled exception: "
        "java.lang.NullPointerException: Cannot invoke getTranslation()"
    )
    place = {
        "location": "frc.robot.vision.Vision.periodic(Vision.java:118)",
        "stack": [
            "at java.base/java.util.Objects.requireNonNull(Objects.java:233)",
            "at frc.robot.vision.Vision.periodic(Vision.java:118)",
        ],
    }
    [finding] = findings((ERRORS, thrown, place), (ERRORS, thrown, place))
    assert finding.title == "Robot code reported a NullPointerException"
    assert finding.observation.startswith(
        "Thrown: NullPointerException at frc.robot.vision.Vision.periodic(Vision.java:118). "
    )
    memory = (
        "Error 1: Unhandled exception: java.lang.OutOfMemoryError: unable to create native thread"
    )
    [both] = findings((ERRORS, thrown, place), (ERRORS, memory))
    assert both.title == "Robot code reported an unhandled exception"
    assert "; OutOfMemoryError. " in both.observation


ROBOT = [
    ModelPart(
        id=f"ai_node_{number}",
        name=name,
        assembly="Robot / Electronics",
        node_id=number,
        placeholder_paths=[],
        kind=kind,
    )
    for number, (name, kind) in enumerate(
        [
            ("Battery", "electronics"),
            ("roboRIO 2.0", "electronics"),
            ("REV Color Sensor V3", "sensor"),
            ("Radio VH-109", "electronics"),
        ]
    )
]


@pytest.mark.parametrize(
    ("readings", "first_place"),
    [
        ([counts(0), counts(2)], "Battery"),
        ([counts(0), counts(0, five_volt=2)], "roboRIO 2.0"),
        ([(ERRORS, "Could not find REV color sensor")], "REV Color Sensor V3"),
        ([(ERRORS, "Radio Version: 1.3FRC: Please update Radio firmware.")], "Radio VH-109"),
        ([(ERRORS, "MecanumDrive... Output not updated often enough.")], "roboRIO 2.0"),
    ],
)
def test_each_new_finding_starts_at_a_sensible_place(readings, first_place):
    [finding] = findings(*readings)
    assert locate_by_issue(finding, ROBOT)[0].name == first_place


def event(seconds: float, text: str) -> bytes:
    raw = text.encode()
    at = int((START + timedelta(seconds=seconds) - ds.LABVIEW_EPOCH).total_seconds())
    return struct.pack(">qQi", at, 0, len(raw)) + raw


def test_an_uploaded_event_file_reports_brownouts_and_a_crash(client):
    crash = report(
        "20.0",
        1,
        1,
        "Unhandled exception: java.lang.NullPointerException: no pose",
        "frc.robot.Vision.periodic(Vision.java:9)",
        "at frc.robot.Vision.periodic(Vision.java:9)\n",
    )
    data = header() + b"".join(
        [
            event(0, "Info Communications Timeout: 0 Input Voltage Brownouts: 0."),
            event(10, "Info Communications Timeout: 0 Input Voltage Brownouts: 4."),
            event(20, crash),
        ]
    )
    created = client.post(URL, files=[("dsevents", ("match.dsevents", data))])
    assert created.status_code == 202, created.text
    assert process_one(client.app.state.log_storage)
    report_, _ = analyze(client, created.json()["id"])
    assert [item["title"] for item in report_["findings"]] == [
        "The robot reported a brownout",
        "Robot code reported a NullPointerException",
    ]
    assert "Vision.java:9" in report_["findings"][1]["observation"]
    assert "rose by 4" in report_["findings"][0]["observation"]
    limitations = " ".join(report_["coverage"]["limitations"])
    assert "no battery, link, or enabled readings" in limitations
    # The app refuses .dslog uploads, so it never asks for one.
    assert "Upload the matching" not in limitations
