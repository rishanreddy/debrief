"""Read original CAD labels for AI candidates. Never load or rewrite geometry."""

import json
import os
import re
import struct
import tempfile
from contextlib import contextmanager
from itertools import islice
from pathlib import Path
from urllib.parse import unquote

import ijson
from pydantic import BaseModel, Field

from ..analysis_models import CadInventory, ModelContext, ModelPart, OutlineEntry
from ..asset_models import CadNotes
from ..import_models import LogSignal
from .model_catalog import discover_robot_model
from .model_identity import model_identity

MAX_JSON = 512 * 1024 * 1024
MAX_NODES = 200_000


class Node(BaseModel):
    name: str = ""
    mesh: int | None = Field(default=None, ge=0)
    children: list[int] = Field(default_factory=list)


class Scene(BaseModel):
    nodes: list[int] = Field(default_factory=list)


class Document(BaseModel):
    nodes: list[Node] = Field(default_factory=list, max_length=MAX_NODES)
    scenes: list[Scene] = Field(default_factory=list, max_length=1000)
    scene: int = Field(default=0, ge=0)


def words(value: str) -> set[str]:
    separated = re.sub(r"([a-z])([A-Z])", r"\1 \2", value)
    return {word.lower() for word in re.findall(r"[a-zA-Z]{3,}", separated)}


@contextmanager
def metadata_source(path: Path):
    # Stream selected metadata, including exports with large inline geometry URIs.
    # Only the JSON chunk is read from a GLB, never its binary geometry chunk.
    with path.open("rb") as source:
        start, length = 0, path.stat().st_size
        if path.suffix.lower() == ".glb":
            header = source.read(20)
            if len(header) != 20:
                raise ValueError("Incomplete GLB header")
            magic, version, total, length, kind = struct.unpack("<4sIIII", header)
            if (
                magic != b"glTF"
                or version != 2
                or kind != 0x4E4F534A
                or total != path.stat().st_size
            ):
                raise ValueError("Invalid GLB header")
            if length > total - 20:
                raise ValueError("Incomplete CAD metadata")
            start = 20
        if length > MAX_JSON:
            raise ValueError("CAD metadata exceeds the supported size")

        class JSONChunk:
            def __init__(self):
                self.remaining = length

            def read(self, size=-1):
                size = self.remaining if size < 0 else min(size, self.remaining)
                data = source.read(size)
                self.remaining -= len(data)
                return data

        source.seek(start)
        yield JSONChunk()


def metadata_values(path: Path, prefix: str):
    with metadata_source(path) as source:
        # Large inline data URIs are single JSON tokens. A larger read buffer
        # avoids repeated scans of that token by the streaming parser.
        yield from ijson.items(source, prefix, use_float=True, buf_size=8 * 1024 * 1024)


def read_document(path: Path) -> Document:
    nodes = [
        Node.model_validate(item)
        for item in islice(metadata_values(path, "nodes.item"), MAX_NODES + 1)
    ]
    scenes = [
        Scene.model_validate(item) for item in islice(metadata_values(path, "scenes.item"), 1001)
    ]
    scene = next(metadata_values(path, "scene"), 0)
    return Document(nodes=nodes, scenes=scenes, scene=scene)


def hierarchy(document: Document) -> tuple[set[int], dict[int, int]]:
    """Match the renderer's active scene, reject invalid or cyclic hierarchy."""
    parents: dict[int, int] = {}
    for index, node in enumerate(document.nodes):
        for child in node.children:
            if not 0 <= child < len(document.nodes):
                raise ValueError("Invalid CAD child index")
            if child in parents:
                raise ValueError("CAD nodes cannot have multiple parents")
            parents[child] = index
    if document.scenes:
        if document.scene >= len(document.scenes):
            raise ValueError("Invalid active scene")
        roots = document.scenes[document.scene].nodes
    else:
        roots = [index for index in range(len(document.nodes)) if index not in parents]
    active: set[int] = set()
    visiting: set[int] = set()
    # Iterative traversal also handles deep, untrusted assemblies without recursion.
    for root in roots:
        stack = [(root, False)]
        while stack:
            index, leaving = stack.pop()
            if not 0 <= index < len(document.nodes):
                raise ValueError("Invalid scene node index")
            if leaving:
                visiting.remove(index)
                continue
            if index in visiting:
                raise ValueError("Cyclic CAD hierarchy")
            if index in active:
                continue
            active.add(index)
            visiting.add(index)
            stack.append((index, True))
            stack.extend((child, False) for child in document.nodes[index].children)
    if not document.scenes and len(active) != len(document.nodes):
        raise ValueError("Cyclic CAD hierarchy")
    return active, parents


