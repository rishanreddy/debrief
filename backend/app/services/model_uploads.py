"""Publish original exports atomically. Never convert, simplify, or replace CAD."""

import json
import os
import struct
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from urllib.parse import quote, unquote, urlsplit
from uuid import UUID

from pydantic import BaseModel, Field

from ..asset_models import ModelAsset
from . import robot_context
from .model_catalog import discover_robot_model
from .model_identity import model_identity
from .robot_context import hierarchy, metadata_values, read_document

MAX_FILE = 512 * 1024 * 1024
MAX_TOTAL = 1024 * 1024 * 1024
MAX_FILES = 2048
MAX_BODY = MAX_TOTAL + MAX_FILES * 2048
MAX_STORAGE = 10 * MAX_TOTAL
EXTENSIONS = {
    ".gltf",
    ".glb",
    ".bin",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".ktx2",
    ".basis",
    ".dds",
    ".avif",
}


class InvalidModel(ValueError):
    pass


def upload_path(value: str) -> PurePosixPath:
    path = PurePosixPath(value)
    if (
        not value
        or len(value) > 600
        or "\\" in value
        or ":" in value
        or path.is_absolute()
        or any(part in ("", ".", "..") or part.startswith(".") for part in value.split("/"))
    ):
        raise InvalidModel("Choose an original CAD export with ordinary relative filenames.")
    if path.suffix.lower() not in EXTENSIONS:
        raise InvalidModel("Choose a .gltf or .glb export and its buffers or textures.")
    return path


def resource_path(root: Path, model: Path, uri: str) -> Path | None:
    if uri.startswith("data:"):
        header, separator, _payload = uri.partition(",")
        allowed = {
            "application/octet-stream",
            "application/gltf-buffer",
            "image/png",
            "image/jpeg",
            "image/webp",
            "image/ktx2",
            "image/avif",
        }
        if not separator or not header.endswith(";base64") or header[5:-7] not in allowed:
            raise InvalidModel("The CAD contains an unsupported embedded resource.")
        return None
    parts = urlsplit(uri)
    decoded = unquote(parts.path)
    if (
        parts.scheme
        or parts.netloc
        or parts.query
        or parts.fragment
        or "\\" in decoded
        or ":" in decoded
    ):
        raise InvalidModel(
            "CAD resources must be included in the export, without external addresses."
        )
    target = (model.parent / decoded).resolve()
    if not target.is_relative_to(root.resolve()) or not target.is_file() or target.is_symlink():
        raise InvalidModel(
            f"A CAD resource is missing: {parts.path[:180]}. Choose the whole export folder."
        )
    return target


class BufferSpec(BaseModel):
    uri: str | None = None
    byte_length: int = Field(alias="byteLength", ge=0, le=MAX_FILE)


class ImageSpec(BaseModel):
    uri: str | None = None


def binary_length(path: Path) -> int:
    if path.suffix.lower() != ".glb":
        return 0
    total = path.stat().st_size
    length = 0
    with path.open("rb") as source:
        source.seek(12)
        while source.tell() < total:
            chunk = source.read(8)
            if len(chunk) != 8:
                raise InvalidModel("The GLB ends before its geometry is complete.")
            size, kind = struct.unpack("<II", chunk)
            if size % 4 or source.tell() + size > total:
                raise InvalidModel("The GLB contains an incomplete resource.")
            if kind == 0x004E4942:
                if length:
                    raise InvalidModel("The GLB contains more than one binary chunk.")
                length = size
            source.seek(size, 1)
    return length


def validate_export(directory: Path) -> Path:
    robot = directory / "robot"
    catalog = discover_robot_model(robot)
    if catalog.kind != "ready":
        raise InvalidModel("Choose exactly one .gltf or .glb export, with its resources.")
    model = robot / unquote(catalog.url.removeprefix("/models/robot/"))
    if next(metadata_values(model, "asset.version"), None) != "2.0":
        raise InvalidModel("Choose a valid glTF 2.0 or GLB robot export.")
    document = read_document(model)
    active, _parents = hierarchy(document)
    meshes = sum(1 for _ in metadata_values(model, "meshes.item"))
    if not any(document.nodes[index].mesh is not None for index in active):
        raise InvalidModel("This export has no visible robot geometry.")
    if any(node.mesh is not None and node.mesh >= meshes for node in document.nodes):
        raise InvalidModel("A CAD part references missing geometry.")
    binary = binary_length(model)
    for index, raw in enumerate(metadata_values(model, "buffers.item")):
        buffer = BufferSpec.model_validate(raw)
        if buffer.uri is None:
            if index != 0 or model.suffix.lower() != ".glb" or buffer.byte_length > binary:
                raise InvalidModel(
                    "The CAD is missing a geometry buffer. Choose the whole export folder."
                )
        else:
            target = resource_path(robot, model, buffer.uri)
            if target and buffer.byte_length > target.stat().st_size:
                raise InvalidModel(
                    "A geometry buffer is incomplete. Choose the original export again."
                )
    for raw in metadata_values(model, "images.item"):
        image = ImageSpec.model_validate(raw)
        if image.uri is not None:
            resource_path(robot, model, image.uri)
    return model


def assets_root(data: Path) -> Path:
    directory = data / "model-assets"
    directory.mkdir(exist_ok=True)
    return directory


def asset_directory(data: Path, identity: UUID) -> Path:
    directory = assets_root(data) / str(identity)
    if not (directory / "manifest.json").is_file():
        raise KeyError(str(identity))
    return directory


def read_asset(data: Path, identity: UUID) -> ModelAsset:
    directory = asset_directory(data, identity)
    asset = ModelAsset.model_validate_json((directory / "manifest.json").read_bytes())
    # A model saved before inventories existed gains one after its first review reads it.
    if asset.inventory is None and (found := robot_context.saved_inventory(directory)):
        asset = asset.model_copy(update={"inventory": found})
    return asset


def current_asset(data: Path) -> ModelAsset | None:
    pointer = assets_root(data) / "current.json"
    if not pointer.exists():
        return None
    try:
        return read_asset(data, UUID(json.loads(pointer.read_text())["id"]))
    except (KeyError, ValueError, OSError):
        return None


def publish(data: Path, temporary: Path, identity: UUID, count: int, total: int) -> ModelAsset:
    model = validate_export(temporary)
    fingerprint = model_identity(temporary).fingerprint
    root = assets_root(data)
    # Repeated uploads reuse a valid original rather than fill the disk.
    for manifest in root.glob("*/manifest.json"):
        candidate = ModelAsset.model_validate_json(manifest.read_bytes())
        if candidate.fingerprint == fingerprint:
            return candidate
    prefix = f"/api/v1/model-assets/{identity}/files/"
    # Read the CAD once now: reviews then reuse its parts, and the team sees what it includes.
    inventory = robot_context.prepare(temporary, fingerprint)
    asset = ModelAsset(
        id=identity,
        name=model.name[:180],
        fingerprint=fingerprint,
        file_count=count,
        size_bytes=total,
        created_at=datetime.now(UTC),
        model_url=prefix + quote(model.relative_to(temporary).as_posix(), safe="/"),
        mapping_url=prefix + "component-map.json",
        inventory=inventory,
    )
    (temporary / "manifest.json").write_text(asset.model_dump_json())
    os.replace(temporary, root / str(identity))
    return asset


def remember(data: Path, asset: ModelAsset) -> None:
    root = assets_root(data)
    pending = root / "current.pending"
    pending.write_text(json.dumps({"id": str(asset.id)}))
    os.replace(pending, root / "current.json")
