"""A headset on a USB cable: opened and paired in one step, and then only able to read."""

import json
import shutil
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.services import headset as headset_service
from backend.app.services import headset_usb
from backend.app.services.headset_usb import Adb, parse_devices
from backend.tests.test_headset_listener import QUEST_2, saved_report

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the stand-in adb is a script")
FAKE = Path(__file__).with_name("fake_adb.py")


class Cable:
    """The stand-in `adb` and what it has seen."""

    def __init__(self, folder: Path):
        self.program = folder / "adb.py"
        shutil.copyfile(FAKE, self.program)
        self.program.write_text(f"#!{sys.executable}\n{self.program.read_text()}")
        self.program.chmod(0o755)

    @property
    def state(self) -> dict:
        saved = self.program.with_suffix(".json")
        return json.loads(saved.read_text()) if saved.is_file() else {}

    def change(self, **values) -> None:
        temporary = self.program.with_suffix(".test.tmp")
        temporary.write_text(json.dumps({**self.state, **values}))
        temporary.replace(self.program.with_suffix(".json"))


@pytest.fixture
def cable(tmp_path: Path) -> Cable:
    return Cable(tmp_path)


@pytest.fixture
def client(tmp_path: Path, cable: Cable, monkeypatch):
    monkeypatch.setenv("DEBRIEF_HEADSET_HOST", "127.0.0.1")
    monkeypatch.setenv("DEBRIEF_HEADSET_PORT", "0")
    monkeypatch.setenv("DEBRIEF_HEADSET_USB_PORT", "0")
    monkeypatch.setenv("DEBRIEF_ADB", str(cable.program))
    # A developer's own adb server must not stop the stand-in being started and stopped.
    monkeypatch.setenv("ANDROID_ADB_SERVER_PORT", "1")
    models = tmp_path / "models"
    (models / "robot").mkdir(parents=True)
    (models / "robot" / "robot.gltf").write_text('{"asset": {"version": "2.0"}}')
    app = create_app(data_dir=tmp_path / "data", models_dir=models, start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as client:
        yield client


def opened(cable: Cable) -> tuple[str, str, str]:
    """The address the headset was sent to: its origin, one-time ticket, and query."""
    url = urlsplit(cable.state["opened"][-1])
    ticket = parse_qs(url.fragment)["usb"][0]
    return f"{url.scheme}://{url.netloc}", ticket, url.query


def test_one_step_opens_and_pairs_a_headset_that_can_only_read(client, cable):
    report = saved_report(client)
    status = client.get("/api/v1/headset/usb").json()
    assert status["available"] and status["connected"] is None
    assert [(item["name"], item["state"]) for item in status["devices"]] == [
        ("Meta Quest 3", "ready")
    ]

    connected = client.post("/api/v1/headset/usb/open", json={"report_id": report["id"]})
    assert connected.status_code == 200, connected.text
    assert connected.json()["connected"] == status["devices"][0]["serial"]
    origin, ticket, query = opened(cable)
    port = urlsplit(origin).port
    assert origin == f"http://localhost:{port}" and query == f"report={report['id']}"
    assert cable.state["forwarded"] == [f"tcp:{port}"]
    computer = client.get("/api/v1/headset").json()
    # The cable does not open anything on the network.
    assert computer["usb"] is True and computer["enabled"] is False

    with httpx.Client(base_url=origin, headers={"User-Agent": QUEST_2}) as headset:
        assert headset.get(f"/api/v1/reports/{report['id']}").status_code == 401
        same_page = {"Origin": origin}
        paired = headset.post(
            "/api/v1/headset/pair-usb", json={"ticket": ticket}, headers=same_page
        )
        assert paired.status_code == 204, paired.text
        cookie = paired.headers["set-cookie"].lower()
        assert "httponly" in cookie and "samesite=strict" in cookie and "secure" not in cookie
        assert headset.get("/api/v1/headset/me").json() == {
            "paired": True,
            "name": "Meta Quest 2",
            "local": False,
        }
        assert headset.get(f"/api/v1/reports/{report['id']}").status_code == 200
        # Reaching this computer's loopback must not make a headset the computer.
        for path in ("/api/v1/headset", "/api/v1/ai/connections", "/api/v1/sessions"):
            assert headset.get(path).status_code == 404, path
        assert headset.get("/api/v1/headset/usb").status_code == 404
        assert headset.post("/api/v1/sessions/sample", headers=same_page).status_code == 404
        # The link works once.
        again = headset.post("/api/v1/headset/pair-usb", json={"ticket": ticket}, headers=same_page)
        assert again.status_code == 403
        # Another page, or another name pointed at this computer, is refused.
        elsewhere = {"Origin": "http://example.com"}
        assert headset.post("/api/v1/headset/sign-out", headers=elsewhere).status_code == 403
        assert headset.get("/api/v1/headset/me", headers={"Host": "evil.test"}).status_code == 421


def test_the_computer_can_choose_what_the_headset_shows(client, cable):
    report = saved_report(client)
    client.post("/api/v1/headset/usb/open", json={})
    origin, ticket, _ = opened(cable)
    assert client.post("/api/v1/headset/show", json={"report_id": report["id"]}).json() == {
        "watching": False
    }
    with httpx.Client(base_url=origin) as headset:
        headset.post("/api/v1/headset/pair-usb", json={"ticket": ticket})
        before = headset.get("/api/v1/headset/shown").json()
        assert before["report_id"] == report["id"]
        assert client.post("/api/v1/headset/show", json={"report_id": report["id"]}).json() == {
            "watching": True
        }
        after = headset.get("/api/v1/headset/shown").json()
        assert after["sequence"] != before["sequence"]
    unknown = client.post("/api/v1/headset/show", json={"report_id": str(uuid4())})
    assert unknown.status_code == 404


def test_replugging_restores_the_connection_and_turning_off_removes_it(client, cable, monkeypatch):
    monkeypatch.setattr(headset_service, "USB_KEEP_SECONDS", 0.05)
    client.post("/api/v1/headset/usb/open", json={})
    origin, _, _ = opened(cable)
    # A request that is refused must not stop the first headset being looked after.
    assert client.post("/api/v1/headset/usb/open", json={"serial": "OTHER"}).status_code == 503
    cable.change(forwarded=[])  # What unplugging does.
    end = time.monotonic() + 10
    while not cable.state["forwarded"] and time.monotonic() < end:
        time.sleep(0.05)
    assert cable.state["forwarded"] == [f"tcp:{urlsplit(origin).port}"]

    assert client.post("/api/v1/headset/disable").json()["usb"] is False
    assert cable.state["forwarded"] == []
    # Debrief started the adb server, so it stops it.
    assert cable.state["calls"][-1] == "kill-server"
    with pytest.raises(httpx.TransportError):
        httpx.get(f"{origin}/api/health", timeout=2)


def test_problems_say_what_to_do(client, cable):
    cable.change(devices=["1WMHHFAKE0001 unauthorized usb:1-1"])
    status = client.get("/api/v1/headset/usb").json()
    assert status["devices"][0]["state"] == "unauthorized"
    refused = client.post("/api/v1/headset/usb/open", json={})
    assert refused.status_code == 503 and "allow USB debugging" in refused.json()["detail"]
    # A serial that is not plugged in is never passed to adb.
    cable.change(devices=[])
    assert client.post("/api/v1/headset/usb/open", json={"serial": "-x"}).status_code == 503
    assert not any("-x" in call for call in cable.state["calls"])
    cable.change(broken=True)
    status = client.get("/api/v1/headset/usb").json()
    assert status["devices"] == [] and "Unplug the headset" in status["problem"]


def test_a_one_time_link_is_useless_over_wifi(client):
    client.post("/api/v1/headset/enable")
    url = client.get("/api/v1/headset").json()["addresses"][0]
    with httpx.Client(base_url=url, verify=False) as headset:  # noqa: S501 - our own test listener
        assert (
            headset.post("/api/v1/headset/pair-usb", json={"ticket": "a" * 43}).status_code == 404
        )


def test_a_copy_without_adb_says_so(tmp_path, monkeypatch):
    monkeypatch.setattr(headset_usb, "installed_adb", lambda: None)
    monkeypatch.setattr(headset_usb, "bundled_tools", lambda: None)
    assert Adb(tmp_path).executable() is None


def test_the_bundled_adb_runs_from_the_data_folder(tmp_path, monkeypatch):
    source = tmp_path / "app" / "platform-tools"
    (source / "lib64").mkdir(parents=True)
    (source / headset_usb.EXECUTABLE).write_text("adb")
    (source / "lib64" / "libc++").write_text("library")
    monkeypatch.setattr(headset_usb, "installed_adb", lambda: None)
    monkeypatch.setattr(headset_usb, "bundled_tools", lambda: source)
    found = Adb(tmp_path / "data").executable()
    assert found == str(tmp_path / "data" / "platform-tools" / headset_usb.EXECUTABLE)
    assert (tmp_path / "data/platform-tools/lib64/libc++").read_text() == "library"


def test_only_headsets_are_listed():
    listed = parse_devices(
        "* daemon started successfully *\n"
        "List of devices attached\n"
        "AAA device usb:1 product:hollywood model:Quest_2 device:hollywood\n"
        "BBB device usb:2 product:panther model:Pixel_7 device:panther\n"
        "CCC unauthorized usb:3\n"
        "DDD no permissions (user in plugdev group); see [http://developer.android.com]\n"
        "EEE offline\n"
        "-bad device model:Quest_3\n"
    )
    assert [(item.serial, item.state, item.name) for item in listed] == [
        ("AAA", "ready", "Meta Quest 2"),
        ("CCC", "unauthorized", "Headset waiting for permission"),
        ("DDD", "no_permission", "Headset blocked by this computer"),
        ("EEE", "offline", "Headset not responding"),
    ]
