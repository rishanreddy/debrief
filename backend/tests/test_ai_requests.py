"""What the app sends to Anthropic, checked against a fake server.

The Anthropic SDK only accepts clients from httpx2, so these tests catch a mismatch that a mock
of the whole SDK would hide. No test here reaches the real service.
"""

import json
from types import SimpleNamespace

import httpx2
import pytest

from backend.app.services import ai_providers
from backend.app.services.ai_connections import ConnectionProblem

CONNECTION = SimpleNamespace(provider="anthropic", usage_source="api", endpoint=None)
CONNECTIONS = SimpleNamespace(credential=lambda _: "sk-ant-test")
MODELS = {
    "data": [
        {
            "type": "model",
            "id": "claude-haiku-4-5-20251001",
            "display_name": "Claude Haiku 4.5",
            "created_at": "2025-10-01T00:00:00Z",
        },
        {
            "type": "model",
            "id": "claude-sonnet-5-5",
            "display_name": "Claude Sonnet 5.5",
            "created_at": "2026-09-01T00:00:00Z",
        },
    ],
    "has_more": False,
    "first_id": "claude-haiku-4-5-20251001",
    "last_id": "claude-sonnet-5-5",
}


def reply(text='{"findings":[],"locations":[]}', stop_reason="end_turn"):
    return {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": "claude-test",
        "content": [{"type": "text", "text": text}],
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }


@pytest.fixture
def anthropic_server(monkeypatch):
    """Serve Anthropic from memory and record each request the app makes."""
    server = SimpleNamespace(sent=[], status=200, body=reply())

    def handler(request):
        server.sent.append(request)
        if request.url.path == "/v1/models":
            return httpx2.Response(server.status, json=MODELS)
        body = server.next() if getattr(server, "next", None) else server.body
        return httpx2.Response(server.status, json=body)

    class InMemoryClient(httpx2.Client):
        def __init__(self, **options):
            super().__init__(transport=httpx2.MockTransport(handler), **options)

    class InMemoryAsyncClient(httpx2.AsyncClient):
        def __init__(self, **options):
            super().__init__(transport=httpx2.MockTransport(handler), **options)

    # A proxy or address set in the environment must never redirect an API key.
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://untrusted.example")
    # Swap only the network underneath, so the app's own client construction still runs.
    monkeypatch.setattr(httpx2, "Client", InMemoryClient)
    monkeypatch.setattr(httpx2, "AsyncClient", InMemoryAsyncClient)
    return server


def review(model="claude-sonnet-5-5"):
    return ai_providers.discover(
        CONNECTIONS, CONNECTION, model, {"records": []}, timeout=10, cancelled=lambda: False
    )


def test_anthropic_models_are_listed_for_the_account_and_best_first(anthropic_server):
    found = ai_providers.models_for_token(CONNECTION, "sk-ant-test")
    assert [item.id for item in found] == ["claude-sonnet-5-5", "claude-haiku-4-5-20251001"]
    (request,) = anthropic_server.sent
    assert request.url.host == "api.anthropic.com" and request.url.path == "/v1/models"
    # The SDK chooses the header; the test only needs the account's key to be the one sent.
    assert "sk-ant-test" in {
        request.headers.get("x-api-key"),
        request.headers.get("authorization", "").removeprefix("Bearer "),
    }


def test_a_rejected_anthropic_key_asks_for_a_new_one(anthropic_server):
    anthropic_server.status = 401
    with pytest.raises(ConnectionProblem, match="rejected this connection"):
        ai_providers.models_for_token(CONNECTION, "sk-ant-wrong")


@pytest.mark.parametrize(
    ("model", "limit"),
    [
        ("claude-sonnet-5-5", ai_providers.CLAUDE_5_REPLY_TOKENS),
        ("claude-opus-5-5", ai_providers.CLAUDE_5_REPLY_TOKENS),
        ("claude-fable-5-1", ai_providers.CLAUDE_5_REPLY_TOKENS),
        ("claude-opus-4-8", 3000),
        ("claude-haiku-4-5-20251001", 3000),
    ],
)
def test_anthropic_review_leaves_room_for_thinking_only_on_models_that_think_by_default(
    anthropic_server, model, limit
):
    assert review(model).findings == []
    (request,) = anthropic_server.sent
    body = json.loads(request.content)
    assert request.url.host == "api.anthropic.com" and request.url.path == "/v1/messages"
    assert body["model"] == model and body["max_tokens"] == limit
    assert "temperature" not in body and "thinking" not in body


@pytest.mark.parametrize(
    ("stop_reason", "message"),
    [("max_tokens", "did not finish"), ("refusal", "unsupported reply|declined")],
)
def test_an_anthropic_reply_that_did_not_finish_is_not_trusted(
    anthropic_server, stop_reason, message
):
    anthropic_server.body = reply('{"findings":[]', stop_reason)
    with pytest.raises(ConnectionProblem, match=message):
        review()


def test_a_reply_in_the_wrong_shape_is_sent_back_once_with_the_reason(anthropic_server):
    """Pydantic AI shows the model its mistake; a corrected second reply is accepted."""
    replies = iter([reply('{"findings":"none"}'), reply()])
    anthropic_server.sent.clear()

    def next_reply(*_):
        return next(replies)

    anthropic_server.body = None
    anthropic_server.next = next_reply
    assert review().findings == []
    sent = [json.loads(item.content) for item in anthropic_server.sent]
    assert len(sent) == 2
    assert "findings" in json.dumps(sent[1]["messages"][-1])


def test_an_anthropic_reply_that_is_not_the_requested_shape_is_rejected(anthropic_server):
    anthropic_server.body = reply('{"findings":"none"}')
    with pytest.raises(ConnectionProblem, match="unsupported reply"):
        review()


def test_the_reply_format_only_allows_the_issues_parts_and_signals_in_the_input():
    schema = ai_providers.output_schema(["basic_0"], ["ai_node_1", "ai_node_2"], [3, 4])
    location = schema["$defs"]["AILocation"]["properties"]
    assert location["finding_id"]["enum"] == ["basic_0"]
    assert location["part_ids"]["items"]["enum"] == ["ai_node_1", "ai_node_2"]
    assert location["mapping_signal_id"]["enum"] == [3, 4]
    # With nothing to locate, or nothing to locate it on, no location can be returned.
    for missing in (([], ["ai_node_1"], [3]), (["basic_0"], [], [3]), (["basic_0"], ["a"], [])):
        assert ai_providers.output_schema(*missing)["properties"]["locations"]["maxItems"] == 0
    # Without an input to limit it, the format is the general one.
    assert (
        "enum"
        not in ai_providers.output_schema()["$defs"]["AILocation"]["properties"]["finding_id"]
    )
