import hashlib
import struct
import time
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from wpiutil.log import DataLogReader

from backend.app.import_worker import process_one
from backend.app.main import create_app
from backend.app.routes import logs
from backend.app.services.log_storage import LogStorage
from backend.app.services.sample_log import sample_log
from backend.app.services.wpilog_import import parse_log, read_records


def local_client(app):
    return TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))


@pytest.fixture
def client(tmp_path: Path):
    app = create_app(data_dir=tmp_path / "logs", start_import_worker=False)
    with local_client(app) as client:
        yield client


def upload(client: TestClient, data: bytes | None = None, name: str = "Match 12.wpilog"):
    return client.post(
        "/api/v1/sessions/import",
        params={"filename": name},
        content=sample_log() if data is None else data,
    )


def finish(client: TestClient, session_id: str):
    assert process_one(client.app.state.log_storage)
    return client.get(f"/api/v1/sessions/{session_id}").json()


def test_import_original_catalog_and_exact_evidence(client: TestClient):
    before = client.get("/api/diagnostics").json()
    response = upload(client)
    assert response.status_code == 202
    source = response.json()
    assert source["status"] == "queued"
    assert source["sha256"] == hashlib.sha256(sample_log()).hexdigest()
    assert "sample_count" not in source
    result = finish(client, source["id"])
    assert result["status"] == "ready"
    assert result["sample_count"] == 18
    catalog = client.get(f"/api/v1/sessions/{source['id']}/signals").json()
    voltage = next(item for item in catalog["items"] if item["name"] == "Power/BatteryVoltage")
    assert voltage["unit"] == "V"
    readings = client.get(
        f"/api/v1/sessions/{source['id']}/signals/{voltage['id']}/records", params={"limit": 2}
    ).json()
    assert [item["value"] for item in readings["items"]] == ["12.6", "12.4"]
    assert readings["next_after"] == readings["items"][-1]["ordinal"]
    evidence = client.get(
        f"/api/v1/sessions/{source['id']}/records/{readings['items'][0]['ordinal']}"
    ).json()
    assert evidence["source"]["sha256"] == source["sha256"]
    record = evidence["record"]
    # The saved location must identify the independently decoded native source record.
    native_reader = DataLogReader(
        str(client.app.state.log_storage.folder(source["id"]) / "source.wpilog")
    )
    native = next(
        value
        for ordinal, value in enumerate(native_reader, start=1)
        if ordinal == record["ordinal"]
    )
    assert native.getDouble() == 12.6
    original_frame = sample_log()[
        record["byte_offset"] : record["byte_offset"] + record["byte_length"]
    ]
    assert struct.unpack("<d", original_frame[-8:])[0] == 12.6
    assert client.get(f"/api/v1/sessions/{source['id']}/source").content == sample_log()
    assert client.get("/api/diagnostics").json() == before
    assert client.get("/api/v1/sessions").headers["cache-control"] == "no-store"


def test_duplicate_imports_are_idempotent_and_private(client: TestClient):
    first, second = upload(client).json(), upload(client).json()
    assert first["id"] == second["id"]
    assert len(client.get("/api/v1/sessions").json()["items"]) == 1
    folders = [path for path in client.app.state.log_storage.directory.iterdir() if path.is_dir()]
    assert len(folders) == 1
    assert client.get(f"/team/diagnostics/{first['id']}/source.wpilog").status_code == 404
    assert client.get("/robodiag.sqlite3").status_code == 404


def test_pagination_search_and_source_scoping(client: TestClient):
    first = upload(client).json()
    finish(client, first["id"])
    second = client.post("/api/v1/sessions/sample").json()
    finish(client, second["id"])
    page = client.get("/api/v1/sessions", params={"limit": 1}).json()
    assert page["next_offset"] == 1
    assert len(client.get("/api/v1/sessions", params={"offset": 1}).json()["items"]) == 1
    root = f"/api/v1/sessions/{first['id']}"
    signals = client.get(f"{root}/signals", params={"limit": 1}).json()
    assert signals["next_offset"] == 1
    assert client.get(f"{root}/signals", params={"search": "%"}).json()["items"] == []
    assert len(client.get(f"{root}/signals", params={"search": "voltage"}).json()["items"]) == 1
    assert client.get(f"{root}/signals/9999/records").status_code == 404
    assert client.get(f"{root}/records/9999").status_code == 404
    assert client.get(f"{root}/signals", params={"limit": 1000}).status_code == 422


