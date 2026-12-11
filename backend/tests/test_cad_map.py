"""The CAD map: what Debrief asks about a robot model, how answers are used, and the AI check."""

import json
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from backend.app.asset_models import CadAnswer, CadKindFix, CadNotes
from backend.app.services import ai_providers, cad_map
from backend.app.services import robot_context as cad
from backend.app.services.ai_connections import ConnectionProblem
from backend.app.services.analysis_engine import locate_by_issue
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_analysis import local_connection
from backend.tests.test_auto_locations import titled
from backend.tests.test_model_uploads import export
from backend.tests.test_robot_context import onshape_like

client = analysis_client


@pytest.fixture
def models(tmp_path):
    folder = onshape_like(tmp_path)
    (folder / "manifest.json").write_text("{}")
    return folder


def asked(models):
    catalog, notes = cad_map.load(models)
    return {item.id: item for item in cad_map.questions(catalog, notes)}


def test_only_what_the_names_leave_unclear_is_asked(models):
    questions = asked(models)
    # The hub is named for what it is; the other control system parts are not in the export.
    assert {key for key in questions if key.startswith("role:")} == {
        "role:roboRIO",
        "role:robot radio",
        "role:battery",
        "role:main breaker",
    }
    roles = questions["role:roboRIO"].options
    assert roles[-1].value == "" and roles[-1].label == "Not in this model"
    assert all(option.value.startswith("ai_node_") for option in roles[:-1])
    # A subsystem named for what it does is answered from its name, once.
    drive = next(item for item in questions.values() if "Drivetrain Assembly" in item.text)
    assert drive.answer == "drivetrain" and drive.decided_by == "name"
    # A motor at the top of the tree is a device, not a subsystem to ask about.
    assert not any("NEO Motor" in item.text for item in questions.values())
    assert json.loads((models / "cad-notes.json").read_text())["decided_by"]


def test_an_answer_gives_a_part_its_role_without_renaming_it(models):
    part = asked(models)["role:roboRIO"].options[0]
    cad_map.answer(models, CadAnswer(question_id="role:roboRIO", value=part.value))
    context = cad.robot_context(models, [])
    chosen = next(item for item in context.parts if item.id == part.value)
    assert chosen.role == "roboRIO" and chosen.kind == "electronics" and chosen.name == part.label
    assert "roboRIO" in context.inventory.found and "roboRIO" not in context.inventory.missing
    assert asked(models)["role:roboRIO"].decided_by == "team"
    # A robot-code problem now has a place: the part the team named.
    places = locate_by_issue(titled("Robot loop overruns", "software timing"), context.parts)
    assert [item.id for item in places] == [part.value]


def test_not_in_this_model_is_remembered_and_still_missing(models):
    cad_map.answer(models, CadAnswer(question_id="role:battery", value=""))
    question = asked(models)["role:battery"]
    assert question.answer == "" and question.decided_by == "team"
    assert "battery" in cad.robot_context(models, []).inventory.missing


def test_only_offered_answers_are_accepted(models):
    for value in ("ai_node_99999", "drivetrain"):
        with pytest.raises(ValueError):
            cad_map.answer(models, CadAnswer(question_id="role:roboRIO", value=value))
    with pytest.raises(ValueError):
        cad_map.answer(models, CadAnswer(question_id="role:unknown", value=""))


def test_a_subsystems_purpose_reaches_its_parts(models):
    catalog, _ = cad_map.load(models)
    entry = catalog.outline[0]
    question = f"purpose:{entry.id}"
    cad_map.answer(models, CadAnswer(question_id=question, value="intake"))
    context = cad.robot_context(models, [])
    inside = [part for part in context.parts if part.subsystem == entry.id]
    assert inside and all(part.purpose == "intake" for part in inside)
    assert next(item for item in context.outline if item.id == entry.id).purpose == "intake"


def test_a_kind_can_be_corrected_and_put_back(models):
    catalog, _ = cad_map.load(models)
    part = next(item for item in catalog.parts if item.kind == "structure")
    cad_map.fix_kind(models, CadKindFix(part_id=part.id, kind="sensor"))
    assert next(i for i in cad.robot_context(models, []).parts if i.id == part.id).kind == "sensor"
    cad_map.fix_kind(models, CadKindFix(part_id=part.id, kind="structure"))
    assert cad.read_notes(models).kinds == {}
    with pytest.raises(ValueError):
        cad_map.fix_kind(models, CadKindFix(part_id="ai_node_99999", kind="motor"))


