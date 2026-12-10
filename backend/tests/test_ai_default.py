"""Debrief chooses the connection and model; people only grant permission once."""

import httpx
import pytest

from backend.app.ai_models import AvailableModel
from backend.app.services import ai_providers
from backend.app.services.ai_connections import ConnectionProblem
from backend.tests.model_server import bridge
from backend.tests.test_analysis import client as analysis_client

client = analysis_client


def models(*identifiers):
    return [AvailableModel(id=item, name=item) for item in identifiers]


def ranked(provider, *identifiers):
    return [item.id for item in ai_providers.rank_models(provider, models(*identifiers))]


def test_hosted_catalogs_hide_non_chat_models_and_start_with_a_full_size_current_model():
    order = ranked(
        "openai",
        "text-embedding-3-large",
        "whisper-1",
        "dall-e-3",
        "gpt-image-1",
        "tts-1",
        "omni-moderation-latest",
        "gpt-4o-audio-preview",
        "gpt-3.5-turbo-instruct",
        "gpt-4o-search-preview",
        "gpt-4.1",
        "o3",
        "gpt-5.5-pro",
        "gpt-5.5-nano",
        "gpt-5.5-mini",
        "gpt-5.5",
        "gpt-5-codex",
        "gpt-4o-2024-08-06",
    )
    assert order == [
        "gpt-5.5",
        "gpt-5.5-mini",
        "gpt-5.5-pro",
        "gpt-4.1",
        "gpt-4o-2024-08-06",
        "o3",
        "gpt-5.5-nano",
        "gpt-5-codex",
    ]


def test_dated_and_family_names_rank_across_providers():
    assert ranked(
        "anthropic",
        "claude-haiku-4-5-20251001",
        "claude-opus-5-5",
        "claude-fable-5-1",
        "claude-sonnet-5-5",
    ) == ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1", "claude-haiku-4-5-20251001"]
    assert ranked(
        "gemini",
        "gemma-3-27b-it",
        "gemini-2.5-flash-lite",
        "gemini-3-pro-preview",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
    ) == [
        "gemini-2.5-flash",
        "gemini-2.5-pro",
        "gemini-3-pro-preview",
        "gemini-2.5-flash-lite",
        "gemma-3-27b-it",
    ]


def test_local_servers_keep_their_own_order_and_never_offer_embedding_models():
    assert ranked("ollama", "zeta", "nomic-embed-text", "alpha") == ["zeta", "alpha"]
    # A catalog that would otherwise be empty is shown rather than hidden.
    assert ranked("openai", "text-embedding-3-large") == []
    assert ranked("compatible", "nomic-embed-text") == []


def test_local_models_are_chosen_by_what_they_can_do_not_only_by_name():
    listing = {
        "models": [
            {"name": "reasoner:9b", "capabilities": ["completion", "thinking"]},
            {"name": "searcher", "capabilities": ["embedding"]},
            {"name": "chat:4b", "capabilities": ["completion", "tools"]},
            {"name": "plain-old-server"},
            {"name": "also-chat", "capabilities": ["completion"]},
            {"name": "nomic-embed-text"},
            {"capabilities": ["completion"]},
            "unexpected",
        ]
    }
    assert [item.id for item in ai_providers.ollama_models(listing)] == [
        "chat:4b",
        "plain-old-server",
        "also-chat",
        "reasoner:9b",
    ]
    assert ai_providers.ollama_models({"models": "unexpected"}) == []
    assert ai_providers.ollama_models(["unexpected"]) == []


def api_account(client, **extra):
    response = client.post(
        "/api/v1/ai/connections",
        json={"provider": "openai", "name": "API account", "api_key": "synthetic-key", **extra},
    )
    assert response.status_code == 201, response.text
    return response.json()


def provide(monkeypatch, *identifiers):
    calls = []

    def listing(*_):
        calls.append("models")
        return ai_providers.rank_models("openai", models(*identifiers))

    monkeypatch.setattr(ai_providers, "models", listing)
    monkeypatch.setattr(ai_providers, "models_for_token", listing)
    return calls


def test_nothing_connected_asks_for_one_connection(client):
    value = client.get("/api/v1/ai/default").json()
    assert value["state"] == "needs_connection" and value["connection"] is None


