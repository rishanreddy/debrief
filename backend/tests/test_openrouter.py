"""OpenRouter through its official SDK, checked against an in-memory stand-in for the service.

The SDK builds the requests, so these tests catch a mismatch between what the app assumes and what
the SDK really sends. No test here reaches the real service.
"""

import base64
import hashlib
import json
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from backend.app.services import ai_openrouter, ai_providers
from backend.app.services.ai_connections import ConnectionProblem
from backend.tests.model_server import bridge
from backend.tests.test_analysis import analyze, imported, proposal
from backend.tests.test_analysis import client as analysis_client

client = analysis_client


# One real entry from OpenRouter's public model list (November 2026), so the SDK's strict reading
# of the reply is exercised with the real shape.
TEMPLATE = {
    "id": "anthropic/claude-fable-5.2",
    "canonical_slug": "anthropic/claude-fable-5.2-20261109",
    "hugging_face_id": None,
    "name": "Anthropic: Claude Fable 5.2",
    "created": 1794253781,
    "description": "Template model for tests.",
    "context_length": 1000000,
    "architecture": {
        "modality": "text+image+file->text",
        "input_modalities": ["text", "image", "file"],
        "output_modalities": ["text"],
        "tokenizer": "Claude",
        "instruct_type": None,
    },
    "pricing": {"prompt": "0.000008", "completion": "0.00004"},
    "top_provider": {
        "context_length": 1000000,
        "max_completion_tokens": 128000,
        "is_moderated": True,
    },
    "per_request_limits": None,
    "supported_parameters": ["max_tokens", "response_format", "structured_outputs"],
    "default_parameters": {},
    "supported_voices": None,
    "knowledge_cutoff": None,
    "expiration_date": None,
    "links": {"details": "/api/v1/models/anthropic/claude-fable-5.2-20261109/endpoints"},
    "endpoints": ["/api/v1/chat/completions"],
}


def entry(
    identifier, *, context=128_000, parameters=("max_tokens", "structured_outputs"), name=None
):
    return {
        **TEMPLATE,
        "id": identifier,
        "name": name or identifier.title(),
        "context_length": context,
        "supported_parameters": list(parameters),
    }


CATALOG = [
    entry("acme/small:free", name="Acme: Small (free)"),
    entry("acme/large", name="Acme: Large"),
    entry("acme/short", context=8_000),
    entry("acme/plain", parameters=("max_tokens",)),
    entry("acme/large:batch"),
    entry("openrouter/auto", name="Auto Router"),
    entry("globex/medium", name="Globex: Medium"),
]


