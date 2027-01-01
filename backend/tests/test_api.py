import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app.main import PROJECT_ROOT, create_app
from backend.app.models import DiagnosticFinding, DiagnosticReport


@pytest.fixture
def client(tmp_path: Path):
    with TestClient(
        create_app(frontend_dist=tmp_path / "dist", models_dir=tmp_path / "models")
    ) as client:
        yield client


def test_health(client: TestClient):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response.json()["mode"] == "demo"
    assert response.headers["cache-control"] == "no-store"


def test_initial_report_is_healthy_and_valid(client: TestClient):
    report = DiagnosticReport.model_validate(client.get("/api/diagnostics").json())
    assert report.status == "healthy"
    assert report.findings == []
    assert report.generated_at.tzinfo is not None


@pytest.mark.parametrize(
    "scenario_id,component,severity",
    [
        ("motor_disconnect", "intake_motor", "critical"),
        ("drivetrain_issue", "front_left_drive_motor", "warning"),
        ("sensor_failure", "drive_encoder", "warning"),
    ],
)
def test_scenario_activation(client: TestClient, scenario_id: str, component: str, severity: str):
    response = client.post("/api/demo/scenario", json={"scenario_id": scenario_id})
    assert response.status_code == 200
    report = DiagnosticReport.model_validate(response.json())
    assert report.status == severity
    assert report.scenario_id == scenario_id
    assert report.findings[0].component_id == component
    assert report.findings[0].source == "demo"
    assert report.findings[0].evidence
    assert report.findings[0].recommended_checks
    assert client.get("/api/diagnostics").json() == response.json()


def test_scenarios_use_known_component_ids(client: TestClient):
    mapping = json.loads((PROJECT_ROOT / "frontend/public/models/component-map.json").read_text())
    ids = {component["id"] for component in mapping["components"]}
    scenarios = client.get("/api/demo/scenarios").json()
    assert len(scenarios) >= 4
    assert all(set(scenario["component_ids"]).issubset(ids) for scenario in scenarios)
    assert all(scenario["source"] == "demo" for scenario in scenarios)


def test_scenarios_replace_instead_of_accumulate(client: TestClient):
    client.post("/api/demo/scenario", json={"scenario_id": "motor_disconnect"})
    response = client.post("/api/demo/scenario", json={"scenario_id": "sensor_failure"})
    assert len(response.json()["findings"]) == 1
    assert response.json()["findings"][0]["component_id"] == "drive_encoder"


def test_reset_clears_faults(client: TestClient):
    client.post("/api/demo/scenario", json={"scenario_id": "motor_disconnect"})
    response = client.post("/api/demo/reset")
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"
    assert response.json()["findings"] == []
    assert client.get("/api/diagnostics").json() == response.json()


def test_invalid_scenario_preserves_report(client: TestClient):
    before = client.get("/api/diagnostics").json()
    response = client.post("/api/demo/scenario", json={"scenario_id": "invalid"})
    assert response.status_code == 404
    assert client.get("/api/diagnostics").json() == before


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"scenario_id": ""},
        {"scenario_id": 8},
        {"scenario_id": "healthy", "path": "/private/logs"},
    ],
)
def test_invalid_request_validation(client: TestClient, body: dict):
    assert client.post("/api/demo/scenario", json=body).status_code == 422


def test_report_rejects_false_healthy_status_and_source(client: TestClient):
    report = client.post("/api/demo/scenario", json={"scenario_id": "motor_disconnect"}).json()
    with pytest.raises(ValidationError):
        DiagnosticReport.model_validate({**report, "status": "healthy"})
    with pytest.raises(ValidationError):
        DiagnosticReport.model_validate({**report, "mode": "robot_analysis"})
    with pytest.raises(ValidationError):
        DiagnosticReport.model_validate({**report, "findings": report["findings"] * 2})


def test_finding_validation(client: TestClient):
    finding = client.post("/api/demo/scenario", json={"scenario_id": "sensor_failure"}).json()[
        "findings"
    ][0]
    for update in [
        {"severity": "fatal"},
        {"timestamp_seconds": -1},
        {"component_id": "../path"},
        {"evidence": []},
        {"recommended_checks": []},
        {"source": "made_up"},
    ]:
        with pytest.raises(ValidationError):
            DiagnosticFinding.model_validate({**finding, **update})


