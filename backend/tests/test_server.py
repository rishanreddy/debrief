"""The server as the desktop app starts it."""

import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from backend.app.services.processes import is_running

ROOT = Path(__file__).resolve().parents[2]


def test_a_finished_process_is_no_longer_running():
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        assert is_running(child.pid)
    finally:
        child.kill()
        child.wait(timeout=10)
    assert not is_running(child.pid)


def test_the_server_stops_when_the_desktop_app_is_gone(tmp_path):
    """A crashed or force-quit app cannot stop its server, so the server must notice by itself."""
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text('<div id="root"></div>')
    (tmp_path / "models" / "robot").mkdir(parents=True)
    app = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
    server = subprocess.Popen(  # noqa: S603 - this interpreter and temporary folders
        [sys.executable, "-m", "backend.server", "--port", "0", "--desktop"]
        + ["--data-dir", str(tmp_path / "data"), "--models-dir", str(tmp_path / "models")]
        + ["--frontend-dist", str(dist), "--parent-pid", str(app.pid)],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert server.stdout is not None
        port = int(server.stdout.readline().removeprefix("DEBRIEF_PORT="))
        deadline = time.monotonic() + 30
        while True:
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1)  # noqa: S310
                break
            except OSError:
                assert time.monotonic() < deadline, "the server did not start"
                time.sleep(0.1)
        app.kill()
        app.wait(timeout=10)
        assert server.wait(timeout=30) == 0
    finally:
        app.kill()
        if server.poll() is None:
            server.kill()
            server.wait(timeout=10)
