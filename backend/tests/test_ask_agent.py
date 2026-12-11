"""Questions about one finding, answered as an AG-UI agent run."""

import json

import httpx
import pytest

from backend.app.analysis_models import AIProposals
from backend.app.services import ai_providers
from backend.app.services.ai_connections import ConnectionProblem
from backend.tests.test_analysis import analyze, local_connection
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_driver_station import CAN_ERRORS
from backend.tests.test_driver_station_api import imported
from backend.tests.test_model_uploads import export
from backend.tests.test_review_stream import RUN

client = analysis_client
TOOL = {
    "name": "show_on_robot",
    "description": "Highlight a part on the robot",
    "parameters": {"type": "object", "properties": {"part_id": {"type": "string"}}},
}


@pytest.fixture
def placed(client, monkeypatch):
    """A real CAN report on a CAD with a power distribution hub, and AI ready for questions."""
    monkeypatch.setattr(ai_providers, "discover", lambda *_a, **_k: AIProposals(findings=[]))
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "model-a"}]})
            )
        ),
    )
    asset = client.post(
        "/api/v1/model-assets", files=export("Power Distribution Hub (PDH)", format="glb")
    ).json()
    session = imported(client, CAN_ERRORS)["id"]
    connection = local_connection(client)
    settings = dict(connection_id=connection, model_id="model-a", model_asset_id=asset["id"])
    report, _ = analyze(client, session, settings)
    chosen = client.put(
        "/api/v1/ai/default",
        json={"connection_id": connection, "model_id": "model-a", "allow_review": True},
    )
    assert chosen.status_code == 200, chosen.text
    finding = next(item for item in report["findings"] if item["category"] == "driver_station_can")
    return session, report, finding


def ask(client, session, report, finding, question, tools=(TOOL,), history=()):
    body = {
        **RUN,
        "state": {"report_id": report["id"], "finding_id": finding["id"]},
        "messages": [*history, {"id": "q", "role": "user", "content": question}],
        "tools": list(tools),
    }
    events = []
    with client.stream(
        "POST",
        f"/api/v1/sessions/{session}/ask",
        json=body,
        headers={"Accept": "text/event-stream"},
    ) as response:
        assert response.status_code == 200, response.read()
        for line in response.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line.removeprefix("data: ")))
    return events


def test_an_answer_streams_as_a_message_and_shows_the_part_on_the_robot(
    client, placed, monkeypatch
):
    session, report, finding = placed
    hub = finding["suggested_parts"][0]
    sent = {}

    def complete(_connections, _connection, model, instructions, content, schema, *_args):
        sent.update(model=model, instructions=instructions, data=json.loads(content)["data"])
        sent["schema"] = schema
        return json.dumps(
            {"answer": "Check the CAN wiring at the hub.", "show_part_ids": [hub["id"]]}
        )

    monkeypatch.setattr(ai_providers, "complete", complete)
    history = [
        {"id": "1", "role": "user", "content": "What is CAN?"},
        {"id": "2", "role": "assistant", "content": "A shared bus."},
    ]
    events = ask(client, session, report, finding, "Where should we start?", history=history)
    types = [event["type"] for event in events]
    assert types == [
        "RUN_STARTED",
        "STEP_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END",
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
        "STEP_FINISHED",
        "RUN_FINISHED",
    ]
    assert events[3]["delta"] == "Check the CAN wiring at the hub."
    assert events[5]["toolCallName"] == "show_on_robot"
    assert events[5]["parentMessageId"] == events[2]["messageId"]
    assert json.loads(events[6]["delta"]) == {
        "part_id": hub["id"],
        "name": hub["name"],
        "node_id": hub["node_id"],
    }
    # The AI got the finding, the robot's parts, FRC context, and the conversation so far.
    assert sent["model"] == "model-a" and "CAN bus" in sent["instructions"]
    assert sent["data"]["question"] == "Where should we start?"
    assert sent["data"]["finding"]["title"] == finding["title"]
    assert sent["data"]["candidate_parts"][0]["id"] == hub["id"]
    assert sent["data"]["conversation"] == [
        {"role": "user", "content": "What is CAN?"},
        {"role": "assistant", "content": "A shared bus."},
    ]
    assert sent["schema"]["properties"]["show_part_ids"]["items"]["enum"][0] == hub["id"]


def test_invented_parts_are_dropped_and_no_tool_is_called_unless_the_page_offers_it(
    client, placed, monkeypatch
):
    session, report, finding = placed
    hub = finding["suggested_parts"][0]
    reply = json.dumps({"answer": "Look here.", "show_part_ids": ["ai_node_999", hub["id"]]})
    monkeypatch.setattr(ai_providers, "complete", lambda *_args: reply)
    shown = ask(client, session, report, finding, "Where?")
    calls = [json.loads(e["delta"])["part_id"] for e in shown if e["type"] == "TOOL_CALL_ARGS"]
    assert calls == [hub["id"]]
    plain = ask(client, session, report, finding, "Where?", tools=())
    assert not any(event["type"].startswith("TOOL_CALL") for event in plain)
    assert plain[-1]["result"] == {"shown": []}


def test_an_ai_problem_ends_the_run_with_its_message(client, placed, monkeypatch):
    session, report, finding = placed

    def fail(*_args):
        raise ConnectionProblem("This OpenRouter account reached its usage limit.")

    monkeypatch.setattr(ai_providers, "complete", fail)
    events = ask(client, session, report, finding, "Why?")
    assert events[-1] == {
        "type": "RUN_ERROR",
        "message": "This OpenRouter account reached its usage limit.",
        "code": "ai_failed",
    }
    monkeypatch.setattr(ai_providers, "complete", lambda *_args: "not json")
    assert "could not read" in ask(client, session, report, finding, "Why?")[-1]["message"]


def test_without_ai_ready_the_run_says_what_is_needed(client, placed):
    session, report, finding = placed
    for account in client.get("/api/v1/ai/connections").json():
        client.post(f"/api/v1/ai/connections/{account['id']}/disconnect", json={})
    events = ask(client, session, report, finding, "Why?")
    assert events[-1]["type"] == "RUN_ERROR" and events[-1]["code"] == "ai_not_ready"


def test_a_question_needs_a_finding_from_this_log_and_some_words(client, placed):
    session, report, finding = placed
    url = f"/api/v1/sessions/{session}/ask"
    state = {"report_id": report["id"], "finding_id": finding["id"]}
    empty = {**RUN, "state": state, "messages": [{"id": "q", "role": "user", "content": "  "}]}
    assert client.post(url, json=empty).status_code == 422
    unknown = {**empty, "state": {**state, "finding_id": "nope"}}
    unknown["messages"] = [{"id": "q", "role": "user", "content": "Why?"}]
    assert client.post(url, json=unknown).status_code == 404
    other = client.post("/api/v1/sessions/sample").json()["id"]
    assert (
        client.post(f"/api/v1/sessions/{other}/ask", json={**unknown, "state": state}).status_code
        == 404
    )
    assert client.post(url, json={"not": "a run"}).status_code == 422
