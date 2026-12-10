import os
import shutil

import sqlalchemy as sa
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from ..models import (
    ActivateScenarioRequest,
    DemoScenario,
    DiagnosticReport,
    HealthResponse,
    Readiness,
)
from ..services.demo_diagnostics import DemoDiagnostics

router = APIRouter(prefix="/api")


def service(request: Request) -> DemoDiagnostics:
    return request.app.state.diagnostics


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse()


LOW_DISK_BYTES = 200 * 1024 * 1024


@router.get("/ready", response_model=Readiness, responses={503: {"model": Readiness}})
def ready(request: Request):
    """Liveness is /api/health. This says whether saved data can be read and written right now."""
    storage = request.app.state.log_storage
    checks: dict[str, str] = {}
    try:
        with storage.engine.connect() as connection:
            connection.execute(sa.text("select 1"))
        checks["database"] = "ok"
    except sa.exc.SQLAlchemyError:
        checks["database"] = "unavailable"
    checks["storage"] = "ok" if os.access(storage.directory, os.W_OK) else "read-only"
    try:
        free = shutil.disk_usage(storage.directory).free
        checks["disk"] = "ok" if free >= LOW_DISK_BYTES else "low"
    except OSError:
        checks["disk"] = "unknown"
    healthy = checks["database"] == "ok" and checks["storage"] == "ok" and checks["disk"] != "low"
    result = Readiness(status="ready" if healthy else "not_ready", checks=checks)
    return result if healthy else JSONResponse(result.model_dump(), status_code=503)


@router.get("/diagnostics", response_model=DiagnosticReport)
def diagnostics(request: Request) -> DiagnosticReport:
    return service(request).report()


@router.get("/demo/scenarios", response_model=list[DemoScenario])
def scenarios() -> tuple[DemoScenario, ...]:
    return DemoDiagnostics.scenarios()


@router.post("/demo/scenario", response_model=DiagnosticReport)
def activate(body: ActivateScenarioRequest, request: Request) -> DiagnosticReport:
    try:
        return service(request).activate(body.scenario_id)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.post("/demo/reset", response_model=DiagnosticReport)
def reset(request: Request) -> DiagnosticReport:
    return service(request).reset()