# CAD names say what a part is, in the team's own words. These words sort parts into the kinds an
# error can point at. Fasteners and drive hardware are never candidates, so they cannot crowd out
# the controllers, motors, and sensors a log message is about.
OCCURRENCE = re.compile(r"^occurrence of\s*", re.I)
INSTANCE = re.compile(r"\s*<\d+>$")
HARDWARE = re.compile(
    r"\b(screws?|bolts?|nuts?|washers?|spacers?|standoffs?|rivets?|shcs|bhcs|fhcs|shims?|"
    r"bushings?|bearings?|collars?|retaining|e-?clip|snap ring|cable ties?|thread|"
    r"pulleys?|sprockets?|belts?|chains?|gears?|shafts?|keys?|hex bore|rounded hex|latch)\b",
    re.I,
)
KINDS = (
    (
        "structure",
        re.compile(
            r"\b(plate|tube|frame|chassis|bumper|bracket|gusset|rail|extrusion|mount|cover|"
            r"panel|backplate|housing|stick)\b",
            re.I,
        ),
    ),
    (
        "electronics",
        re.compile(
            r"\b(pdh|pdp|power distribution|power hub|battery|roborio|rio|radio|vrm|pcm|"
            r"pneumatic hub|breakers?|motor controllers?|spark|talon|victor|canivore|cancoder|"
            r"pigeon|gyro|imu|"
            r"limelight|camera|led|ethernet|wiring|harness|regulator|controller|signal light|"
            r"rsl)\b",
            re.I,
        ),
    ),
    (
        "motor",
        re.compile(
            r"\b(motors?|neo|falcon|kraken|cim|minicim|vortex|venom|gearbox|servo|actuator)\b",
            re.I,
        ),
    ),
    (
        "sensor",
        re.compile(
            r"\b(encoder|sensor|limit switch|proximity|lidar|ultrasonic|photoeye|beam ?break)\b",
            re.I,
        ),
    ),
    (
        "mechanism",
        re.compile(
            r"\b(intake|shooter|roller|arm|elevator|climber|wrist|wheel|swerve|module|drivetrain|"
            r"turret|hood|flywheel|indexer|conveyor|gripper|claw|lift|carriage|feeder|hopper)\b",
            re.I,
        ),
    ),
)
# Exports name unlabeled solids "Part 12" and vendor catalog numbers; neither says what a part is.
UNINFORMATIVE = re.compile(r"^(part|body|solid|surface|mesh)[\s_]*\d*$|^[a-z]{1,4}-\d", re.I)
DEVICES = ("electronics", "motor", "sensor")
# How much a kind helps a part rank when nothing else tells parts apart.
KIND_WEIGHT = {
    "electronics": 6,
    "motor": 5,
    "sensor": 5,
    "mechanism": 3,
    "structure": 0,
    "other": 0,
}


def clean(name: str) -> str:
    """The part's own name: CAD exports wrap each part in an "occurrence of" group."""
    return re.sub(r"\s+", " ", OCCURRENCE.sub("", name)).strip()


def classify(name: str) -> str:
    plain = INSTANCE.sub("", name)
    if HARDWARE.search(plain):
        return "hardware"
    return next((kind for kind, pattern in KINDS if pattern.search(plain)), "other")


