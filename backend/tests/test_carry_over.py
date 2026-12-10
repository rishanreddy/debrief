"""A team confirms a part once. Later logs from the same robot reuse it, matched by name."""

import json
import struct

from backend.app.import_worker import process_one
from backend.tests.test_analysis import analyze, imported, revision
from backend.tests.test_analysis import client as analysis_client

client = analysis_client


def wpilog(entries: list[tuple[int, str, str]]) -> bytes:
    """A small WPILOG whose signal ids follow the order given, so ids differ between logs."""

    def record(entry: int, payload: bytes, timestamp: int) -> bytes:
        return b"\x7f" + struct.pack("<IIQ", entry, len(payload), timestamp) + payload

    def text(value: str) -> bytes:
        encoded = value.encode()
        return struct.pack("<I", len(encoded)) + encoded

    data = bytearray(b"WPILOG\x00\x01\x00\x00\x00\x00")
    for entry, name, kind in entries:
        metadata = json.dumps({"unit": "V"}) if kind == "double" else ""
        payload = b"\x00" + struct.pack("<I", entry) + text(name) + text(kind) + text(metadata)
        data.extend(record(0, payload, 1))
    for entry, _, kind in entries:
        for second in range(3):
            value = (
                struct.pack("<d", 12.5)
                if kind == "double"
                else bytes([second != 1])
                if kind == "boolean"
                else b"ok"
            )
            data.extend(record(entry, value, (second + 1) * 1_000_000))
    return bytes(data)


def upload(client, entries, name):
    source = client.post(f"/api/v1/sessions/import?filename={name}", content=wpilog(entries)).json()
    process_one(client.app.state.log_storage)
    return source["id"]


def signal_id(client, session, name):
    signals = client.get(f"/api/v1/sessions/{session}/signals").json()["items"]
    return next(item["id"] for item in signals if item["name"] == name)


def carry(client, session):
    fingerprint = client.get("/api/v1/robot-model").json()["fingerprint"]
    return client.post(
        f"/api/v1/sessions/{session}/revisions/carry-over", json={"model_fingerprint": fingerprint}
    )


def test_a_confirmed_assignment_follows_the_signal_name_into_the_next_log(client):
    first = imported(client)
    revision(client, first, meaning="connected", signal=2)
    # In the second log the same device is a different signal id, and unrelated signals come first.
    second = upload(
        client,
        [
            (1, "Messages", "string"),
            (2, "Power/BatteryVoltage", "double"),
            (3, "Intake/ControllerConnected", "boolean"),
        ],
        "next.wpilog",
    )
    assert signal_id(client, second, "Intake/ControllerConnected") == 3
    result = carry(client, second)
    assert result.status_code == 200, result.text
    carried = result.json()
    assert carried["session_id"] == second
    assert [item["signal_id"] for item in carried["bindings"]] == [3]
    assert carried["bindings"][0]["meaning"] == "connected"
    assert carried["components"][0]["id"] == "intake_controller"
    # The original assignment is unchanged, and the new log now has its own copy.
    assert (
        client.get(f"/api/v1/sessions/{first}/revisions").json()[0]["bindings"][0]["signal_id"] == 2
    )
    assert client.get(f"/api/v1/sessions/{second}/revisions").json()[0]["id"] == carried["id"]
    # Asking again does not pile up copies.
    assert carry(client, second).json() is None
    assert len(client.get(f"/api/v1/sessions/{second}/revisions").json()) == 1
    # The carried assignment drives the next analysis like a confirmed one.
    report, _ = analyze(client, second, {"revision_id": carried["id"]}, key="carried")
    assert report["revision"]["id"] == carried["id"]


def test_nothing_is_carried_when_names_types_or_models_do_not_match(client):
    first = imported(client)
    revision(client, first, meaning="connected", signal=2)
    renamed = upload(client, [(1, "Intake/ControllerOnline", "boolean")], "renamed.wpilog")
    assert carry(client, renamed).json() is None
    retyped = upload(client, [(1, "Intake/ControllerConnected", "double")], "retyped.wpilog")
    assert carry(client, retyped).json() is None
    assert client.get(f"/api/v1/sessions/{renamed}/revisions").json() == []
    other_model = client.post(
        f"/api/v1/sessions/{renamed}/revisions/carry-over", json={"model_fingerprint": "0" * 64}
    )
    assert other_model.status_code == 409


def test_a_log_with_no_earlier_assignments_has_nothing_to_carry(client):
    only = imported(client)
    assert carry(client, only).json() is None
    missing = "00000000-0000-4000-8000-000000000000"
    assert (
        client.post(
            f"/api/v1/sessions/{missing}/revisions/carry-over",
            json={"model_fingerprint": "0" * 64},
        ).status_code
        == 404
    )


def test_only_bindings_that_still_make_sense_are_carried(client):
    first = imported(client)
    revision(client, first, meaning="connected", signal=2)
    same_name_text = upload(
        client,
        [(1, "Intake/ControllerConnected", "boolean"), (2, "Messages", "string")],
        "same.wpilog",
    )
    carried = carry(client, same_name_text).json()
    assert [item["signal_id"] for item in carried["bindings"]] == [1]
