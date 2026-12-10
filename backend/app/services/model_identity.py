"""Hash the original resource set without converting or changing CAD."""

import hashlib
from pathlib import Path
from threading import Lock

from ..analysis_models import ModelIdentity
from .model_catalog import discover_robot_model

_lock = Lock()
_cached: dict[str, tuple[tuple, str]] = {}


def model_identity(models: Path) -> ModelIdentity:
    root = models / "robot"
    catalog = discover_robot_model(root)
    if catalog.kind == "missing":
        return ModelIdentity(
            kind="placeholder", fingerprint=hashlib.sha256(b"debrief-placeholder-1").hexdigest()
        )
    if catalog.kind != "ready":
        return ModelIdentity(
            kind="unavailable", fingerprint=hashlib.sha256(b"unavailable").hexdigest()
        )
    files = sorted(
        path
        for path in root.rglob("*")
        if path.is_file()
        and not path.is_symlink()
        and path.resolve().is_relative_to(root.resolve())
    )
    signature = tuple(
        (str(path.relative_to(root)), path.stat().st_size, path.stat().st_mtime_ns)
        for path in files
    )
    with _lock:
        previous = _cached.get(str(root))
        if previous and previous[0] == signature:
            return ModelIdentity(kind="cad", fingerprint=previous[1])
        digest = hashlib.sha256()
        for path in files:
            digest.update(str(path.relative_to(root)).encode())
            digest.update(b"\x00")
            with path.open("rb") as source:
                while block := source.read(1024 * 1024):
                    digest.update(block)
            digest.update(b"\x00")
        value = digest.hexdigest()
        _cached[str(root)] = (signature, value)
        return ModelIdentity(kind="cad", fingerprint=value)
