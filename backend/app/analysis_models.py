"""Versioned real-analysis contracts, independent of the demonstration report."""

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import Field, model_validator

from .import_models import LogSignal
from .models import ApiModel

ComponentId = str


class ConfiguredComponent(ApiModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9_]*$", max_length=80)
    name: str = Field(min_length=1, max_length=120)
    cad_paths: list[str] = Field(max_length=100)
    placeholder_paths: list[str] = Field(max_length=100)


class TelemetryBinding(ApiModel):
    signal_id: int = Field(gt=0)
    component_id: str = Field(pattern=r"^[a-z][a-z0-9_]*$", max_length=80)
    meaning: Literal["context", "connected", "fault", "valid", "brownout", "voltage"]
    semantics: Literal["periodic", "on_change", "event", "unknown"] = "unknown"
    unit: str | None = Field(default=None, max_length=40)
    threshold: float | None = Field(default=None, allow_inf_nan=False)
    minimum_duration_ms: int = Field(default=250, ge=0, le=60000)
    minimum_samples: int = Field(default=2, ge=1, le=1000)


class RevisionInput(ApiModel):
    name: str = Field(min_length=1, max_length=120)
    model_fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    hierarchy_key: str = Field(max_length=200)
    components: list[ConfiguredComponent] = Field(max_length=100)
    bindings: list[TelemetryBinding] = Field(max_length=500)
    model_asset_id: UUID | None = None

    @model_validator(mode="after")
    def identities(self) -> Self:
        ids = [item.id for item in self.components]
        if len(ids) != len(set(ids)):
            raise ValueError("Component identities must be unique")
        if len({binding.signal_id for binding in self.bindings}) != len(self.bindings):
            raise ValueError("A signal can have only one confirmed binding")
        if any(binding.component_id not in ids for binding in self.bindings):
            raise ValueError("A binding must reference a configured component")
        return self


class RobotRevision(RevisionInput):
    id: UUID
    session_id: UUID
    created_at: datetime


class CarryOverInput(ApiModel):
    model_fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    model_asset_id: UUID | None = None


PartKind = Literal["electronics", "motor", "sensor", "mechanism", "structure", "other"]
# The FRC control system parts an issue can point at, and what a subsystem of a robot does.
ControlRole = Literal["roboRIO", "robot radio", "power distribution", "battery", "main breaker"]
Purpose = Literal[
    "drivetrain", "intake", "shooter", "arm", "elevator", "climber", "indexer", "other"
]


class ModelPart(ApiModel):
    id: str = Field(pattern=r"^ai_[a-z0-9_]+$", max_length=80)
    name: str = Field(min_length=1, max_length=180)
    assembly: str = Field(max_length=600)
    node_id: int | None = Field(ge=0)
    placeholder_paths: list[str] = Field(max_length=4)
    # What kind of thing the name suggests, and how many identical copies the CAD holds.
    kind: PartKind = "other"
    count: int = Field(default=1, ge=1, le=100_000)
    # From the team's CAD map: the control system part this is, the subsystem it belongs to,
    # and what that subsystem does.
    role: ControlRole | None = None
    subsystem: str | None = Field(default=None, max_length=80)
    purpose: Purpose | None = None


class OutlineEntry(ApiModel):
    """One subsystem of the robot CAD: its name, size, and the devices it holds."""

    id: str | None = Field(default=None, max_length=80)
    name: str = Field(min_length=1, max_length=180)
    parts: int = Field(ge=0)
    notable: list[str] = Field(default_factory=list, max_length=8)
    purpose: Purpose | None = None


class CadInventory(ApiModel):
    """Which parts of the FRC control system the team's CAD includes, read once at upload."""

    found: list[str] = Field(default_factory=list, max_length=12)
    missing: list[str] = Field(default_factory=list, max_length=8)


class ModelContext(ApiModel):
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    kind: Literal["cad", "placeholder", "unavailable"]
    parts: list[ModelPart] = Field(max_length=120)
    total_parts: int = Field(ge=0)
    limitation: str | None
    outline: list[OutlineEntry] = Field(default_factory=list, max_length=16)
    inventory: CadInventory | None = None


class AnalysisRequest(ApiModel):
    revision_id: UUID | None = None
    connection_id: UUID | None = None
    model_id: str | None = Field(default=None, min_length=1, max_length=180)
    allow_external: bool = False
    max_calls: int = Field(default=4, ge=1, le=12)
    time_budget_seconds: int = Field(default=90, ge=10, le=120)
    robot_description: str = Field(default="", max_length=2000)
    model_context: ModelContext | None = None
    based_on_report_id: UUID | None = None
    model_asset_id: UUID | None = None

    @model_validator(mode="after")
    def model_selection(self) -> Self:
        if (self.connection_id is None) != (self.model_id is None):
            raise ValueError("Choose both an AI connection and its model")
        if self.based_on_report_id and (self.connection_id or not self.revision_id):
            raise ValueError("Confirming a saved location needs a configuration and no new AI call")
        return self


