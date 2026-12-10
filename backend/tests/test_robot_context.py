import json
import struct
from pathlib import Path

import pytest

from backend.app.services.robot_context import Document, hierarchy, read_document, robot_context


@pytest.mark.parametrize("format", ["gltf", "glb"])
def test_original_node_indices_and_active_scene_survive_metadata_reading(tmp_path: Path, format):
    models = tmp_path / "models"
    (models / "robot").mkdir(parents=True)
    path = models / f"robot/Original.{format}"
    document = {
        "nodes": [
            {"name": "Unused", "mesh": 0},
            {"name": "Intake", "children": [2]},
            {"name": "Motor", "mesh": 0},
        ],
        "scenes": [{"nodes": [0]}, {"nodes": [1]}],
        "scene": 1,
    }
    raw = json.dumps(document).encode()
    if format == "glb":
        raw += b" " * (-len(raw) % 4)
        binary = b"original binary geometry" + b" " * 4
        raw = (
            struct.pack("<4sIIII", b"glTF", 2, 28 + len(raw) + len(binary), len(raw), 0x4E4F534A)
            + raw
            + struct.pack("<II", len(binary), 0x004E4942)
            + binary
        )
    path.write_bytes(raw)
    context = robot_context(models, [])
    assert {item.node_id for item in context.parts} == {1, 2}
    assert next(item for item in context.parts if item.node_id == 2).assembly == "Intake"
    assert path.read_bytes() == raw


def test_large_inline_geometry_does_not_hide_part_names(tmp_path: Path):
    path = tmp_path / "Original.gltf"
    # Larger than the original metadata cap, using the same inline export layout.
    with path.open("wb") as output:
        output.write(b'{"buffers":[{"uri":"data:application/octet-stream;base64,')
        for _ in range(34):
            output.write(b"A" * (1024 * 1024))
        output.write(b'"}],"nodes":[{"name":"Intake motor","mesh":0}]}')
    assert read_document(path).nodes[0].name == "Intake motor"


@pytest.mark.parametrize(
    "document",
    [
        {"nodes": [{"children": [1]}, {"children": [0]}]},
        {"nodes": [{"children": [1]}, {"children": [0]}], "scenes": [{"nodes": [0]}]},
        {"nodes": [{"children": [5]}]},
        {"nodes": [], "scenes": [{"nodes": [5]}]},
        {"nodes": [], "scenes": [{}], "scene": 9},
    ],
)
def test_invalid_or_cyclic_hierarchies_are_rejected(document):
    with pytest.raises(ValueError):
        hierarchy(Document.model_validate(document))


def test_corrupt_metadata_keeps_log_diagnosis_available(tmp_path: Path):
    (tmp_path / "robot").mkdir()
    (tmp_path / "robot/Robot.gltf").write_text('{"nodes": [broken')
    context = robot_context(tmp_path, [])
    assert context.kind == "cad" and context.parts == []
    assert "could not be read" in context.limitation


def test_invalid_glb_length_is_rejected(tmp_path: Path):
    path = tmp_path / "Robot.glb"
    path.write_bytes(struct.pack("<4sIIII", b"glTF", 2, 20, 100, 0x4E4F534A))
    with pytest.raises(ValueError, match="Incomplete"):
        read_document(path)


def onshape_like(tmp_path: Path) -> Path:
    """An export in the shape real CAD tools write: every part sits in an "occurrence of" group,
    next to hardware, repeated parts, and devices nested inside assemblies."""
    models = tmp_path / "models"
    (models / "robot").mkdir(parents=True)

    nodes: list[dict] = [{"name": "Combined Assembly", "children": []}]

    def add(name, parent, children=None, mesh=True):
        wrapper = len(nodes)
        nodes.append({"name": f"occurrence of {name}", "children": []})
        nodes[parent]["children"].append(wrapper)
        if mesh:
            inner = len(nodes)
            nodes.append({"name": name, "mesh": 0})
            nodes[wrapper]["children"].append(inner)
        return wrapper

    pdh = add("Power Distribution Hub (PDH) <1>", 0, mesh=False)
    add("Simplified PDH", pdh)
    for _ in range(3):
        add("10-32 BHCS Screw", 0)
        add("24t Aluminum Pulley", 0)
    drive = add("Drivetrain Assembly <1>", 0, mesh=False)
    for index in (1, 2):
        motor = add(f"NEO Motor <{index}>", drive, mesh=False)
        add("SPARK Flex Motor Controller", motor)
        add("Backplate v9", motor)
    add("Part 7", 0)
    add("1.5 slide tube", 0)
    add("1.5 slide tube", 0)
    path = models / "robot/Export.gltf"
    path.write_text(json.dumps({"nodes": nodes, "scenes": [{"nodes": [0]}]}))
    return models