def test_an_external_provider_needs_permission_once_then_everything_is_automatic(
    client, monkeypatch
):
    provide(monkeypatch, "gpt-4.1", "gpt-5.5", "text-embedding-3-large")
    account = api_account(client)
    waiting = client.get("/api/v1/ai/default").json()
    assert waiting["state"] == "needs_permission"
    assert waiting["connection"]["id"] == account["id"]
    assert waiting["model_id"] == "gpt-5.5"
    allowed = client.put(
        "/api/v1/ai/default", json={"connection_id": account["id"], "allow_review": True}
    ).json()
    assert allowed["state"] == "ready" and allowed["model_id"] == "gpt-5.5"
    assert allowed["connection"]["review_allowed"] is True
    # Permission is stored with the connection, not decided again for each log.
    assert client.get("/api/v1/ai/default").json()["state"] == "ready"


def test_permission_given_while_connecting_makes_the_connection_ready_immediately(
    client, monkeypatch
):
    provide(monkeypatch, "gpt-5.5")
    api_account(client, allow_review=True)
    assert client.get("/api/v1/ai/default").json()["state"] == "ready"


@pytest.mark.parametrize("allowed", [False, True])
def test_checked_connection_uses_its_own_catalog_and_preserves_permission(
    client, monkeypatch, allowed
):
    calls = provide(monkeypatch, "gpt-5.5", "gpt-4.1")
    response = client.post(
        "/api/v1/ai/connect",
        json={
            "name": "Checked account",
            "provider": "openai",
            "api_key": "private-check-key",
            "allow_review": allowed,
        },
    )
    assert response.status_code == 201
    value = response.json()
    assert value["state"] == ("ready" if allowed else "needs_permission")
    assert value["model_id"] == "gpt-5.5"
    assert value["connection"]["name"] == "Checked account"
    assert "private-check-key" not in response.text
    assert client.get("/api/v1/ai/default").json()["connection"]["id"] == value["connection"]["id"]
    assert calls == ["models"]


def test_a_failed_check_removes_the_attempt_and_preserves_a_working_account(client, monkeypatch):
    provide(monkeypatch, "gpt-5.5")
    working = api_account(client, allow_review=True)
    assert client.get("/api/v1/ai/default").json()["state"] == "ready"

    def rejected(*_):
        raise ConnectionProblem("This key was rejected. Check the key and try again.")

    monkeypatch.setattr(ai_providers, "models", rejected)
    monkeypatch.setattr(ai_providers, "models_for_token", rejected)
    response = client.post(
        "/api/v1/ai/connect",
        json={
            "name": "Failed attempt",
            "provider": "openai",
            "api_key": "rejected-private-key",
            "allow_review": True,
        },
    )
    assert response.status_code == 400
    assert "key was rejected" in response.json()["detail"]
    assert [item["id"] for item in client.get("/api/v1/ai/connections").json()] == [working["id"]]
    assert client.get("/api/v1/ai/default").json()["connection"]["id"] == working["id"]
    assert all(
        secret.get("api_key") != "rejected-private-key"
        for secret in client.app.state.ai_connections.vault.values.values()
    )


def test_an_empty_catalog_is_not_saved_as_a_working_connection(client, monkeypatch):
    provide(monkeypatch)
    response = client.post(
        "/api/v1/ai/connect",
        json={
            "name": "Empty account",
            "provider": "openai",
            "api_key": "private-empty-key",
            "allow_review": True,
        },
    )
    assert response.status_code == 400
    assert "No chat models" in response.json()["detail"]
    assert client.get("/api/v1/ai/connections").json() == []
    assert client.app.state.ai_connections.vault.values == {}
    assert client.app.state.ai_connections.catalogs == {}


