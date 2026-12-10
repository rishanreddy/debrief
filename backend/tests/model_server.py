"""A stand-in for an OpenAI-compatible model server (Ollama's /v1, OpenRouter, compatible servers).

`serve_model(monkeypatch, answer)` routes every AI request to `answer(call)`, where `call` holds the
model, the messages, and the requested JSON schema under "format". `answer` returns the reply
(a dict is sent as JSON), an `httpx2.Response` to send as is, or raises to simulate a failure.
"""

import json

import httpx2

from backend.app.services import ai_providers


def completion(content: str, finish_reason: str = "stop") -> dict:
    return {
        "id": "chatcmpl-test",
        "object": "chat.completion",
        "created": 0,
        "model": "test",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": finish_reason,
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }


def serve_model(monkeypatch, answer):
    calls: list[dict] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        response_format = body.get("response_format") or {}
        call = {
            "url": str(request.url),
            "model": body.get("model"),
            "messages": body.get("messages", []),
            "format": (response_format.get("json_schema") or {}).get("schema"),
            "body": body,
        }
        calls.append(call)
        reply = answer(call)
        if isinstance(reply, httpx2.Response):
            return reply
        content = reply if isinstance(reply, str) else json.dumps(reply)
        return httpx2.Response(200, json=completion(content))

    monkeypatch.setattr(
        ai_providers,
        "agent_http",
        lambda timeout: httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
    )
    return calls


def bridge(monkeypatch, handler):
    """Answer AI requests with an existing `httpx` test handler, the same one that answers the
    app's other calls to that server."""
    import httpx

    def answer(request: httpx2.Request) -> httpx2.Response:
        sent = httpx.Request(
            request.method, str(request.url), headers=request.headers, content=request.content
        )
        reply = handler(sent)
        return httpx2.Response(reply.status_code, headers=reply.headers, content=reply.content)

    monkeypatch.setattr(
        ai_providers,
        "agent_http",
        lambda timeout: httpx2.AsyncClient(transport=httpx2.MockTransport(answer)),
    )
