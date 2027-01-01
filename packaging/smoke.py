"""Check a built Debrief server before it ships: it starts, serves the app, finds the logs the
Driver Station saved on this computer, imports a log with its worker, finishes a review with basic
checks and with an AI model (a stand-in on this computer, so the bundled AI libraries are
exercised), and stops when the desktop app is gone. Uses only the standard library.

    uv run python packaging/smoke.py
"""

import json
import os
import queue
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOG = ROOT / "backend/tests/fixtures/ds/2025_08_07 18_25_32 Thu.dsevents"
MATCH = ROOT / "backend/tests/fixtures/ds/2026_03_21 11_16_10 Sat.dsevents"
SERVER = (
    ROOT
    / "packaging/dist/debrief-server"
    / ("debrief-server.exe" if sys.platform == "win32" else "debrief-server")
)
DIST = ROOT / "frontend/dist"


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def call(url: str, data: bytes | None = None, headers: dict | None = None) -> dict:
    request = urllib.request.Request(url, data=data, headers=headers or {})  # noqa: S310
    with urllib.request.urlopen(request, timeout=10) as response:  # noqa: S310 - local server
        return json.loads(response.read() or b"null")


def wait(check, seconds: float, what: str):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            if result := check():
                return result
        except OSError:
            pass
        time.sleep(0.5)
    raise SystemExit(f"Smoke test failed: {what}")


