"""Talk to a Meta Quest over its USB cable, using Google's `adb`.

`adb reverse` makes a port on the headset lead to a port on this computer, so Quest Browser
opens Debrief at `http://localhost`, which browsers treat as secure. No Wi-Fi, no certificate.
"""

import logging
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

log = logging.getLogger("debrief.headset")

SERIAL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}")
QUEST_BROWSER = "com.oculus.browser"
EXECUTABLE = "adb.exe" if sys.platform == "win32" else "adb"
State = Literal["ready", "unauthorized", "offline", "no_permission"]


class UsbUnavailable(Exception):
    """The message says what a person can do about it."""


@dataclass(frozen=True)
class UsbDevice:
    serial: str
    state: State
    name: str


def bundled_tools() -> Path | None:
    """The copy of `adb` that ships with the app, or the one fetched in a source checkout."""
    frozen = getattr(sys, "_MEIPASS", None)
    root = Path(frozen) if frozen else Path(__file__).resolve().parents[3] / "packaging"
    folder = root / "platform-tools"
    return folder if (folder / EXECUTABLE).is_file() else None


def installed_adb() -> str | None:
    """An `adb` someone already has. Using theirs avoids restarting their running adb server."""
    home = Path.home()
    sdks = [home / "Library/Android/sdk", home / "Android/Sdk"]
    if local := os.environ.get("LOCALAPPDATA"):
        sdks.append(Path(local) / "Android/Sdk")
    for folder in sdks:
        if (candidate := folder / "platform-tools" / EXECUTABLE).is_file():
            return str(candidate)
    return shutil.which("adb")


def parse_devices(output: str) -> list[UsbDevice]:
    """Read `adb devices -l`. A phone that happens to be plugged in is not a headset."""
    found: list[UsbDevice] = []
    for line in output.splitlines():
        parts = line.split()
        if len(parts) < 2 or line.startswith(("List of devices", "*")):
            continue
        serial, state = parts[0], parts[1]
        if not SERIAL.fullmatch(serial):
            continue
        model = next((part[6:] for part in parts if part.startswith("model:")), "")
        if state == "device":
            if model.startswith("Quest"):
                found.append(UsbDevice(serial, "ready", f"Meta {model.replace('_', ' ')}"))
        elif state == "unauthorized":
            found.append(UsbDevice(serial, "unauthorized", "Headset waiting for permission"))
        elif state == "offline":
            found.append(UsbDevice(serial, "offline", "Headset not responding"))
        elif state == "no" and parts[2:3] == ["permissions"]:
            found.append(UsbDevice(serial, "no_permission", "Headset blocked by this computer"))
    return found


class Adb:
    def __init__(self, directory: Path, *, configured: str | None = None):
        self.directory, self.configured = directory, configured
        self._lock = threading.Lock()
        self._executable: str | None = None
        self._started_server = False

    def executable(self) -> str | None:
        with self._lock:
            if self._executable is None:
                self._executable = self.configured or installed_adb() or self._unpack()
            return self._executable

    def _unpack(self) -> str | None:
        """Run `adb` from the data folder. Its server outlives the app, and a program running
        from the install folder would block updates on Windows and vanish with an AppImage."""
        source = bundled_tools()
        if source is None:
            return None
        destination = self.directory / "platform-tools"
        try:
            for item in source.rglob("*"):
                if not item.is_file():
                    continue
                target = destination / item.relative_to(source)
                if target.is_file() and target.read_bytes() == item.read_bytes():
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(item, target)
                target.chmod(0o755)
        except OSError:
            # An adb server still running from an earlier version keeps its files open.
            log.warning("adb could not be updated; using the copy already there")
        unpacked = destination / EXECUTABLE
        return str(unpacked) if unpacked.is_file() else None

    def _run(self, arguments: list[str], *, quiet: bool = False, timeout: float = 15) -> str:
        executable = self.executable()
        if executable is None:
            raise UsbUnavailable("This copy of Debrief cannot use USB. Connect over Wi-Fi.")
        try:
            done = subprocess.run(  # noqa: S603 - a fixed program and checked arguments
                [executable, *arguments],
                stdin=subprocess.DEVNULL,
                # The server `start-server` leaves behind would hold a captured pipe open.
                stdout=subprocess.DEVNULL if quiet else subprocess.PIPE,
                stderr=subprocess.DEVNULL if quiet else subprocess.PIPE,
                timeout=timeout,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise UsbUnavailable(
                "USB did not respond. Unplug the headset, plug it in again, and retry."
            ) from error
        output = "" if quiet else (done.stdout + done.stderr).decode(errors="replace")
        if done.returncode != 0:
            log.warning("adb %s failed: %s", arguments[0], output.strip()[:300])
            raise UsbUnavailable(
                "USB did not respond. Unplug the headset, plug it in again, and retry."
            )
        return output

    def _ensure_server(self) -> None:
        port = int(os.environ.get("ANDROID_ADB_SERVER_PORT") or 5037)
        with socket.socket() as probe:
            probe.settimeout(0.5)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return
        self._run(["start-server"], quiet=True, timeout=30)
        self._started_server = True

    def devices(self) -> list[UsbDevice]:
        self._ensure_server()
        return parse_devices(self._run(["devices", "-l"]))

    def is_forwarded(self, serial: str, port: int) -> bool:
        listed = self._run(["-s", serial, "reverse", "--list"])
        return f"tcp:{port} tcp:{port}" in listed

    def forward(self, serial: str, port: int) -> None:
        self._run(["-s", serial, "reverse", f"tcp:{port}", f"tcp:{port}"])

    def unforward(self, serial: str, port: int) -> None:
        self._run(["-s", serial, "reverse", "--remove", f"tcp:{port}"])

    def open_page(self, serial: str, url: str) -> None:
        """Open a page in Quest Browser. The headset's shell reads the address, so quote it."""
        view = ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW"]
        view += ["-d", shlex.quote(url)]
        # `am` reports failure in its text, not its exit code.
        if "Error" in self._run([*view, QUEST_BROWSER]) and "Error" in self._run(view):
            raise UsbUnavailable("The headset could not open its browser. Open it and retry.")

    def close(self) -> None:
        if not self._started_server:
            return
        self._started_server = False
        try:
            self._run(["kill-server"], quiet=True)
        except UsbUnavailable:
            log.warning("The adb server could not be stopped")
