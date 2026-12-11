import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.ai_models import AvailableModel
from backend.app.import_worker import process_one
from backend.app.main import create_app
from backend.app.services import ai_providers
from backend.app.services.ai_connections import ConnectionProblem
from backend.app.services.analysis_engine import process_analysis
from backend.app.services.sample_log import sample_log
from backend.tests.model_server import serve_model


class MemoryVault:
    def __init__(self):
        self.values = {}

    def require(self):
        pass

    def get(self, key):
        return self.values[key].copy()

    def put(self, key, value):
        self.values[key] = value.copy()

    def delete(self, key):
        self.values.pop(key, None)


@pytest.fixture
def client(tmp_path: Path):
    models = tmp_path / "models"
    (models / "robot").mkdir(parents=True)
    app = create_app(data_dir=tmp_path / "data", models_dir=models, start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as client:
        app.state.ai_connections.vault = MemoryVault()
        yield client


def imported(client):
    source = client.post("/api/v1/sessions/sample").json()
    process_one(client.app.state.log_storage)
    return source["id"]


def analyze(client, session, value=None, key="first"):
    response = client.post(
        f"/api/v1/sessions/{session}/analyses", json=value or {}, headers={"Idempotency-Key": key}
    )
    assert response.status_code == 202, response.text
    process_analysis(client.app.state.analysis_storage, connections=client.app.state.ai_connections)
    job = client.get(f"/api/v1/jobs/{response.json()['id']}").json()
    assert job["report_id"], job
    return client.get(f"/api/v1/reports/{job['report_id']}").json(), job


def revision(client, session, *, component="intake_controller", meaning="connected", signal=2):
    fingerprint = client.get("/api/v1/robot-model").json()["fingerprint"]
    value = {
        "name": "Practice robot",
        "model_fingerprint": fingerprint,
        "hierarchy_key": "placeholder",
        "components": [
            {
                "id": component,
                "name": "Intake controller",
                "cad_paths": [],
                "placeholder_paths": ["Robot/Intake motor"],
            }
        ],
        "bindings": [{"signal_id": signal, "component_id": component, "meaning": meaning}],
    }
    response = client.post(f"/api/v1/sessions/{session}/revisions", json=value)
    assert response.status_code == 201, response.text
    return response.json()


def test_saved_checks_have_original_evidence_and_truthful_missing_coverage(client):
    session = imported(client)
    before = client.get("/api/diagnostics").json()
    report, job = analyze(client, session)
    assert report["assessment"] == "incomplete"
    assert report["coverage"]["checked_records"] == 18
    assert job["status"] == "partial"
    assert report["sample_data"] is True
    finding = report["findings"][0]
    assert finding["components"] == []
    assert finding["origin"] == "rule"
    for ref in finding["evidence"]:
        record = client.get(f"/api/v1/sessions/{session}/records/{ref['ordinal']}").json()
        assert ref["byte_offset"] == record["record"]["byte_offset"]
        assert ref["value"] == record["record"]["value"]
    assert client.get("/api/diagnostics").json() == before


def test_confirmed_status_mapping_is_immutable_and_does_not_infer_silent_disconnects(client):
    session = imported(client)
    first = revision(client, session)
    report, _ = analyze(client, session, {"revision_id": first["id"]})
    status = next(item for item in report["findings"] if item["category"] == "connected")
    assert status["start_us"] == 4_000_000 and status["end_us"] == 5_000_000
    assert status["components"][0]["id"] == "intake_controller"
    second = revision(client, session, component="another_controller")
    assert second["id"] != first["id"]
    assert client.get(f"/api/v1/reports/{report['id']}").json() == report
    assert all(item["value"] == "false" for item in status["evidence"])


def test_analysis_idempotency_cancellation_and_source_deletion(client):
    session = imported(client)
    root = f"/api/v1/sessions/{session}"

    def submit(data):
        return client.post(f"{root}/analyses", json=data, headers={"Idempotency-Key": "same"})

    first = submit({}).json()
    assert submit({}).json()["id"] == first["id"]
    assert submit({"max_calls": 2}).status_code == 409
    assert client.delete(root).status_code == 409
    client.post(f"/api/v1/jobs/{first['id']}/cancel")
    process_analysis(client.app.state.analysis_storage)
    result = client.get(f"/api/v1/jobs/{first['id']}").json()
    assert result["status"] == "cancelled"
    assert client.delete(root).status_code == 204
    assert client.get(f"/api/v1/reports/{result['report_id']}").status_code == 404


def test_mapping_and_evidence_cannot_cross_sources_and_changed_models_need_confirmation(client):
    first = imported(client)
    config = revision(client, first)
    raw = client.get(f"/api/v1/sessions/{first}/source").content
    second = client.post("/api/v1/sessions/import?filename=other.wpilog", content=raw).json()["id"]
    process_one(client.app.state.log_storage)
    response = client.post(
        f"/api/v1/sessions/{second}/analyses",
        json={"revision_id": config["id"]},
        headers={"Idempotency-Key": "second"},
    )
    assert response.status_code == 422
    # A new real model invalidates the previous placeholder's confirmed assignments.
    (client.app.state.model_assets / "robot/new.glb").write_bytes(b"new CAD")
    response = client.post(
        f"/api/v1/sessions/{first}/analyses",
        json={"revision_id": config["id"]},
        headers={"Idempotency-Key": "changed"},
    )
    assert response.status_code == 409


def test_reviews_are_append_only_and_export_escapes_log_data(client):
    session = imported(client)
    report, _ = analyze(client, session)
    finding = report["findings"][0]
    root = f"/api/v1/reports/{report['id']}"
    for status in ("confirmed", "dismissed"):
        assert (
            client.post(
                f"{root}/findings/{finding['id']}/reviews",
                json={"status": status, "note": "Checked connector"},
            ).status_code
            == 201
        )
    assert len(client.get(f"{root}/reviews").json()) == 2
    assert client.get(root).json() == report
    assert (
        client.post(f"{root}/findings/foreign/reviews", json={"status": "confirmed"}).status_code
        == 404
    )
    exported = client.get(f"{root}/export")
    assert exported.status_code == 200
    assert "default-src 'none'" in exported.headers["content-security-policy"]
    assert report["source_sha256"] in exported.text
    assert client.get(f"{root}/export?format=json").json() == report


def test_numeric_series_preserves_the_voltage_extremum_and_source_ordinals(client):
    session = imported(client)
    response = client.get(f"/api/v1/sessions/{session}/series?signal_id=1&max_points=8")
    assert response.status_code == 200
    series = response.json()
    assert any(point["value"] == 9.4 for point in series["points"])
    for point in series["points"]:
        actual = client.get(f"/api/v1/sessions/{session}/records/{point['ordinal']}").json()
        assert float(actual["record"]["value"]) == point["value"]


def install_local_model(monkeypatch, proposals):
    def handler(request):
        return httpx.Response(200, json={"models": [{"name": "model-a"}, {"name": "model-b"}]})

    monkeypatch.setattr(
        ai_providers, "client", lambda: httpx.Client(transport=httpx.MockTransport(handler))
    )
    return serve_model(monkeypatch, lambda _call: proposals)


def proposal(ordinal=4):
    return {
        "findings": [
            {
                "title": "Power readings need inspection",
                "category": "power",
                "severity": "warning",
                "hypothesis": "A loose power connection is one possible explanation.",
                "evidence_ordinals": [ordinal],
                "recommended_checks": ["Disable the robot and inspect connections."],
                "limitations": ["A person must verify the cause."],
            }
        ]
    }


def local_connection(client):
    result = client.post(
        "/api/v1/ai/connections", json={"name": "Local model", "provider": "ollama"}
    )
    assert result.status_code == 201, result.text
    return result.json()["id"]


def named_robot(client):
    path = client.app.state.model_assets / "robot/Robot.gltf"
    path.write_text(
        json.dumps(
            {
                "asset": {"version": "2.0"},
                "scene": 0,
                "scenes": [{"nodes": [0]}],
                "nodes": [
                    {"name": "Robot", "children": [1, 2]},
                    {"name": "Intake controller", "mesh": 0},
                    {"name": "Power hub", "mesh": 1},
                    {"name": "Unused controller", "mesh": 2},
                ],
            }
        )
    )
    return path


def mapped_proposal(*, part="ai_node_1", signal=2):
    output = proposal(14)
    output["findings"][0].update(
        title="Intake controller stopped reporting connected",
        category="connection",
        evidence_ordinals=[14, 17],
        part_ids=[part],
        mapping_signal_id=signal,
        mapping_reason="The intake signal and controller label identify the same subsystem.",
        mapping_confidence="likely",
    )
    return output


def test_ai_receives_original_cad_names_and_server_owned_candidates(client, monkeypatch):
    session = imported(client)
    path = named_robot(client)
    original = path.read_bytes()
    calls = install_local_model(monkeypatch, mapped_proposal())
    report, _ = analyze(
        client,
        session,
        {
            "connection_id": local_connection(client),
            "model_id": "model-a",
            "robot_description": "Our front roller is the intake.",
            # Even a valid-shaped client context must not mint a CAD location.
            "model_context": {
                "kind": "cad",
                "fingerprint": "0" * 64,
                "parts": [],
                "total_parts": 0,
                "limitation": None,
            },
        },
    )
    payload = json.loads(calls[0]["messages"][-1]["content"])["data"]
    assert payload["robot_description"] == "Our front roller is the intake."
    # The robot's own root is not a place a problem can be, so only its parts are offered.
    assert {item["id"] for item in payload["candidate_parts"]} == {"ai_node_1", "ai_node_2"}
    assert {item["kind"] for item in payload["candidate_parts"]} == {"electronics"}
    assert payload["robot_outline"] == []
    finding = next(item for item in report["findings"] if item["origin"] == "llm")
    assert finding["components"] == []
    assert finding["suggested_parts"][0]["node_id"] == 1
    assert finding["suggested_parts"][0]["signal_id"] == 2
    assert finding["suggested_parts"][0]["assembly"] == "Robot"
    assert "not confirmed" in " ".join(finding["limitations"])
    assert path.read_bytes() == original
    assert report["model_context"]["fingerprint"] != "0" * 64


def test_uploaded_log_without_cad_cannot_inherit_practice_robot_locations(client, monkeypatch):
    data = sample_log().replace(b"Synthetic sample", b"Recorded match A", 1)
    source = client.post(
        "/api/v1/sessions/import?filename=Field-run.wpilog",
        content=data,
        headers={"Content-Type": "application/octet-stream"},
    )
    assert source.status_code == 202, source.text
    process_one(client.app.state.log_storage)
    calls = install_local_model(monkeypatch, proposal())
    report, _ = analyze(
        client,
        source.json()["id"],
        {"connection_id": local_connection(client), "model_id": "model-a"},
    )
    payload = json.loads(calls[0]["messages"][-1]["content"])["data"]
    assert payload["candidate_parts"] == []
    assert report["model_context"]["parts"] == []
    assert report["sample_data"] is False
    assert "Upload your robot CAD" in report["model_context"]["limitation"]
    assert any(item["origin"] == "llm" for item in report["findings"])


@pytest.mark.parametrize("part,signal", [("ai_invented", 2), ("ai_node_3", 2), ("ai_node_1", 1)])
def test_invalid_ai_location_keeps_diagnosis_without_highlighting(
    client, monkeypatch, part, signal
):
    session = imported(client)
    named_robot(client)
    install_local_model(monkeypatch, mapped_proposal(part=part, signal=signal))
    report, _ = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    finding = next(item for item in report["findings"] if item["origin"] == "llm")
    assert finding["suggested_parts"] == [] and finding["components"] == []
    assert any("location was rejected" in item for item in finding["limitations"])


def test_confirming_a_location_reuses_analysis_and_preserves_original_report(client, monkeypatch):
    session = imported(client)
    named_robot(client)
    calls = install_local_model(monkeypatch, mapped_proposal())
    original, _ = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    set_aside = original["findings"][0]["id"]
    for status in ("confirmed", "dismissed"):
        client.post(
            f"/api/v1/reports/{original['id']}/findings/{set_aside}/reviews",
            json={"status": status, "note": "Sensor was unplugged on purpose."},
        )
    config = revision(client, session, meaning="context")
    updated, _ = analyze(
        client,
        session,
        {"revision_id": config["id"], "based_on_report_id": original["id"]},
        key="confirm",
    )
    # A decision made before the location was confirmed still applies afterwards.
    carried = client.get(f"/api/v1/reports/{updated['id']}/reviews").json()
    assert [(item["finding_id"], item["status"], item["note"]) for item in carried] == [
        (set_aside, "dismissed", "Sensor was unplugged on purpose.")
    ]
    assert len(calls) == 1
    assert updated["id"] != original["id"]
    assert updated["provenance"]["calls_made"] == 0
    assert updated["provenance"]["source_report_id"] == original["id"]
    previous = next(item for item in original["findings"] if item["origin"] == "llm")
    finding = next(item for item in updated["findings"] if item["id"] == previous["id"])
    assert finding["evidence"] == previous["evidence"]
    assert finding["hypotheses"] == previous["hypotheses"]
    assert finding["components"][0]["id"] == "intake_controller"
    assert finding["suggested_parts"] == []
    assert client.get(f"/api/v1/reports/{original['id']}").json() == original
    # The context binding is deliberately only the proposed device signal.
    assert updated["revision"]["bindings"][0]["signal_id"] == 2


def test_confirmation_cannot_reuse_a_different_log_or_stale_cad(client, monkeypatch):
    session = imported(client)
    path = named_robot(client)
    install_local_model(monkeypatch, mapped_proposal())
    report, _ = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    raw = client.get(f"/api/v1/sessions/{session}/source").content
    other = client.post("/api/v1/sessions/import?filename=other.wpilog", content=raw).json()["id"]
    process_one(client.app.state.log_storage)
    config = revision(client, other, meaning="context")

    def submit(source, value, key):
        return client.post(
            f"/api/v1/sessions/{source}/analyses", json=value, headers={"Idempotency-Key": key}
        )

    assert (
        submit(
            other, {"revision_id": config["id"], "based_on_report_id": report["id"]}, "foreign"
        ).status_code
        == 422
    )
    path.write_text(path.read_text().replace("Intake controller", "Different controller"))
    current = revision(client, session, meaning="context")
    assert (
        submit(
            session, {"revision_id": current["id"], "based_on_report_id": report["id"]}, "stale"
        ).status_code
        == 409
    )
    assert submit(session, {"based_on_report_id": report["id"]}, "no-revision").status_code == 422
    assert submit(session, {"robot_description": "x" * 2001}, "oversize").status_code == 422


def test_provider_schema_is_strict_and_requires_mapping_fields():
    schema = ai_providers.output_schema()

    def check(value):
        if isinstance(value, dict):
            assert "default" not in value
            if value.get("type") == "object":
                assert value["additionalProperties"] is False
                assert set(value["required"]) == set(value["properties"])
            for child in value.values():
                check(child)
        elif isinstance(value, list):
            for child in value:
                check(child)

    check(schema)
    fields = schema["$defs"]["AIProposal"]["properties"]
    assert {
        "mapping_signal_id",
        "part_ids",
        "mapping_reason",
        "mapping_confidence",
    } <= fields.keys()


def test_two_models_share_one_contract_and_findings_need_no_rule_trigger(client, monkeypatch):
    session = imported(client)
    calls = install_local_model(monkeypatch, proposal())
    connection = local_connection(client)
    for model in ("model-a", "model-b"):
        report, _ = analyze(
            client, session, {"connection_id": connection, "model_id": model}, key=model
        )
        findings = [item for item in report["findings"] if item["origin"] == "llm"]
        assert len(findings) == 1
        assert findings[0]["evidence"][0]["ordinal"] == 4
        assert findings[0]["components"] == []
        assert report["provenance"]["model_id"] == model
        assert report["coverage"]["ai_reviewed_records"] == 18
    assert len(calls) == 2


@pytest.mark.parametrize("invalid", [999999, "invented measurement"])
def test_unverifiable_ai_output_is_quarantined(client, monkeypatch, invalid):
    session = imported(client)
    output = proposal(999999 if isinstance(invalid, int) else 4)
    if isinstance(invalid, str):
        output["findings"][0]["hypothesis"] = "The voltage is 999 volts."
    install_local_model(monkeypatch, output)
    report, _ = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    assert not any(item["origin"] == "llm" for item in report["findings"])
    assert any("rejected" in value for value in report["coverage"]["limitations"])
    assert report["coverage"]["ai_rejected_proposals"] == 1
    retried, _ = analyze(
        client,
        session,
        {"connection_id": report["provenance"]["connection_id"], "model_id": "model-a"},
        key="retry-rejected",
    )
    assert retried["provenance"]["calls_made"] == 1
    assert retried["coverage"]["ai_rejected_proposals"] == 1


def test_ai_cache_reuses_completed_requests_and_never_silently_switches_provider(
    client, monkeypatch
):
    session = imported(client)
    calls = install_local_model(monkeypatch, proposal())
    connection = local_connection(client)
    settings = {"connection_id": connection, "model_id": "model-a"}
    analyze(client, session, settings)
    second, _ = analyze(client, session, settings, key="resume")
    assert len(calls) == 1
    assert second["provenance"]["calls_made"] == 0
    assert (
        client.post(
            f"/api/v1/sessions/{session}/analyses",
            json={**settings, "model_id": "missing-model"},
            headers={"Idempotency-Key": "missing"},
        ).status_code
        == 422
    )


def test_ai_key_stays_out_of_database_and_api_responses(client):
    secret = "synthetic-test-key-only"
    response = client.post(
        "/api/v1/ai/connections",
        json={"name": "API account", "provider": "openai", "api_key": secret},
    )
    assert response.status_code == 201
    assert secret not in response.text
    assert secret not in client.get("/api/v1/ai/connections").text
    table = client.app.state.analysis_storage.tables["ai_connections"]
    with client.app.state.log_storage.engine.connect() as connection:
        assert secret not in str(connection.execute(table.select()).all())


def test_recovery_never_replays_an_interrupted_paid_request(client):
    session = imported(client)
    repo = client.app.state.analysis_storage
    submitted = client.post(
        f"/api/v1/sessions/{session}/analyses", json={}, headers={"Idempotency-Key": "interrupted"}
    ).json()
    assert repo.claim() is not None
    repo.recover()
    assert repo.job(submitted["id"]).status == "failed"
    assert repo.claim() is None


def test_external_review_needs_consent_and_outages_keep_basic_findings(client, monkeypatch):
    session = imported(client)
    account = client.post(
        "/api/v1/ai/connections",
        json={"provider": "openai", "name": "API account", "api_key": "synthetic-key"},
    ).json()
    client.post("/api/v1/ai/connections", json={"provider": "ollama", "name": "Other provider"})
    requests = []

    def catalog(*_):
        requests.append("catalog")
        return [AvailableModel(id="selected-model", name="Selected model")]

    def unavailable(*_, **__):
        requests.append("inference")
        raise ConnectionProblem("This account reached its usage limit.")

    monkeypatch.setattr(ai_providers, "models", catalog)
    monkeypatch.setattr(ai_providers, "discover", unavailable)
    settings = {"connection_id": account["id"], "model_id": "selected-model"}
    response = client.post(
        f"/api/v1/sessions/{session}/analyses",
        json=settings,
        headers={"Idempotency-Key": "no-consent"},
    )
    assert response.status_code == 422 and requests == []
    report, _ = analyze(client, session, {**settings, "allow_external": True})
    assert report["provenance"]["provider"] == "openai"
    assert report["provenance"]["calls_made"] == 1
    assert report["findings"] and report["coverage"]["ai_reviewed_records"] == 0
    assert any("usage limit" in value for value in report["coverage"]["limitations"])
    assert requests == ["catalog", "inference"]


def test_changed_original_cannot_publish_findings_with_an_old_checksum(client):
    session = imported(client)
    submitted = client.post(
        f"/api/v1/sessions/{session}/analyses", json={}, headers={"Idempotency-Key": "integrity"}
    ).json()
    (client.app.state.log_storage.folder(session) / "source.wpilog").write_bytes(b"changed file")
    process_analysis(client.app.state.analysis_storage)
    result = client.get(f"/api/v1/jobs/{submitted['id']}").json()
    assert result["status"] == "failed" and result["report_id"] is None
    assert "saved original changed" in result["message"]


def test_shared_browser_fixture_keeps_native_source_identity():
    import hashlib

    from backend.app.analysis_models import AnalysisReport
    from backend.app.services.sample_log import sample_log

    fixture = Path(__file__).resolve().parents[2] / "frontend/tests/fixtures/analysis-report.json"
    report = AnalysisReport.model_validate_json(fixture.read_text())
    assert report.source_sha256 == hashlib.sha256(sample_log()).hexdigest()


def test_existing_import_database_upgrades_without_changing_sources(tmp_path):
    import sqlalchemy as sa
    from alembic import command
    from alembic.config import Config

    from backend.app.services.log_storage import LogStorage

    app = create_app(data_dir=tmp_path / "data", start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as client:
        session = imported(client)
        before = client.get(f"/api/v1/sessions/{session}").json()
    # Recreate the schema shipped by the previous import-only increment.
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'data/robodiag.sqlite3'}")
    config = Config()
    config.set_main_option(
        "script_location", str(Path(__file__).resolve().parents[1] / "migrations")
    )
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, "0001")
    engine.dispose()
    upgraded = LogStorage(tmp_path / "data")
    try:
        after = upgraded.get(session).model_dump(mode="json")
        # Downgrading dropped the columns added later, so a session saved before them reads
        # back with their defaults. Everything it had before is unchanged.
        assert after.pop("files") == [] and after.pop("format") == "wpilog"
        assert {
            key: value for key, value in before.items() if key not in ("files", "format")
        } == after
        assert (upgraded.folder(session) / "source.wpilog").is_file()
        with upgraded.engine.connect() as connection:
            assert connection.scalar(sa.text("SELECT version_num FROM alembic_version")) == "0003"
    finally:
        upgraded.close()


