import json
import struct
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.services import ai_providers, model_uploads
from backend.app.services.robot_context import robot_context
from backend.tests.model_server import serve_model
from backend.tests.test_analysis import analyze, imported, local_connection, mapped_proposal


@pytest.fixture
def client(tmp_path):
    original = tmp_path / "installed"
    (original / "robot").mkdir(parents=True)
    (original / "component-map.json").write_text(
        json.dumps({"version": 1, "model_rotation_degrees": [0, 0, 0], "components": []})
    )
    app = create_app(models_dir=original, data_dir=tmp_path / "data", start_import_worker=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 1)) as value:
        yield value


def export(name="Intake controller", format="gltf"):
    binary = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    document = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "Robot", "children": [1]}, {"name": name, "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "buffers": [
            {
                "byteLength": len(binary),
                **({"uri": "resources/Robot buffer.bin"} if format == "gltf" else {}),
            }
        ],
        "bufferViews": [{"buffer": 0, "byteLength": len(binary)}],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [0, 0, 0],
                "max": [1, 1, 0],
            }
        ],
    }
    raw = json.dumps(document).encode()
    if format == "gltf":
        return [
            ("files", ("Original export/Robot.gltf", raw)),
            ("files", ("Original export/resources/Robot buffer.bin", binary)),
        ]
    raw += b" " * (-len(raw) % 4)
    raw = (
        struct.pack("<4sIIII", b"glTF", 2, 28 + len(raw) + len(binary), len(raw), 0x4E4F534A)
        + raw
        + struct.pack("<II", len(binary), 0x004E4942)
        + binary
    )
    return [("files", ("Original.glb", raw))]


@pytest.mark.parametrize("format", ["gltf", "glb"])
def test_upload_preserves_originals_resources_mapping_and_source_indices(client, format):
    files = export(format=format)
    mapping = (client.app.state.model_assets / "component-map.json").read_bytes()
    response = client.post("/api/v1/model-assets", files=files)
    assert response.status_code == 201, response.text
    asset = response.json()
    assert client.get("/api/v1/model-assets/current").json()["asset"] == asset
    assert client.get(asset["model_url"]).content == files[0][1][1]
    assert client.get(asset["mapping_url"]).content == mapping
    assert (client.app.state.model_assets / "component-map.json").read_bytes() == mapping
    directory = client.app.state.log_storage.directory / "model-assets" / asset["id"]
    context = robot_context(directory, [])
    # The unlabeled root is the whole robot, so only its named part is a place.
    assert {part.node_id for part in context.parts} == {1}
    assert context.fingerprint == asset["fingerprint"]
    if format == "gltf":
        resource = asset["model_url"].replace("Robot.gltf", "resources/Robot%20buffer.bin")
        assert client.get(resource).content == files[1][1][1]
    duplicate = client.post("/api/v1/model-assets", files=files)
    assert duplicate.status_code == 201 and duplicate.json()["id"] == asset["id"]
    assert client.delete("/api/v1/model-assets/current").status_code == 204
    assert client.get("/api/v1/model-assets/current").json() == {"asset": None}
    assert client.get(asset["model_url"]).status_code == 200


@pytest.mark.parametrize(
    "path",
    [
        "../Robot.gltf",
        "/Robot.gltf",
        "x/../../Robot.gltf",
        "C:/Robot.glb",
        "robot\\Robot.glb",
        ".private/Robot.glb",
        "Robot.html",
    ],
)
def test_unsafe_or_unsupported_upload_paths_cannot_publish(client, path):
    response = client.post("/api/v1/model-assets", files=[("files", (path, b"invalid"))])
    assert response.status_code == 422
    assert client.get("/api/v1/model-assets/current").json()["asset"] is None
    assert not list((client.app.state.log_storage.directory / "model-assets").glob(".upload-*"))