def test_production_serving_and_asset_errors(tmp_path: Path):
    dist = tmp_path / "dist"
    models = dist / "models/robot"
    models.mkdir(parents=True)
    (dist / "assets").mkdir()
    (dist / "index.html").write_text("<html>Debrief</html>")
    (dist / "assets/app.js").write_text("export default 1;")
    (models / "robot.gltf").write_text('{"asset":{"version":"2.0"}}')
    (models / "robot.bin").write_bytes(b"binary-buffer")
    with TestClient(create_app(frontend_dist=dist, models_dir=dist / "models")) as client:
        assert client.get("/").status_code == 200
        assert "Debrief" in client.get("/workspace").text
        assert client.get("/assets/app.js").status_code == 200
        assert (
            client.get("/models/robot/robot.gltf")
            .headers["content-type"]
            .startswith("model/gltf+json")
        )
        assert client.get("/models/robot/robot.bin").content == b"binary-buffer"
        for path in [
            "/models/robot/missing.gltf",
            "/models/robot/missing.bin",
            "/assets/missing.js",
            "/vendor/missing.wasm",
            "/api/unknown",
            "/missing.png",
            "/%2e%2e/pyproject.toml",
        ]:
            assert client.get(path).status_code == 404
        assert client.get("/api/health").status_code == 200


def test_frontend_not_built_has_clear_error(client: TestClient):
    response = client.get("/")
    assert response.status_code == 503
    assert "npm run build" in response.json()["detail"]


def test_empty_optional_asset_paths_use_defaults_not_working_directory(tmp_path: Path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("FRONTEND_DIST_DIR", "")
    monkeypatch.setenv("MODEL_ASSETS_DIR", "")
    (tmp_path / "private-config.txt").write_text("not a public asset")
    with TestClient(create_app()) as client:
        assert client.get("/private-config.txt").status_code == 404
        assert client.get("/models/private-config.txt").status_code == 404
        assert client.get("/api/health").status_code == 200


def test_production_discovers_current_models_and_ignores_stale_build_catalog(tmp_path: Path):
    dist = tmp_path / "dist"
    models = tmp_path / "team-models"
    robot = models / "robot"
    robot.mkdir(parents=True)
    dist.mkdir()
    (dist / "index.html").write_text("<html>Debrief</html>")
    (models / "catalog.json").write_text('{"kind":"ready","url":"/models/robot/old.gltf"}')
    with TestClient(create_app(frontend_dist=dist, models_dir=models)) as client:
        response = client.get("/models/catalog.json")
        assert response.status_code == 200
        assert response.json() == {"kind": "missing"}
        assert response.headers["cache-control"] == "no-store"
        export = robot / "Team 123 #robot.GLB"
        export.write_bytes(b"team export")
        assert client.get("/models/catalog.json").json() == {
            "kind": "ready",
            "url": "/models/robot/Team%20123%20%23robot.GLB",
        }
        export.unlink()
        nested = robot / "assembly"
        nested.mkdir()
        (nested / "new.gltf").write_text("{}")
        assert client.get("/models/catalog.json").json() == {
            "kind": "ready",
            "url": "/models/robot/assembly/new.gltf",
        }
        (robot / "second.glb").write_bytes(b"second export")
        assert client.get("/models/catalog.json").json() == {
            "kind": "ambiguous",
            "candidates": ["/models/robot/assembly/new.gltf", "/models/robot/second.glb"],
        }


def test_model_discovery_does_not_follow_symlinks_or_cache_mapping(tmp_path: Path):
    models = tmp_path / "models"
    robot = models / "robot"
    robot.mkdir(parents=True)
    external = tmp_path / "private"
    external.mkdir()
    (external / "private.gltf").write_text("{}")
    (robot / "private.gltf").symlink_to(external / "private.gltf")
    (robot / "external").symlink_to(external, target_is_directory=True)
    (models / "component-map.json").write_text('{"version":1}')
    with TestClient(create_app(frontend_dist=tmp_path / "dist", models_dir=models)) as client:
        assert client.get("/models/catalog.json").json() == {"kind": "missing"}
        assert client.get("/models/robot/private.gltf").status_code == 404
        assert client.get("/models/robot/external/private.gltf").status_code == 404
        assert client.get("/models/component-map.json").headers["cache-control"] == "no-cache"
