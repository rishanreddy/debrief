"""The first local workflow: choose a log, save it, and inspect its evidence."""

import hashlib
import re
import shutil
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4

import pyarrow as pa
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi import Path as PathParam
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.datastructures import UploadFile

from ..import_models import (
    ImportBase,
    ImportPage,
    LogEvidence,
    LogImport,
    ReadyImport,
    RecordPage,
    SignalPage,
    StationLog,
    StationLogChoice,
    StationLogs,
)
from ..models import MAX_INTEGER
from ..services import driver_station, station_folder
from ..services.log_storage import LogStorage
from ..services.sample_log import sample_log
from ..services.wpilog_import import read_records

router = APIRouter(prefix="/api/v1/sessions", tags=["Robot logs"])
station_router = APIRouter(prefix="/api/v1/station-logs", tags=["Robot logs"])
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
# One event file within the single-file limit, plus form overhead.
MAX_DRIVER_STATION_BODY = MAX_UPLOAD_BYTES + 1024 * 1024
DRIVER_STATION_PATH = "/api/v1/sessions/import/driver-station"
UNSAFE_NAME = re.compile(r"[/\\\x00-\x1f\x7f]")
EVENTS_ONLY = "Choose the .dsevents file from the Driver Station."
TELEMETRY_REFUSED = "Debrief reads the Driver Station .dsevents file only. " + EVENTS_ONLY


def storage(request: Request) -> LogStorage:
    request.app.state.ensure_import_worker()
    return request.app.state.log_storage


def current(store: LogStorage, session_id: UUID) -> LogImport:
    try:
        return store.get(str(session_id))
    except KeyError:
        raise HTTPException(404, "This saved log is no longer available.") from None


def ready(store: LogStorage, session_id: UUID) -> LogImport:
    result = current(store, session_id)
    if result.status not in ("ready", "partial"):
        raise HTTPException(409, "Wait for the log to finish opening, then try again.")
    return result


def saved_records(store: LogStorage, session_id: UUID, **query) -> RecordPage:
    try:
        return read_records(store.folder(str(session_id)) / "records.parquet", **query)
    except (OSError, pa.ArrowException):
        raise HTTPException(
            409,
            "The saved readings are missing or damaged. Download the original log, "
            "then remove this saved copy and import it again.",
        ) from None


@router.get("", response_model=ImportPage)
def sessions(
    request: Request,
    offset: int = Query(0, ge=0, le=MAX_INTEGER),
    limit: int = Query(20, ge=1, le=100),
):
    page = storage(request).list_imports(offset=offset, limit=limit)
    opened = [item for item in page.items if isinstance(item, ReadyImport)]
    results = request.app.state.analysis_storage.results([item.id for item in opened])
    for item in opened:
        item.result = results.get(item.id)
    return page


@router.post("/import", response_model=LogImport, status_code=202)
async def upload(request: Request, filename: str = Query(min_length=1, max_length=200)):
    if re.search(r"[/\\\x00-\x1f\x7f]", filename) or not filename.lower().endswith(".wpilog"):
        raise HTTPException(415, "Choose a .wpilog file from WPILib or AdvantageKit.")
    try:
        length = int(request.headers.get("content-length", "0"))
    except ValueError:
        raise HTTPException(400, "The upload size is invalid. Choose the file again.") from None
    if length > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "This log is too large. Choose a log smaller than 100 MB.")
    store = storage(request)
    session_id = str(uuid4())
    folder = store.folder(session_id)
    folder.mkdir(mode=0o700)
    digest = hashlib.sha256()
    size = 0
    accepted = False
    try:
        with (folder / "upload.pending").open("xb") as destination:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        413, "This log is too large. Choose a log smaller than 100 MB."
                    )
                destination.write(chunk)
                digest.update(chunk)
        if not size:
            raise HTTPException(400, "The file is empty. Choose a robot log and try again.")
        (folder / "upload.pending").replace(folder / "source.wpilog")
        result = store.accept(
            session_id=session_id,
            filename=filename,
            origin="uploaded",
            size_bytes=size,
            sha256=digest.hexdigest(),
            files=[
                {
                    "role": "wpilog",
                    "name": filename,
                    "size_bytes": size,
                    "sha256": digest.hexdigest(),
                }
            ],
        )
        accepted = True
        return result
    finally:
        if not accepted:
            shutil.rmtree(folder, ignore_errors=True)


@router.post("/sample", response_model=LogImport, status_code=202)
def sample(request: Request):
    store = storage(request)
    session_id = str(uuid4())
    folder = store.folder(session_id)
    folder.mkdir(mode=0o700)
    data = sample_log()
    try:
        (folder / "source.wpilog").write_bytes(data)
        return store.accept(
            session_id=session_id,
            filename="Sample robot log.wpilog",
            origin="sample",
            size_bytes=len(data),
            sha256=hashlib.sha256(data).hexdigest(),
            files=[
                {
                    "role": "wpilog",
                    "name": "Sample robot log.wpilog",
                    "size_bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(),
                }
            ],
        )
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        raise


