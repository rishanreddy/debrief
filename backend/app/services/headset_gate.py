"""The only door for a headset. Everything is refused unless it is listed here.

A headset, whether on the same Wi-Fi or on a USB cable, reaches Debrief through this wrapper and
nothing else. The page itself is public. Saved reports and CAD need the cookie a headset receives
when it pairs, and even then only these read-only routes (plus the demo robot and its own
measurements) are open.
"""

import ipaddress
import json
import re
from collections.abc import Callable
from http.cookies import CookieError, SimpleCookie
from typing import Any, Literal

ADMITTED = "debrief.headset"
DOOR = "debrief.headset.door"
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
# A one-time link is only ever opened over the cable.
USB_PUBLIC = [rule("POST", r"/api/v1/headset/pair-usb")]
PAIRED = [
    rule("GET", r"/api/v1/headset/(reports|shown)"),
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
    def __init__(
        self,
        app: Callable[..., Any],
        authenticate: Callable[[str | None], dict | None],
        *,
        door: Literal["wifi", "usb"] = "wifi",
    ):
        self.app = app
        self.authenticate = authenticate
        self.door = door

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
        usb = self.door == "usb"
        if not (address_host(host) in ("localhost", "127.0.0.1") if usb else trusted_host(host)):
            return await self.reply(
                send, 421, "Open Debrief at the address shown on your computer."
            )
        if "\0" in path or any(part == ".." for part in path.split("/")):
            return await self.reply(send, 404, "Not found.")
        if path == "/" and method in ("GET", "HEAD"):
            return await self.reply(send, 307, "", [(b"location", b"/headset")])
        device = None
        if matches(PUBLIC, method, path) or (usb and matches(USB_PUBLIC, method, path)):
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
            # The cable is plain HTTP to the headset's own localhost, which browsers trust.
            scheme = "http" if usb else "https"
            if (origin and origin != f"{scheme}://{host}") or site not in (
                None,
                "same-origin",
                "none",
            ):
                return await self.reply(send, 403, "Open Debrief from its own page.")
            if not length.isdigit() or int(length) > MAX_BODY:
                return await self.reply(send, 413, "That request is too large.")
        admitted = {ADMITTED: device["id"] if device else "", DOOR: self.door}
        await self.app({**scope, **admitted}, receive, send)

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
