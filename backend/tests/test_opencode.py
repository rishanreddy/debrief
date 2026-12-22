"""OpenCode is a model gateway: installed by the person, locked down and checked by Debrief."""

import json
import os
import sys
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.services import opencode_runtime
from backend.tests.test_analysis import analyze, imported, proposal
from backend.tests.test_analysis import client as analysis_client

client = analysis_client
FAKE = Path(__file__).with_name("fake_opencode.py")


@pytest.fixture
def opencode(tmp_path, monkeypatch):
    """A stand-in OpenCode program on this computer, and the log of what it was asked."""
    program = tmp_path / "opencode"
    program.write_text(f'#!/bin/sh\nexec {sys.executable} {FAKE} "$@"\n')
    program.chmod(0o755)
    log = tmp_path / "opencode-requests.jsonl"
    monkeypatch.setenv("DEBRIEF_OPENCODE_BINARY", str(program))
    monkeypatch.setenv("FAKE_OPENCODE_LOG", str(log))

    def requests():
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    yield requests
    opencode_runtime.runtime.close()


def test_quitting_debrief_stops_the_opencode_server_it_started(opencode):
    app = create_app()
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as running:
        assert running.get("/api/v1/ai/opencode").json()["installed"]
        server = opencode_runtime.runtime.server
        assert server is not None and server.running
    deadline = time.monotonic() + 10
    while server.running and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not server.running


def test_setup_says_when_opencode_is_not_installed(client):
    assert client.get("/api/v1/ai/opencode").json() == {
        "installed": False,
        "version": None,
        "providers": [],
        "models": [],
        "problem": None,
        "connection": None,
    }
    refused = client.post("/api/v1/ai/opencode", json={"model_id": "acme/large"})
    assert refused.status_code == 400 and "not installed" in refused.json()["detail"]
    assert client.get("/api/v1/ai/connections").json() == []


def test_setup_lists_signed_in_accounts_and_their_chat_models(client, opencode):
    status = client.get("/api/v1/ai/opencode").json()
    assert status["installed"] and status["version"] == "9.9.9" and status["problem"] is None
    # Accounts a person added come before OpenCode's own free models; others are left out.
    assert status["providers"] == [
        {"id": "acme", "name": "Acme AI", "models": 2},
        {"id": "opencode", "name": "OpenCode", "models": 1},
    ]
    assert [item["id"] for item in status["models"]] == [
        "acme/large",
        "acme/small",
        "opencode/free",
    ]
    assert status["models"][0]["name"] == "Acme AI · Large"


def test_choosing_a_model_tries_it_once_and_needs_permission_before_reviewing(client, opencode):
    assert client.post("/api/v1/ai/opencode", json={"model_id": "acme/missing"}).status_code == 422
    waiting = client.post("/api/v1/ai/opencode", json={"model_id": "acme/small"})
    assert waiting.status_code == 201, waiting.text
    assert waiting.json()["state"] == "needs_permission"
    ready = client.post(
        "/api/v1/ai/opencode", json={"model_id": "acme/large", "allow_review": True}
    ).json()
    assert ready["state"] == "ready" and ready["model_id"] == "acme/large"
    assert ready["connection"]["provider"] == "opencode"
    assert ready["connection"]["credential_required"] is False
    # One saved connection, however often the model is changed.
    assert len(client.get("/api/v1/ai/connections").json()) == 1
    assert client.get("/api/v1/ai/opencode").json()["connection"]["preferred_model"] == "acme/large"
    prompts = [item for item in opencode() if item["path"].split("?")[0].endswith("/prompt_async")]
    assert [item["body"]["model"] for item in prompts] == [
        {"providerID": "acme", "modelID": "small"},
        {"providerID": "acme", "modelID": "large"},
    ]


@pytest.mark.parametrize(
    ("mode", "message"),
    [("retry", "Free usage exceeded"), ("error", "Model not found"), ("silent", "could not use")],
)
def test_a_listed_model_that_cannot_answer_is_refused_with_the_reason(
    client, opencode, monkeypatch, mode, message
):
    monkeypatch.setenv("FAKE_OPENCODE_MODE", mode)
    monkeypatch.setattr(opencode_runtime, "IDLE_SECONDS", 1)
    refused = client.post(
        "/api/v1/ai/opencode", json={"model_id": "acme/large", "allow_review": True}
    )
    assert refused.status_code == 400 and message in refused.json()["detail"]
    assert client.get("/api/v1/ai/connections").json() == []
    # The failed conversation is stopped and removed rather than left retrying.
    methods = [
        (item["method"], item["path"].split("?")[0].rsplit("/", 1)[-1]) for item in opencode()
    ]
    assert ("POST", "abort") in methods and methods[-1][0] == "DELETE"


