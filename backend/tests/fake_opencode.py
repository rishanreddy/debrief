#!/usr/bin/env python3
"""A stand-in for the OpenCode program: `--version`, and `serve` with the routes Debrief uses.

FAKE_OPENCODE_REPLY is the assistant text. FAKE_OPENCODE_MODE is ok, retry, error, or silent.
Every request body is appended to FAKE_OPENCODE_LOG as one JSON line.

FAKE_OPENCODE_API=v2 answers like OpenCode 2.4: no /provider (its web page is returned), and
/api/provider, /api/model, /api/integration, /api/model/default, and sessions: POST
/api/session, POST /api/session/{id}/generate, DELETE /api/session/{id}. Like the real server it
lists no providers until its accounts have loaded (FAKE_OPENCODE_LOADING requests, default 2), and
its stateless /api/experimental/generate/text cannot see signed-in accounts at all.
FAKE_OPENCODE_OUTCOMES is a JSON object of provider id to ok, limit, auth, missing, or
unsupported, for what generating text does for that provider.
"""

import base64
import json
import os
import socketserver
import sys
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

API = os.getenv("FAKE_OPENCODE_API", "v1")
if "--version" in sys.argv:
    print("opencode v2.9.9" if API == "v2" else "9.9.9")
    sys.exit(0)

