"""A real HTTPS listener: pair a headset with the code, then read, and nothing more."""

import ssl
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.import_worker import process_one
from backend.app.main import create_app
from backend.app.services.analysis_engine import process_analysis

QUEST_2 = "Mozilla/5.0 (X11; Linux x86_64; Quest 2) OculusBrowser/41.0 VR Safari/537.36"


@pytest.fixture
def client(tmp_path: Path, monkeypatch):
    # Tests listen on this computer only, on a port the system picks.
    monkeypatch.setenv("DEBRIEF_HEADSET_HOST", "127.0.0.1")
    monkeypatch.setenv("DEBRIEF_HEADSET_PORT", "0")
    models = tmp_path / "models"
    (models / "robot").mkdir(parents=True)
    (models / "robot" / "robot.gltf").write_text('{"asset": {"version": "2.0"}}')
    app = create_app(data_dir=tmp_path / "data", models_dir=models, start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as client:
        yield client


def saved_report(client) -> dict:
    session = client.post("/api/v1/sessions/sample").json()["id"]
    process_one(client.app.state.log_storage)
    job = client.post(
        f"/api/v1/sessions/{session}/analyses", json={}, headers={"Idempotency-Key": "first"}
    ).json()
    process_analysis(client.app.state.analysis_storage, connections=client.app.state.ai_connections)
    done = client.get(f"/api/v1/jobs/{job['id']}").json()
    return client.get(f"/api/v1/reports/{done['report_id']}").json()


def trusting(client) -> ssl.SSLContext:
    """Trust exactly the certificate this computer made, as a person does once on the headset."""
    certificate = client.app.state.log_storage.directory / "headset" / "server.pem"
    return ssl.create_default_context(cafile=str(certificate))


def test_a_headset_pairs_with_the_code_and_can_only_read(client):
    report = saved_report(client)
    assert client.get("/api/v1/headset").json()["enabled"] is False
    status = client.post("/api/v1/headset/enable").json()
    assert status["enabled"] and status["problem"] is None
    code, url = status["pairing"]["code"], status["addresses"][0]
    assert len(code.replace(" ", "")) == 6 and url.startswith("https://127.0.0.1:")
    with httpx.Client(base_url=url, verify=trusting(client)) as headset:
        assert headset.get("/api/v1/headset/me").json()["paired"] is False
        assert headset.get(f"/api/v1/reports/{report['id']}").status_code == 401
        assert headset.get("/models/robot/robot.gltf").status_code == 401

        bad = "000 000" if code != "000 000" else "111 111"
        refused = headset.post("/api/v1/headset/pair", json={"code": bad})
        assert refused.status_code == 403 and "4 tries left" in refused.json()["detail"]

        paired = headset.post(
            "/api/v1/headset/pair", json={"code": code}, headers={"User-Agent": QUEST_2}
        )
        assert paired.status_code == 204
        cookie = paired.headers["set-cookie"].lower()
        assert all(flag in cookie for flag in ("httponly", "secure", "samesite=strict"))

        me = headset.get("/api/v1/headset/me").json()
        assert me == {"paired": True, "name": "Meta Quest 2", "local": False}
        assert [item["id"] for item in headset.get("/api/v1/headset/reports").json()] == [
            report["id"]
        ]
        assert headset.get(f"/api/v1/reports/{report['id']}").json()["id"] == report["id"]
        assert headset.get("/models/robot/robot.gltf").status_code == 200
        assert headset.get("/api/v1/robot-model").status_code == 200

        for path in (
            "/api/v1/sessions",
            "/api/v1/ai/connections",
            "/api/v1/setup",
            "/api/v1/headset",
        ):
            assert headset.get(path).status_code == 404, path
        for path in ("/api/v1/sessions/sample", "/api/v1/headset/enable", "/api/v1/ai/connect"):
            assert headset.post(path).status_code == 404, path
        evil = {"Origin": "https://evil.example"}
        assert headset.post("/api/demo/reset", headers=evil).status_code == 403
        assert headset.get("/", follow_redirects=False).headers["location"] == "/headset"

        replies = headset.get("/api/health")
        assert "frame-ancestors 'none'" in replies.headers["content-security-policy"]
        assert "strict-transport-security" not in replies.headers

        listed = client.get("/api/v1/headset").json()["devices"]
        assert [device["name"] for device in listed] == ["Meta Quest 2"]
        assert client.delete(f"/api/v1/headset/devices/{listed[0]['id']}").status_code == 204
        assert headset.get("/api/v1/headset/reports").status_code == 401


def test_a_new_code_replaces_the_old_one_and_pairing_needs_headset_access_on(client):
    assert client.post("/api/v1/headset/code").status_code == 409
    first = client.post("/api/v1/headset/enable").json()["pairing"]["code"]
    second = client.post("/api/v1/headset/code").json()["pairing"]["code"]
    url = client.get("/api/v1/headset").json()["addresses"][0]
    with httpx.Client(base_url=url, verify=trusting(client)) as headset:
        if first != second:
            assert headset.post("/api/v1/headset/pair", json={"code": first}).status_code == 403
        assert headset.post("/api/v1/headset/pair", json={"code": second}).status_code == 204


def test_turning_headset_access_off_closes_the_port_but_keeps_pairings(client):
    status = client.post("/api/v1/headset/enable").json()
    url, code = status["addresses"][0], status["pairing"]["code"]
    context = trusting(client)
    with httpx.Client(base_url=url, verify=context) as headset:
        assert headset.post("/api/v1/headset/pair", json={"code": code}).status_code == 204
    off = client.post("/api/v1/headset/disable").json()
    assert off["enabled"] is False and off["addresses"] == [] and off["pairing"] is None
    assert len(off["devices"]) == 1
    with pytest.raises(httpx.TransportError):
        httpx.get(f"{url}/api/health", verify=context, timeout=2)
    again = client.post("/api/v1/headset/enable").json()
    assert again["enabled"] and len(again["devices"]) == 1


def test_this_computer_does_not_need_pairing(client):
    assert client.get("/api/v1/headset/me").json() == {
        "paired": True,
        "name": "This computer",
        "local": True,
    }
    assert client.post("/api/v1/headset/pair", json={"code": "123 456"}).status_code == 409


def test_the_report_list_names_the_cad_to_open(client, monkeypatch):
    saved_report(client)
    assert client.get("/api/v1/headset/reports").json()[0]["model_asset_id"] is None
    asset = uuid4()
    monkeypatch.setattr(
        "backend.app.routes.headset.current_asset", lambda _directory: SimpleNamespace(id=asset)
    )
    assert client.get("/api/v1/headset/reports").json()[0]["model_asset_id"] == str(asset)


def test_only_the_robot_export_is_served_never_the_private_folders_beside_it(client, tmp_path):
    """The models folder may sit beside the saved logs and the key; only the model is served."""
    models = tmp_path / "models"
    (models / "component-map.json").write_text("{}")
    (models / "diagnostics").mkdir()
    (models / "diagnostics" / "robodiag.sqlite3").write_text("private database")
    (models / "private.txt").write_text("private")
    wanted = {
        "/models/robot/robot.gltf": 200,
        "/models/component-map.json": 200,
        "/models/diagnostics/robodiag.sqlite3": 404,
        "/models/private.txt": 404,
        "/models/robot/../private.txt": 404,
        "/models/diagnostics": 404,
    }
    for path, status in wanted.items():
        assert client.get(path).status_code == status, path
    start = client.post("/api/v1/headset/enable").json()
    with httpx.Client(base_url=start["addresses"][0], verify=trusting(client)) as headset:
        headset.post("/api/v1/headset/pair", json={"code": start["pairing"]["code"]})
        for path, status in wanted.items():
            assert headset.get(path).status_code == status, path
        key = client.app.state.log_storage.directory / "headset" / "server-key.pem"
        assert key.is_file()
        assert headset.get("/models/diagnostics/headset/server-key.pem").status_code == 404


def test_the_report_list_leaves_out_findings_set_aside_on_the_computer(client):
    report = saved_report(client)
    listed = client.get("/api/v1/headset/reports").json()[0]
    assert listed["dismissed_findings"] == [] and listed["findings"] == len(report["findings"])
    finding = report["findings"][0]["id"]
    root = f"/api/v1/reports/{report['id']}/findings/{finding}/reviews"
    client.post(root, json={"status": "dismissed"})
    listed = client.get("/api/v1/headset/reports").json()[0]
    assert listed["dismissed_findings"] == [finding]
    assert listed["findings"] == len(report["findings"]) - 1
    client.post(root, json={"status": "confirmed"})
    assert client.get("/api/v1/headset/reports").json()[0]["dismissed_findings"] == []