def cad_parts(document: Document, active: set[int], parents: dict[int, int]):
    """Distinct parts a log message could be about, and an outline of the robot's subsystems."""
    names = [clean(node.name) for node in document.nodes]
    kinds: dict[int, str] = {}

    def kind_of(index: int) -> str:
        if index not in kinds:
            kinds[index] = classify(names[index])
        return kinds[index]

    def lineage(index: int) -> list[int]:
        chain, seen, parent = [], {index}, parents.get(index)
        while parent is not None:
            if parent in seen:
                raise ValueError("Cyclic CAD hierarchy")
            seen.add(parent)
            chain.append(parent)
            parent = parents.get(parent)
        return chain  # nearest ancestor first

    found: dict[tuple[str, str], ModelPart] = {}
    for index, node in enumerate(document.nodes):
        if index not in active or not names[index] or (node.mesh is None and not node.children):
            continue
        parent = parents.get(index)
        # A wrapper and the part it wraps share a name. The outer node already holds the part.
        if (
            parent is not None
            and INSTANCE.sub("", names[parent]) == INSTANCE.sub("", names[index])
            and len(document.nodes[parent].children) == 1
        ):
            continue
        kind = kind_of(index)
        # An unlabeled root is the whole robot, which says nothing about where a problem is.
        if kind == "hardware" or (kind == "other" and parent is None):
            continue
        if kind == "other" and UNINFORMATIVE.search(names[index]):
            continue
        chain = lineage(index)
        nearest = next((item for item in chain if kind_of(item) in DEVICES), None)
        if nearest is not None:
            # What a device is made of is described by the device. Another device inside it
            # stays, unless it is the same kind of thing under a related name, like a simplified
            # model of the same hub.
            if kind not in DEVICES:
                continue
            if kind_of(nearest) == kind and (
                not node.children or words(names[index]) & words(names[nearest])
            ):
                continue
        path: list[str] = []
        for item in reversed(chain[:6]):
            if names[item] and (not path or path[-1] != names[item][:90]):
                path.append(names[item][:90])
        assembly = " / ".join(path)[:600]
        key = (names[index], assembly)
        if key in found:
            found[key].count += 1
            continue
        found[key] = ModelPart(
            id=f"ai_node_{index}",
            name=names[index][:180],
            assembly=assembly,
            node_id=index,
            placeholder_paths=[],
            kind=kind,
        )
    parts = list(found.values())
    held = outline(document, active, parents, names, lineage, parts)
    return distinct(parts), held


def distinct(parts: list[ModelPart]) -> list[ModelPart]:
    """Names a person can tell apart: "<1>" only when needed, and the assembly when even that
    repeats, such as one motor controller on each of three motors."""
    bases: dict[str, int] = {}
    full: dict[str, int] = {}
    for part in parts:
        base = INSTANCE.sub("", part.name)
        bases[base] = bases.get(base, 0) + 1
        full[part.name] = full.get(part.name, 0) + 1
    for part in parts:
        base = INSTANCE.sub("", part.name)
        owner = part.assembly.rsplit(" / ", 1)[-1]
        if bases[base] == 1:
            part.name = base
        elif full[part.name] > 1 and owner and INSTANCE.sub("", owner) != base:
            part.name = f"{base} on {owner}"[:180]
    return parts


def outline(document, active, parents, names, lineage, parts) -> list[OutlineEntry]:
    """The robot's subsystems: the first level of the assembly that splits into several, with
    how many original parts each has and the devices among the cleaned candidates it holds."""
    roots = [index for index in active if index not in parents]
    branch = roots[0] if len(roots) == 1 else None
    while branch is not None:
        groups = [child for child in document.nodes[branch].children if child in active]
        if len(groups) != 1 or not document.nodes[groups[0]].children:
            break
        branch = groups[0]
    if branch is None:
        return []
    subsystems = {
        child
        for child in document.nodes[branch].children
        if child in active and document.nodes[child].children and names[child]
    }

    def top(index: int) -> int | None:
        return next((item for item in [index, *lineage(index)] if item in subsystems), None)

    size: dict[int, int] = {}
    for index in active:
        if document.nodes[index].mesh is not None and (owner := top(index)) is not None:
            size[owner] = size.get(owner, 0) + 1
    holds: dict[int, dict[str, int]] = {}
    for part in parts:
        owner = top(part.node_id) if part.node_id is not None else None
        if owner is None or owner == part.node_id or part.kind not in DEVICES:
            continue
        label = INSTANCE.sub("", names[part.node_id])[:80]
        holds.setdefault(owner, {})[label] = holds.get(owner, {}).get(label, 0) + part.count
    # A group around one or two parts is a part, not a subsystem.
    kept = sorted(
        (child for child in subsystems if size.get(child, 0) >= 3), key=lambda c: -size[c]
    )[:16]
    for part in parts:
        owner = top(part.node_id) if part.node_id is not None else None
        if owner in kept:
            part.subsystem = f"ai_node_{owner}"
    entries = []
    for child in kept:
        notable = sorted(holds.get(child, {}).items(), key=lambda item: (-item[1], item[0]))[:8]
        entries.append(
            OutlineEntry(
                id=f"ai_node_{child}",
                name=INSTANCE.sub("", names[child])[:180],
                parts=size[child],
                notable=[f"{label} x{count}" if count > 1 else label for label, count in notable],
            )
        )
    return entries


