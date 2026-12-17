"""Optional access for a VR headset, over its USB cable or the same network.

Over Wi-Fi the computer shows a short code; over USB it opens the headset's browser with a
one-time link. Either way the headset receives a cookie and can then read saved reports and the
robot's CAD, nothing else. Access is off until a person turns it on, and all management stays on
the loopback side of the app.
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
    ShownReport,
    UsbHeadset,
    UsbStatus,
)
from .headset_gate import HeadsetGate
from .headset_tls import covers, ensure_certificate, lan_addresses
from .headset_usb import Adb, UsbUnavailable

log = logging.getLogger("debrief.headset")

CODE_SECONDS = 300
CODE_ATTEMPTS = 5
PAIRED_DAYS = 30
MAX_DEVICES = 5
MAX_CHECKS = 50
PORT_RANGE = 10
SEEN_WRITE_SECONDS = 300
TICKET_SECONDS = 300
USB_KEEP_SECONDS = 3
WATCHING_SECONDS = 12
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


class Listener:
    """One web server on its own thread, always behind the headset gate."""

    def __init__(self, name: str):
        self.name = name
        self.port: int | None = None
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive() and self.port)

    def start(self, app: Callable[..., Any], *, host: str, port: int, **tls: str) -> None:
        config = uvicorn.Config(
            app,
            host=host,
            port=port,
            lifespan="off",
            log_level="warning",
            access_log=False,
            server_header=False,
            timeout_graceful_shutdown=3,
            **tls,
        )
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, name=self.name, daemon=True)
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

    def stop(self) -> bool:
        server, thread = self._server, self._thread
        self._server = self._thread = None
        self.port = None
        if not server or not thread:
            return False
        server.should_exit = True
        thread.join(timeout=5)
        if thread.is_alive():
            server.force_exit = True
            thread.join(timeout=2)
        return True


class Headset:
    def __init__(
        self,
        app: Callable[..., Any],
        directory: Path,
        *,
        host: str,
        port: int,
        usb_port: int = 8444,
        adb: Adb | None = None,
    ):
        self.app, self.directory, self.host, self.preferred_port = app, directory, host, port
        self.preferred_usb_port = usb_port
        self.adb = adb or Adb(directory)
        self.wifi, self.usb = Listener("headset-https"), Listener("headset-usb")
        self.fingerprint: str | None = None
        self._lock = threading.RLock()
        # Separate from the lock above: `adb` can take seconds, and every request authenticates.
        self._usb_lock = threading.Lock()
        self._usb_serial: str | None = None
        self._keeping = threading.Event()
        self._tickets: dict[str, float] = {}
        # Starts anywhere, so a headset notices a change even after Debrief restarts.
        self._shown: tuple[UUID | None, int] = (None, secrets.randbelow(1_000_000_000))
        self._watched_at = float("-inf")
        self._files = FileLock(str(directory / "headset.lock"), timeout=5)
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
            return self._add_device(user_agent)

    def _add_device(self, user_agent: str) -> str:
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

    # The HTTPS listener for Wi-Fi
    @property
    def running(self) -> bool:
        return self.wifi.running

    @property
    def port(self) -> int | None:
        return self.wifi.port

    def start(self) -> None:
        with self._lock:
            addresses = lan_addresses()
            if self.wifi.running:
                if self.fingerprint and self._covered(addresses):
                    return
                self.stop_wifi()
            certificate, key, self.fingerprint = ensure_certificate(
                self.directory / "headset", addresses
            )
            self.wifi.start(
                HeadsetGate(self.app, self.authenticate),
                host=self.host,
                port=free_port(self.host, self.preferred_port),
                ssl_certfile=str(certificate),
                ssl_keyfile=str(key),
            )
            log.info("Headset access is on at port %s", self.wifi.port)

    def _covered(self, addresses: list[str]) -> bool:
        try:
            current = x509.load_pem_x509_certificate(
                (self.directory / "headset/server.pem").read_bytes()
            )
        except (OSError, ValueError):
            return False
        return covers(current, addresses)

    def stop_wifi(self) -> None:
        with self._lock:
            self._code = None
        if self.wifi.stop():
            log.info("Headset access over Wi-Fi is off")

    def stop(self) -> None:
        self.stop_wifi()
        self.stop_usb()
        self.adb.close()

    # The USB cable
    def usb_status(self) -> UsbStatus:
        if self.adb.executable() is None:
            return UsbStatus(available=False, devices=[], connected=None)
        with self._usb_lock:
            try:
                devices, problem = self.adb.devices(), None
            except UsbUnavailable as error:
                devices, problem = [], str(error)
            ready = {device.serial for device in devices if device.state == "ready"}
            connected = self._usb_serial if self.usb.running else None
            return UsbStatus(
                available=True,
                devices=[UsbHeadset.model_validate(vars(device)) for device in devices],
                connected=connected if connected in ready else None,
                problem=problem,
            )

    def open_usb(self, serial: str | None, report_id: UUID | None) -> None:
        """Forward the cable to the USB listener and open Debrief on the headset, paired."""
        with self._usb_lock:
            ready = [device.serial for device in self.adb.devices() if device.state == "ready"]
            if serial is None and len(ready) == 1:
                serial = ready[0]
            if serial not in ready:
                raise UsbUnavailable(
                    "No headset is ready. Plug in your Quest, put it on, and allow USB debugging."
                )
            if not self.usb.running:
                # Loopback only: nothing on the network can reach this listener.
                self.usb.start(
                    HeadsetGate(self.app, self.authenticate, door="usb"),
                    host="127.0.0.1",
                    port=free_port("127.0.0.1", self.preferred_usb_port),
                )
            port = self.usb.port or 0
            if not self.adb.is_forwarded(serial, port):
                self.adb.forward(serial, port)
            self._usb_serial = serial
            # Replace any earlier keeper only now, so a refused request leaves it running.
            self._keeping.set()
            self._keeping = threading.Event()
            threading.Thread(
                target=self._keep, args=(self._keeping,), name="headset-cable", daemon=True
            ).start()
            query = f"?report={report_id}" if report_id else ""
            ticket = self._new_ticket()
            self.adb.open_page(serial, f"http://localhost:{port}/headset{query}#usb={ticket}")
            log.info("Opened Debrief on a headset over USB")

    def _keep(self, stopped: threading.Event) -> None:
        """The headset forgets the forwarded port when unplugged, so set it again on return."""
        while not stopped.wait(USB_KEEP_SECONDS):
            with self._usb_lock:
                serial, port = self._usb_serial, self.usb.port
                if stopped.is_set() or serial is None or port is None:
                    return
                try:
                    present = any(
                        device.serial == serial and device.state == "ready"
                        for device in self.adb.devices()
                    )
                    if present and not self.adb.is_forwarded(serial, port):
                        self.adb.forward(serial, port)
                except UsbUnavailable:
                    continue  # Unplugged midway; the next turn tries again.

    def stop_usb(self) -> None:
        self._keeping.set()
        with self._usb_lock:
            serial, port = self._usb_serial, self.usb.port
            self._usb_serial = None
            with self._lock:
                self._tickets.clear()
            if serial and port:
                try:
                    self.adb.unforward(serial, port)
                except UsbUnavailable:
                    log.info("The headset was already disconnected")
            if self.usb.stop():
                log.info("Headset access over USB is off")

    def _new_ticket(self) -> str:
        ticket, now = secrets.token_urlsafe(32), time.monotonic()
        with self._lock:
            self._tickets = {key: end for key, end in self._tickets.items() if end > now}
            self._tickets[hashlib.sha256(ticket.encode()).hexdigest()] = now + TICKET_SECONDS
        return ticket

    def pair_ticket(self, ticket: str, user_agent: str) -> str:
        with self._lock:
            end = self._tickets.pop(hashlib.sha256(ticket.encode()).hexdigest(), None)
            if end is None or time.monotonic() > end:
                raise PairingRefused(
                    "This link has already been used. Press Open on headset on your computer."
                )
            return self._add_device(user_agent)

    # Which report the computer asked the headset to show
    def show(self, report_id: UUID) -> bool:
        """Returns whether a headset has asked recently enough to be expected to switch."""
        with self._lock:
            self._shown = (report_id, self._shown[1] + 1)
            return time.monotonic() - self._watched_at < WATCHING_SECONDS

    def shown(self, *, by_headset: bool) -> ShownReport:
        with self._lock:
            if by_headset:
                self._watched_at = time.monotonic()
            return ShownReport(report_id=self._shown[0], sequence=self._shown[1])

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
                usb=self.usb.running,
                problem="This computer is not on a network a headset can reach."
                if running and not hosts
                else None,
            )
