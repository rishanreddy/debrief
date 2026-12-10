"""One version number for the server, the Python project, and the desktop app."""

import json
import tomllib
from pathlib import Path

from backend.app.main import create_app
from backend.app.models import VERSION

ROOT = Path(__file__).resolve().parents[2]


def test_the_server_project_and_desktop_app_share_one_version(tmp_path):
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"]
    desktop = json.loads((ROOT / "desktop/package.json").read_text())["version"]
    assert VERSION == project == desktop
    assert create_app(data_dir=tmp_path, start_import_worker=False).version == VERSION
