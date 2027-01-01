import os
from pathlib import Path

import pytest
from hypothesis import settings

# The same generated examples on every run keep the normal test run repeatable. A person hunting
# for new bugs runs `HYPOTHESIS_PROFILE=deep ./run test` for thousands of fresh ones.
settings.register_profile("default", max_examples=100, deadline=None, derandomize=True)
settings.register_profile("deep", max_examples=5000, deadline=None)
settings.load_profile(os.environ.get("HYPOTHESIS_PROFILE", "default"))


@pytest.fixture(autouse=True)
def isolated_log_storage(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("DEBRIEF_DATA_DIR", str(tmp_path / "diagnostics"))
    monkeypatch.setenv("DEBRIEF_IMPORT_WORKER", "0")
    # A developer's own Ollama must never change what a test connects to.
    monkeypatch.setenv("DEBRIEF_DETECT_LOCAL_AI", "0")
    # A test never lists the logs of a real Driver Station on this computer.
    monkeypatch.setenv("DEBRIEF_DS_LOGS", "")
    # Nor may an installed OpenCode: tests that need one point this at a stand-in program.
    monkeypatch.setenv("DEBRIEF_OPENCODE_BINARY", str(tmp_path / "no-opencode"))
