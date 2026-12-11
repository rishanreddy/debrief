import base64
import hashlib
import json
import time
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from backend.app.services import ai_connections, ai_providers
from backend.app.services.ai_connections import ConnectionProblem
from backend.tests.model_server import bridge
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_analysis import imported

client = analysis_client


@pytest.fixture(scope="module")
def signing_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def begin(client):
    response = client.post("/api/v1/ai/chatgpt/start", json={})
    assert response.status_code == 200, response.text
    params = {
        key: value[0]
        for key, value in parse_qs(urlsplit(response.json()["authorization_url"]).query).items()
    }
    return params


def fake_auth(monkeypatch, key, params, *, nonce=None, audience="oaiapp_test", permission=True):
    claims = {
        "iss": ai_connections.AUTH,
        "aud": audience,
        "sub": "account-one",
        "nonce": nonce or params["nonce"],
        "email": "test@example.invalid",
        "exp": int(time.time()) + 3600,
    }
    encoded = jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test-key"})
    numbers = key.public_key().public_numbers()

    def integer(value):
        return (
            base64.urlsafe_b64encode(value.to_bytes((value.bit_length() + 7) // 8, "big"))
            .rstrip(b"=")
            .decode()
        )

    requests = []

    def handler(request):
        requests.append(request)
        if request.url.path.endswith("jwks.json"):
            return httpx.Response(
                200,
                json={
                    "keys": [
                        {
                            "kid": "test-key",
                            "kty": "RSA",
                            "alg": "RS256",
                            "use": "sig",
                            "n": integer(numbers.n),
                            "e": integer(numbers.e),
                        }
                    ]
                },
            )
        if request.url.path.endswith("openid-configuration"):
            return httpx.Response(
                200,
                json={"revocation_endpoint": ai_connections.AUTH + "/api/accounts/oauth/revoke"},
            )
        if request.url.path.endswith("revoke"):
            return httpx.Response(200)
        return httpx.Response(
            200,
            json={
                "access_token": "test-access",
                "refresh_token": "test-refresh",
                "id_token": encoded,
                "expires_in": 3600,
                "token_type": "Bearer",
                "scope": "openid profile email offline_access"
                + (" chatgpt.tokens.use.direct" if permission else ""),
            },
        )

    monkeypatch.setattr(
        ai_connections, "client", lambda: httpx.Client(transport=httpx.MockTransport(handler))
    )
    return requests


def complete(client, params, **extra):
    return client.get(
        "/oauth/chatgpt/callback",
        params={"state": params["state"], "code": "test-code", "client_id": "oaiapp_test", **extra},
        follow_redirects=False,
    )


def test_local_oauth_uses_pkce_validates_identity_and_keeps_credentials_off_the_api(
    client, monkeypatch, signing_key
):
    params = begin(client)
    assert params["client_id"] == "dynamic_agent_client"
    assert params["agent_name_hint"] == "Debrief"
    assert params["redirect_uri"] == "http://127.0.0.1:80/oauth/chatgpt/callback"
    state_id = hashlib.sha256(params["state"].encode()).hexdigest()
    private = client.app.state.ai_connections.vault.get("oauth:" + state_id)
    assert (
        base64.urlsafe_b64encode(hashlib.sha256(private["verifier"].encode()).digest())
        .rstrip(b"=")
        .decode()
        == params["code_challenge"]
    )
    requests = fake_auth(monkeypatch, signing_key, params)
    assert complete(client, params).status_code == 303
    accounts = client.get("/api/v1/ai/connections")
    assert "test-access" not in accounts.text and "test-refresh" not in accounts.text
    account = accounts.json()[0]
    assert account["state"] == "connected" and account["subject"] == "account-one"
    exchanged = parse_qs(requests[0].content.decode())
    assert exchanged["client_id"] == ["oaiapp_test"]
    assert exchanged["code_verifier"] == [private["verifier"]]
    replay = complete(client, params)
    assert replay.status_code == 303
    assert replay.headers["location"] == "/?ai=settings&ai_status=failed"
    new_sign_in = client.post(
        "/api/v1/ai/chatgpt/start", json={"connection_id": account["id"]}
    ).json()
    query = parse_qs(urlsplit(new_sign_in["authorization_url"]).query)
    assert query["client_id"] == ["oaiapp_test"]
    assert query["ext_agent_host_id"] == [params["ext_agent_host_id"]]
    assert "agent_name_hint" not in query and "id_token_hint" not in query


def test_signin_returns_to_the_same_log_and_rejects_unknown_logs(client, monkeypatch, signing_key):
    assert (
        client.post("/api/v1/ai/chatgpt/start", json={"session_id": str(uuid4())}).status_code
        == 404
    )
    session = imported(client)
    started = client.post("/api/v1/ai/chatgpt/start", json={"session_id": session})
    assert started.status_code == 200
    params = {
        key: value[0]
        for key, value in parse_qs(urlsplit(started.json()["authorization_url"]).query).items()
    }
    assert session not in started.text
    fake_auth(monkeypatch, signing_key, params)
    result = complete(client, params)
    assert result.status_code == 303
    location = urlsplit(result.headers["location"])
    assert not location.scheme and location.path == "/"
    assert parse_qs(location.query) == {
        "ai": ["connected"],
        "connection": [str(client.app.state.ai_connections.list()[0].id)],
        "log": [session],
    }
    assert "test-code" not in result.headers["location"]
    assert "test-access" not in result.headers["location"]


def test_cancelled_signin_returns_to_the_same_log_with_recovery(client):
    session = imported(client)
    started = client.post("/api/v1/ai/chatgpt/start", json={"session_id": session}).json()
    params = {
        key: value[0]
        for key, value in parse_qs(urlsplit(started["authorization_url"]).query).items()
    }
    result = complete(client, params, error="access_denied")
    assert result.status_code == 303
    assert result.headers["location"] == f"/?ai=settings&ai_status=cancelled&log={session}"
    assert "state=" not in result.headers["location"]


@pytest.mark.parametrize("failure", ["nonce", "audience", "state"])
def test_oauth_rejects_unrelated_identity_or_callback(client, monkeypatch, signing_key, failure):
    params = begin(client)
    fake_auth(
        monkeypatch,
        signing_key,
        params,
        nonce="wrong" if failure == "nonce" else None,
        audience="wrong" if failure == "audience" else "oaiapp_test",
    )
    if failure == "state":
        params["state"] = "unrelated"
    rejected = complete(client, params)
    assert rejected.status_code == 303
    assert rejected.headers["location"] == "/?ai=settings&ai_status=failed"
    assert not any(
        account["state"] == "connected" for account in client.get("/api/v1/ai/connections").json()
    )


def test_identity_signin_without_plan_permission_never_allows_inference(
    client, monkeypatch, signing_key
):
    params = begin(client)
    fake_auth(monkeypatch, signing_key, params, permission=False)
    assert complete(client, params).status_code == 303
    account = client.app.state.ai_connections.list()[0]
    assert account.state == "plan_disabled"
    with pytest.raises(ConnectionProblem):
        client.app.state.ai_connections.credential(account)


def test_signing_in_stores_the_permission_that_was_shown_beside_the_button(
    client, monkeypatch, signing_key
):
    for allowed in (False, True):
        started = client.post("/api/v1/ai/chatgpt/start", json={"allow_review": allowed}).json()
        params = {
            key: value[0]
            for key, value in parse_qs(urlsplit(started["authorization_url"]).query).items()
        }
        fake_auth(monkeypatch, signing_key, params)
        assert complete(client, params).status_code == 303
        newest = max(client.app.state.ai_connections.list(), key=lambda item: item.chosen_at)
        assert newest.review_allowed is allowed and newest.state == "connected"
        monkeypatch.setattr(
            ai_providers,
            "models",
            lambda *_: [ai_providers.AvailableModel(id="gpt-5.5", name="GPT")],
        )
        default = client.get("/api/v1/ai/default").json()
        assert default["connection"]["id"] == str(newest.id)
        assert default["state"] == ("ready" if allowed else "needs_permission")
        client.app.state.ai_connections.disconnect(str(newest.id))


def test_chatgpt_connections_get_plain_names_and_a_second_account_is_told_apart(
    client, monkeypatch, signing_key
):
    names = []
    for _ in range(2):
        params = begin(client)
        fake_auth(monkeypatch, signing_key, params)
        assert complete(client, params).status_code == 303
        names.append(max(client.app.state.ai_connections.list(), key=lambda a: a.chosen_at).name)
    assert names == ["ChatGPT plan", "ChatGPT plan · test@example.invalid"]


def test_signing_in_again_never_removes_permission_already_given(client, monkeypatch, signing_key):
    params = begin(client)
    fake_auth(monkeypatch, signing_key, params)
    complete(client, params)
    service = client.app.state.ai_connections
    account = service.list()[0]
    service.save(account.model_copy(update={"review_allowed": True}))
    again = client.post("/api/v1/ai/chatgpt/start", json={"connection_id": str(account.id)}).json()
    renewed = {
        key: value[0] for key, value in parse_qs(urlsplit(again["authorization_url"]).query).items()
    }
    fake_auth(monkeypatch, signing_key, renewed)
    assert complete(client, renewed).status_code == 303
    assert service.get(str(account.id)).review_allowed is True


def test_refresh_and_disconnect_use_the_issued_registration(client, monkeypatch, signing_key):
    params = begin(client)
    requests = fake_auth(monkeypatch, signing_key, params)
    assert complete(client, params).status_code == 303
    service = client.app.state.ai_connections
    account = service.list()[0]
    credentials = service.vault.get(str(account.id))
    credentials["expires_at"] = 0
    service.vault.put(str(account.id), credentials)
    assert service.credential(account) == "test-access"
    refreshed = parse_qs(requests[-1].content.decode())
    assert refreshed["grant_type"] == ["refresh_token"]
    assert refreshed["client_id"] == ["oaiapp_test"]
    assert "scope" not in refreshed
    result = service.disconnect(str(account.id))
    assert result.remote_revocation_confirmed
    assert str(account.id) not in service.vault.values
    assert service.get(str(account.id)).client_id == "oaiapp_test"
    assert service.get(str(account.id)).state == "signed_out"


def test_an_expired_sign_in_asks_to_sign_in_again_instead_of_reporting_a_failure(
    client, monkeypatch, signing_key
):
    params = begin(client)
    fake_auth(monkeypatch, signing_key, params)
    assert complete(client, params).status_code == 303
    service = client.app.state.ai_connections
    account = service.list()[0]
    credentials = service.vault.get(str(account.id))
    credentials["expires_at"] = 0
    service.vault.put(str(account.id), credentials)
    monkeypatch.setattr(
        ai_connections,
        "client",
        lambda: httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(400))),
    )
    value = client.get("/api/v1/ai/default").json()
    assert value["state"] == "needs_sign_in"
    assert value["connection"]["id"] == str(account.id)
    assert "Sign in to ChatGPT plan again" in value["message"]