def wait_for_check(models, timeout=5):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cad.read_notes(models).audit in ("done", "failed"):
            return cad.read_notes(models)
        time.sleep(0.05)
    raise AssertionError("The CAD check did not finish")


def test_the_ai_check_answers_what_it_is_sure_of_and_suggests_the_rest(models, monkeypatch):
    questions = asked(models)
    part = questions["role:roboRIO"].options[0].value
    seen = {}

    def complete(_connections, _connection, model, instructions, content, schema, *_args):
        seen.update(model=model, instructions=instructions, data=json.loads(content)["data"])
        # The team answers one question while the AI is working.
        cad_map.answer(models, CadAnswer(question_id="role:battery", value=""))
        return json.dumps(
            {
                "answers": [
                    {"question_id": "role:roboRIO", "value": part, "sure": True},
                    {"question_id": "role:robot radio", "value": part, "sure": False},
                    {"question_id": "role:main breaker", "value": "ai_node_404", "sure": True},
                    {"question_id": "role:battery", "value": part, "sure": True},
                ]
            }
        )

    monkeypatch.setattr(ai_providers, "complete", complete)
    cad_map.start_audit(models, None, None, "model-a")
    notes = wait_for_check(models)
    assert notes.audit == "done"
    assert notes.roles["roboRIO"] == part and notes.decided_by["role:roboRIO"] == "ai"
    # Not sure: offered as a suggestion, still the team's to answer.
    assert notes.suggestions == {"role:robot radio": part}
    assert "robot radio" not in notes.roles
    # An answer that is not an option is ignored, and the team's own answer stands.
    assert "main breaker" not in notes.roles
    assert notes.roles["battery"] is None and notes.decided_by["role:battery"] == "team"
    # The AI saw only the open questions, the subsystems, the parts, and FRC context.
    assert {item["id"] for item in seen["data"]["questions"]} >= {"role:roboRIO", "role:battery"}
    assert seen["model"] == "model-a" and "CAN bus" in seen["instructions"]


def test_a_failed_check_says_why_and_can_run_again(models, monkeypatch):
    def fail(*_args):
        raise ConnectionProblem("This OpenRouter account reached its usage limit.")

    monkeypatch.setattr(ai_providers, "complete", fail)
    cad_map.start_audit(models, None, None, "model-a")
    notes = wait_for_check(models)
    assert notes.audit == "failed" and "usage limit" in notes.audit_message
    monkeypatch.setattr(ai_providers, "complete", lambda *_args: json.dumps({"answers": []}))
    cad_map.start_audit(models, None, None, "model-a")
    assert wait_for_check(models).audit == "done"


def test_uploading_a_model_starts_the_check_and_the_map_reports_it(client, monkeypatch):
    monkeypatch.setattr(ai_providers, "complete", lambda *_args: json.dumps({"answers": []}))
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "model-a"}]})
            )
        ),
    )
    asset = client.post("/api/v1/model-assets", files=export()).json()
    url = f"/api/v1/model-assets/{asset['id']}/map"
    # Without AI the check waits, and checking again says what is needed.
    waiting = client.get(url).json()
    assert waiting["audit"] == "waiting" and waiting["questions"]
    assert client.post(f"{url}/check").status_code == 409
    connection = local_connection(client)
    chosen = client.put(
        "/api/v1/ai/default",
        json={"connection_id": connection, "model_id": "model-a", "allow_review": True},
    )
    assert chosen.json()["state"] == "ready", chosen.text
    # Opening the map with AI ready starts the check.
    assert client.get(url).json()["audit"] in ("running", "done")
    end = time.monotonic() + 5
    while client.get(url).json()["audit"] != "done":
        assert time.monotonic() < end
        time.sleep(0.05)
    question = next(
        item for item in client.get(url).json()["questions"] if item["id"].startswith("role:")
    )
    answered = client.post(f"{url}/answers", json={"question_id": question["id"], "value": ""})
    assert answered.status_code == 200
    assert (
        client.post(
            f"{url}/answers", json={"question_id": question["id"], "value": "x"}
        ).status_code
        == 422
    )
    assert (
        client.get("/api/v1/model-assets/00000000-0000-4000-8000-000000000000/map").status_code
        == 404
    )


def test_notes_written_at_the_same_time_all_succeed(tmp_path):
    """The upload starts the AI check while the page reads the notes, so both write them."""

    def write(index):
        for _ in range(50):
            cad.write_notes(tmp_path, CadNotes(audit_message=f"writer {index}"))

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(write, range(8)))
    assert cad.read_notes(tmp_path).audit_message.startswith("writer ")
    assert not list(tmp_path.glob("*.pending"))
