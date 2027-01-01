"""Logs the Driver Station keeps on this computer, and what the saved-log list says about each."""

import shutil
import sys
from pathlib import Path

import pytest

from backend.app.import_worker import first_check, process_one
from backend.app.services import station_folder
from backend.app.services.analysis_engine import process_analysis
from backend.tests.test_analysis import analyze
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_analysis import imported as log_import
from backend.tests.test_driver_station import CAN_ERRORS, FIXTURES, HEALTHY
from backend.tests.test_driver_station_api import imported
from backend.tests.test_model_uploads import export

client = analysis_client
URL = "/api/v1/station-logs"
MATCH_LOG = "2026_03_21 11_16_10 Sat"


@pytest.fixture
def folder(tmp_path: Path, monkeypatch):
    place = tmp_path / "DSLogs"
    place.mkdir()
    for file in FIXTURES.glob("2026_*"):
        shutil.copy(file, place)
    monkeypatch.setenv("DEBRIEF_DS_LOGS", str(place))
    return place


def names(client, **query) -> list[str]:
    return [item["name"] for item in client.get(URL, params=query).json()["items"]]


def test_a_computer_without_a_driver_station_offers_nothing(client, tmp_path, monkeypatch):
    assert client.get(URL).json() == {"items": [], "more": False}
    monkeypatch.setenv("DEBRIEF_DS_LOGS", str(tmp_path / "missing"))
    assert client.get(URL).json() == {"items": [], "more": False}


def test_windows_looks_in_the_driver_stations_own_folder(tmp_path, monkeypatch):
    monkeypatch.delenv("DEBRIEF_DS_LOGS")
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("PUBLIC", str(tmp_path))
    place = tmp_path / "Documents" / "FRC" / "Log Files" / "DSLogs"
    place.mkdir(parents=True)
    shutil.copy(FIXTURES / f"{MATCH_LOG}.dsevents", place)
    # Older Driver Stations wrote beside that folder instead.
    shutil.copy(FIXTURES / f"{HEALTHY}.dsevents", place.parent)
    assert {item.name for item in station_folder.find()} == {
        f"{MATCH_LOG}.dsevents",
        f"{HEALTHY}.dsevents",
    }


def test_new_logs_are_listed_newest_first_with_their_match(client, folder):
    (folder / "empty.dsevents").write_bytes(b"")
    listed = client.get(URL, params={"limit": 200}).json()
    assert [item["name"] for item in listed["items"]] == sorted(
        (file.name for file in folder.glob("2026*.dsevents")), reverse=True
    )
    match = next(item for item in listed["items"] if item["name"].startswith(MATCH_LOG))
    assert match["title"] == "Qualification match 2"
    assert match["started_at"].startswith("2026-03-21T15:16:10")
    assert client.get(URL, params={"limit": 1}).json()["more"] is True


def test_opening_one_copies_it_and_takes_it_off_the_list(client, folder):
    name = f"{MATCH_LOG}.dsevents"
    original = (folder / name).read_bytes()
    created = client.post(f"{URL}/open", json={"name": name})
    assert created.status_code == 202, created.text
    assert process_one(client.app.state.log_storage)
    saved = client.get(f"/api/v1/sessions/{created.json()['id']}").json()
    assert saved["status"] == "ready" and saved["summary"]["title"] == "Qualification match 2"
    assert client.get(f"/api/v1/sessions/{saved['id']}/source").content == original
    assert (folder / name).read_bytes() == original
    assert name not in names(client, limit=200)
    # The Driver Station was still writing it. The longer file is a new log to check.
    (folder / name).write_bytes(original + original[20:])
    assert name in names(client, limit=200)


@pytest.mark.parametrize(
    "name", ["../secret.dsevents", "missing.dsevents", "2026_03_21 11_16_10 Sat.dslog"]
)
def test_only_a_listed_event_log_can_be_opened(client, folder, name):
    (folder.parent / "secret.dsevents").write_bytes(b"x" * 100)
    assert client.post(f"{URL}/open", json={"name": name}).status_code == 404


def test_a_file_that_is_not_a_log_or_is_in_use_says_so_and_leaves_nothing_behind(
    client, folder, monkeypatch
):
    (folder / "2027_01_01.dsevents").write_bytes(b"not a log" * 10)
    before = set(client.app.state.log_storage.directory.iterdir())
    assert client.post(f"{URL}/open", json={"name": "2027_01_01.dsevents"}).status_code == 415
    real = Path.open

    def locked(self, *args, **options):
        if self.parent == folder:
            raise PermissionError("in use")
        return real(self, *args, **options)

    monkeypatch.setattr(Path, "open", locked)
    station_folder._read.cache_clear()
    assert client.get(URL).json()["items"][0]["title"] is None
    refused = client.post(f"{URL}/open", json={"name": f"{MATCH_LOG}.dsevents"})
    assert refused.status_code == 409 and "still using this log" in refused.json()["detail"]
    assert set(client.app.state.log_storage.directory.iterdir()) == before


def test_the_saved_log_list_says_what_the_newest_check_found(client):
    source = imported(client, CAN_ERRORS)

    def result():
        return client.get("/api/v1/sessions").json()["items"][0]["result"]

    assert result() is None
    report, _ = analyze(client, source["id"])
    assert result() == {"issues": 1, "critical": 0, "conclusive": True}
    client.post(
        f"/api/v1/reports/{report['id']}/findings/{report['findings'][0]['id']}/reviews",
        json={"status": "dismissed", "note": ""},
    )
    assert result() == {"issues": 0, "critical": 0, "conclusive": True}


