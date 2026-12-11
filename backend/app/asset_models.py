"""Original uploaded CAD exports, stored independently of team-installed models."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from .analysis_models import (
    CadInventory,
    ControlRole,
    ModelPart,
    OutlineEntry,
    PartKind,
    Purpose,
)
from .models import ApiModel


class CadNotes(ApiModel):
    """What the team, or the AI when it was sure, said about one robot model."""

    # A control system part, or None when the team said it is not in this CAD.
    roles: dict[ControlRole, str | None] = Field(default_factory=dict)
    # A subsystem's node id and what it does.
    purposes: dict[str, Purpose] = Field(default_factory=dict)
    # A part's corrected kind.
    kinds: dict[str, PartKind] = Field(default_factory=dict)
    # Who decided each answer, by question id ("role:battery", "purpose:ai_node_3").
    decided_by: dict[str, Literal["team", "ai", "name"]] = Field(default_factory=dict)
    # What the AI suggested where it was not sure, by question id.
    suggestions: dict[str, str] = Field(default_factory=dict)
    audit: Literal["waiting", "running", "done", "failed"] = "waiting"
    audit_message: str | None = Field(default=None, max_length=300)


class CadOption(ApiModel):
    value: str = Field(max_length=80)
    label: str = Field(max_length=200)


class CadQuestion(ApiModel):
    id: str = Field(max_length=100)
    text: str = Field(max_length=300)
    options: list[CadOption]
    answer: str | None = None
    decided_by: Literal["team", "ai", "name"] | None = None
    suggestion: str | None = None


class CadMap(ApiModel):
    """How Debrief understands one robot model, and what it still needs to know."""

    model_id: UUID
    model_name: str
    inventory: CadInventory
    outline: list[OutlineEntry]
    parts: list[ModelPart]
    questions: list[CadQuestion]
    audit: Literal["waiting", "running", "done", "failed"]
    audit_message: str | None = None


class CadAnswer(ApiModel):
    question_id: str = Field(min_length=1, max_length=100)
    # An option's value; empty means "not in this CAD" or "not sure".
    value: str = Field(max_length=80)


class CadKindFix(ApiModel):
    part_id: str = Field(pattern=r"^ai_[a-z0-9_]+$", max_length=80)
    kind: PartKind


class ModelAsset(ApiModel):
    id: UUID
    name: str = Field(min_length=1, max_length=180)
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    file_count: int = Field(ge=1, le=2048)
    size_bytes: int = Field(gt=0)
    created_at: datetime
    model_url: str
    mapping_url: str
    # What Debrief found in the CAD when it was saved. Older uploads gain it on first use.
    inventory: CadInventory | None = None


class ModelChoice(ApiModel):
    asset: ModelAsset | None
