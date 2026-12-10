"""Local, bounded original-CAD uploads and private resource serving."""

import json
import logging
import shutil
from pathlib import Path
from uuid import UUID, uuid4

import ijson
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from filelock import FileLock, Timeout
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile

from ..asset_models import CadAnswer, CadKindFix, CadMap, ModelAsset, ModelChoice
from ..services import cad_map
from ..services import model_uploads as models
from .ai import resolve_default

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/model-assets", tags=["Robot CAD"])


def data_directory(request: Request) -> Path:
    return request.app.state.log_storage.directory


def model_directory(request: Request, asset_id: UUID | None = None) -> Path:
    if asset_id is None:
        return request.app.state.model_assets
    try:
        return models.asset_directory(data_directory(request), asset_id)
    except KeyError:
        raise HTTPException(
            404, "This robot model is no longer available. Upload it again."
        ) from None


@router.get("/current", response_model=ModelChoice)
def selected(request: Request):
    return ModelChoice(asset=models.current_asset(data_directory(request)))


@router.delete("/current", status_code=204)
def use_installed_model(request: Request):
    # Only the next analysis choice changes. Saved reports keep their own assets.
    (models.assets_root(data_directory(request)) / "current.json").unlink(missing_ok=True)


@router.get("/{asset_id}", response_model=ModelAsset)
def asset(asset_id: UUID, request: Request):
    try:
        return models.read_asset(data_directory(request), asset_id)
    except KeyError:
        raise HTTPException(404, "This robot model is no longer available.") from None


def check_with_ai(request: Request, directory: Path) -> bool:
    """Start the AI check of a robot model when AI is ready. It runs in the background."""
    choice = resolve_default(request)
    if choice.state != "ready" or not choice.connection or not choice.model_id:
        return False
    cad_map.start_audit(
        directory, request.app.state.ai_connections, choice.connection, choice.model_id
    )
    return True


def current_map(request: Request, asset_id: UUID) -> CadMap:
    found = asset(asset_id, request)
    try:
        return cad_map.summary(model_directory(request, asset_id), asset_id, found.name)
    except (OSError, ValueError, ijson.JSONError):
        raise HTTPException(422, "This robot model could not be read. Upload it again.") from None


@router.get("/{asset_id}/map", response_model=CadMap)
def robot_map(asset_id: UUID, request: Request):
    """How Debrief understands this model. A model never checked is checked once AI is ready."""
    result = current_map(request, asset_id)
    if result.audit == "waiting" and check_with_ai(request, model_directory(request, asset_id)):
        result = current_map(request, asset_id)
    return result


@router.post("/{asset_id}/map/answers", response_model=CadMap)
def answer(asset_id: UUID, value: CadAnswer, request: Request):
    current_map(request, asset_id)
    try:
        cad_map.answer(model_directory(request, asset_id), value)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return current_map(request, asset_id)


@router.post("/{asset_id}/map/kinds", response_model=CadMap)
def fix_kind(asset_id: UUID, value: CadKindFix, request: Request):
    current_map(request, asset_id)
    try:
        cad_map.fix_kind(model_directory(request, asset_id), value)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return current_map(request, asset_id)


@router.post("/{asset_id}/map/check", response_model=CadMap)
def check_again(asset_id: UUID, request: Request):
    current_map(request, asset_id)
    if not check_with_ai(request, model_directory(request, asset_id)):
        raise HTTPException(409, "Connect AI in AI setup, then check the model again.")
    return current_map(request, asset_id)


