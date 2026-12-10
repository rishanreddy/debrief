"""A match log is millions of readings. AI sees the moments that matter, and the report says so."""

import json
import struct

import httpx
import httpx2

from backend.app.import_worker import process_one
from backend.app.services import ai_providers
from backend.tests.model_server import serve_model
from backend.tests.test_analysis import analyze, local_connection
from backend.tests.test_analysis import client as analysis_client

client = analysis_client
TICKS = 1000
FAULT = 700


def match_log(fault: bool = True) -> bytes:
    """Twenty seconds at 50 Hz. Its only trouble is far from the start: a controller drops
    out, its message appears, and the battery sags, all within one second."""

    def record(entry: int, payload: bytes, timestamp: int) -> bytes:
        return b"\x7f" + struct.pack("<IIQ", entry, len(payload), timestamp) + payload

    def text(value: str) -> bytes:
        encoded = value.encode()
        return struct.pack("<I", len(encoded)) + encoded

    data = bytearray(b"WPILOG\x00\x01\x00\x00\x00\x00")
    names = [
        (1, "Messages", "string"),
        (2, "Intake/ControllerConnected", "boolean"),
        (3, "Power/BatteryVoltage", "double"),
        (4, "Drive/Speed", "double"),
    ]
    for entry, name, kind in names:
        unit = json.dumps({"unit": "V"}) if kind == "double" else ""
        payload = b"\x00" + struct.pack("<I", entry) + text(name) + text(kind) + text(unit)
        data.extend(record(0, payload, 1))
    for tick in range(TICKS):
        timestamp = 1_000_000 + tick * 20_000
        dropped = fault and FAULT <= tick < FAULT + 50
        data.extend(record(2, bytes([not dropped]), timestamp))
        data.extend(record(3, struct.pack("<d", 9.3 if dropped else 12.4), timestamp))
        data.extend(record(4, struct.pack("<d", 2.0 + (tick % 7) / 100), timestamp))
        message = "Intake controller timeout: device 12" if fault and tick == FAULT else "telemetry"
        data.extend(record(1, message.encode(), timestamp))
    return bytes(data)


def reviewing_model(monkeypatch):
    """A model that reports the first timeout it is shown, citing only what it was sent."""
    shown = []

    def tags(request):
        return httpx.Response(200, json={"models": [{"name": "model-a"}]})

    def answer(call):
        content = json.loads(call["messages"][-1]["content"])["data"]
        shown.append(content["records"])
        timeout = next((r for r in content["records"] if "timeout" in r["value"]), None)
        findings = []
        if timeout:
            findings.append(
                {
                    "title": "Intake controller stopped responding",
                    "category": "connection",
                    "severity": "warning",
                    "hypothesis": "The controller may have lost power or communication.",
                    "evidence_ordinals": [timeout["ordinal"]],
                    "recommended_checks": ["Disable the robot and inspect the wiring."],
                    "limitations": ["A person must verify the physical cause."],
                    "part_ids": [],
                    "mapping_reason": "",
                    "mapping_confidence": "uncertain",
                    "mapping_signal_id": None,
                }
            )
        return {"findings": findings, "locations": []}

    monkeypatch.setattr(
        ai_providers, "client", lambda: httpx.Client(transport=httpx.MockTransport(tags))
    )
    serve_model(monkeypatch, answer)
    return shown


def upload(client):
    source = client.post("/api/v1/sessions/import?filename=match.wpilog", content=match_log())
    assert process_one(client.app.state.log_storage)
    return source.json()["id"]