def test_incomplete_and_external_resource_sets_leave_the_previous_model_active(client):
    first = client.post("/api/v1/model-assets", files=export()).json()
    missing = client.post("/api/v1/model-assets", files=export()[:1])
    assert missing.status_code == 422 and "resource is missing" in missing.text
    remote = json.loads(export()[0][1][1])
    remote["buffers"][0]["uri"] = "https://example.com/geometry.bin"
    response = client.post(
        "/api/v1/model-assets", files=[("files", ("Robot.gltf", json.dumps(remote)))]
    )
    assert response.status_code == 422 and "external addresses" in response.text
    assert client.get("/api/v1/model-assets/current").json()["asset"] == first
    assert client.post("/api/v1/model-assets", files=export() + export()).status_code == 422
    assert (
        client.post("/api/v1/model-assets", files=[("files", ("Empty.glb", b""))]).status_code
        == 422
    )


def test_body_limits_apply_with_and_without_content_length(client, monkeypatch):
    monkeypatch.setattr(model_uploads, "MAX_BODY", 20)
    assert client.post("/api/v1/model-assets", files=export()).status_code == 413
    streamed = client.post(
        "/api/v1/model-assets",
        content=iter([b"x" * 30]),
        headers={"Content-Type": "multipart/form-data; boundary=abc"},
    )
    assert streamed.status_code == 413


def test_uploaded_models_are_private_and_internal_files_are_not_served(client):
    asset = client.post("/api/v1/model-assets", files=export()).json()
    prefix = f"/api/v1/model-assets/{asset['id']}/files/"
    assert client.get(prefix + "manifest.json").status_code == 404
    assert client.get(prefix + "..%2f..%2frobodiag.sqlite3").status_code == 404
    assert (
        client.get(asset["model_url"], headers={"Origin": "https://unrelated.example"}).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/model-assets", files=export(), headers={"Origin": "https://unrelated.example"}
        ).status_code
        == 403
    )


def test_ai_report_and_confirmation_keep_the_uploaded_model_after_another_upload(
    client, monkeypatch
):
    first = client.post("/api/v1/model-assets", files=export()).json()
    session = imported(client)

    def provider(request):
        return httpx.Response(200, json={"models": [{"name": "local-model"}]})

    monkeypatch.setattr(
        ai_providers, "client", lambda: httpx.Client(transport=httpx.MockTransport(provider))
    )
    calls = serve_model(monkeypatch, lambda _call: mapped_proposal())
    report, _ = analyze(
        client,
        session,
        {
            "connection_id": local_connection(client),
            "model_id": "local-model",
            "model_asset_id": first["id"],
        },
    )
    assert report["model_asset_id"] == first["id"]
    assert (
        next(item for item in report["findings"] if item["origin"] == "llm")["suggested_parts"][0][
            "node_id"
        ]
        == 1
    )
    second = client.post("/api/v1/model-assets", files=export("Other controller")).json()
    assert first["id"] != second["id"]
    saved = client.post(
        f"/api/v1/sessions/{session}/revisions",
        json={
            "model_asset_id": first["id"],
            "model_fingerprint": first["fingerprint"],
            "name": "Confirmed",
            "hierarchy_key": "original",
            "components": [
                {
                    "id": "intake",
                    "name": "Intake controller",
                    "cad_paths": ["Robot/Intake_controller"],
                    "placeholder_paths": [],
                }
            ],
            "bindings": [{"signal_id": 2, "component_id": "intake", "meaning": "context"}],
        },
    )
    assert saved.status_code == 201, saved.text
    confirmed, _ = analyze(
        client,
        session,
        {
            "revision_id": saved.json()["id"],
            "model_asset_id": first["id"],
            "based_on_report_id": report["id"],
        },
        key="confirm",
    )
    # One review call; the robot model check that starts on upload is a separate request.
    assert len([call for call in calls if "locations" in call["format"]["properties"]]) == 1
    assert confirmed["model_asset_id"] == first["id"]
    assert client.get(f"/api/v1/reports/{report['id']}").json() == report
    assert client.get(first["model_url"]).content == export()[0][1][1]


def test_model_choice_survives_a_restart(client):
    asset = client.post("/api/v1/model-assets", files=export()).json()
    data = client.app.state.log_storage.directory
    # Reading a second store uses the same immutable on-disk asset and pointer.
    assert model_uploads.current_asset(Path(data)).model_dump(mode="json") == asset
