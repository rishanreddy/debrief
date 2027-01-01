"""FastAPI API plus same-origin production frontend and model assets."""

import ipaddress
import logging
import mimetypes
import os
import subprocess
import sys
import threading
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler
from pathlib import Path
from threading import Lock

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from filelock import FileLock, Timeout

from .models import VERSION, ModelCatalog
from .routes.ai import router as ai_router
from .routes.analysis import router as analysis_router
from .routes.diagnostics import router
from .routes.headset import router as headset_router
from .routes.logs import DriverStationUploadLimit, station_router
from .routes.logs import router as logs_router
from .routes.model_assets import ModelUploadLimit
from .routes.model_assets import router as assets_router
from .routes.setup import router as setup_router
from .services import opencode_runtime
from .services.ai_connections import AIConnections, ConnectionProblem
from .services.analysis_storage import AnalysisStorage
from .services.demo_diagnostics import DemoDiagnostics
from .services.headset import Headset
from .services.headset_gate import ADMITTED
from .services.headset_usb import Adb
from .services.log_storage import LogStorage
from .services.model_catalog import discover_robot_model

PROJECT_ROOT = Path(__file__).resolve().parents[2]
mimetypes.add_type("model/gltf+json", ".gltf")
mimetypes.add_type("model/gltf-binary", ".glb")

# Everything comes from this origin. Data and blob URLs are how glTF carries embedded buffers and
# textures, and decoders run in blob workers. HSTS is deliberately absent: the headset accepts a
# self-signed certificate once, and HSTS would make that warning impossible to continue past.
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy": "; ".join(
        [
            "default-src 'self'",
            "script-src 'self' 'wasm-unsafe-eval'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self' data:",
            "connect-src 'self' data: blob:",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        ]
    ),
}


class ModelFiles(StaticFiles):
    """Serves the robot export and its component map, never the private folders beside them.

    The models folder may sit beside the saved logs, database, and headset key. Only these two
    names are ever a model.
    """

    async def get_response(self, path: str, scope):
        if path.split("/", 1)[0] not in ("robot", "component-map.json"):
            raise HTTPException(status_code=404, detail="Resource not found")
        return await super().get_response(path, scope)


