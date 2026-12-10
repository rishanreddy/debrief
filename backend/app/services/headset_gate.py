"""The only door from the network. Everything is refused unless it is listed here.

A headset on the same Wi-Fi reaches Debrief through this wrapper and nothing else. The page
itself is public. Saved reports and CAD need the cookie a headset receives when it pairs, and
even then only these read-only routes (plus the demo robot and its own measurements) are open.
"""

import ipaddress
import json
import re
from collections.abc import Callable
from http.cookies import CookieError, SimpleCookie
from typing import Any

ADMITTED = "debrief.headset"
# Kept from before the rename, so headsets that are already paired stay paired.
COOKIE = "robodiag_headset"
MAX_BODY = 64 * 1024
IDENTITY = r"[0-9a-fA-F-]{36}"

Rule = tuple[frozenset[str], re.Pattern[str]]


def rule(methods: str, pattern: str) -> Rule:
    allowed = set(methods.split())
    if "GET" in allowed:
        allowed.add("HEAD")
    return frozenset(allowed), re.compile(pattern)


# The page and its build files hold no team data.
PUBLIC = [
    rule("GET", r"/(headset)?"),
    rule("GET", r"/(favicon\.svg|theme\.js)"),
    rule("GET", r"/(assets|vendor)/.+"),
    rule("GET", r"/api/health"),
    rule("GET", r"/api/v1/headset/me"),
    rule("POST", r"/api/v1/headset/pair"),
]
PAIRED = [
    rule("GET", r"/api/v1/headset/reports"),
    rule("GET", rf"/api/v1/reports/{IDENTITY}"),
    rule("GET", r"/api/v1/robot-model"),
    rule("GET", rf"/api/v1/sessions/{IDENTITY}/revisions"),
    rule("GET", rf"/api/v1/model-assets/{IDENTITY}(/files/.+)?"),
    rule("GET", r"/models/.+"),
    rule("GET", r"/api/(diagnostics|demo/scenarios)"),
    rule("POST", r"/api/demo/(scenario|reset)"),
    rule("POST", r"/api/v1/headset/(checks|sign-out)"),
]


def matches(rules: list[Rule], method: str, path: str) -> bool:
    return any(method in methods and pattern.fullmatch(path) for methods, pattern in rules)


def address_host(value: str) -> str:
    """The host part of a Host header, without its port."""
    if value.startswith("["):
        return value[1 : value.find("]")] if "]" in value else ""
    return value.rsplit(":", 1)[0] if value.count(":") == 1 else value


def trusted_host(value: str) -> bool:
    """A numeric address on a private network. A name could be pointed here by someone else."""
    host = address_host(value)
    if host == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_private or address.is_loopback


class HeadsetGate:
    def __init__(self, app: Callable[..., Any], authenticate: Callable[[str | None], dict | None]):
        self.app = app
        self.authenticate = authenticate

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http":
            if scope["type"] == "websocket":
                await receive()
                await send({"type": "websocket.close", "code": 1008})
            return
        headers = {
            name.decode("latin-1"): value.decode("latin-1") for name, value in scope["headers"]
        }
        method, path, host = scope["method"], scope["path"], headers.get("host", "")
        if not trusted_host(host):
            return await self.reply(
                send, 421, "Open Debrief at the address shown on your computer."
            )
        if "\0" in path or any(part == ".." for part in path.split("/")):
            return await self.reply(send, 404, "Not found.")
        if path == "/" and method in ("GET", "HEAD"):
            return await self.reply(send, 307, "", [(b"location", b"/headset")])
        device = None
        if matches(PUBLIC, method, path):
            allowed = True
        elif matches(PAIRED, method, path):
            device = self.authenticate(self.cookie(headers.get("cookie", "")))
            allowed = device is not None
            if not allowed:
                return await self.reply(
                    send, 401, "Pair this headset with the code on your computer."
                )
        else:
            allowed = False
        if not allowed:
            return await self.reply(send, 404, "Not found.")
        if method not in ("GET", "HEAD"):
            origin, site = headers.get("origin"), headers.get("sec-fetch-site")
            length = headers.get("content-length", "")
            if (origin and origin != f"https://{host}") or site not in (
                None,
                "same-origin",
                "none",
            ):
                return await self.reply(send, 403, "Open Debrief from its own page.")
            if not length.isdigit() or int(length) > MAX_BODY:
                return await self.reply(send, 413, "That request is too large.")
        await self.app({**scope, ADMITTED: device["id"] if device else ""}, receive, send)

    @staticmethod
    def cookie(header: str) -> str | None:
        try:
            jar: SimpleCookie = SimpleCookie()
            jar.load(header)
        except CookieError:
            return None
        morsel = jar.get(COOKIE)
        return morsel.value if morsel else None

    @staticmethod
    async def reply(send: Callable, status: int, detail: str, extra: list | None = None) -> None:
        body = json.dumps({"detail": detail}).encode() if detail else b""
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                    (b"cache-control", b"no-store"),
                    (b"x-content-type-options", b"nosniff"),
                    *(extra or []),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
