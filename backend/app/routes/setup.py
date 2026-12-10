"""Resumable local first-run setup. Credentials and CAD stay in their existing stores."""

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from filelock import FileLock
from pydantic import Field, TypeAdapter

from ..models import ApiModel
from ..services.model_uploads import current_asset
from .ai import resolve_default

router = APIRouter(prefix="/api/v1/setup", tags=["Setup"])


class SetupProgress(ApiModel):
    state: Literal["setup"] = "setup"
    step: Literal["ai", "robot", "ready"] = "ai"


class SetupComplete(ApiModel):
    state: Literal["complete"] = "complete"
    completed_at: datetime
    mode: Literal["automatic", "basic"]


SetupState = Annotated[SetupProgress | SetupComplete, Field(discriminator="state")]
adapter = TypeAdapter(SetupState)


class SetupAction(ApiModel):
    action: Literal["ai", "robot", "ready", "finish", "skip"]


@router.get("", response_model=SetupState)
def status(request: Request):
    path = request.app.state.log_storage.directory / "setup.json"
    if not path.exists():
        return SetupProgress()
    try:
        if path.stat().st_size > 4096:
            return SetupProgress()
        return adapter.validate_json(path.read_bytes())
    except (OSError, ValueError):
        # A damaged progress file must never prevent access to saved team data.
        return SetupProgress()


@router.put("", response_model=SetupState)
def update(value: SetupAction, request: Request):
    directory = request.app.state.log_storage.directory
    result: SetupProgress | SetupComplete
    if value.action == "finish":
        if resolve_default(request).state != "ready":
            raise HTTPException(409, "Connect an available AI before finishing setup.")
        if current_asset(directory) is None:
            raise HTTPException(409, "Upload your robot CAD before finishing setup.")
        result = SetupComplete(completed_at=datetime.now(UTC), mode="automatic")
    elif value.action == "skip":
        result = SetupComplete(completed_at=datetime.now(UTC), mode="basic")
    else:
        result = SetupProgress(step=value.action)
    with FileLock(str(directory / "setup.lock"), timeout=5):
        temporary = directory / "setup.json.tmp"
        temporary.write_text(result.model_dump_json())
        temporary.replace(directory / "setup.json")
    return result
