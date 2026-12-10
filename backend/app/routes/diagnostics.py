from fastapi import APIRouter, HTTPException, Request

from ..models import ActivateScenarioRequest, DemoScenario, DiagnosticReport, HealthResponse
from ..services.demo_diagnostics import DemoDiagnostics

router = APIRouter(prefix="/api")


def service(request: Request) -> DemoDiagnostics:
    return request.app.state.diagnostics


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse()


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
