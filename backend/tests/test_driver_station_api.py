"""Uploading a Driver Station event file, importing it, and reaching its original and evidence."""

import hashlib
from pathlib import Path
from urllib.parse import unquote

import pytest
from fastapi.testclient import TestClient

from backend.app.import_worker import process_one
from backend.app.main import create_app
from backend.app.routes import logs
from backend.app.services.sample_log import sample_log
from backend.tests.test_driver_station import (
    BROWNOUT,
    CAN_ERRORS,
    COMMS_LOST,
    FIXTURES,
    MATCH,
    START,
    header,
    record,
)

URL = "/api/v1/sessions/import/driver-station"


@pytest.fixture
def client(tmp_path: Path):
    app = create_app(data_dir=tmp_path / "logs", start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        yield client


def parts(stem: str, *roles: str):
    return [
        (
            role,
            (
                f"{stem}.{role}",
                (FIXTURES / f"{stem}.{role}").read_bytes(),
                "application/octet-stream",
            ),
        )
        for role in (roles or ("dsevents",))
    ]


def upload(client, stem: str = BROWNOUT, *roles: str):
    return client.post(URL, files=parts(stem, *roles))


def imported(client, stem: str = BROWNOUT):
    created = upload(client, stem)
    assert created.status_code == 202, created.text
    assert process_one(client.app.state.log_storage)
    return client.get(f"/api/v1/sessions/{created.json()['id']}").json()


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_an_event_file_uploads_as_one_session_that_keeps_its_original(client):
    created = upload(client)
    assert created.status_code == 202
    body = created.json()
    assert body["status"] == "queued" and body["format"] == "driver_station"
    assert body["filename"] == BROWNOUT
    events = FIXTURES / f"{BROWNOUT}.dsevents"
    assert [(f["role"], f["name"], f["sha256"]) for f in body["files"]] == [
        ("dsevents", events.name, sha(events))
    ]
    assert body["size_bytes"] == events.stat().st_size and body["sha256"] == sha(events)
    folder = client.app.state.log_storage.folder(body["id"])
    assert (folder / "source.dsevents").read_bytes() == events.read_bytes()
    assert not (folder / "source.dslog").exists()


def test_the_worker_imports_it_with_a_start_time_summary_and_event_signals_only(client):
    session = imported(client)
    assert session["status"] == "ready" and session["warnings"] == []
    assert session["started_at"] == "2026-02-28T21:31:26.251355Z"
    assert session["summary"]["warnings"] == 1 and session["sample_count"] == 2
    signals = client.get(f"/api/v1/sessions/{session['id']}/signals?limit=100").json()["items"]
    assert {item["name"]: item["source"] for item in signals} == {
        "Events/DriverStation": "dsevents",
        "Events/Warnings": "dsevents",
    }
    listed = client.get("/api/v1/sessions").json()["items"][0]
    assert listed["format"] == "driver_station" and listed["summary"]["warnings"] == 1


def evidence(client, session, signal_name: str):
    signals = client.get(f"/api/v1/sessions/{session['id']}/signals?limit=100").json()["items"]
    signal = next(item for item in signals if item["name"] == signal_name)
    first = client.get(f"/api/v1/sessions/{session['id']}/signals/{signal['id']}/records").json()
    ordinal = first["items"][0]["ordinal"]
    return client.get(f"/api/v1/sessions/{session['id']}/records/{ordinal}").json()


def test_a_record_names_the_original_file_and_the_bytes_it_came_from(client):
    session = imported(client)
    event = evidence(client, session, "Events/Warnings")
    own = FIXTURES / f"{BROWNOUT}.dsevents"
    assert event["source"]["filename"] == own.name and event["source"]["sha256"] == sha(own)
    assert event["source"]["size_bytes"] == own.stat().st_size
    assert "lost communication" in event["record"]["value"]
    data = own.read_bytes()
    start = event["record"]["byte_offset"]
    assert data[start : start + event["record"]["byte_length"]].find(b"lost communication") > 0


def test_the_original_can_be_downloaded_exactly(client):
    session = imported(client)
    base = f"/api/v1/sessions/{session['id']}/source"
    default = client.get(base)
    assert default.content == (FIXTURES / f"{BROWNOUT}.dsevents").read_bytes()
    assert f"{BROWNOUT}.dsevents" in unquote(default.headers["content-disposition"])
    assert client.get(base, params={"file": "dsevents"}).content == default.content
    assert client.get(base, params={"file": "dslog"}).status_code == 404
    assert client.get(base, params={"file": "wpilog"}).status_code == 404
    assert client.get(base, params={"file": "other"}).status_code == 422


def test_uploading_the_same_file_again_returns_the_same_session(client):
    first = upload(client).json()
    again = upload(client).json()
    assert again["id"] == first["id"]
    assert len(client.get("/api/v1/sessions").json()["items"]) == 1
    assert upload(client, MATCH).json()["id"] != first["id"]


def test_two_different_event_files_become_two_ready_sessions(client):
    assert (
        upload(client, MATCH).status_code == 202 and upload(client, COMMS_LOST).status_code == 202
    )
    while process_one(client.app.state.log_storage):
        pass
    states = [item["status"] for item in client.get("/api/v1/sessions").json()["items"]]
    assert states == ["ready", "ready"]


def nothing_kept(client):
    assert client.get("/api/v1/sessions").json()["items"] == []
    folders = [p for p in client.app.state.log_storage.directory.iterdir() if p.is_dir()]
    assert folders == []


@pytest.mark.parametrize(
    "files",
    [
        parts(BROWNOUT, "dslog"),
        # The telemetry file is refused even when it arrives with its event file.
        parts(BROWNOUT, "dsevents", "dslog"),
        parts(BROWNOUT, "dslog", "dsevents"),
        [("dsevents", ("renamed.dslog", b"x" * 40, "application/octet-stream"))],
        [("dslog", ("log.dsevents", b"x" * 40, "application/octet-stream"))],
    ],
)
def test_a_telemetry_file_is_refused_with_an_explanation_and_nothing_is_kept(client, files):
    response = client.post(URL, files=files)
    assert response.status_code == 415
    assert "dsevents file only" in response.json()["detail"]
    nothing_kept(client)


@pytest.mark.parametrize(
    ("files", "status", "message"),
    [
        ([("dsevents", ("notes.txt", b"hello", "text/plain"))], 415, "Choose the .dsevents"),
        ([("dsevents", ("a.dsevents", b"x" * 40, "application/octet-stream"))], 415, "version"),
        ([("dsevents", ("a.dsevents", b"", "application/octet-stream"))], 400, "empty"),
        (
            [("dsevents", ("a/b.dsevents", b"x" * 40, "application/octet-stream"))],
            415,
            "Choose the .dsevents",
        ),
        ([("dsevents", ("a.dsevents", b"short", "application/octet-stream"))], 415, "too short"),
        (
            [("wpilog", ("a.wpilog", sample_log(), "application/octet-stream"))],
            422,
            "Choose the .dsevents",
        ),
    ],
)
def test_files_that_are_not_driver_station_logs_are_refused_and_nothing_is_kept(
    client, files, status, message
):
    response = client.post(URL, files=files)
    assert response.status_code == status and message in response.json()["detail"]
    nothing_kept(client)


def test_a_header_from_another_format_version_names_the_version(client):
    version_three = header(START, version=3) + record()
    response = client.post(
        URL, files=[("dsevents", ("old.dsevents", version_three, "application/octet-stream"))]
    )
    assert response.status_code == 415 and "version 3" in response.json()["detail"]


def test_two_event_files_or_a_stray_field_are_refused(client):
    twice = parts(BROWNOUT) + parts(MATCH)
    assert client.post(URL, files=twice).status_code == 415
    stray = client.post(URL, data={"note": "hi"}, files=parts(BROWNOUT))
    assert 400 <= stray.status_code < 500
    nothing = client.post(URL, files=[])
    assert 400 <= nothing.status_code < 500
    nothing_kept(client)


def test_a_file_over_the_limit_is_refused_while_it_is_received(client, monkeypatch):
    monkeypatch.setattr(logs, "MAX_UPLOAD_BYTES", 10_000)
    small = (FIXTURES / f"{COMMS_LOST}.dsevents").read_bytes()
    assert len(small) < 10_000
    ok = client.post(URL, files=[("dsevents", ("a.dsevents", small, "application/octet-stream"))])
    assert ok.status_code == 202
    larger = (FIXTURES / f"{CAN_ERRORS}.dsevents").read_bytes()
    assert len(larger) > 10_000
    response = client.post(
        URL, files=[("dsevents", ("b.dsevents", larger, "application/octet-stream"))]
    )
    assert response.status_code == 413 and "100 MB" in response.json()["detail"]


def test_a_body_larger_than_one_file_is_refused_before_it_is_read(client, monkeypatch):
    monkeypatch.setattr(logs, "MAX_DRIVER_STATION_BODY", 100)
    response = upload(client)
    assert response.status_code == 413


def test_a_log_with_nothing_readable_fails_with_a_plain_message_and_can_be_removed(client):
    # A valid header and no events at all.
    created = client.post(
        URL, files=[("dsevents", ("empty.dsevents", header(), "application/octet-stream"))]
    )
    assert created.status_code == 202
    assert process_one(client.app.state.log_storage)
    failed = client.get(f"/api/v1/sessions/{created.json()['id']}").json()
    assert failed["status"] == "failed" and "no recorded readings" in failed["message"]
    assert client.delete(f"/api/v1/sessions/{failed['id']}").status_code == 204
    assert not client.app.state.log_storage.folder(failed["id"]).exists()


def test_removing_a_session_removes_its_original(client):
    session = imported(client)
    folder = client.app.state.log_storage.folder(session["id"])
    assert (folder / "source.dsevents").exists()
    assert client.delete(f"/api/v1/sessions/{session['id']}").status_code == 204
    assert not folder.exists()


def test_a_wpilog_session_still_works_and_lists_its_one_file(client):
    sample = client.post("/api/v1/sessions/sample").json()
    process_one(client.app.state.log_storage)
    assert sample["format"] == "wpilog"
    assert [(f["role"], f["name"]) for f in sample["files"]] == [
        ("wpilog", "Sample robot log.wpilog")
    ]
    base = f"/api/v1/sessions/{sample['id']}/source"
    assert client.get(base).content == sample_log()
    assert client.get(base, params={"file": "wpilog"}).content == sample_log()
    assert client.get(base, params={"file": "dslog"}).status_code == 404
    uploaded = client.post(
        "/api/v1/sessions/import?filename=Match.wpilog",
        content=sample_log().replace(b"Synthetic sample", b"Recorded match A"),
    ).json()
    assert (
        uploaded["files"][0]["role"] == "wpilog" and uploaded["files"][0]["name"] == "Match.wpilog"
    )