def reply(text='{"findings":[],"locations":[]}', finish="stop"):
    return {
        "id": "gen-test",
        "object": "chat.completion",
        "created": 1,
        "model": "acme/large",
        # OpenRouter names the upstream provider in every reply.
        "provider": "Acme",
        "system_fingerprint": None,
        "choices": [
            {"index": 0, "finish_reason": finish, "message": {"role": "assistant", "content": text}}
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }


@pytest.fixture
def openrouter(monkeypatch):
    """Serve OpenRouter from memory and record each request the app makes."""
    server = SimpleNamespace(
        sent=[],
        status={},
        free_tier=False,
        key="sk-or-granted",
        body=reply(),
        accepted="sk-or-test",
    )

    def handler(request):
        server.sent.append(request)
        path = request.url.path.removeprefix("/api/v1")
        failure = server.status.get(path)
        if failure:
            return httpx.Response(failure, json={"error": {"code": failure, "message": "test"}})
        if path == "/auth/keys":
            return httpx.Response(200, json={"key": server.key, "user_id": "user_test"})
        if path != "/models" and request.headers.get("authorization") not in (
            f"Bearer {server.accepted}",
            f"Bearer {server.key}",
        ):
            return httpx.Response(401, json={"error": {"code": 401, "message": "User not found."}})
        if path == "/key":
            return httpx.Response(
                200,
                json={
                    "data": {
                        "label": "test",
                        "limit": None,
                        "usage": 0,
                        "is_free_tier": server.free_tier,
                        "is_management_key": False,
                        "is_provisioning_key": False,
                        "limit_remaining": None,
                        "limit_reset": None,
                        "include_byok_in_limit": False,
                        "usage_daily": 0,
                        "usage_weekly": 0,
                        "usage_monthly": 0,
                        "byok_usage": 0,
                        "byok_usage_daily": 0,
                        "byok_usage_weekly": 0,
                        "byok_usage_monthly": 0,
                        "creator_user_id": None,
                        "allowed_data_regions": ["global"],
                        "budgets": [],
                        "effective_budget": None,
                        "free_model_daily_requests": {"limit": 50, "remaining": 50, "used": 0},
                        "organization_id": None,
                        "rate_limit": {"interval": "10s", "note": "test", "requests": 20},
                        "workspace_id": None,
                    }
                },
            )
        if path == "/models":
            return httpx.Response(
                200,
                json={"data": CATALOG, "total_count": len(CATALOG), "links": {"next": None}},
            )
        return httpx.Response(200, json=server.body)

    monkeypatch.setattr(
        ai_openrouter, "transport", lambda: httpx.Client(transport=httpx.MockTransport(handler))
    )

    bridge(monkeypatch, handler)
    return server


CONNECTION = SimpleNamespace(provider="openrouter", usage_source="api", endpoint=None)
CONNECTIONS = SimpleNamespace(credential=lambda _: "sk-or-test")


def review():
    return ai_providers.discover(
        CONNECTIONS, CONNECTION, "acme/large", {"records": []}, timeout=10, cancelled=lambda: False
    )


def test_the_key_is_checked_and_only_models_that_can_review_a_log_are_offered(openrouter):
    found = ai_providers.models_for_token(CONNECTION, "sk-or-test")
    # Too small, no structured output, routers, and batch variants are left out. Paid accounts
    # see paid models first, with free ones after.
    assert [item.id for item in found] == ["acme/large", "globex/medium", "acme/small:free"]
    assert [item.name for item in found][:1] == ["Acme: Large"]
    key, listing = openrouter.sent
    assert key.url.path == "/api/v1/key" and key.url.host == "openrouter.ai"
    assert key.headers["authorization"] == "Bearer sk-or-test"
    assert listing.url.path == "/api/v1/models"
    assert parse_qs(listing.url.query.decode())["sort"] == ["top-weekly"]


def test_an_account_that_never_added_credit_is_offered_its_free_models_first(openrouter):
    openrouter.free_tier = True
    found = ai_providers.models_for_token(CONNECTION, "sk-or-test")
    assert [item.id for item in found] == ["acme/small:free", "acme/large", "globex/medium"]


def test_a_key_whose_account_details_cannot_be_read_still_works(monkeypatch, openrouter):
    """The SDK reads the key's details strictly. A change on OpenRouter's side must not lock out a
    key the service accepted."""
    real = httpx.MockTransport(lambda request: httpx.Response(200, json={"data": {"label": "x"}}))
    sent = []

    def handler(request):
        sent.append(request.url.path)
        if request.url.path.endswith("/key"):
            return real.handler(request)
        return httpx.Response(
            200,
            json={"data": CATALOG, "total_count": len(CATALOG), "links": {"next": None}},
        )

    monkeypatch.setattr(
        ai_openrouter, "transport", lambda: httpx.Client(transport=httpx.MockTransport(handler))
    )
    found = ai_providers.models_for_token(CONNECTION, "sk-or-test")
    assert [item.id for item in found][:1] == ["acme/large"] and "/api/v1/key" in sent


def test_a_rejected_key_is_reported_even_though_the_model_list_is_public(openrouter):
    with pytest.raises(ConnectionProblem, match="rejected this connection"):
        ai_providers.models_for_token(CONNECTION, "sk-or-wrong")
    assert [item.url.path for item in openrouter.sent] == ["/api/v1/key"]


def test_a_review_asks_for_the_findings_schema_and_only_providers_that_honour_it(openrouter):
    assert review().findings == []
    (request,) = openrouter.sent
    body = json.loads(request.content)
    assert request.url.path == "/api/v1/chat/completions" and request.method == "POST"
    assert body["model"] == "acme/large" and not body.get("stream")
    assert body["max_tokens"] == ai_providers.OPENROUTER_REPLY_TOKENS
    assert body["provider"] == {"require_parameters": True}
    assert body["response_format"]["type"] == "json_schema"
    assert body["response_format"]["json_schema"]["strict"] is True
    assert [message["role"] for message in body["messages"]] == ["system", "user"]
    assert "untrusted data" in body["messages"][0]["content"]


def test_a_json_reply_wrapped_in_a_markdown_fence_is_still_read(openrouter):
    openrouter.body = reply('```json\n{"findings":[],"locations":[]}\n```')
    assert review().findings == []


@pytest.mark.parametrize("finish", ["length", "content_filter", "error"])
def test_a_reply_that_did_not_finish_is_not_trusted(openrouter, finish):
    openrouter.body = reply('{"findings":[]', finish)
    with pytest.raises(ConnectionProblem, match="did not finish|declined|unsupported reply"):
        review()


def test_a_reply_that_is_not_the_requested_shape_is_rejected(openrouter):
    openrouter.body = reply('{"findings":"none"}')
    with pytest.raises(ConnectionProblem, match="unsupported reply"):
        review()


@pytest.mark.parametrize(
    ("status", "message"),
    [
        (401, "rejected this connection"),
        (402, "no credit for this model"),
        (404, "no provider for this model"),
        (400, "could not use this model"),
        (429, "usage limit"),
        (503, "unavailable"),
    ],
)
def test_provider_problems_say_what_to_do_without_echoing_the_reply(openrouter, status, message):
    openrouter.status["/chat/completions"] = status
    with pytest.raises(ConnectionProblem, match=message) as caught:
        review()
    assert "test" not in str(caught.value).replace("this model", "")


def test_an_unreachable_service_is_reported_as_a_connection_problem(monkeypatch):
    def refuse(request):
        raise httpx.ConnectError("refused", request=request)

    monkeypatch.setattr(
        ai_openrouter, "transport", lambda: httpx.Client(transport=httpx.MockTransport(refuse))
    )
    with pytest.raises(ConnectionProblem, match="could not be reached"):
        ai_providers.models_for_token(CONNECTION, "sk-or-test")


def test_an_api_key_connects_after_the_account_is_checked_and_reviews_logs(client, openrouter):
    refused = client.post(
        "/api/v1/ai/connect",
        json={"name": "OpenRouter", "provider": "openrouter", "api_key": "sk-or-wrong"},
    )
    assert refused.status_code == 422 or "rejected" in refused.text
    assert client.get("/api/v1/ai/connections").json() == []

    connected = client.post(
        "/api/v1/ai/connect",
        json={
            "name": "OpenRouter",
            "provider": "openrouter",
            "api_key": "sk-or-test",
            "allow_review": True,
        },
    )
    assert connected.status_code == 201, connected.text
    assert connected.json()["state"] == "ready" and connected.json()["model_id"] == "acme/large"
    assert "sk-or-test" not in client.get("/api/v1/ai/connections").text

    session = imported(client)
    openrouter.sent.clear()
    openrouter.body = reply(json.dumps(proposal()))
    report, _ = analyze(
        client,
        session,
        {
            "connection_id": connected.json()["connection"]["id"],
            "model_id": connected.json()["model_id"],
            "allow_external": True,
        },
    )
    findings = [item for item in report["findings"] if item["origin"] == "llm"]
    assert len(findings) == 1 and findings[0]["evidence"][0]["ordinal"] == 4
    assert report["provenance"]["model_id"] == "acme/large"
    chat = [item for item in openrouter.sent if item.url.path.endswith("/chat/completions")]
    assert chat and chat[0].headers["authorization"] == "Bearer sk-or-test"


def sign_in(client, openrouter, **extra):
    started = client.post("/api/v1/ai/openrouter/start", json={"allow_review": True, **extra})
    assert started.status_code == 200, started.text
    url = urlsplit(started.json()["authorization_url"])
    query = {key: value[0] for key, value in parse_qs(url.query).items()}
    return url, query


def test_signing_in_uses_pkce_and_stores_the_granted_key_only_in_the_keychain(client, openrouter):
    url, query = sign_in(client, openrouter)
    assert (url.scheme, url.netloc, url.path) == ("https", "openrouter.ai", "/auth")
    assert query["code_challenge_method"] == "S256"
    callback = urlsplit(query["callback_url"])
    assert callback.netloc.startswith("127.0.0.1:") and callback.path.startswith(
        "/oauth/openrouter/callback/"
    )
    assert callback.query == ""

    done = client.get(callback.path, params={"code": "one-time-code"}, follow_redirects=False)
    assert done.status_code == 303 and done.headers["location"].startswith("/?ai=connected")
    exchange = next(item for item in openrouter.sent if item.url.path == "/api/v1/auth/keys")
    body = json.loads(exchange.content)
    assert body["code"] == "one-time-code" and body["code_challenge_method"] == "S256"
    # The verifier only the app knows must match the challenge sent to OpenRouter.
    digest = hashlib.sha256(body["code_verifier"].encode()).digest()
    assert base64.urlsafe_b64encode(digest).rstrip(b"=").decode() == query["code_challenge"]

    (account,) = client.get("/api/v1/ai/connections").json()
    assert account["provider"] == "openrouter" and account["review_allowed"] is True
    assert openrouter.key not in client.get("/api/v1/ai/connections").text
    assert (
        client.app.state.ai_connections.credential(
            client.app.state.ai_connections.get(account["id"])
        )
        == openrouter.key
    )
    assert client.get("/api/v1/ai/default").json()["state"] == "ready"

    # The code is single use: replaying the callback does nothing.
    replay = client.get(callback.path, params={"code": "one-time-code"}, follow_redirects=False)
    assert "ai_status=failed" in replay.headers["location"]
    assert len(client.get("/api/v1/ai/connections").json()) == 1


def test_desktop_sign_in_tells_the_user_to_return_to_the_app(client, openrouter):
    client.app.state.desktop_sign_in = True
    _, query = sign_in(client, openrouter)
    callback = urlsplit(query["callback_url"]).path
    result = client.get(callback, params={"code": "one-time-code"}, follow_redirects=False)
    assert result.status_code == 200
    assert "Return to the Debrief app to continue." in result.text
    assert "one-time-code" not in result.text and openrouter.key not in result.text
    assert result.headers["cache-control"] == "no-store"
    assert client.get("/api/v1/ai/default").json()["state"] == "ready"


def test_signing_in_again_replaces_the_key_of_the_one_openrouter_connection(client, openrouter):
    for key in ("sk-or-first", "sk-or-second"):
        openrouter.key = key
        _, query = sign_in(client, openrouter)
        path = urlsplit(query["callback_url"]).path
        client.get(path, params={"code": "code"}, follow_redirects=False)
    (account,) = client.get("/api/v1/ai/connections").json()
    service = client.app.state.ai_connections
    assert service.credential(service.get(account["id"])) == "sk-or-second"


def test_cancelling_or_a_bad_state_saves_nothing_and_says_so(client, openrouter):
    _, query = sign_in(client, openrouter)
    path = urlsplit(query["callback_url"]).path
    cancelled = client.get(path, params={"error": "access_denied"}, follow_redirects=False)
    assert "ai_status=cancelled" in cancelled.headers["location"]
    unknown = client.get(
        "/oauth/openrouter/callback/not-a-real-attempt-state",
        params={"code": "code"},
        follow_redirects=False,
    )
    assert "ai_status=failed" in unknown.headers["location"]
    assert client.get("/api/v1/ai/connections").json() == []


def test_a_refused_code_is_a_sign_in_problem_not_a_model_problem(client, openrouter):
    _, query = sign_in(client, openrouter)
    openrouter.status["/auth/keys"] = 400
    state = urlsplit(query["callback_url"]).path.rsplit("/", 1)[1]
    with pytest.raises(ConnectionProblem, match="could not finish sign-in"):
        ai_openrouter.finish(client.app.state.ai_connections, state, "bad", None)


def test_a_code_that_does_not_exchange_saves_nothing(client, openrouter):
    _, query = sign_in(client, openrouter)
    openrouter.status["/auth/keys"] = 403
    failed = client.get(
        urlsplit(query["callback_url"]).path, params={"code": "bad"}, follow_redirects=False
    )
    assert "ai_status=failed" in failed.headers["location"]
    assert client.get("/api/v1/ai/connections").json() == []


def test_signing_in_returns_to_the_log_that_was_open_and_rejects_unknown_logs(client, openrouter):
    session = imported(client)
    _, query = sign_in(client, openrouter, session_id=session)
    done = client.get(
        urlsplit(query["callback_url"]).path, params={"code": "code"}, follow_redirects=False
    )
    assert done.headers["location"].endswith(f"&log={session}")
    missing = client.post(
        "/api/v1/ai/openrouter/start",
        json={"session_id": "00000000-0000-4000-8000-000000000000"},
    )
    assert missing.status_code == 404