def keep_log_file(directory: Path) -> RotatingFileHandler:
    """Warnings and errors, and headset events, in a small rotating file next to the team data."""
    handler = RotatingFileHandler(
        directory / "debrief.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger = logging.getLogger("debrief")
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    return handler


def create_app(
    *,
    frontend_dist: Path | None = None,
    models_dir: Path | None = None,
    data_dir: Path | None = None,
    start_import_worker: bool | None = None,
    desktop_sign_in: bool = False,
) -> FastAPI:
    dist = frontend_dist or Path(os.getenv("FRONTEND_DIST_DIR") or PROJECT_ROOT / "frontend/dist")
    model_assets = models_dir or Path(
        os.getenv("MODEL_ASSETS_DIR")
        or (
            dist / "models"
            if (dist / "models").is_dir()
            else PROJECT_ROOT / "frontend/public/models"
        )
    )
    worker_lock = Lock()
    worker: subprocess.Popen | None = None

    def ensure_worker() -> None:
        nonlocal worker
        enabled = (
            start_import_worker
            if start_import_worker is not None
            else os.getenv("DEBRIEF_IMPORT_WORKER", "1") != "0"
        )
        if not enabled:
            return
        with worker_lock:
            if worker is None or worker.poll() is not None:
                probe = FileLock(str(app.state.log_storage.directory / "worker.lock"), timeout=0)
                try:
                    probe.acquire()
                except Timeout:
                    return
                else:
                    probe.release()
                # A packaged app is one executable, which runs the worker when asked to.
                frozen = getattr(sys, "frozen", False)
                worker = subprocess.Popen(  # noqa: S603 - fixed arguments, no uploaded text
                    [
                        sys.executable,
                        *(["worker"] if frozen else ["-m", "backend.app.import_worker"]),
                        "--data-dir",
                        str(app.state.log_storage.directory),
                        "--models-dir",
                        str(model_assets),
                        "--parent-pid",
                        str(os.getpid()),
                    ],
                    cwd=None if frozen else PROJECT_ROOT,
                    stdin=subprocess.DEVNULL,
                )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.log_storage = LogStorage(
            data_dir or Path(os.getenv("DEBRIEF_DATA_DIR") or PROJECT_ROOT / "team/diagnostics")
        )
        app.state.ensure_import_worker = ensure_worker
        app.state.analysis_storage = AnalysisStorage(app.state.log_storage)
        app.state.ai_connections = AIConnections(app.state.analysis_storage)
        app.state.headset = Headset(
            app,
            app.state.log_storage.directory,
            host=os.getenv("DEBRIEF_HEADSET_HOST", "0.0.0.0"),  # noqa: S104 - the headset must reach it
            port=int(os.getenv("DEBRIEF_HEADSET_PORT", "8443")),
            usb_port=int(os.getenv("DEBRIEF_HEADSET_USB_PORT", "8444")),
            adb=Adb(app.state.log_storage.directory, configured=os.getenv("DEBRIEF_ADB")),
        )
        log_file = keep_log_file(app.state.log_storage.directory)
        ensure_worker()
        if any(
            item.provider == "opencode" and item.state == "connected"
            for item in app.state.ai_connections.list()
        ):
            # OpenCode takes a few seconds to start, so begin before anyone asks for a review.
            threading.Thread(target=opencode_runtime.warm, daemon=True).start()
        try:
            yield
        finally:
            app.state.headset.stop()
            # Quitting sends SIGTERM, which ends the process before `atexit` could stop OpenCode.
            opencode_runtime.runtime.close()
            logging.getLogger("debrief").removeHandler(log_file)
            log_file.close()
            if worker is not None and worker.poll() is None:
                worker.terminate()
                try:
                    worker.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    worker.kill()
                    worker.wait(timeout=3)
            app.state.log_storage.close()

    app = FastAPI(title="Debrief", version=VERSION, lifespan=lifespan)
    app.state.desktop_sign_in = desktop_sign_in
    app.state.diagnostics = DemoDiagnostics()
    app.state.model_assets = model_assets
    app.include_router(router)
    app.include_router(logs_router)
    app.include_router(station_router)
    app.include_router(analysis_router)
    app.include_router(ai_router)
    app.include_router(assets_router)
    app.include_router(setup_router)
    app.include_router(headset_router)
    app.add_middleware(ModelUploadLimit)
    app.add_middleware(DriverStationUploadLimit)

    @app.exception_handler(ConnectionProblem)
    async def connection_error(_request: Request, error: ConnectionProblem):
        return JSONResponse(status_code=400, content={"detail": str(error)})

    @app.exception_handler(Exception)
    async def unexpected(request: Request, _error: Exception):
        logging.getLogger("debrief").exception(
            "Unhandled error on %s %s", request.method, request.url.path
        )
        return JSONResponse(
            status_code=500,
            content={
                "detail": (
                    "Debrief hit an unexpected problem. "
                    "Details are in debrief.log next to your saved data."
                )
            },
            headers={"Cache-Control": "no-store"},
        )

    @app.middleware("http")
    async def response_headers(request: Request, call_next):
        oauth_callback = request.url.path == "/oauth/chatgpt/callback" or (
            request.url.path.startswith("/oauth/openrouter/callback/")
        )
        if oauth_callback:
            # The one-time authorization code must not appear in access logs.
            request.state.oauth_parameters = request.query_params
            request.scope["query_string"] = b""
        admitted = request.scope.get(ADMITTED) is not None
        if (request.url.path.startswith("/api/v1/") or oauth_callback) and not admitted:
            # Real team logs stay on this computer. A headset arrives through the headset door,
            # which has already checked its pairing and allows only read-only routes.
            try:
                peer = ipaddress.ip_address(request.client.host if request.client else "")
                local = peer.is_loopback or bool(
                    getattr(peer, "ipv4_mapped", None) and peer.ipv4_mapped.is_loopback
                )
            except ValueError:
                local = False
            origin = request.headers.get("origin")
            expected = f"{request.url.scheme}://{request.headers.get('host', '')}"
            trusted_origin = not origin or origin == expected
            trusted_host = request.url.hostname in ("localhost", "127.0.0.1", "::1")
            site = request.headers.get("sec-fetch-site")
            if (
                not local
                or not trusted_host
                or (not oauth_callback and not trusted_origin)
                or (not oauth_callback and site in ("cross-site", "same-site"))
                or (oauth_callback and request.method != "GET")
            ):
                return JSONResponse(
                    status_code=403,
                    content={
                        "detail": (
                            "Open robot logs on the computer running Debrief. "
                            "Connect a headset from Review in VR to see them on another device."
                        )
                    },
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
                )
        response = await call_next(request)
        for name, value in SECURITY_HEADERS.items():
            # A route may set a stricter value, such as the exported report's own policy.
            response.headers.setdefault(name, value)
        if request.url.path.startswith("/api") or request.url.path == "/models/catalog.json":
            response.headers["Cache-Control"] = "no-store"
        elif request.url.path.startswith("/models/"):
            # Teams replace files at stable URLs. Revalidate the map and CAD
            # instead of silently reusing a previous deployment's assignments.
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.get("/models/catalog.json", response_model=ModelCatalog, include_in_schema=False)
    def model_catalog() -> ModelCatalog:
        # Discover the actual served directory, including MODEL_ASSETS_DIR.
        # A build-time catalog becomes stale when an operator replaces the CAD.
        return discover_robot_model(model_assets / "robot")

    if model_assets.is_dir():
        app.mount("/models", ModelFiles(directory=model_assets), name="models")
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")
    if (dist / "vendor").is_dir():
        app.mount("/vendor", StaticFiles(directory=dist / "vendor"), name="vendor")

    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str) -> FileResponse:
        # Never return index.html for missing API, model, decoder, or build assets.
        if path.split("/", 1)[0] in {"api", "models", "assets", "vendor"}:
            raise HTTPException(status_code=404, detail="Resource not found")
        candidate = (dist / path).resolve()
        if not candidate.is_relative_to(dist.resolve()):
            raise HTTPException(status_code=404, detail="Resource not found")
        if candidate.is_file():
            return FileResponse(candidate)
        if Path(path).suffix:
            raise HTTPException(status_code=404, detail="Resource not found")
        if (dist / "index.html").is_file():
            return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})
        raise HTTPException(
            status_code=503, detail="Frontend not built. Run npm run build --prefix frontend."
        )

    return app


app = create_app()
