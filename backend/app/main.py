"""FastAPI API plus same-origin production frontend and model assets."""

import mimetypes
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .routes.diagnostics import router
from .services.demo_diagnostics import DemoDiagnostics

PROJECT_ROOT = Path(__file__).resolve().parents[2]
mimetypes.add_type("model/gltf+json", ".gltf")
mimetypes.add_type("model/gltf-binary", ".glb")


def create_app(*, frontend_dist: Path | None = None, models_dir: Path | None = None) -> FastAPI:
    dist = frontend_dist or Path(os.getenv("FRONTEND_DIST_DIR") or PROJECT_ROOT / "frontend/dist")
    model_assets = models_dir or Path(
        os.getenv("MODEL_ASSETS_DIR")
        or (
            dist / "models"
            if (dist / "models").is_dir()
            else PROJECT_ROOT / "frontend/public/models"
        )
    )
    app = FastAPI(title="RoboDiag VR", version="0.1.0")
    app.state.diagnostics = DemoDiagnostics()
    app.include_router(router)

    @app.middleware("http")
    async def response_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.url.path.startswith("/api"):
            response.headers["Cache-Control"] = "no-store"
        return response

    if model_assets.is_dir():
        app.mount("/models", StaticFiles(directory=model_assets), name="models")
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
            status_code=503, detail="Frontend not built. Run ./run build from the repository root."
        )

    return app


app = create_app()