# The FRC control system parts a review can point at. A robot without one of them in its CAD
# cannot show the issues that belong there, which the team is told once, at upload.
CONTROL_SYSTEM = (
    ("roboRIO", re.compile(r"roborio|\brio\b|systemcore", re.I)),
    ("robot radio", re.compile(r"\bradio\b|vh-?109|om5p", re.I)),
    ("power distribution", re.compile(r"power distribution|power hub|\bpd[hp]\b", re.I)),
    ("battery", re.compile(r"\bbattery\b", re.I)),
    ("main breaker", re.compile(r"\bbreaker\b", re.I)),
)
CONTROLLERS = re.compile(r"spark|talon|victor|motor controller", re.I)
MOTORS = re.compile(r"\bmotors?\b|\bneo\b|kraken|falcon|vortex|venom|\bcim\b", re.I)


def take_inventory(parts: list[ModelPart]) -> CadInventory:
    found, missing = [], []
    for label, pattern in CONTROL_SYSTEM:
        has = any(
            part.role == label or (part.kind == "electronics" and pattern.search(part.name))
            for part in parts
        )
        (found if has else missing).append(label)
    controllers = sum(
        part.count for part in parts if part.kind == "electronics" and CONTROLLERS.search(part.name)
    )
    motors = sum(part.count for part in parts if part.kind == "motor" and MOTORS.search(part.name))
    if controllers:
        found.append(f"{controllers} motor controller{'' if controllers == 1 else 's'}")
    if motors:
        found.append(f"{motors} motor{'' if motors == 1 else 's'}")
    return CadInventory(found=found, missing=missing)


# Reading a large export takes seconds, so an uploaded model is read once and kept beside it.
CATALOG = "catalog.json"
CATALOG_VERSION = 2


class Catalog(BaseModel):
    version: int
    fingerprint: str
    parts: list[ModelPart]
    outline: list[OutlineEntry]
    inventory: CadInventory


def model_file(models: Path) -> Path:
    catalog = discover_robot_model(models / "robot")
    if catalog.kind != "ready":
        raise ValueError("No single model is available")
    relative = unquote(catalog.url.removeprefix("/models/robot/"))
    root = (models / "robot").resolve()
    path = (root / relative).resolve()
    if not path.is_relative_to(root):
        raise ValueError("Invalid model path")
    return path


# What the team (or the AI, when it was sure) said about this model, kept beside it.
NOTES = "cad-notes.json"


def read_notes(models: Path) -> CadNotes:
    try:
        return CadNotes.model_validate_json((models / NOTES).read_bytes())
    except (OSError, ValueError):
        return CadNotes()


def write_atomic(path: Path, text: str) -> None:
    """Replace a file in one step. Each writer has its own temporary file, so two writing at once
    leave one complete version instead of one of them failing."""
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f"{path.name}.", suffix=".pending")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            stream.write(text)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write_notes(models: Path, notes: CadNotes) -> None:
    write_atomic(models / NOTES, notes.model_dump_json(indent=2))


def with_notes(catalog: "Catalog", notes: CadNotes) -> "Catalog":
    """The catalog as the team described it: corrected kinds, control system roles, and what
    each subsystem does. Names are never changed."""
    owners = {part_id: role for role, part_id in notes.roles.items() if part_id}
    parts = []
    for part in catalog.parts:
        updates: dict = {}
        if kind := notes.kinds.get(part.id):
            updates["kind"] = kind
        if role := owners.get(part.id):
            updates.update(role=role, kind="electronics")
        if part.subsystem and (purpose := notes.purposes.get(part.subsystem)):
            updates["purpose"] = purpose
        parts.append(part.model_copy(update=updates) if updates else part)
    outline = [
        entry.model_copy(update={"purpose": notes.purposes.get(entry.id or "")})
        for entry in catalog.outline
    ]
    return catalog.model_copy(
        update={"parts": parts, "outline": outline, "inventory": take_inventory(parts)}
    )