def test_plan_inference_requires_a_terminal_completion_and_omits_unsupported_limits(
    client, monkeypatch, signing_key
):
    params = begin(client)
    fake_auth(monkeypatch, signing_key, params)
    assert complete(client, params).status_code == 303
    service = client.app.state.ai_connections
    account = service.list()[0]
    monkeypatch.setenv("OPENAI_BASE_URL", "https://untrusted.example/v1")
    captured = []
    completed = False

    def handler(request):
        assert request.url.host == "api.openai.com"
        captured.append(json.loads(request.content))
        content = 'data: {"type":"response.output_text.delta","delta":"{\\"findings\\":[]}"}\n\n'
        if completed:
            content += (
                'data: {"type":"response.completed","response":{"id":"test-response",'
                '"object":"response","created_at":0,"model":"test-plan-model",'
                '"status":"completed","output":[{"type":"message","id":"msg_test",'
                '"role":"assistant","status":"completed","content":[{"type":"output_text",'
                '"text":"{\\"findings\\":[]}","annotations":[]}]}]}}\n\n'
            )
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=content)

    bridge(monkeypatch, handler)
    with pytest.raises(ConnectionProblem, match="did not finish|unsupported reply"):
        ai_providers.discover(
            service,
            account,
            "test-plan-model",
            {"records": []},
            timeout=10,
            cancelled=lambda: False,
        )
    completed = True
    result = ai_providers.discover(
        service, account, "test-plan-model", {"records": []}, timeout=10, cancelled=lambda: False
    )
    assert result.findings == []
    for request in captured:
        assert request["stream"] is True and request["store"] is False
        assert "max_output_tokens" not in request and "temperature" not in request
