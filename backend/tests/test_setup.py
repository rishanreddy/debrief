import json

import httpx
import pytest

from backend.app.services import ai_providers
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_analysis import local_connection
from backend.tests.test_model_uploads import export

client = analysis_client


def test_first_run_progress_survives_another_client_and_completion_can_be_reopened(client):
    assert client.get("/api/v1/setup").json() == {"state": "setup", "step": "ai"}
    assert client.put("/api/v1/setup", json={"action": "robot"}).json()["step"] == "robot"
    assert client.get("/api/v1/setup").json()["step"] == "robot"
    saved = json.loads((client.app.state.log_storage.directory / "setup.json").read_text())
    assert saved == {"state": "setup", "step": "robot"}
    response = client.put("/api/v1/setup", json={"action": "skip"})
    assert response.json()["state"] == "complete" and response.json()["mode"] == "basic"
    assert client.get("/api/v1/setup").json() == response.json()
    assert client.put("/api/v1/setup", json={"action": "ai"}).json()["step"] == "ai"


def test_setup_with_cad_works_offline_and_enables_automatic_review_when_ai_is_ready(
    client, monkeypatch
):
    assert client.put("/api/v1/setup", json={"action": "finish"}).status_code == 409
    files = export(format="glb")
    uploaded = client.post("/api/v1/model-assets", files=files)
    assert uploaded.status_code == 201, uploaded.text
    basic = client.put("/api/v1/setup", json={"action": "finish"})
    assert basic.status_code == 200 and basic.json()["mode"] == "basic"
    assert client.get("/api/v1/setup").json() == basic.json()
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "local-model"}]})
            )
        ),
    )
    local_connection(client)
    response = client.put("/api/v1/setup", json={"action": "finish"})
    assert response.status_code == 200 and response.json()["mode"] == "automatic"
    assert client.get(uploaded.json()["model_url"]).content == files[0][1][1]
    # Setup never creates mappings or sends diagnostic data to a model.
    assert client.app.state.ai_connections.list()[0].usage_source == "local"


@pytest.mark.parametrize("content", ["not json", '{"state":"invalid"}'])
def test_damaged_setup_progress_does_not_block_saved_team_data(client, content):
    (client.app.state.log_storage.directory / "setup.json").write_text(content)
    assert client.get("/api/v1/setup").json() == {"state": "setup", "step": "ai"}
    assert client.get("/api/v1/sessions").status_code == 200


def test_setup_validates_actions_and_rejects_remote_access(client):
    assert client.put("/api/v1/setup", json={"action": "invented"}).status_code == 422
    assert (
        client.put(
            "/api/v1/setup", json={"action": "skip"}, headers={"Origin": "https://outside.example"}
        ).status_code
        == 403
    )
