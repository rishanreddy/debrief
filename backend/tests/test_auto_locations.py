import pytest

from backend.app.analysis_models import AIProposals, ComponentReference, ModelPart
from backend.app.import_models import LogRecord
from backend.app.services.analysis_engine import (
    apply_locations,
    locate_by_issue,
    locate_by_message,
    location_note,
    make_finding,
)


def context():
    record = LogRecord(
        ordinal=1,
        signal_id=2,
        timestamp_us=20_000,
        value="CAN message not found",
        byte_offset=20,
        byte_length=12,
        metadata="",
        quality="decoded",
    )
    finding = make_finding(
        records=[record],
        names={2: "Events/Errors"},
        revision=None,
        origin="rule",
        category="can",
        severity="warning",
        title="CAN report",
        hypotheses=["A communication issue may be present."],
        checks=["Inspect with robot disabled."],
        limitations=[],
    )
    part = ModelPart(
        id="ai_node_1",
        name="Power distribution hub",
        assembly="Robot / Electronics",
        node_id=1,
        placeholder_paths=[],
    )
    location = dict(
        finding_id="basic_0",
        part_ids=[part.id],
        evidence_ordinals=[1],
        mapping_signal_id=2,
        mapping_reason="The cited message names power distribution.",
        mapping_confidence="uncertain",
    )
    return record, finding, part, location


def test_ai_can_tag_an_existing_observation_without_inventing_a_new_finding():
    record, finding, part, location = context()
    response = AIProposals(findings=[], locations=[location])
    assert apply_locations(response, [record], {"basic_0": finding}, [part]) == 0
    assert finding.origin == "rule" and finding.components == []
    assert finding.suggested_parts[0].id == part.id
    assert finding.suggested_parts[0].signal_id == record.signal_id
    assert "automatically" in finding.limitations[-1]


@pytest.mark.parametrize(
    "change",
    [
        {"finding_id": "not-offered"},
        {"part_ids": ["invented-part"]},
        {"evidence_ordinals": [999]},
        {"mapping_signal_id": 999},
        {"mapping_reason": "   "},
    ],
)
def test_autonomous_tags_reject_unknown_findings_parts_sources_and_signals(change):
    record, finding, part, location = context()
    response = AIProposals(findings=[], locations=[{**location, **change}])
    assert apply_locations(response, [record], {"basic_0": finding}, [part]) == 1
    assert finding.suggested_parts == []


def test_automatic_locations_never_overwrite_a_confirmed_component():
    record, finding, part, location = context()
    finding.components = [ComponentReference(id="confirmed", name="Confirmed part")]
    assert (
        apply_locations(
            AIProposals(findings=[], locations=[location]), [record], {"basic_0": finding}, [part]
        )
        == 0
    )
    assert finding.components[0].id == "confirmed" and finding.suggested_parts == []


def message_finding(text):
    record = LogRecord(
        ordinal=1,
        signal_id=2,
        timestamp_us=20_000,
        value=text,
        byte_offset=20,
        byte_length=12,
        metadata="",
        quality="decoded",
    )
    return make_finding(
        records=[record],
        names={2: "Events/Errors"},
        revision=None,
        origin="rule",
        category="can",
        severity="warning",
        title="CAN report",
        hypotheses=["A communication issue may be present."],
        checks=["Inspect with robot disabled."],
        limitations=[],
    )


def cad_part(identity, name, kind):
    return ModelPart(
        id=f"ai_node_{identity}",
        name=name,
        assembly="Robot",
        node_id=identity,
        placeholder_paths=[],
        kind=kind,
    )


def test_a_device_the_messages_name_is_offered_by_name_and_never_as_verified():
    finding = message_finding("Error -44087 at PowerDistributionJNI.getVoltage: CAN: not found")
    hub = cad_part(1, "Power Distribution Hub (PDH) <1>", "electronics")
    motor = cad_part(2, "NEO Motor <1>", "motor")
    guess = locate_by_message(finding, [motor, hub])
    assert guess and guess.id == hub.id and guess.signal_id == 2
    assert guess.confidence == "uncertain" and "by name, not verified" in guess.explanation


@pytest.mark.parametrize(
    "parts",
    [
        # One shared word is not enough to name a part.
        [cad_part(1, "Power Supply", "electronics")],
        # Structure is never offered for a message about a device.
        [cad_part(1, "Power Distribution Cover", "structure")],
        # Two different devices tie, so neither is chosen.
        [
            cad_part(1, "Power Distribution Hub", "electronics"),
            cad_part(2, "Power Distribution Board", "electronics"),
        ],
        # A placeholder location cannot be highlighted on CAD.
        [cad_part(1, "Power Distribution Hub", "electronics").model_copy(update={"node_id": None})],
    ],
)
def test_a_name_match_needs_one_clear_device(parts):
    finding = message_finding("Error at PowerDistributionJNI.getVoltage: CAN: not found")
    assert locate_by_message(finding, parts) is None


def titled(title, category="driver_station_event"):
    return message_finding("Warning 44004 at Robot.periodic").model_copy(
        update={"title": title, "category": category}
    )


ROBOT = [
    cad_part(1, "Power Distribution Hub (PDH) <1>", "electronics"),
    cad_part(2, "120A Main Breaker", "electronics"),
    cad_part(3, "Robot Radio (VH-109)", "electronics"),
    cad_part(4, "Robot Battery", "electronics"),
    cad_part(5, "NEO Vortex Brushless Motor <1>", "motor"),
]


@pytest.mark.parametrize(
    ("title", "category", "expected"),
    [
        (
            "Input voltage brownout reported",
            "power",
            ["Robot Battery", "120A Main Breaker", "Power Distribution Hub (PDH) <1>"],
        ),
        (
            "Driver Station reported lost robot communication",
            "communications",
            ["Robot Radio (VH-109)"],
        ),
        (
            "CAN communication reports need attention",
            "driver_station_can",
            ["Power Distribution Hub (PDH) <1>"],
        ),
        # A driver's joystick is not on the robot, and this CAD has no robot controller.
        ("Driver controls reported unavailable", "operator input", []),
        ("Robot log storage is running low", "driver_station_storage", []),
    ],
)
def test_an_issue_no_part_names_starts_where_teams_usually_check(title, category, expected):
    places = locate_by_issue(titled(title, category), ROBOT)
    assert [part.name for part in places] == expected
    for part in places:
        assert part.confidence == "uncertain" and "kind of issue" in part.explanation


def test_an_issue_with_no_place_on_this_robot_says_why():
    assert "driver station" in location_note(titled("Requested joystick button unavailable"), ROBOT)
    assert "No color sensor was recognized" in location_note(
        titled("The color sensor did not respond"), []
    )
    assert "No roboRIO was recognized" in location_note(
        titled("Robot log storage is running low"), ROBOT
    )
    with_controller = [*ROBOT, cad_part(6, "roboRIO 2.0", "electronics")]
    assert location_note(titled("Robot log storage is running low"), with_controller) is None