def test_a_review_runs_through_a_private_tool_free_agent_and_leaves_no_conversation(
    client, opencode, monkeypatch
):
    session = imported(client)
    connected = client.post(
        "/api/v1/ai/opencode", json={"model_id": "acme/large", "allow_review": True}
    ).json()
    monkeypatch.setenv("FAKE_OPENCODE_REPLY", f"```json\n{json.dumps(proposal())}\n```")
    opencode_runtime.runtime.close()  # The stand-in reads its reply when it starts.
    report, _ = analyze(
        client,
        session,
        {
            "connection_id": connected["connection"]["id"],
            "model_id": "acme/large",
            "allow_external": True,
        },
    )
    assert report["provenance"]["provider"] == "opencode"
    assert report["provenance"]["model_id"] == "acme/large"
    assert any(item["origin"] == "llm" for item in report["findings"])
    review = [item for item in opencode() if item["path"].split("?")[0].endswith("/prompt_async")][
        -1
    ]
    assert review["body"]["agent"] == "debrief" and "format" not in review["body"]
    assert "untrusted data" in review["body"]["system"]
    assert "directory=" in review["path"] and os.getcwd() not in review["path"]
    assert opencode()[-1]["method"] == "DELETE"


def test_the_private_server_denies_every_tool_and_needs_its_password(opencode):
    agent = opencode_runtime.CONFIG["agent"]["debrief"]
    assert agent["permission"] == {"*": "deny"} and opencode_runtime.CONFIG["share"] == "disabled"
    http, _ = opencode_runtime.runtime.start()
    assert (
        httpx.get(f"{str(http.base_url).rstrip('/')}/provider", trust_env=False).status_code == 401
    )
    assert opencode_runtime.SERVER_KEY not in os.environ


@pytest.fixture
def opencode_2(opencode, monkeypatch):
    """The same stand-in program, answering like OpenCode 2.x, whose server was rewritten."""
    monkeypatch.setenv("FAKE_OPENCODE_API", "v2")
    return opencode


def paths(requests):
    return [item["path"].split("?")[0] for item in requests()]


def generated(requests, provider=None):
    """Each answer asked for so far: the session it was made in, with that session's model, and
    the prompt sent. Optionally for one provider."""
    made = {item["path"]: item["body"] for item in requests() if item["method"] == "SESSION"}
    found = []
    for item in requests():
        path = item["path"].split("?")[0]
        if path.startswith("/api/session/") and path.endswith("/generate"):
            session = made[path.split("/")[3]]
            if provider in (None, session["model"]["providerID"]):
                found.append({"session": session, "prompt": item["body"]["prompt"]})
    return found


def test_opencode_2_lists_accounts_first_then_hand_set_up_models_then_its_free_ones(
    client, opencode_2
):
    status = client.get("/api/v1/ai/opencode").json()
    assert status["installed"] and status["version"] == "v2.9.9"
    assert status["problem"] is None
    # A signed-in account comes first, then a provider set up by hand, then OpenCode's own free
    # models. Turned-off providers, ones with no models, and deprecated or non-text models are
    # left out.
    assert status["providers"] == [
        {"id": "acme", "name": "Acme AI", "models": 3},
        {"id": "local", "name": "Local", "models": 1},
        {"id": "opencode", "name": "OpenCode", "models": 1},
    ]
    # The model OpenCode itself prefers leads its account.
    # Each variant is its own choice, named by its own id rather than the model it is a tier of.
    assert [item["id"] for item in status["models"]] == [
        "acme/large",
        "acme/small",
        "acme/large-fast",
        "local/tiny",
        "opencode/free",
    ]
    assert status["models"][0]["name"] == "Acme AI · Large"
    # Debrief asks only whether an account has a sign-in, never for the sign-in itself.
    assert not any("credential" in path for path in paths(opencode_2))
    assert "/api/integration" in paths(opencode_2)
    # Its own empty folder is the place OpenCode reads, not the folder Debrief runs in.
    listed = [item for item in opencode_2() if item["path"].startswith("/api/provider")][-1]
    assert "location%5Bdirectory%5D=" in listed["path"] and os.getcwd() not in listed["path"]