def test_clearing_a_logs_results_lets_it_be_reviewed_again_from_the_start(client, monkeypatch):
    session = imported(client)
    calls = install_local_model(monkeypatch, proposal())
    body = {"connection_id": local_connection(client), "model_id": "model-a"}
    first, _ = analyze(client, session, body)
    root = f"/api/v1/reports/{first['id']}"
    finding = first["findings"][0]["id"]
    reviewed = client.post(f"{root}/findings/{finding}/reviews", json={"status": "dismissed"})
    assert reviewed.is_success
    assert len(calls) == 1

    assert client.delete(f"/api/v1/sessions/{session}/reports").status_code == 204
    assert client.get(f"/api/v1/sessions/{session}/reports").json() == []
    assert client.get(f"/api/v1/sessions/{session}/jobs").json() == []
    assert client.get(root).status_code == 404
    # The log stays, and AI is asked again instead of reusing its earlier replies.
    assert client.get(f"/api/v1/sessions/{session}").status_code == 200
    second, _ = analyze(client, session, body, key="again")
    assert second["id"] != first["id"] and len(calls) == 2


def test_results_cannot_be_cleared_while_a_check_runs(client):
    session = imported(client)
    client.post(
        f"/api/v1/sessions/{session}/analyses", json={}, headers={"Idempotency-Key": "running"}
    )
    cleared = client.delete(f"/api/v1/sessions/{session}/reports")
    assert cleared.status_code == 409 and "Cancel the running check" in cleared.json()["detail"]
