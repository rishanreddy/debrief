"""Optional HTTPS access for a VR headset on the same network.

The computer shows a short code. A headset that enters it receives a cookie and can then read
saved reports and the robot's CAD, nothing else. Access is off until a person turns it on, and
all management stays on the loopback side of the app.
"""

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import socket
import sys
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import uvicorn
from cryptography import x509
from filelock import FileLock

from ..headset_models import (
    HeadsetDevice,
    HeadsetStatus,
    PairingCode,
    QuestCheck,
    QuestCheckInput,
)
from .headset_gate import HeadsetGate
from .headset_tls import covers, ensure_certificate, lan_addresses

log = logging.getLogger("debrief.headset")

CODE_SECONDS = 300
CODE_ATTEMPTS = 5
PAIRED_DAYS = 30
MAX_DEVICES = 5
MAX_CHECKS = 50
PORT_RANGE = 10
SEEN_WRITE_SECONDS = 300
ALL_INTERFACES = ("0.0.0.0", "::")  # noqa: S104 - compared with the host setting, never bound here


class PairingRefused(Exception):
    """A message that is safe to show on the headset."""


class HeadsetUnavailable(Exception):
    """Headset access could not start. The message says what to change."""


def device_name(user_agent: str) -> str:
    quest = re.search(r"Quest (?:Pro|3S|3|2)", user_agent)
    if quest:
        return f"Meta {quest.group(0)}"
    return "Meta Quest" if "OculusBrowser" in user_agent else "Browser"


def free_port(host: str, preferred: int) -> int:
    if preferred == 0:
        return 0
    for port in range(preferred, preferred + PORT_RANGE + 1):
        try:
            with socket.socket() as probe:
                if sys.platform != "win32":
                    # On Windows this option would let the probe share a port that is in use.
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                probe.bind((host, port))
                return port
        except OSError:
            continue
    raise HeadsetUnavailable(
        f"Ports {preferred} to {preferred + PORT_RANGE} are busy. Close the program using them."
    )