def test_ai_is_shown_the_fault_late_in_a_large_log_not_the_first_seconds(client, monkeypatch):
    shown = reviewing_model(monkeypatch)
    session = upload(client)
    assert client.get(f"/api/v1/sessions/{session}").json()["sample_count"] > 384 * 5
    report, _ = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    records = [record for part in shown for record in part]
    # The message and the status change are in front of the model, with why each was chosen.
    timeout = next(r for r in records if "timeout" in r["value"])
    flip = next(r for r in records if r["signal_name"].endswith("ControllerConnected"))
    assert timeout["timestamp_us"] == 1_000_000 + FAULT * 20_000
    assert flip["value"] == "false" and flip["note"] == "changed from true"
    sag = next(r for r in records if r["signal_name"] == "Power/BatteryVoltage")
    assert sag["value"] == "9.3" and "near 12.4" in sag["note"]
    # Nothing is shown out of order, and the limit on requests still holds.
    assert len(shown) <= 4
    for part in shown:
        times = [r["timestamp_us"] for r in part]
        assert times == sorted(times) and len(part) <= 96
    # The finding cites the real late record, and the report says what AI saw.
    finding = next(item for item in report["findings"] if item["origin"] == "llm")
    assert finding["evidence"][0]["timestamp_us"] == timeout["timestamp_us"]
    coverage = report["coverage"]
    assert coverage["notable_total"] >= 3 and coverage["notable_reviewed"] == len(records)
    assert coverage["ai_reviewed_records"] == len(records) < coverage["total_records"] / 20
    assert any("notable" in item for item in coverage["limitations"])
    assert coverage["checked_records"] == coverage["total_records"]


def test_the_same_large_log_reviews_again_from_saved_sections(client, monkeypatch):
    shown = reviewing_model(monkeypatch)
    session = upload(client)
    settings = {"connection_id": local_connection(client), "model_id": "model-a"}
    first, _ = analyze(client, session, settings)
    calls = len(shown)
    again, _ = analyze(client, session, settings, key="again")
    assert len(shown) == calls and again["provenance"]["calls_made"] == 0
    assert [item["title"] for item in again["findings"]] == [
        item["title"] for item in first["findings"]
    ]


def test_a_large_log_with_nothing_notable_says_so_instead_of_claiming_a_review(client, monkeypatch):
    shown = reviewing_model(monkeypatch)
    source = client.post("/api/v1/sessions/import?filename=quiet.wpilog", content=match_log(False))
    assert process_one(client.app.state.log_storage)
    report, _ = analyze(
        client,
        source.json()["id"],
        {"connection_id": local_connection(client), "model_id": "model-a"},
    )
    coverage = report["coverage"]
    # Nothing changed or went wrong, so there was nothing to send and nothing was paid for.
    assert shown == [] and report["provenance"]["calls_made"] == 0
    assert coverage["notable_total"] == 0 and coverage["ai_total_chunks"] == 0
    assert coverage["checked_records"] == coverage["total_records"] > 1000
    assert any(
        "no messages, status changes, or unusual readings" in item
        for item in coverage["limitations"]
    )
    assert not any(item["origin"] == "llm" for item in report["findings"])


def test_a_slow_model_is_reported_as_slow_and_local_models_get_longer(client, monkeypatch):
    limits = []

    def handler(request):
        return httpx.Response(200, json={"models": [{"name": "model-a"}]})

    def answer(_call):
        raise httpx2.ReadTimeout("the model is still thinking")

    monkeypatch.setattr(
        ai_providers, "client", lambda: httpx.Client(transport=httpx.MockTransport(handler))
    )
    serve_model(monkeypatch, answer)
    real = ai_providers.discover

    def watching(*args, timeout, **kwargs):
        limits.append(timeout)
        return real(*args, timeout=timeout, **kwargs)

    monkeypatch.setattr(ai_providers, "discover", watching)
    session = upload(client)
    report, _ = analyze(
        client,
        session,
        {
            "connection_id": local_connection(client),
            "model_id": "model-a",
            "time_budget_seconds": 120,
        },
    )
    assert 45 < limits[0] <= 110
    messages = report["coverage"]["limitations"]
    assert any("took too long to answer" in item and "smaller model" in item for item in messages)
    assert not any("Reconnect" in item for item in messages)
    assert report["coverage"]["ai_completed_chunks"] == 0