def test_a_keyless_custom_server_can_be_checked_used_and_disconnected_without_a_keychain(
    client, monkeypatch
):
    requests = []

    def server(request):
        requests.append(request)
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(
                200,
                json={
                    "id": "checked-local-reply",
                    "object": "chat.completion",
                    "created": 0,
                    "model": "team-model",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {
                                "role": "assistant",
                                "content": '{"findings":[],"locations":[]}',
                            },
                        }
                    ],
                },
            )
        return httpx.Response(200, json={"data": [{"id": "team-model", "object": "model"}]})

    monkeypatch.setattr(
        ai_providers, "http_transport", lambda: httpx.Client(transport=httpx.MockTransport(server))
    )
    bridge(monkeypatch, server)
    connection = client.post(
        "/api/v1/ai/connect",
        json={
            "name": "Team model server",
            "provider": "compatible",
            "endpoint": "http://127.0.0.1:12345/v1",
            "allow_review": True,
        },
    )
    assert connection.status_code == 201, connection.text
    value = connection.json()
    assert value["state"] == "ready" and value["model_id"] == "team-model"
    assert value["connection"]["credential_required"] is False
    assert len(requests) == 1 and requests[0].url.path == "/v1/models"
    assert not requests[0].headers.get("authorization")
    assert client.app.state.ai_connections.vault.values == {}
    service = client.app.state.ai_connections
    result = ai_providers.discover(
        service,
        service.get(value["connection"]["id"]),
        "team-model",
        {},
        timeout=5,
        cancelled=lambda: False,
    )
    assert result.findings == []
    assert requests[1].url.path == "/v1/chat/completions"
    assert not requests[1].headers.get("authorization")
    assert (
        client.post(
            f"/api/v1/ai/connections/{value['connection']['id']}/disconnect", json={}
        ).status_code
        == 200
    )
    assert client.get("/api/v1/ai/default").json()["state"] == "needs_connection"


@pytest.mark.parametrize(
    ("status", "message"), [(401, "rejected"), (429, "usage limit"), (503, "unavailable")]
)
def test_checked_sdk_errors_are_actionable_and_do_not_echo_upstream_secrets(
    client, monkeypatch, status, message
):
    def server(request):
        return httpx.Response(
            status,
            json={"error": {"message": "sensitive-provider-detail", "type": "provider_error"}},
        )

    monkeypatch.setattr(
        ai_providers, "http_transport", lambda: httpx.Client(transport=httpx.MockTransport(server))
    )
    bridge(monkeypatch, server)
    response = client.post(
        "/api/v1/ai/connect",
        json={
            "name": "Rejected API",
            "provider": "openai",
            "api_key": "private-rejected-key",
            "allow_review": True,
        },
    )
    assert response.status_code == 400
    assert message in response.json()["detail"]
    assert (
        "sensitive-provider-detail" not in response.text
        and "private-rejected-key" not in response.text
    )
    assert client.get("/api/v1/ai/connections").json() == []
    assert client.app.state.ai_connections.vault.values == {}


def test_a_chosen_model_is_remembered_and_must_belong_to_the_account(client, monkeypatch):
    provide(monkeypatch, "gpt-5.5", "gpt-4.1")
    account = api_account(client, allow_review=True)
    chosen = client.put(
        "/api/v1/ai/default", json={"connection_id": account["id"], "model_id": "gpt-4.1"}
    )
    assert chosen.status_code == 200 and chosen.json()["model_id"] == "gpt-4.1"
    assert client.get("/api/v1/ai/default").json()["model_id"] == "gpt-4.1"
    missing = client.put(
        "/api/v1/ai/default", json={"connection_id": account["id"], "model_id": "not-a-model"}
    )
    assert missing.status_code == 422
    assert client.get("/api/v1/ai/default").json()["model_id"] == "gpt-4.1"


def test_a_saved_model_that_disappears_falls_back_to_the_best_available(client, monkeypatch):
    provide(monkeypatch, "gpt-5.5", "gpt-4.1")
    account = api_account(client, allow_review=True)
    client.put("/api/v1/ai/default", json={"connection_id": account["id"], "model_id": "gpt-4.1"})
    provide(monkeypatch, "gpt-5.5")
    client.app.state.ai_connections.catalogs.clear()
    assert client.get("/api/v1/ai/default").json()["model_id"] == "gpt-5.5"


def test_the_most_recently_chosen_connection_wins(client, monkeypatch):
    provide(monkeypatch, "gpt-5.5")
    first = api_account(client, name="First", allow_review=True)
    second = api_account(client, name="Second", allow_review=True)
    assert client.get("/api/v1/ai/default").json()["connection"]["id"] == second["id"]
    client.put("/api/v1/ai/default", json={"connection_id": first["id"]})
    assert client.get("/api/v1/ai/default").json()["connection"]["id"] == first["id"]


def test_model_lists_are_reused_briefly_instead_of_asked_for_on_every_check(client, monkeypatch):
    calls = provide(monkeypatch, "gpt-5.5")
    api_account(client, allow_review=True)
    for _ in range(3):
        assert client.get("/api/v1/ai/default").json()["state"] == "ready"
    assert calls == ["models"]