@router.post("/import/driver-station", response_model=LogImport, status_code=202)
async def upload_driver_station(request: Request):
    """Save a Driver Station event file. Its telemetry (.dslog) file is not accepted."""
    store = storage(request)
    session_id = str(uuid4())
    folder = store.folder(session_id)
    folder.mkdir(mode=0o700)
    accepted = False
    try:
        received: dict | None = None
        async with request.form(max_files=2, max_fields=0) as form:
            for role, value in form.multi_items():
                if not isinstance(value, UploadFile) or role not in ("dslog", "dsevents"):
                    raise HTTPException(422, EVENTS_ONLY)
                name = value.filename or ""
                if role == "dslog" or name.lower().endswith(".dslog"):
                    raise HTTPException(415, TELEMETRY_REFUSED)
                if (
                    received
                    or not name.lower().endswith(".dsevents")
                    or UNSAFE_NAME.search(name)
                    or len(name) > 200
                ):
                    raise HTTPException(415, EVENTS_ONLY)
                digest = hashlib.sha256()
                size = 0
                target = folder / "upload.dsevents.pending"
                with target.open("xb") as destination:
                    while block := await value.read(1024 * 1024):
                        size += len(block)
                        if size > MAX_UPLOAD_BYTES:
                            raise HTTPException(
                                413, "This log is too large. Choose a log smaller than 100 MB."
                            )
                        destination.write(block)
                        digest.update(block)
                if not size:
                    raise HTTPException(400, f"{name} is empty. Choose the log and try again.")
                received = {
                    "role": "dsevents",
                    "name": name,
                    "size_bytes": size,
                    "sha256": digest.hexdigest(),
                }
        if received is None:
            raise HTTPException(422, EVENTS_ONLY)
        result = accept_events(store, session_id, received)
        accepted = True
        return result
    finally:
        if not accepted:
            shutil.rmtree(folder, ignore_errors=True)


def session_name(filename: str) -> str:
    return re.sub(r"\.dsevents$", "", filename, flags=re.I)


def accept_events(store: LogStorage, session_id: str, received: dict) -> LogImport:
    """Queue the event file saved as `upload.dsevents.pending` in the session's folder."""
    pending = store.folder(session_id) / "upload.dsevents.pending"
    try:
        with pending.open("rb") as original:
            driver_station.read_header(original.read(20))
    except driver_station.NotADriverStationLog as error:
        raise HTTPException(415, str(error)) from None
    pending.replace(store.source_path(session_id, "dsevents"))
    return store.accept(
        session_id=session_id,
        filename=session_name(received["name"]),
        origin="uploaded",
        size_bytes=received["size_bytes"],
        sha256=received["sha256"],
        format="driver_station",
        files=[received],
    )


@station_router.get("", response_model=StationLogs)
def station_logs(request: Request, limit: int = Query(5, ge=1, le=200)):
    """New logs in the Driver Station's folder on this computer, newest first."""
    found = station_folder.find()
    opened = storage(request).opened_station_logs() if found else set()
    new = [item for item in found if (session_name(item.name), item.size) not in opened]
    items = []
    for item in new[:limit]:
        started_at, title = station_folder.describe(item)
        items.append(
            StationLog(name=item.name, started_at=started_at, title=title, size_bytes=item.size)
        )
    return StationLogs(items=items, more=len(new) > limit)


@station_router.post("/open", response_model=LogImport, status_code=202)
def open_station_log(value: StationLogChoice, request: Request):
    """Copy one listed log into Debrief. Only a name the folder itself lists is ever opened."""
    chosen = next((item for item in station_folder.find() if item.name == value.name), None)
    if chosen is None:
        raise HTTPException(404, "This log is no longer in the Driver Station's folder.")
    if chosen.size > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "This log is too large. Choose a log smaller than 100 MB.")
    store = storage(request)
    session_id = str(uuid4())
    folder = store.folder(session_id)
    folder.mkdir(mode=0o700)
    accepted = False
    try:
        digest = hashlib.sha256()
        size = 0
        try:
            with (
                chosen.path.open("rb") as original,
                (folder / "upload.dsevents.pending").open("xb") as copy,
            ):
                # The Driver Station may still be adding to this file. Keep what was listed.
                while block := original.read(min(1024 * 1024, chosen.size - size)):
                    size += len(block)
                    digest.update(block)
                    copy.write(block)
        except OSError:
            raise HTTPException(
                409,
                "The Driver Station is still using this log. "
                "Disconnect from the robot, then try again.",
            ) from None
        result = accept_events(
            store,
            session_id,
            {
                "role": "dsevents",
                "name": chosen.name,
                "size_bytes": size,
                "sha256": digest.hexdigest(),
            },
        )
        accepted = True
        return result
    finally:
        if not accepted:
            shutil.rmtree(folder, ignore_errors=True)