def test_a_real_cad_export_is_cleaned_into_distinct_parts_with_a_kind_and_an_outline(tmp_path):
    context = robot_context(onshape_like(tmp_path), [])
    names = [(part.name, part.kind, part.count) for part in context.parts]
    # Hardware, unlabeled solids, the whole-robot root, and the inner copy of a wrapped part are
    # not places a problem can be.
    assert not any(
        word in part.name for part in context.parts for word in ("Screw", "Pulley", "Part 7")
    )
    assert not any(part.name == "Combined Assembly" for part in context.parts)
    # A simplified model of the same hub is the hub, not another place.
    assert not any(part.name == "Simplified PDH" for part in context.parts)
    assert ("Power Distribution Hub (PDH)", "electronics", 1) in names
    assert ("NEO Motor <1>", "motor", 1) in names and ("NEO Motor <2>", "motor", 1) in names
    # One controller sits in each motor, and its name says which, so a person can tell them apart.
    assert {part.name for part in context.parts if part.name.startswith("SPARK")} == {
        "SPARK Flex Motor Controller on NEO Motor <1>",
        "SPARK Flex Motor Controller on NEO Motor <2>",
    }
    # What a motor is made of is described by the motor.
    assert not any(part.name == "Backplate v9" for part in context.parts)
    # Identical parts in one place are one candidate with a count.
    assert [(part.name, part.count) for part in context.parts if "slide tube" in part.name] == [
        ("1.5 slide tube", 2)
    ]
    # Devices rank ahead of structure when nothing else tells parts apart.
    kinds = [part.kind for part in context.parts]
    assert kinds.index("structure") > max(
        index for index, kind in enumerate(kinds) if kind in ("electronics", "motor")
    )
    drivetrain = next(item for item in context.outline if item.name == "Drivetrain Assembly")
    assert drivetrain.parts == 4 and "NEO Motor x2" in drivetrain.notable


def test_the_cad_inventory_says_which_control_system_parts_it_has_and_lacks(tmp_path):
    context = robot_context(onshape_like(tmp_path), [])
    # Two controllers, one per motor; nothing is counted twice through its wrapper.
    assert context.inventory.found == ["power distribution", "2 motor controllers", "2 motors"]
    assert context.inventory.missing == ["roboRIO", "robot radio", "battery", "main breaker"]
    drivetrain = next(item for item in context.outline if item.name == "Drivetrain Assembly")
    assert drivetrain.notable == ["NEO Motor x2", "SPARK Flex Motor Controller x2"]


def test_an_uploaded_cad_is_read_once_and_reused(tmp_path, monkeypatch):
    from backend.app.services import robot_context as module

    models = onshape_like(tmp_path)
    (models / "manifest.json").write_text("{}")
    first = robot_context(models, [])
    assert (models / "catalog.json").is_file()
    # A second review must not read the export again.
    monkeypatch.setattr(module, "read_document", lambda _path: pytest.fail("read the CAD again"))
    again = robot_context(models, [])
    assert [part.id for part in again.parts] == [part.id for part in first.parts]
    assert again.inventory == first.inventory and again.outline == first.outline


def test_an_installed_model_folder_is_never_written_to(tmp_path):
    models = onshape_like(tmp_path)
    robot_context(models, [])
    assert not (models / "catalog.json").exists()


def test_a_changed_cad_is_read_again(tmp_path):
    models = onshape_like(tmp_path)
    (models / "manifest.json").write_text("{}")
    robot_context(models, [])
    path = models / "robot/Export.gltf"
    document = json.loads(path.read_text())
    document["nodes"][0]["children"].append(len(document["nodes"]))
    document["nodes"].append({"name": "roboRIO 2.0", "mesh": 0})
    path.write_text(json.dumps(document))
    assert "roboRIO" not in robot_context(models, []).inventory.missing