def test_provider_problems_are_reported_without_hiding_the_connection(client, monkeypatch):
    account = api_account(client, allow_review=True)

    def refuse(*_):
        raise ConnectionProblem("This AI account reached its usage limit.")

    monkeypatch.setattr(ai_providers, "models", refuse)
    value = client.get("/api/v1/ai/default").json()
    assert value["state"] == "unavailable" and value["connection"]["id"] == account["id"]
    assert "usage limit" in value["message"]
    monkeypatch.setattr(ai_providers, "models", lambda *_: (_ for _ in ()).throw(OSError("down")))
    client.app.state.ai_connections.catalogs.clear()
    assert client.get("/api/v1/ai/default").json()["state"] == "unavailable"
    monkeypatch.setattr(ai_providers, "models", lambda *_: [])
    client.app.state.ai_connections.catalogs.clear()
    assert "No models" in client.get("/api/v1/ai/default").json()["message"]


def test_disconnecting_returns_to_needing_a_connection(client, monkeypatch):
    provide(monkeypatch, "gpt-5.5")
    account = api_account(client, allow_review=True)
    client.post(f"/api/v1/ai/connections/{account['id']}/disconnect", json={})
    assert client.get("/api/v1/ai/default").json()["state"] == "needs_connection"
    assert (
        client.put("/api/v1/ai/default", json={"connection_id": account["id"]}).status_code == 409
    )


def test_unknown_connections_cannot_be_chosen(client):
    missing = "00000000-0000-4000-8000-000000000000"
    assert client.put("/api/v1/ai/default", json={"connection_id": missing}).status_code == 404


def ollama(monkeypatch, tags):
    def handler(request):
        if tags is None:
            raise httpx.ConnectError("refused")
        assert request.url.path == "/api/tags"
        return httpx.Response(200, json={"models": [{"name": name} for name in tags]})

    monkeypatch.setattr(
        ai_providers, "client", lambda: httpx.Client(transport=httpx.MockTransport(handler))
    )


def test_one_click_local_model_needs_no_account_or_sharing_decision(client, monkeypatch):
    ollama(monkeypatch, ["nomic-embed-text", "llama-local"])
    value = client.post("/api/v1/ai/local").json()
    assert value["state"] == "ready" and value["model_id"] == "llama-local"
    assert value["connection"]["usage_source"] == "local"
    # A second click reuses the same connection.
    client.post("/api/v1/ai/local")
    assert len(client.get("/api/v1/ai/connections").json()) == 1


@pytest.mark.parametrize(
    ("tags", "message"),
    [(None, "was not found"), ([], "no model is installed")],
)
def test_local_model_problems_say_what_to_do(client, monkeypatch, tags, message):
    ollama(monkeypatch, tags)
    response = client.post("/api/v1/ai/local")
    assert response.status_code == 409 and message in response.json()["detail"]
    assert client.get("/api/v1/ai/connections").json() == []


def test_a_running_local_model_is_used_automatically_but_never_after_a_disconnect(
    client, monkeypatch
):
    monkeypatch.setenv("DEBRIEF_DETECT_LOCAL_AI", "1")
    ollama(monkeypatch, ["llama-local"])
    value = client.get("/api/v1/ai/default").json()
    assert value["state"] == "ready" and value["connection"]["provider"] == "ollama"
    client.post(f"/api/v1/ai/connections/{value['connection']['id']}/disconnect", json={})
    client.app.state.local_ai_checked = -1e9
    assert client.get("/api/v1/ai/default").json()["state"] == "needs_connection"
    # Choosing it again is an explicit action and restores the same connection.
    assert client.post("/api/v1/ai/local").json()["state"] == "ready"
    assert len(client.get("/api/v1/ai/connections").json()) == 1


def test_automatic_detection_does_not_replace_a_connection_the_person_made(client, monkeypatch):
    monkeypatch.setenv("DEBRIEF_DETECT_LOCAL_AI", "1")
    ollama(monkeypatch, ["llama-local"])
    provide(monkeypatch, "gpt-5.5")
    account = api_account(client, allow_review=True)
    value = client.get("/api/v1/ai/default").json()
    assert value["connection"]["id"] == account["id"]
    assert len(client.get("/api/v1/ai/connections").json()) == 1


def test_detection_is_off_when_the_operator_disables_it(client, monkeypatch):
    ollama(monkeypatch, ["llama-local"])
    assert client.get("/api/v1/ai/default").json()["state"] == "needs_connection"