class DriverStationUploadLimit:
    """Refuse an oversized body before it is read, and stop one that outgrows its declaration."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"] != DRIVER_STATION_PATH
        ):
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers", []))
        try:
            declared = int(headers.get(b"content-length", b"0"))
        except ValueError:
            declared = MAX_DRIVER_STATION_BODY + 1
        if declared < 0 or declared > MAX_DRIVER_STATION_BODY:
            return await JSONResponse(
                {"detail": "This log is too large. Choose a log smaller than 100 MB."},
                status_code=413,
            )(scope, receive, send)
        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > MAX_DRIVER_STATION_BODY:
                raise HTTPException(413, "This log is too large. Choose a log smaller than 100 MB.")
            return message

        await self.app(scope, bounded_receive, send)


@router.get("/{session_id}", response_model=LogImport)
def session(session_id: UUID, request: Request):
    return current(storage(request), session_id)


@router.post("/{session_id}/cancel", response_model=LogImport)
def cancel(session_id: UUID, request: Request):
    store = storage(request)
    current(store, session_id)
    return store.cancel(str(session_id))


@router.post("/{session_id}/retry", response_model=LogImport, status_code=202)
def retry(session_id: UUID, request: Request):
    try:
        return storage(request).retry(str(session_id))
    except KeyError:
        raise HTTPException(404, "This saved log is no longer available.") from None


@router.delete("/{session_id}", status_code=204)
def remove(session_id: UUID, request: Request):
    storage(request)
    try:
        request.app.state.analysis_storage.remove_log(str(session_id))
    except KeyError:
        raise HTTPException(404, "This saved log is no longer available.") from None
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    return Response(status_code=204)


@router.get("/{session_id}/signals", response_model=SignalPage)
def signals(
    session_id: UUID,
    request: Request,
    search: str = Query("", max_length=200),
    offset: int = Query(0, ge=0, le=MAX_INTEGER),
    limit: int = Query(100, ge=1, le=100),
):
    store = storage(request)
    ready(store, session_id)
    return store.signal_page(str(session_id), search=search, offset=offset, limit=limit)


@router.get("/{session_id}/signals/{signal_id}/records", response_model=RecordPage)
def records(
    session_id: UUID,
    signal_id: Annotated[int, PathParam(ge=1, le=MAX_INTEGER)],
    request: Request,
    after: int = Query(0, ge=0, le=MAX_INTEGER),
    limit: int = Query(100, ge=1, le=100),
):
    store = storage(request)
    ready(store, session_id)
    try:
        store.get_signal(str(session_id), signal_id)
    except KeyError:
        raise HTTPException(404, "This signal is not part of the selected log.") from None
    return saved_records(
        store,
        session_id,
        signal_id=signal_id,
        after=after,
        limit=limit,
    )


@router.get("/{session_id}/records/{ordinal}", response_model=LogEvidence)
def evidence(
    session_id: UUID, ordinal: Annotated[int, PathParam(ge=0, le=MAX_INTEGER)], request: Request
):
    store = storage(request)
    source = ready(store, session_id)
    page = saved_records(store, session_id, ordinal=ordinal, limit=1)
    if not page.items:
        raise HTTPException(404, "This source record is not available.")
    record = page.items[0]
    signal = store.get_signal(str(session_id), record.signal_id)
    base = ImportBase.model_validate(
        {field: getattr(source, field) for field in ImportBase.model_fields}
    )
    # A record belongs to one original file. Name that file, not the whole session.
    own = next((item for item in source.files if item.role == signal.source), None)
    if own:
        base = base.model_copy(
            update={"filename": own.name, "sha256": own.sha256, "size_bytes": own.size_bytes}
        )
    return LogEvidence(source=base, signal=signal, record=record)


@router.get("/{session_id}/source")
def original(
    session_id: UUID,
    request: Request,
    file: str | None = Query(None, pattern="^(wpilog|dslog|dsevents)$"),
):
    store = storage(request)
    source = current(store, session_id)
    roles = [item.role for item in source.files] or ["wpilog"]
    role = file or roles[0]
    if role not in roles:
        raise HTTPException(404, "This log has no such original file.")
    path: Path = store.source_path(str(session_id), role)
    if not path.is_file():
        raise HTTPException(404, "The original log is missing. Import the file again.")
    name = next((item.name for item in source.files if item.role == role), source.filename)
    return FileResponse(path, media_type="application/octet-stream", filename=name)