@router.post("", response_model=ModelAsset, status_code=201)
async def upload(request: Request):
    data = data_directory(request)
    root = models.assets_root(data)
    identity = uuid4()
    temporary = root / f".upload-{identity}"
    lock = FileLock(str(root / "upload.lock"), timeout=0)
    try:
        lock.acquire()
    except Timeout:
        raise HTTPException(
            409, "A robot model is already uploading. Wait for it to finish."
        ) from None
    try:
        if (
            sum(path.stat().st_size for path in root.rglob("*") if path.is_file())
            > models.MAX_STORAGE
        ):
            raise HTTPException(
                413, "Saved robot models have reached this installation's storage limit."
            )
        if len(list(root.glob("*/manifest.json"))) >= 50:
            raise HTTPException(413, "This installation has reached its saved robot model limit.")
        (temporary / "robot").mkdir(parents=True)
        total, count = 0, 0
        seen: set[str] = set()
        async with request.form(max_files=models.MAX_FILES, max_fields=0) as form:
            for name, value in form.multi_items():
                if name != "files" or not isinstance(value, UploadFile):
                    raise HTTPException(422, "Choose CAD files with the upload control.")
                relative = models.upload_path(value.filename or "")
                key = relative.as_posix().casefold()
                if key in seen:
                    raise HTTPException(
                        422, "Two uploaded files have the same path. Choose one original export."
                    )
                seen.add(key)
                target = temporary / "robot" / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                size = 0
                with target.open("xb") as output:
                    while block := await value.read(1024 * 1024):
                        size += len(block)
                        total += len(block)
                        if size > models.MAX_FILE or total > models.MAX_TOTAL:
                            raise HTTPException(
                                413,
                                "Choose an export under 1 GB. Each file must be under 512 MB.",
                            )
                        output.write(block)
                if not size:
                    raise HTTPException(
                        422, f"{relative.name} is empty. Choose the original export again."
                    )
                count += 1
        source_map = request.app.state.model_assets / "component-map.json"
        # Uploads start with the configured roles; source mappings are untouched.
        if source_map.is_file():
            shutil.copyfile(source_map, temporary / "component-map.json")
        else:
            (temporary / "component-map.json").write_text(
                json.dumps({"version": 1, "model_rotation_degrees": [0, 0, 0], "components": []})
            )
        if (
            sum(path.stat().st_size for path in root.rglob("*") if path.is_file())
            > models.MAX_STORAGE
        ):
            raise HTTPException(
                413, "Saved robot models have reached this installation's storage limit."
            )
        result = await run_in_threadpool(models.publish, data, temporary, identity, count, total)
        models.remember(data, result)
        # The AI check runs in the background; the upload finishes now.
        try:
            check_with_ai(request, model_directory(request, result.id))
        except Exception:
            logger.exception("The robot model check could not start")
        return result
    except models.InvalidModel as error:
        raise HTTPException(422, str(error)) from None
    except (ValueError, ijson.JSONError, OSError):
        raise HTTPException(
            422,
            "This CAD could not be read. Choose the original export and all its resources.",
        ) from None
    finally:
        shutil.rmtree(temporary, ignore_errors=True)
        lock.release()


@router.get("/{asset_id}/files/{path:path}", include_in_schema=False)
def resource(asset_id: UUID, path: str, request: Request):
    root = model_directory(request, asset_id).resolve()
    target = (root / path).resolve()
    if (
        not target.is_relative_to(root)
        or not target.is_file()
        or target.is_symlink()
        or target.name == "manifest.json"
        or (
            target != root / "component-map.json" and target.suffix.lower() not in models.EXTENSIONS
        )
    ):
        raise HTTPException(404, "CAD resource not found.")
    return FileResponse(
        target,
        headers={
            "Cache-Control": "no-cache",
            "Content-Security-Policy": "default-src 'none'; base-uri 'none'",
        },
    )


class ModelUploadLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"] != "/api/v1/model-assets"
        ):
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers", []))
        try:
            declared = int(headers.get(b"content-length", b"0"))
        except ValueError:
            declared = models.MAX_BODY + 1
        if declared < 0 or declared > models.MAX_BODY:
            return await JSONResponse(
                {"detail": "Choose a CAD export under 1 GB."}, status_code=413
            )(scope, receive, send)
        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > models.MAX_BODY:
                raise HTTPException(413, "Choose a CAD export under 1 GB.")
            return message

        await self.app(scope, bounded_receive, send)