@pytest.mark.parametrize(
    "name", ["../../robot.wpilog", "C:\\robot.wpilog", "robot.txt", "bad\x00.wpilog"]
)
def test_bad_filenames_do_not_create_sources(client: TestClient, name: str):
    assert upload(client, name=name).status_code == 415
    assert client.get("/api/v1/sessions").json()["items"] == []


def test_empty_oversize_and_malformed_inputs(client: TestClient, monkeypatch):
    assert upload(client, b"").status_code == 400
    monkeypatch.setattr(logs, "MAX_UPLOAD_BYTES", 100)
    assert upload(client).status_code == 413
    assert client.get("/api/v1/sessions").json()["items"] == []
    monkeypatch.setattr(logs, "MAX_UPLOAD_BYTES", 10000)
    source = upload(client, b"not a WPILOG file").json()
    result = finish(client, source["id"])
    assert result["status"] == "failed"
    assert "not a WPILib" in result["message"]
    assert client.get(f"/api/v1/sessions/{source['id']}/signals").status_code == 409
    assert client.get(f"/api/v1/sessions/{source['id']}/source").content == b"not a WPILOG file"


def test_chunked_upload_limit_is_enforced(client: TestClient, monkeypatch):
    monkeypatch.setattr(logs, "MAX_UPLOAD_BYTES", 10)
    response = client.post(
        "/api/v1/sessions/import?filename=robot.wpilog", content=iter([b"123456", b"123456"])
    )
    assert response.status_code == 413
    assert not [path for path in client.app.state.log_storage.directory.iterdir() if path.is_dir()]


def test_truncated_tail_is_partial_not_healthy(client: TestClient):
    source = upload(client, sample_log()[:-3]).json()
    result = finish(client, source["id"])
    assert result["status"] == "partial"
    assert result["sample_count"] == 17
    assert any("incomplete" in warning for warning in result["warnings"])
    assert "healthy" not in result


def test_cancel_and_remove_delete_catalog_and_private_files(client: TestClient):
    source = upload(client).json()
    root = f"/api/v1/sessions/{source['id']}"
    assert client.delete(root).status_code == 409
    assert client.post(f"{root}/cancel").status_code == 200
    assert finish(client, source["id"])["status"] == "cancelled"
    assert client.delete(root).status_code == 204
    assert not client.app.state.log_storage.folder(source["id"]).exists()
    assert client.get(root).status_code == 404
    assert client.get(f"{root}/source").status_code == 404


def test_ready_removal_cascades_signals(client: TestClient):
    source = upload(client).json()
    finish(client, source["id"])
    assert client.delete(f"/api/v1/sessions/{source['id']}").status_code == 204
    store = client.app.state.log_storage
    with store.engine.connect() as connection:
        assert connection.scalar(sa.select(sa.func.count()).select_from(store.signals)) == 0


def test_retry_cancelled_import_reuses_the_original_and_session(client: TestClient):
    source = upload(client).json()
    root = f"/api/v1/sessions/{source['id']}"
    client.post(f"{root}/cancel")
    assert finish(client, source["id"])["status"] == "cancelled"
    for _ in range(2):
        retry = client.post(f"{root}/retry")
        assert retry.status_code == 202 and retry.json()["status"] == "queued"
        assert retry.json()["id"] == source["id"]
    assert finish(client, source["id"])["status"] == "ready"
    assert client.post(f"{root}/retry").json()["status"] == "ready"
    assert client.get(f"{root}/source").content == sample_log()


