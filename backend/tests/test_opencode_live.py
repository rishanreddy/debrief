"""Debrief's OpenCode 2.x requests, checked against the API the installed OpenCode describes.

Opt in with DEBRIEF_OPENCODE_LIVE=1 on a computer with OpenCode 2.x. It starts Debrief's private
OpenCode server, lists what is signed in, and reads the server's own OpenAPI description. Nothing
is generated, so no account is charged, and no sign-in is ever read.
"""

import os
import shutil

import pytest

from backend.app.services import opencode_runtime

pytestmark = pytest.mark.skipif(
    os.getenv("DEBRIEF_OPENCODE_LIVE") != "1" or shutil.which("opencode") is None,
    reason="Set DEBRIEF_OPENCODE_LIVE=1 with OpenCode installed to check the real server.",
)


@pytest.fixture
def server(monkeypatch):
    # The other tests point Debrief at a missing program; this one uses the real one.
    monkeypatch.delenv("DEBRIEF_OPENCODE_BINARY", raising=False)
    http, _ = opencode_runtime.runtime.start()
    if opencode_runtime.runtime.detect(http) != "v2":
        pytest.skip("The installed OpenCode is 1.x.")
    yield http
    opencode_runtime.runtime.close()


def body(spec: dict, path: str, method: str) -> dict:
    operation = spec["paths"][path][method]
    return operation["requestBody"]["content"]["application/json"]["schema"]["properties"]


def test_the_routes_and_fields_debrief_sends_exist(server):
    spec = server.get("/openapi.json").json()
    for path, method in [
        ("/api/provider", "get"),
        ("/api/model", "get"),
        ("/api/model/default", "get"),
        ("/api/integration", "get"),
        ("/api/session/{sessionID}", "delete"),
    ]:
        assert method in spec["paths"][path], (method, path)
    assert {"model", "location", "permissions", "title"} <= set(body(spec, "/api/session", "post"))
    assert "prompt" in body(spec, "/api/session/{sessionID}/generate", "post")
    reference = spec["components"]["schemas"]["Model.Ref"]["properties"]
    assert {"id", "providerID"} <= set(reference)
    effects = spec["components"]["schemas"]["Permission.Effect"]["enum"]
    assert "deny" in effects


def test_listed_models_have_their_own_ids(server):
    models = opencode_runtime.runtime.models()
    assert len({model.id for model in models}) == len(models)
