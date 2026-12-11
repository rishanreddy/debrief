"""What a device on the network can reach through the headset door."""

import json

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.app.services.headset_gate import ADMITTED, COOKIE, HeadsetGate

ID = "123e4567-e89b-12d3-a456-426614174000"
PAIRED = {"Cookie": f"{COOKIE}=good"}

OPEN = [
    ("GET", "/headset"),
    ("GET", "/assets/index.js"),
    ("GET", "/vendor/fonts/Roboto-msdf.json"),
    ("GET", "/favicon.svg"),
    ("GET", "/theme.js"),
    ("GET", "/api/health"),
    ("GET", "/api/v1/headset/me"),
    ("POST", "/api/v1/headset/pair"),
]
READ_ONLY = [
    ("GET", "/api/v1/headset/reports"),
    ("GET", f"/api/v1/reports/{ID}"),
    ("GET", "/api/v1/robot-model"),
    ("GET", f"/api/v1/sessions/{ID}/revisions"),
    ("GET", f"/api/v1/model-assets/{ID}"),
    ("GET", f"/api/v1/model-assets/{ID}/files/robot.gltf"),
    ("GET", "/models/robot/robot.gltf"),
    ("GET", "/models/catalog.json"),
    ("GET", "/api/diagnostics"),
    ("GET", "/api/demo/scenarios"),
    ("POST", "/api/demo/scenario"),
    ("POST", "/api/demo/reset"),
    ("POST", "/api/v1/headset/checks"),
    ("POST", "/api/v1/headset/sign-out"),
    ("HEAD", "/api/v1/headset/reports"),
]
NEVER = [
    ("GET", "/api/v1/sessions"),
    ("GET", f"/api/v1/sessions/{ID}/signals"),
    ("GET", f"/api/v1/sessions/{ID}/records/1"),
    ("GET", f"/api/v1/sessions/{ID}/source"),
    ("GET", f"/api/v1/sessions/{ID}/series"),
    ("GET", f"/api/v1/reports/{ID}/export"),
    ("GET", f"/api/v1/reports/{ID}/reviews"),
    ("GET", "/api/v1/ai/connections"),
    ("GET", "/api/v1/ai/default"),
    ("GET", "/api/v1/setup"),
    ("GET", "/api/v1/model-assets/current"),
    ("GET", "/api/v1/headset"),
    ("GET", "/api/v1/headset/checks"),
    ("GET", "/oauth/chatgpt/callback"),
    ("GET", "/docs"),
    ("GET", "/openapi.json"),
    ("GET", "/anything-else"),
    ("POST", "/api/v1/sessions/sample"),
    ("POST", "/api/v1/sessions/import"),
    ("POST", f"/api/v1/sessions/{ID}/analyses"),
    ("POST", "/api/v1/ai/connect"),
    ("POST", "/api/v1/model-assets"),
    ("POST", "/api/v1/headset/enable"),
    ("POST", "/api/v1/headset/code"),
    ("PUT", "/api/v1/setup"),
    ("PUT", "/api/v1/ai/default"),
    ("DELETE", "/api/v1/model-assets/current"),
    ("DELETE", f"/api/v1/sessions/{ID}"),
    ("DELETE", f"/api/v1/headset/devices/{ID}"),
    ("POST", "/headset"),
    ("PUT", "/api/demo/reset"),
]


async def inner(scope, receive, send):
    body = json.dumps({"admitted": scope.get(ADMITTED), "path": scope["path"]}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": 200,
            "headers": [(b"content-type", b"application/json")],
        }
    )
    await send({"type": "http.response.body", "body": body})


def authenticate(cookie):
    return {"id": "device-1", "name": "Test"} if cookie == "good" else None


@pytest.fixture
def door():
    return TestClient(HeadsetGate(inner, authenticate), base_url="https://192.168.1.20:8443")


@pytest.mark.parametrize(("method", "path"), OPEN)
def test_anyone_on_the_network_can_load_the_page_but_is_not_a_paired_device(door, method, path):
    response = door.request(method, path)
    assert response.status_code == 200
    assert response.json()["admitted"] == ""


@pytest.mark.parametrize(("method", "path"), READ_ONLY)
def test_saved_data_needs_a_paired_headset(door, method, path):
    assert door.request(method, path).status_code == 401
    assert door.request(method, path, headers={"Cookie": f"{COOKIE}=forged"}).status_code == 401
    allowed = door.request(method, path, headers=PAIRED)
    assert allowed.status_code == 200
    if method != "HEAD":
        assert allowed.json()["admitted"] == "device-1"


@pytest.mark.parametrize(("method", "path"), NEVER)
def test_everything_else_is_closed_even_to_a_paired_headset(door, method, path):
    assert door.request(method, path).status_code == 404
    assert door.request(method, path, headers=PAIRED).status_code == 404


def test_the_front_door_leads_to_the_headset_page(door):
    response = door.get("/", follow_redirects=False)
    assert (response.status_code, response.headers["location"]) == (307, "/headset")


@pytest.mark.parametrize(
    ("host", "status"),
    [
        ("debrief.example.com", 421),
        ("8.8.8.8:8443", 421),
        ("evil.192.168.1.20.nip.io", 421),
        ("", 421),
        ("192.168.1.20:8443", 200),
        ("10.1.2.3", 200),
        ("localhost:8443", 200),
        ("[::1]:8443", 200),
    ],
)
def test_only_numeric_private_addresses_are_accepted_as_the_host(door, host, status):
    assert door.get("/api/health", headers={"Host": host}).status_code == status


@pytest.mark.parametrize(
    "path",
    [
        "/models/%2e%2e/team/secret.json",
        f"/api/v1/model-assets/{ID}/files/%2e%2e/%2e%2e/secret",
        "/models/robot/%00.gltf",
    ],
)
def test_paths_cannot_climb_out_of_the_allowed_folders(door, path):
    assert door.get(path, headers=PAIRED).status_code == 404


def test_a_page_on_another_site_cannot_act_for_the_headset(door):
    url = "/api/demo/reset"
    assert door.post(url, headers={**PAIRED, "Origin": "https://evil.example"}).status_code == 403
    assert door.post(url, headers={**PAIRED, "Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert door.post(url, headers={**PAIRED, "Sec-Fetch-Site": "same-site"}).status_code == 403
    same = {**PAIRED, "Origin": "https://192.168.1.20:8443", "Sec-Fetch-Site": "same-origin"}
    assert door.post(url, headers=same).status_code == 200


def test_large_posts_are_refused(door):
    big = door.post("/api/v1/headset/pair", content=b"x" * (64 * 1024 + 1))
    assert big.status_code == 413


def test_websockets_are_refused(door):
    with pytest.raises(WebSocketDisconnect) as refused, door.websocket_connect("/ws"):
        pass
    assert refused.value.code == 1008


def test_refusals_are_never_cached_or_sniffed(door):
    response = door.get("/api/v1/sessions")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
