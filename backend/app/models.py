"""Transport models shared by demo and future robot-log analysis."""

from datetime import datetime
from enum import StrEnum
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Severity(StrEnum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class ApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DiagnosticFinding(ApiModel):
    id: str = Field(min_length=1)
    component_id: str = Field(min_length=1, pattern=r"^[a-z][a-z0-9_]*$")
    severity: Severity
    title: str = Field(min_length=1)
    description: str = Field(min_length=1)
    timestamp_seconds: float = Field(ge=0, allow_inf_nan=False)
    evidence: list[str] = Field(min_length=1)
    recommended_checks: list[str] = Field(min_length=1)
    source: Literal["demo", "robot_analysis"]


class DiagnosticReport(ApiModel):
    id: str
    mode: Literal["demo", "robot_analysis"]
    scenario_id: str | None
    generated_at: datetime
    status: Literal["healthy", "warning", "critical"]
    findings: list[DiagnosticFinding]

    @model_validator(mode="after")
    def validate_findings(self) -> Self:
        severities = {finding.severity for finding in self.findings}
        expected = (
            "critical"
            if Severity.CRITICAL in severities
            else "warning"
            if Severity.WARNING in severities
            else "healthy"
        )
        if self.status != expected:
            raise ValueError("Report status must match finding severities")
        if len({finding.id for finding in self.findings}) != len(self.findings):
            raise ValueError("Finding IDs must be unique within a report")
        if any(finding.source != self.mode for finding in self.findings):
            raise ValueError("Finding source must match report mode")
        if self.generated_at.tzinfo is None:
            raise ValueError("Report timestamp must include a timezone")
        return self


class DemoScenario(ApiModel):
    id: str
    name: str
    description: str
    severity: Severity | None
    component_ids: list[str]
    source: Literal["demo"] = "demo"


class ActivateScenarioRequest(ApiModel):
    scenario_id: str = Field(min_length=1, max_length=80)


class HealthResponse(ApiModel):
    status: Literal["ok"] = "ok"
    app: str = "RoboDiag VR"
    version: str = "0.1.0"
    mode: Literal["demo"] = "demo"