class Headset:
    def __init__(self, app: Callable[..., Any], directory: Path, *, host: str, port: int):
        self.app, self.directory, self.host, self.preferred_port = app, directory, host, port
        self.port: int | None = None
        self.fingerprint: str | None = None
        self._lock = threading.RLock()
        self._files = FileLock(str(directory / "headset.lock"), timeout=5)
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None
        self._code: tuple[str, float] | None = None
        self._attempts = 0
        saved = self._read("headset.json", {})
        devices = saved.get("devices") if isinstance(saved, dict) else None
        self._devices: list[dict] = devices if isinstance(devices, list) else []

    # Saved state. Only this process writes it; each write replaces the whole file.
    def _read(self, name: str, default: Any) -> Any:
        try:
            return json.loads((self.directory / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default

    def _write(self, name: str, value: Any) -> None:
        with self._files:
            temporary = self.directory / f"{name}.tmp"
            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as output:
                json.dump(value, output)
            temporary.replace(self.directory / name)

    # Pairing
    def new_code(self) -> None:
        with self._lock:
            self._code = (f"{secrets.randbelow(1_000_000):06d}", time.monotonic() + CODE_SECONDS)
            self._attempts = 0

    def pair(self, code: str, user_agent: str) -> str:
        with self._lock:
            if self._code is None or time.monotonic() > self._code[1]:
                self._code = None
                raise PairingRefused("Ask for a new code on your computer.")
            self._attempts += 1
            if not hmac.compare_digest(code, self._code[0]):
                left = CODE_ATTEMPTS - self._attempts
                if left <= 0:
                    self._code = None
                    log.warning("Headset pairing closed after too many wrong codes")
                    raise PairingRefused(
                        "Too many wrong codes. Ask for a new code on your computer."
                    )
                raise PairingRefused(
                    f"That code is not right. {left} {'try' if left == 1 else 'tries'} left."
                )
            self._code = None
            secret, now = secrets.token_urlsafe(32), datetime.now(UTC).isoformat()
            device = {
                "id": str(uuid4()),
                "name": device_name(user_agent),
                "paired_at": now,
                "last_seen_at": now,
                "secret_sha256": hashlib.sha256(secret.encode()).hexdigest(),
            }
            self._devices = [device, *self._devices][:MAX_DEVICES]
            self._write("headset.json", {"devices": self._devices})
            log.info("Paired %s", device["name"])
            return f"{device['id']}.{secret}"

    def authenticate(self, cookie: str | None) -> dict | None:
        identity, _, secret = (cookie or "").partition(".")
        if not secret:
            return None
        digest = hashlib.sha256(secret.encode()).hexdigest()
        with self._lock:
            for device in self._devices:
                if device["id"] != identity:
                    continue
                now = datetime.now(UTC)
                expired = now - datetime.fromisoformat(device["paired_at"]) > timedelta(
                    days=PAIRED_DAYS
                )
                if expired or not hmac.compare_digest(device["secret_sha256"], digest):
                    return None
                if now - datetime.fromisoformat(device["last_seen_at"]) > timedelta(
                    seconds=SEEN_WRITE_SECONDS
                ):
                    device["last_seen_at"] = now.isoformat()
                    self._write("headset.json", {"devices": self._devices})
                return {"id": device["id"], "name": device["name"]}
        return None

    def revoke(self, device_id: UUID | str) -> bool:
        with self._lock:
            kept = [device for device in self._devices if device["id"] != str(device_id)]
            changed = len(kept) != len(self._devices)
            if changed:
                self._devices = kept
                self._write("headset.json", {"devices": kept})
                log.info("Removed a paired headset")
            return changed

    # Measurements the headset took of itself
    def record_check(self, value: QuestCheckInput, device: str) -> QuestCheck:
        check = QuestCheck(
            id=uuid4(), received_at=datetime.now(UTC), device=device, **value.model_dump()
        )
        with self._lock:
            saved = self._read("headset-checks.json", [])
            history = saved if isinstance(saved, list) else []
            self._write(
                "headset-checks.json", [check.model_dump(mode="json"), *history][:MAX_CHECKS]
            )
        return check

    def checks(self) -> list[QuestCheck]:
        saved = self._read("headset-checks.json", [])
        results: list[QuestCheck] = []
        for item in saved if isinstance(saved, list) else []:
            try:
                results.append(QuestCheck.model_validate(item))
            except ValueError:
                continue
        return results

    # The HTTPS listener
    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive() and self.port)

    def start(self) -> None:
        with self._lock:
            addresses = lan_addresses()
            if self.running:
                if self.fingerprint and self._covered(addresses):
                    return
                self.stop()
            certificate, key, self.fingerprint = ensure_certificate(
                self.directory / "headset", addresses
            )
            config = uvicorn.Config(
                HeadsetGate(self.app, self.authenticate),
                host=self.host,
                port=free_port(self.host, self.preferred_port),
                ssl_certfile=str(certificate),
                ssl_keyfile=str(key),
                lifespan="off",
                log_level="warning",
                access_log=False,
                server_header=False,
                timeout_graceful_shutdown=3,
            )
            server = uvicorn.Server(config)
            thread = threading.Thread(target=server.run, name="headset-https", daemon=True)
            thread.start()
            deadline = time.monotonic() + 10
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.05)
            if not server.started:
                server.should_exit = True
                raise HeadsetUnavailable(
                    "Headset access could not start. Close other programs and try again."
                )
            self._server, self._thread = server, thread
            self.port = server.servers[0].sockets[0].getsockname()[1]
            log.info("Headset access is on at port %s", self.port)

    def _covered(self, addresses: list[str]) -> bool:
        try:
            current = x509.load_pem_x509_certificate(
                (self.directory / "headset/server.pem").read_bytes()
            )
        except (OSError, ValueError):
            return False
        return covers(current, addresses)

    def stop(self) -> None:
        with self._lock:
            server, thread = self._server, self._thread
            self._server = self._thread = None
            self.port = None
            self._code = None
        if server and thread:
            server.should_exit = True
            thread.join(timeout=5)
            if thread.is_alive():
                server.force_exit = True
                thread.join(timeout=2)
            log.info("Headset access is off")

    def status(self) -> HeadsetStatus:
        with self._lock:
            running, remaining = self.running, 0
            code = self._code[0] if self._code else None
            if self._code:
                remaining = int(self._code[1] - time.monotonic())
            hosts = (
                (lan_addresses() if self.host in ALL_INTERFACES else [self.host]) if running else []
            )
            return HeadsetStatus(
                enabled=running,
                addresses=[f"https://{host}:{self.port}" for host in hosts],
                pairing=PairingCode(code=f"{code[:3]} {code[3:]}", expires_in_seconds=remaining)
                if running and code and remaining > 0
                else None,
                devices=[
                    HeadsetDevice.model_validate(
                        {name: device[name] for name in HeadsetDevice.model_fields}
                    )
                    for device in self._devices
                ],
                certificate_sha256=self.fingerprint if running else None,
                problem="This computer is not on a network a headset can reach."
                if running and not hosts
                else None,
            )