class SourceReference(ApiModel):
    ordinal: int = Field(gt=0)
    signal_id: int = Field(gt=0)
    signal_name: str
    timestamp_us: int = Field(ge=0)
    value: str
    byte_offset: int = Field(ge=0)
    byte_length: int = Field(gt=0)


class ComponentReference(ApiModel):
    id: str
    name: str


class SuggestedPart(ModelPart):
    signal_id: int = Field(gt=0)
    explanation: str = Field(min_length=1, max_length=800)
    confidence: Literal["likely", "uncertain"]


class RealFinding(ApiModel):
    id: str
    origin: Literal["rule", "llm"]
    category: str
    severity: Literal["info", "warning", "critical"]
    title: str
    observation: str
    hypotheses: list[str]
    components: list[ComponentReference]
    start_us: int
    end_us: int
    evidence: list[SourceReference] = Field(min_length=1, max_length=12)
    recommended_checks: list[str]
    limitations: list[str]
    suggested_parts: list[SuggestedPart] = Field(default_factory=list, max_length=3)
    # Why an issue has no place on this robot, such as a part the CAD does not include.
    location_note: str | None = Field(default=None, max_length=300)


class Coverage(ApiModel):
    total_records: int
    checked_records: int
    ai_reviewed_records: int
    ai_total_chunks: int
    ai_completed_chunks: int
    # Of the changes, messages, and unusual readings in a large log, how many AI was shown.
    notable_total: int = 0
    notable_reviewed: int = 0
    ai_rejected_proposals: int = Field(default=0, ge=0)
    # The whole file could be opened and every reading in it was checked.
    read_in_full: bool = False
    limitations: list[str]


class Provenance(ApiModel):
    parser_version: str = "wpilog-1"
    rules_version: str = "explicit-status-1"
    prompt_version: str = "diagnostic-discovery-with-parts-3"
    connection_id: UUID | None
    provider: str | None
    model_id: str | None
    request_limit: int
    calls_made: int
    source_report_id: UUID | None = None


class AnalysisReport(ApiModel):
    id: UUID
    job_id: UUID
    session_id: UUID
    filename: str
    source_sha256: str
    sample_data: bool
    created_at: datetime
    revision: RobotRevision | None
    assessment: Literal["findings", "no_findings", "incomplete"]
    findings: list[RealFinding]
    coverage: Coverage
    provenance: Provenance
    model_context: ModelContext | None = None
    model_asset_id: UUID | None = None


class AnalysisJob(ApiModel):
    id: UUID
    session_id: UUID
    created_at: datetime
    status: Literal["queued", "processing", "completed", "partial", "failed", "cancelled"]
    stage: str
    completed_chunks: int
    total_chunks: int
    report_id: UUID | None
    message: str | None


class ReviewInput(ApiModel):
    status: Literal["confirmed", "dismissed", "unresolved"]
    note: str = Field(default="", max_length=2000)


class FindingReview(ReviewInput):
    id: UUID
    report_id: UUID
    finding_id: str
    created_at: datetime


class SeriesPoint(ApiModel):
    timestamp_us: int
    value: float
    ordinal: int


class SignalSeries(ApiModel):
    signal: LogSignal
    points: list[SeriesPoint]
    total_readings: int
    downsampled: bool
    limitation: str | None


class ModelIdentity(ApiModel):
    fingerprint: str
    kind: Literal["cad", "placeholder", "unavailable"]


class AIProposal(ApiModel):
    title: str = Field(min_length=1, max_length=140)
    category: str = Field(min_length=1, max_length=60)
    severity: Literal["info", "warning", "critical"]
    hypothesis: str = Field(min_length=1, max_length=1200)
    evidence_ordinals: list[int] = Field(min_length=1, max_length=8)
    recommended_checks: list[str] = Field(min_length=1, max_length=5)
    limitations: list[str] = Field(max_length=5)
    part_ids: list[str] = Field(default_factory=list, max_length=3)
    mapping_reason: str = Field(default="", max_length=800)
    mapping_confidence: Literal["likely", "uncertain"] = "uncertain"
    mapping_signal_id: int | None = Field(default=None, gt=0)


class AILocation(ApiModel):
    finding_id: str = Field(min_length=1, max_length=100)
    part_ids: list[str] = Field(min_length=1, max_length=3)
    evidence_ordinals: list[int] = Field(min_length=1, max_length=8)
    mapping_signal_id: int = Field(gt=0)
    mapping_reason: str = Field(min_length=1, max_length=800)
    mapping_confidence: Literal["likely", "uncertain"] = "uncertain"


class AIProposals(ApiModel):
    findings: list[AIProposal] = Field(max_length=12)
    locations: list[AILocation] = Field(default_factory=list, max_length=12)