def test_a_model_is_tried_in_a_private_session_with_every_tool_denied(client, opencode_2):
    ready = client.post(
        "/api/v1/ai/opencode", json={"model_id": "acme/large", "allow_review": True}
    ).json()
    assert ready["state"] == "ready" and ready["model_id"] == "acme/large"
    (sent,) = generated(opencode_2)
    session = sent["session"]
    assert session["model"] == {"id": "large", "providerID": "acme"}
    # Every tool is denied, and the session works in Debrief's own empty folder.
    assert session["permissions"] == [{"action": "*", "resource": "*", "effect": "deny"}]
    assert session["location"]["directory"] != os.getcwd()
    # The stateless route cannot see signed-in accounts, so it is never used.
    assert "/api/experimental/generate/text" not in paths(opencode_2)
    # The session is deleted once the answer arrives.
    session_id = next(item["path"] for item in opencode_2() if item["method"] == "SESSION")
    deleted = [item["path"].split("?")[0] for item in opencode_2() if item["method"] == "DELETE"]
    assert deleted == [f"/api/session/{session_id}"]


@pytest.mark.parametrize(
    ("outcome", "message"),
    [
        ("limit", "Acme AI has reached its usage limit"),
        ("auth", "did not accept its saved sign-in. Run opencode auth login"),
        ("missing", "no way to use this model with your account"),
        ("unsupported", "no way to use this model with your account"),
    ],
)
def test_opencode_2_problems_say_what_to_do_and_never_echo_the_provider(
    client, opencode_2, monkeypatch, outcome, message
):
    monkeypatch.setenv("FAKE_OPENCODE_MODE", outcome)
    refused = client.post(
        "/api/v1/ai/opencode", json={"model_id": "acme/large", "allow_review": True}
    )
    assert refused.status_code == 400 and message in refused.json()["detail"]
    assert "sk-secret" not in refused.text
    assert client.get("/api/v1/ai/connections").json() == []


def test_a_review_through_opencode_2_sends_the_instructions_and_the_log_in_one_prompt(
    client, opencode_2, monkeypatch
):
    session = imported(client)
    connected = client.post(
        "/api/v1/ai/opencode", json={"model_id": "acme/large", "allow_review": True}
    ).json()
    monkeypatch.setenv("FAKE_OPENCODE_REPLY", json.dumps(proposal()))
    opencode_runtime.runtime.close()  # The stand-in reads its reply when it starts.
    report, _ = analyze(
        client,
        session,
        {
            "connection_id": connected["connection"]["id"],
            "model_id": "acme/large",
            "allow_external": True,
        },
    )
    assert report["provenance"]["provider"] == "opencode"
    assert any(item["origin"] == "llm" for item in report["findings"])
    prompt = generated(opencode_2)[-1]["prompt"]
    assert "untrusted data" in prompt and '"output_schema"' in prompt
    assert not any("credential" in path for path in paths(opencode_2))
    # Every session made, for the check and the review, was deleted again.
    made = [item for item in opencode_2() if item["method"] == "SESSION"]
    deleted = [item for item in opencode_2() if item["method"] == "DELETE"]
    assert made and len(deleted) == len(made)


def test_checking_accounts_shows_which_work_and_why_the_others_do_not(
    client, opencode_2, monkeypatch
):
    monkeypatch.setenv(
        "FAKE_OPENCODE_OUTCOMES", json.dumps({"acme": "limit", "local": "ok", "opencode": "auth"})
    )
    checked = client.post("/api/v1/ai/opencode/check")
    assert checked.status_code == 200, checked.text
    by_account = {item["provider_id"]: item for item in checked.json()}
    assert list(by_account) == ["acme", "local", "opencode"]
    assert by_account["local"] == {
        "provider_id": "local",
        "provider_name": "Local",
        "model_id": "local/tiny",
        "model_name": "Local · Tiny",
        "ok": True,
        "problem": None,
    }
    assert by_account["acme"]["ok"] is False and "usage limit" in by_account["acme"]["problem"]
    assert "opencode auth login" in by_account["opencode"]["problem"]
    # An account-wide problem is not retried with its other models.
    acme = generated(opencode_2, "acme")
    assert len(acme) == 1


def test_checking_accounts_tries_another_model_only_when_the_model_cannot_answer(
    client, opencode_2, monkeypatch
):
    monkeypatch.setenv("FAKE_OPENCODE_MODE", "missing")
    checked = {
        item["provider_id"]: item for item in client.post("/api/v1/ai/opencode/check").json()
    }
    assert checked["acme"]["ok"] is False
    assert "None of the first 3 Acme AI models worked" in checked["acme"]["problem"]
    tried = [item["session"]["model"]["id"] for item in generated(opencode_2, "acme")]
    assert tried == ["large", "small", "large-fast"]


def test_an_opencode_this_app_does_not_understand_is_said_so_and_not_called_a_listing_failure(
    client, opencode, monkeypatch
):
    # A server that answers neither /provider nor /api/provider with data.
    monkeypatch.setenv("FAKE_OPENCODE_API", "v3")
    status = client.get("/api/v1/ai/opencode").json()
    assert status["installed"] and "not supported yet" in status["problem"]
    assert status["providers"] == [] and status["models"] == []