class StandInModel(BaseHTTPRequestHandler):
    """Answers like Ollama: one model, and a reply with no findings to every review."""

    def reply(self, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802 - the standard library's name
        self.reply({"models": [{"name": "smoke-model"}]})

    def do_POST(self):  # noqa: N802
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        content = json.dumps({"findings": [], "locations": []})
        self.reply(
            {
                "id": "smoke",
                "object": "chat.completion",
                "created": 0,
                "model": "smoke-model",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": content},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            }
        )

    def log_message(self, *_args):
        pass


def driver_station(scratch: Path) -> dict[str, str]:
    """Save a match log where the Driver Station would, and say how the server finds it."""
    if sys.platform == "win32":
        # The real folder, below a stand-in for C:\\Users\\Public.
        folder = scratch / "Public/Documents/FRC/Log Files/DSLogs"
        found = {"PUBLIC": str(scratch / "Public")}
    else:
        folder = scratch / "DSLogs"
        found = {"DEBRIEF_DS_LOGS": str(folder)}
    folder.mkdir(parents=True)
    (folder / MATCH.name).write_bytes(MATCH.read_bytes())
    return found


def review(base: str, session: str, body: dict, key: str) -> dict:
    def submit() -> str | None:
        try:
            return call(
                f"{base}/api/v1/sessions/{session}/analyses",
                json.dumps(body).encode(),
                {"Content-Type": "application/json", "Idempotency-Key": key},
            )["id"]
        except urllib.error.HTTPError as error:
            # Importing a log queues a basic check of its own, which may still be running.
            if error.code != 409:
                raise
            return None

    job = wait(submit, 90, "the log stayed busy with another check")
    report = wait(
        lambda: call(f"{base}/api/v1/jobs/{job}")["report_id"], 90, "the review did not finish"
    )
    return call(f"{base}/api/v1/reports/{report}")


def stop(process: subprocess.Popen) -> None:
    """Stop the server and its import worker, as the desktop app does when it quits."""
    if sys.platform == "win32":
        # terminate() would leave the worker running, holding the database open.
        taskkill = Path(os.environ.get("SYSTEMROOT", r"C:\Windows"), "System32", "taskkill.exe")
        subprocess.run(  # noqa: S603 - a fixed system command
            [str(taskkill), "/pid", str(process.pid), "/T", "/F"], capture_output=True, check=False
        )
    else:
        process.terminate()
    process.wait(timeout=20)


def main(server: Path = SERVER, dist: Path = DIST) -> None:
    with tempfile.TemporaryDirectory() as scratch, socket.socket() as occupied:
        # Make the preferred address unavailable. The packaged launcher must reserve another one.
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        port = occupied.getsockname()[1]
        models = Path(scratch) / "models"
        (models / "robot").mkdir(parents=True)
        (models / "component-map.json").write_bytes(
            (ROOT / "frontend/public/models/component-map.json").read_bytes()
        )
        # Stands in for the desktop app, which the server must not outlive.
        app = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(900)"])
        process = subprocess.Popen(  # noqa: S603 - the built server under test
            [
                str(server),
                "--port",
                str(port),
                "--desktop",
                "--data-dir",
                f"{scratch}/data",
                "--models-dir",
                str(models),
                "--frontend-dist",
                str(dist),
                "--parent-pid",
                str(app.pid),
            ],
            # Nothing from this machine's PATH: the build must carry everything it needs. Windows
            # still needs its system folders to open sockets.
            stdout=subprocess.PIPE,
            text=True,
            env={
                "DEBRIEF_DETECT_LOCAL_AI": "0",
                "PATH": "",
                # `adb` keeps its keys in the home folder. A spare port keeps it apart from any
                # adb server already running here, and `disable` below stops the one it starts.
                "HOME": scratch,
                "USERPROFILE": scratch,
                "ANDROID_ADB_SERVER_PORT": str(free_port()),
                **driver_station(Path(scratch)),
                **{
                    key: os.environ[key]
                    for key in ("SYSTEMROOT", "TEMP", "TMP")
                    if key in os.environ
                },
            },
        )
        listening = queue.Queue()

        def read_stdout():
            for line in process.stdout:
                if line.startswith("DEBRIEF_PORT="):
                    listening.put(int(line.split("=", 1)[1]))
                else:
                    print(line, end="")
            listening.put(None)

        threading.Thread(target=read_stdout, daemon=True).start()
        try:
            try:
                actual_port = listening.get(timeout=90)
            except queue.Empty:
                actual_port = None
            if actual_port is None or actual_port == port:
                raise SystemExit("Smoke test failed: the server did not choose a free address")
            base = f"http://127.0.0.1:{actual_port}"
            wait(
                lambda: call(f"{base}/api/health")["status"] == "ok", 90, "the server did not start"
            )
            with urllib.request.urlopen(f"{base}/", timeout=10) as page:  # noqa: S310
                if b'<div id="root">' not in page.read():
                    raise SystemExit("Smoke test failed: the app page was not served")
            # A headset connects over USB through the bundled adb, so it must run from the build.
            usb = call(f"{base}/api/v1/headset/usb")
            if not usb["available"] or usb["problem"]:
                raise SystemExit(f"Smoke test failed: the bundled adb did not run ({usb})")
            call(f"{base}/api/v1/headset/disable", b"{}", {"Content-Type": "application/json"})
            listed = call(f"{base}/api/v1/station-logs")["items"]
            if [item["title"] for item in listed] != ["Qualification match 2"]:
                raise SystemExit(f"Smoke test failed: the match log was not listed ({listed})")
            match = call(
                f"{base}/api/v1/station-logs/open",
                json.dumps({"name": MATCH.name}).encode(),
                {"Content-Type": "application/json"},
            )["id"]
            wait(
                lambda: call(f"{base}/api/v1/sessions/{match}/reports"),
                90,
                "the match log was not checked by itself",
            )
            boundary = uuid.uuid4().hex
            body = (
                (
                    f'--{boundary}\r\nContent-Disposition: form-data; name="dsevents"; '
                    f'filename="match.dsevents"\r\nContent-Type: application/octet-stream\r\n\r\n'
                ).encode()
                + LOG.read_bytes()
                + f"\r\n--{boundary}--\r\n".encode()
            )
            session = call(
                f"{base}/api/v1/sessions/import/driver-station",
                body,
                {"Content-Type": f"multipart/form-data; boundary={boundary}"},
            )["id"]
            wait(
                lambda: call(f"{base}/api/v1/sessions/{session}")["status"] == "ready",
                60,
                "the import worker did not open the log",
            )
            findings = review(base, session, {}, "smoke")["findings"]
            if not findings:
                raise SystemExit("Smoke test failed: no finding in a log with a CAN problem")
            model = ThreadingHTTPServer(("127.0.0.1", 0), StandInModel)
            threading.Thread(target=model.serve_forever, daemon=True).start()
            try:
                connection = call(
                    f"{base}/api/v1/ai/connections",
                    json.dumps(
                        {
                            "name": "Smoke model",
                            "provider": "ollama",
                            "endpoint": f"http://127.0.0.1:{model.server_port}",
                        }
                    ).encode(),
                    {"Content-Type": "application/json"},
                )["id"]
                ai = review(
                    base,
                    session,
                    {
                        "connection_id": connection,
                        "model_id": "smoke-model",
                        "allow_external": False,
                    },
                    "smoke-ai",
                )
            finally:
                model.shutdown()
            coverage = ai["coverage"]
            if ai["provenance"]["model_id"] != "smoke-model" or not coverage["ai_completed_chunks"]:
                raise SystemExit(f"Smoke test failed: the AI review did not run ({coverage})")
            # A crashed or force-quit app must not leave the server running, holding its port.
            app.kill()
            app.wait(timeout=10)
            try:
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                raise SystemExit("Smoke test failed: the server outlived the app") from None
            print(
                f"Smoke test passed: {len(findings)} finding(s) from a real Driver Station log, "
                "and an AI review through the bundled AI libraries."
            )
        finally:
            app.kill()
            if process.poll() is None:
                stop(process)


if __name__ == "__main__":
    main()