port = int(next(item.split("=")[1] for item in sys.argv if item.startswith("--port=")))
secret = base64.b64encode(f"opencode:{os.environ['OPENCODE_SERVER_PASSWORD']}".encode()).decode()
mode = os.getenv("FAKE_OPENCODE_MODE", "ok")
sessions: dict[str, list] = {}
v2_sessions: dict[str, dict] = {}
loading = {"left": int(os.getenv("FAKE_OPENCODE_LOADING", "2"))}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, body=None):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_any(self):
        if self.headers.get("Authorization") != f"Basic {secret}":
            return self.reply(401, {})
        path = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        if os.getenv("FAKE_OPENCODE_LOG"):
            with open(os.environ["FAKE_OPENCODE_LOG"], "a") as log:
                log.write(json.dumps({"method": self.command, "path": self.path, "body": body}))
                log.write("\n")
        if API != "v1":
            return self.handle_v2(path, body)
        if path == "/provider":
            model = {"status": "active", "capabilities": {"output": {"text": True}}}
            return self.reply(
                200,
                {
                    "connected": ["acme", "opencode"],
                    "default": {"acme": "large"},
                    "all": [
                        {
                            "id": "opencode",
                            "name": "OpenCode",
                            "models": {"free": {**model, "id": "free", "name": "Free"}},
                        },
                        {
                            "id": "acme",
                            "name": "Acme AI",
                            "models": {
                                "small": {**model, "id": "small", "name": "Small"},
                                "large": {**model, "id": "large", "name": "Large"},
                                "old": {
                                    **model,
                                    "id": "old",
                                    "name": "Old",
                                    "status": "deprecated",
                                },
                                "embed": {**model, "id": "text-embedding", "name": "Embedding"},
                            },
                        },
                        {
                            "id": "other",
                            "name": "Not signed in",
                            "models": {"x": {**model, "id": "x", "name": "X"}},
                        },
                    ],
                },
            )
        if path == "/session" and self.command == "POST":
            identity = f"ses_{len(sessions) + 1}"
            sessions[identity] = []
            return self.reply(200, {"id": identity, "title": body.get("title", "")})
        if path == "/session/status":
            if mode == "retry":
                return self.reply(
                    200,
                    {key: {"type": "retry", "message": "Free usage exceeded"} for key in sessions},
                )
            return self.reply(200, {})
        parts = path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "session" and parts[1] in sessions:
            if parts[2] == "prompt_async":
                info = {"role": "assistant", "time": {"completed": 1}}
                if mode == "error":
                    info["error"] = {"name": "UnknownError", "data": {"message": "Model not found"}}
                if mode != "silent":
                    text = os.getenv("FAKE_OPENCODE_REPLY", "OK")
                    sessions[parts[1]].append(
                        {"info": info, "parts": [{"type": "text", "text": text}]}
                    )
                return self.reply(204)
            if parts[2] == "message":
                return self.reply(200, sessions[parts[1]])
            if parts[2] == "abort":
                return self.reply(200, True)
        if len(parts) == 2 and parts[0] == "session" and self.command == "DELETE":
            sessions.pop(parts[1], None)
            return self.reply(200, True)
        return self.reply(404, {})

    def handle_v2(self, path, body):
        # Any other version answers every route with the web page, as 2.x does for unknown ones.
        path = path if API == "v2" else "/"

        def model(provider, identity, name, **extra):
            return {
                "id": identity,
                "modelID": extra.pop("base", identity),
                "providerID": provider,
                "type": "chat",
                "name": name,
                "capabilities": {"output": ["text"]},
                **extra,
            }

        if path == "/api/provider" and loading["left"] > 0:
            loading["left"] -= 1
            return self.reply(200, {"location": {"directory": "/somewhere"}, "data": []})
        if path == "/api/provider":
            return self.reply(
                200,
                {
                    "location": {"directory": "/somewhere"},
                    "data": [
                        {
                            "id": "acme",
                            "integrationID": "acme",
                            "name": "Acme AI",
                            "activation": "auto",
                        },
                        {
                            "id": "local",
                            "integrationID": None,
                            "name": "Local",
                            "activation": "enabled",
                        },
                        {
                            "id": "opencode",
                            "integrationID": "opencode",
                            "name": "OpenCode",
                            "activation": "enabled",
                        },
                        {
                            "id": "off",
                            "integrationID": "off",
                            "name": "Turned off",
                            "activation": "disabled",
                        },
                        {
                            "id": "empty",
                            "integrationID": "empty",
                            "name": "No models",
                            "activation": "enabled",
                        },
                    ],
                },
            )
        if path == "/api/model":
            return self.reply(
                200,
                {
                    "location": {"directory": "/somewhere"},
                    "data": [
                        model("opencode", "free", "Free"),
                        model("acme", "small", "Small"),
                        model("acme", "large", "Large"),
                        # A faster tier of the same model: its own id, the same modelID.
                        model("acme", "large-fast", "Large Fast", base="large"),
                        model("acme", "old", "Old", status="deprecated"),
                        model("acme", "speech", "Speech", capabilities={"output": ["audio"]}),
                        model("local", "tiny", "Tiny"),
                        model("off", "hidden", "Hidden"),
                        model("other", "x", "Not a provider here"),
                    ],
                },
            )
        if path == "/api/model/default":
            return self.reply(200, {"data": model("acme", "large", "Large")})
        if path == "/api/integration":
            return self.reply(
                200,
                {
                    "data": [
                        {
                            "id": "acme",
                            "name": "Acme AI",
                            "methods": [],
                            "connections": [
                                {"type": "credential", "id": "cred_1", "label": "OAuth"}
                            ],
                        },
                        {"id": "opencode", "name": "OpenCode", "methods": [], "connections": []},
                        {"id": "unused", "name": "Unused", "methods": [], "connections": []},
                    ]
                },
            )
        if path == "/api/experimental/generate/text" and self.command == "POST":
            # Stateless generation uses the base configuration, which has no signed-in accounts.
            model = body.get("model") or {}
            return self.reply(
                404,
                {
                    "_tag": "ModelNotFoundError",
                    "providerID": model.get("providerID"),
                    "modelID": model.get("id"),
                    "message": f"Model not found: {model.get('providerID')}/{model.get('id')}",
                },
            )
        if path == "/api/session" and self.command == "POST":
            # Unique across restarts of the stand-in, as real session ids are.
            identity = f"ses_{uuid.uuid4().hex[:12]}"
            v2_sessions[identity] = body
            if os.getenv("FAKE_OPENCODE_LOG"):
                # Which session each request made, for tests that check what it was given.
                with open(os.environ["FAKE_OPENCODE_LOG"], "a") as log:
                    log.write(json.dumps({"method": "SESSION", "path": identity, "body": body}))
                    log.write("\n")
            return self.reply(200, {"data": {"id": identity, "title": body.get("title")}})
        if path.startswith("/api/session/") and self.command == "DELETE":
            v2_sessions.pop(path.rsplit("/", 1)[1], None)
            self.send_response(204)
            self.end_headers()
            return None
        if path.startswith("/api/session/") and path.endswith("/generate"):
            session = v2_sessions.get(path.split("/")[3])
            if session is None:
                return self.reply(404, {"_tag": "SessionNotFoundError", "message": "No session"})
            model = session["model"]
            provider = model["providerID"]
            outcome = os.getenv("FAKE_OPENCODE_MODE", "ok")
            if outcome == "ok":
                outcome = json.loads(os.getenv("FAKE_OPENCODE_OUTCOMES", "{}")).get(provider, "ok")
            if outcome == "limit":
                return self.reply(
                    502,
                    {
                        "_tag": "ProviderRequestError",
                        "providerID": provider,
                        "reason": "rate_limit",
                        "message": "The usage limit has been reached",
                        "status": 429,
                    },
                )
            if outcome == "auth":
                return self.reply(
                    502,
                    {
                        "_tag": "ProviderRequestError",
                        "providerID": provider,
                        "reason": "authentication",
                        "message": "API key not valid sk-secret-looking-value",
                        "status": 400,
                    },
                )
            if outcome == "missing":
                return self.reply(
                    404,
                    {
                        "_tag": "ModelNotFoundError",
                        "providerID": provider,
                        "modelID": model["id"],
                        "message": f"Model not found: {provider}/{model['id']}",
                    },
                )
            if outcome == "unsupported":
                return self.reply(
                    503,
                    {
                        "_tag": "ServiceUnavailableError",
                        "message": "The requested model is not supported.",
                        "service": "session generation",
                    },
                )
            text = os.getenv("FAKE_OPENCODE_REPLY", "OK")
            return self.reply(
                200, {"data": {"text": text, "tokens": {"input": 1, "output": 1}, "cost": 0}}
            )
        # Like the real 2.x server, anything else answers with its web page.
        data = b"<!doctype html><title>OpenCode</title>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_DELETE = handle_any


class Server(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer looks up its own name, which can stall for many seconds on some Macs.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


server = Server(("127.0.0.1", port), Handler)
print(f"opencode server listening on http://127.0.0.1:{port}", flush=True)
server.serve_forever()