@pytest.mark.parametrize("damage", ["missing", "corrupt"])
def test_damaged_saved_readings_preserve_the_original(client: TestClient, damage: str):
    source = upload(client).json()
    finish(client, source["id"])
    path = client.app.state.log_storage.folder(source["id"]) / "records.parquet"
    if damage == "missing":
        path.unlink()
    else:
        path.write_bytes(b"corrupted saved readings")
    root = f"/api/v1/sessions/{source['id']}"
    response = client.get(f"{root}/signals/1/records")
    assert response.status_code == 409
    assert "missing or damaged" in response.json()["detail"]
    assert client.get(f"{root}/records/4").status_code == 409
    assert client.get(f"{root}/source").content == sample_log()


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": "https://untrusted.example"},
        {"Host": "untrusted.example"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
    ],
)
def test_other_websites_cannot_read_or_change_logs(client: TestClient, headers: dict):
    assert client.get("/api/v1/sessions", headers=headers).status_code == 403
    assert client.post("/api/v1/sessions/sample", headers=headers).status_code == 403


def test_network_clients_cannot_read_private_logs(tmp_path: Path):
    app = create_app(data_dir=tmp_path / "logs", start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("192.168.1.20", 50000)) as client:
        assert client.get("/api/v1/sessions").status_code == 403
        assert client.get("/api/health").status_code == 200


def test_real_worker_recovers_an_interrupted_import_across_restarts(tmp_path: Path):
    directory = tmp_path / "logs"
    app = create_app(data_dir=directory, start_import_worker=False)
    with local_client(app) as client:
        source = upload(client).json()
        assert app.state.log_storage.claim() == source["id"]
        (directory / source["id"] / "records.pending.parquet").write_bytes(b"interrupted")
    recovered = create_app(data_dir=directory, start_import_worker=True)
    with local_client(recovered) as client:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            result = client.get(f"/api/v1/sessions/{source['id']}").json()
            if result["status"] not in ("queued", "processing"):
                break
            time.sleep(0.05)
        assert result["status"] == "ready"
        assert result["sha256"] == source["sha256"]
        assert result["sample_count"] == 18
        assert not (directory / source["id"] / "records.pending.parquet").exists()
    with local_client(create_app(data_dir=directory, start_import_worker=False)) as client:
        assert client.get(f"/api/v1/sessions/{source['id']}").json()["status"] == "ready"


def test_repeated_worker_crashes_stop_retrying(client: TestClient):
    source = upload(client).json()
    store: LogStorage = client.app.state.log_storage
    for _ in range(3):
        assert store.claim() == source["id"]
        store.recover()
    assert store.get(source["id"]).status == "failed"
    assert store.claim() is None


def test_entry_reuse_large_integer_and_nonfinite_values(tmp_path: Path):
    def record(entry: int, payload: bytes, timestamp: int) -> bytes:
        return b"\x7f" + struct.pack("<IIQ", entry, len(payload), timestamp) + payload

    def text(value: str) -> bytes:
        raw = value.encode()
        return struct.pack("<I", len(raw)) + raw

    def start(kind: str) -> bytes:
        return record(
            0, b"\x00" + struct.pack("<I", 1) + text("Device/Value") + text(kind) + text(""), 1
        )

    source = tmp_path / "source.wpilog"
    data = b"WPILOG\x00\x01\x00\x00\x00\x00" + start("int64")
    data += record(1, struct.pack("<q", 2**63 - 1), 3)
    data += record(0, b"\x01" + struct.pack("<I", 1), 4) + start("double")
    data += record(1, struct.pack("<d", float("nan")), 2)
    source.write_bytes(data)
    result = parse_log(source, tmp_path / "records.parquet", cancelled=lambda: False)
    assert len(result.signals) == 2
    rows = read_records(tmp_path / "records.parquet").items
    assert rows[0].signal_id != rows[1].signal_id
    assert rows[0].value == str(2**63 - 1)
    assert rows[1].quality == "invalid"
    assert rows[1].timestamp_us == 2
    assert result.warnings


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/sessions?offset={n}",
        "/api/v1/sessions/{id}/signals?offset={n}",
        "/api/v1/sessions/{id}/signals/{n}/records",
        "/api/v1/sessions/{id}/signals/1/records?after={n}",
        "/api/v1/sessions/{id}/records/{n}",
        "/api/v1/sessions/{id}/series?signal_id={n}",
    ],
)
def test_numbers_too_large_to_store_are_refused_instead_of_crashing(client: TestClient, path: str):
    # One past the largest integer SQLite can hold. Found by fuzzing the API from its schema.
    response = client.get(path.format(id=uuid4(), n=2**63))
    assert response.status_code == 422, response.text
