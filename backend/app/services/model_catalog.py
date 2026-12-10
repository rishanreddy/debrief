"""Discover original team exports from the operator-configured public model directory."""

import os
from pathlib import Path
from urllib.parse import quote

from ..models import AmbiguousModels, MissingModel, ModelCatalog, ReadyModel


def discover_robot_model(directory: Path) -> ModelCatalog:
    exports: list[str] = []
    for folder, directories, files in os.walk(directory, followlinks=False):
        directories[:] = [name for name in directories if not (Path(folder) / name).is_symlink()]
        for name in files:
            path = Path(folder) / name
            if path.suffix.lower() not in {".gltf", ".glb"} or path.is_symlink():
                continue
            relative = path.relative_to(directory).as_posix()
            exports.append(f"/models/robot/{quote(relative, safe='/')}")
    exports.sort()
    if not exports:
        return MissingModel()
    if len(exports) > 1:
        return AmbiguousModels(candidates=exports)
    return ReadyModel(url=exports[0])
