"""Readiness, security headers, error logging, local-only management, and headset measurements."""

from collections import namedtuple
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.routing import Route

from backend.app.main import create_app
from backend.app.services.headset_gate import ADMITTED


@pytest.fixture
def client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("DEBRIEF_HEADSET_HOST", "127.0.0.1")
    monkeypatch.setenv("DEBRIEF_HEADSET_PORT", "0")
    models = tmp_path / "models"
    (models / "robot").mkdir(parents=True)
    app = create_app(data_dir=tmp_path / "data", models_dir=models, start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as client:
        yield client


def check(**changes):
    value = {
        "seconds": 60,
        "refresh_hz": 72,
        "median_fps": 71.5,
        "p95_frame_ms": 15.2,
        "missed_frame_percent": 3.5,
        "draw_calls": 112,
        "triangles": 640000,
        "model_triangles": 3113904,
        "model_parts": 628,
        "view": "nearby",
        "quality": "balanced",
        "load_seconds": 41.2,
        "heap_mb": 910.5,
        "user_agent": "Quest 2",
    }
    return {**value, **changes}


def test_ready_reports_what_saved_data_needs(client):
    response = client.get("/api/ready")
    assert response.status_code == 200
    assert response.json()["status"] == "ready"
    assert response.json()["checks"] == {"database": "ok", "storage": "ok", "disk": "ok"}


def test_ready_says_not_ready_when_the_disk_is_nearly_full(client, monkeypatch):
    usage = namedtuple("usage", "total used free")
    monkeypatch.setattr(
        "backend.app.routes.diagnostics.shutil.disk_usage", lambda _: usage(9, 8, 1)
    )
    response = client.get("/api/ready")
    assert response.status_code == 503
    assert response.json()["status"] == "not_ready" and response.json()["checks"]["disk"] == "low"


def test_every_response_carries_the_security_headers(client):
    for path in ("/api/health", "/api/ready", "/models/catalog.json", "/missing"):
        headers = client.get(path).headers
        assert headers["x-content-type-options"] == "nosniff"
        assert headers["x-frame-options"] == "DENY"
        assert headers["referrer-policy"] == "no-referrer"
        assert headers["cross-origin-opener-policy"] == "same-origin"
        policy = headers["content-security-policy"]
        for rule in ("default-src 'self'", "object-src 'none'", "frame-ancestors 'none'"):
            assert rule in policy
        # WebAssembly decoders need wasm-unsafe-eval; running text as JavaScript stays forbidden.
        assert "'unsafe-eval'" not in policy and "'wasm-unsafe-eval'" in policy
        assert "strict-transport-security" not in headers


def test_an_unexpected_error_is_logged_and_does_not_leak_details(client):
    def boom(_request):
        raise RuntimeError("secret detail that must stay out of the response")

    client.app.router.routes.insert(0, Route("/api/boom", boom))
    quiet = TestClient(client.app, raise_server_exceptions=False, client=("127.0.0.1", 1))
    response = quiet.get("/api/boom")
    assert response.status_code == 500
    assert "secret detail" not in response.text and "debrief.log" in response.json()["detail"]
    log = (client.app.state.log_storage.directory / "debrief.log").read_text()
    assert "Unhandled error on GET /api/boom" in log and "RuntimeError" in log


def test_only_this_computer_can_manage_headset_access(client):
    remote = TestClient(client.app, base_url="http://192.168.1.20:8000", client=("192.168.1.20", 9))
    for method, path in [
        ("GET", "/api/v1/headset"),
        ("POST", "/api/v1/headset/enable"),
        ("POST", "/api/v1/headset/code"),
        ("POST", "/api/v1/headset/disable"),
        ("GET", "/api/v1/headset/checks"),
        ("GET", "/api/v1/headset/me"),
        ("GET", "/api/v1/headset/reports"),
    ]:
        assert remote.request(method, path).status_code == 403, path


def test_a_request_from_the_headset_door_cannot_reach_management_even_if_forwarded(client):
    async def through_the_door(scope, receive, send):
        await client.app({**scope, ADMITTED: "device"}, receive, send)

    door = TestClient(through_the_door, base_url="http://127.0.0.1", client=("192.168.1.20", 9))
    for method, path in [("GET", "/api/v1/headset"), ("POST", "/api/v1/headset/enable")]:
        response = door.request(method, path)
        assert response.status_code == 403 and "Only the computer" in response.json()["detail"]


def test_headset_measurements_are_validated_stored_and_capped(client):
    assert client.get("/api/v1/headset/checks").json() == []
    saved = client.post("/api/v1/headset/checks", json=check())
    assert saved.status_code == 201
    assert saved.json()["device"] == "This computer" and saved.json()["median_fps"] == 71.5
    for bad in (
        check(median_fps=-1),
        check(view="sideways"),
        check(seconds=0),
        check(missed_frame_percent=101),
        {**check(), "log_text": "robot data"},
    ):
        assert client.post("/api/v1/headset/checks", json=bad).status_code == 422
    for number in range(55):
        client.post("/api/v1/headset/checks", json=check(draw_calls=number))
    history = client.get("/api/v1/headset/checks").json()
    assert len(history) == 50 and history[0]["draw_calls"] == 54


def test_a_damaged_measurement_file_never_breaks_the_app(client):
    directory = client.app.state.log_storage.directory
    (directory / "headset-checks.json").write_text('{"not": "a list"}')
    assert client.get("/api/v1/headset/checks").json() == []
    (directory / "headset-checks.json").write_text("[1, {}, null]")
    assert client.get("/api/v1/headset/checks").json() == []
    (directory / "headset.json").write_text("not json")
    assert client.get("/api/v1/headset").json()["devices"] == []