def saved_inventory(models: Path) -> CadInventory | None:
    """What an earlier read of this model found, without reading the CAD again."""
    try:
        cat = Catalog.model_validate_json((models / CATALOG).read_bytes())
        return with_notes(cat, read_notes(models)).inventory
    except (OSError, ValueError):
        return None


def read_catalog(models: Path, fingerprint: str) -> Catalog | None:
    try:
        saved = Catalog.model_validate_json((models / CATALOG).read_bytes())
    except (OSError, ValueError):
        return None
    if saved.version != CATALOG_VERSION or saved.fingerprint != fingerprint:
        return None
    return saved


def build_catalog(models: Path, fingerprint: str) -> Catalog:
    """Read the CAD and keep what reviews need. Only an uploaded model, which has a manifest
    in the data folder, is written to; an installed model directory is never changed."""
    document = read_document(model_file(models))
    active, parents = hierarchy(document)
    parts, subsystems = cad_parts(document, active, parents)
    built = Catalog(
        version=CATALOG_VERSION,
        fingerprint=fingerprint,
        parts=parts,
        outline=subsystems,
        inventory=take_inventory(parts),
    )
    if (models / "manifest.json").is_file() or (models / ".preparing").is_file():
        write_atomic(models / CATALOG, built.model_dump_json())
    return built


def catalog(models: Path, fingerprint: str) -> Catalog:
    return read_catalog(models, fingerprint) or build_catalog(models, fingerprint)


def prepare(models: Path, fingerprint: str) -> CadInventory | None:
    """Read a newly uploaded CAD once, so reviews start at once and the team learns what it has."""
    marker = models / ".preparing"
    try:
        marker.touch()
        return build_catalog(models, fingerprint).inventory
    except (OSError, ValueError, KeyError, TypeError, ijson.JSONError):
        return None
    finally:
        marker.unlink(missing_ok=True)


def check_context(models: Path, signals: list[LogSignal]) -> ModelContext | None:
    """The team CAD a check without AI can point at. The practice robot is never one. A readable
    CAD with no named parts still counts, so a report says which robot it was checked against."""
    context = robot_context(models, signals)
    return context if context.kind == "cad" and (context.parts or not context.limitation) else None


def robot_context(models: Path, signals: list[LogSignal], description: str = "") -> ModelContext:
    identity = model_identity(models)
    candidates: list[ModelPart] = []
    subsystems: list[OutlineEntry] = []
    inventory: CadInventory | None = None
    limitation = None
    try:
        if identity.kind == "placeholder":
            # These are locations on the practice robot, never a team's physical CAD.
            mapping = json.loads((models / "component-map.json").read_text())
            for component in mapping.get("components", []):
                kind = classify(component["name"])
                candidates.append(
                    ModelPart(
                        id=f"ai_{component['id']}",
                        name=component["name"][:180],
                        assembly=component.get("subsystem", "Robot")[:600],
                        node_id=None,
                        placeholder_paths=component.get("placeholder_paths", [])[:4],
                        kind="other" if kind == "hardware" else kind,
                    )
                )
            limitation = (
                "Locations refer to the practice robot. Add team CAD for physical locations."
            )
        elif identity.kind == "cad":
            known = with_notes(catalog(models, identity.fingerprint), read_notes(models))
            candidates, subsystems, inventory = known.parts, known.outline, known.inventory
        else:
            limitation = "Choose one robot model before AI can suggest physical locations."
    except (OSError, ValueError, KeyError, TypeError, ijson.JSONError):
        candidates = []
        subsystems = []
        inventory = None
        limitation = "The robot's part names could not be read. Findings can still be reviewed."
    total = len(candidates)
    vocabulary = words(" ".join(signal.name for signal in signals) + " " + description)

    def rank(part: ModelPart):
        direct = len(words(part.name) & vocabulary)
        context = f"{part.assembly} {part.purpose or ''} {part.role or ''}"
        contextual = len(words(context) & vocabulary)
        return -(direct * 5 + contextual + KIND_WEIGHT[part.kind]), part.id

    candidates.sort(key=rank)
    if total > 120:
        limitation = (
            f"AI received a shortlist of 120 of {total} named CAD parts. "
            "Other locations may need confirmation."
        )
    return ModelContext(
        fingerprint=identity.fingerprint,
        kind=identity.kind,
        parts=candidates[:120],
        total_parts=total,
        limitation=limitation,
        outline=subsystems,
        inventory=inventory,
    )