def test_the_first_check_places_findings_on_the_team_cad_without_ai(client, tmp_path):
    asset = client.post(
        "/api/v1/model-assets", files=export("Power Distribution Hub (PDH)", format="glb")
    ).json()
    source = imported(client, CAN_ERRORS)
    analyses = client.app.state.analysis_storage
    request = first_check(analyses, source["id"], None)
    assert request.connection_id is None and str(request.model_asset_id) == asset["id"]
    analyses.submit(source["id"], request, "initial-basic-check-1")
    assert process_analysis(analyses)
    report = client.get(f"/api/v1/sessions/{source['id']}/reports").json()[0]
    (finding,) = report["findings"]
    assert finding["origin"] == "rule" and report["provenance"]["calls_made"] == 0
    assert finding["suggested_parts"][0]["name"] == "Power Distribution Hub (PDH)"
    assert finding["suggested_parts"][0]["confidence"] == "uncertain"
    assert not any("AI" in text for text in finding["limitations"])
    # Checking again by hand, also without AI, reaches the same place.
    again, _ = analyze(client, source["id"], {"model_asset_id": asset["id"]}, key="again")
    assert again["findings"][0]["suggested_parts"][0]["name"] == "Power Distribution Hub (PDH)"


def test_the_first_check_still_runs_without_a_robot_model(client, tmp_path):
    source = imported(client, CAN_ERRORS)
    for installed in (None, tmp_path / "no-model"):
        request = first_check(client.app.state.analysis_storage, source["id"], installed)
        assert request.model_context is None and request.model_asset_id is None


def test_the_first_check_already_uses_the_parts_the_team_confirmed(client):
    """Otherwise the page checks again with them, replacing a report someone just opened."""
    asset = client.post("/api/v1/model-assets", files=export(format="glb")).json()
    analyses = client.app.state.analysis_storage
    before = log_import(client)
    saved = client.post(
        f"/api/v1/sessions/{before}/revisions",
        json={
            "name": "Team robot",
            "model_fingerprint": asset["fingerprint"],
            "model_asset_id": asset["id"],
            "hierarchy_key": "robot",
            "components": [
                {
                    "id": "intake",
                    "name": "Intake controller",
                    "cad_paths": ["0/0"],
                    "placeholder_paths": [],
                }
            ],
            "bindings": [{"component_id": "intake", "signal_id": 2, "meaning": "connected"}],
        },
    )
    assert saved.status_code == 201, saved.text
    after = log_import(client)
    request = first_check(analyses, after, None)
    (carried,) = analyses.revisions(after)
    assert request.revision_id == carried.id and carried.bindings[0].component_id == "intake"
    # A page that opened first has carried them over already, and the check still uses them.
    assert first_check(analyses, after, None).revision_id == carried.id


def test_a_downloaded_report_names_the_match_and_says_where_to_look(client):
    client.post("/api/v1/model-assets", files=export("Power Distribution Hub (PDH)", format="glb"))
    source = imported(client, CAN_ERRORS)
    asset = client.get("/api/v1/model-assets/current").json()["asset"]["id"]
    report, _ = analyze(client, source["id"], {"model_asset_id": asset})
    finding = report["findings"][0]["id"]
    client.post(
        f"/api/v1/reports/{report['id']}/findings/{finding}/reviews",
        json={"status": "confirmed", "note": "Loose <CAN> wire at the PDH"},
    )
    page = client.get(f"/api/v1/reports/{report['id']}/export")
    assert "Power Distribution Hub (PDH). A place to start, not a confirmed cause." in page.text
    assert "Confirmed: Loose &lt;CAN&gt; wire at the PDH" in page.text
    assert "2025_08_07%2018_25_32%20Thu.html" in page.headers["content-disposition"]
    match = imported(client, MATCH_LOG)
    report, _ = analyze(client, match["id"])
    page = client.get(f"/api/v1/reports/{report['id']}/export")
    assert "<h1>Qualification match 2</h1>" in page.text
    assert "Qualification%20match%202" in page.headers["content-disposition"]


def test_a_log_cut_short_is_never_reported_as_read_in_full(client, folder):
    whole = imported(client, HEALTHY)
    report, _ = analyze(client, whole["id"])
    assert report["findings"] == [] and report["coverage"]["read_in_full"] is True

    def listed(session):
        items = client.get("/api/v1/sessions").json()["items"]
        return next(item["result"] for item in items if item["id"] == session)

    assert listed(whole["id"])["conclusive"] is True
    name = "2027_01_02 10_00_00 Sat.dsevents"
    (folder / name).write_bytes((FIXTURES / f"{HEALTHY}.dsevents").read_bytes()[:-5])
    created = client.post(f"{URL}/open", json={"name": name}).json()
    assert process_one(client.app.state.log_storage)
    assert client.get(f"/api/v1/sessions/{created['id']}").json()["status"] == "partial"
    report, _ = analyze(client, created["id"], key="cut")
    assert report["coverage"]["read_in_full"] is False
    assert listed(created["id"]) == {"issues": 0, "critical": 0, "conclusive": False}
