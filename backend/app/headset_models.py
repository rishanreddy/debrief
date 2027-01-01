"""Contracts for pairing a VR headset that is on the same network."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from .models import ApiModel


class HeadsetDevice(ApiModel):
    id: UUID
    name: str
    paired_at: datetime
    last_seen_at: datetime


class PairingCode(ApiModel):
    code: str
    expires_in_seconds: int


class HeadsetStatus(ApiModel):
    enabled: bool
    addresses: list[str]
    pairing: PairingCode | None
    devices: list[HeadsetDevice]
    certificate_sha256: str | None = None
    problem: str | None = None
    # A headset is being served over its USB cable.
    usb: bool = False


class UsbHeadset(ApiModel):
    serial: str
    name: str
    state: Literal["ready", "unauthorized", "offline", "no_permission"]


class UsbStatus(ApiModel):
    # False only when this copy of Debrief has no `adb` to use.
    available: bool
    devices: list[UsbHeadset]
    connected: str | None
    problem: str | None = None


class UsbOpenInput(ApiModel):
    serial: str | None = Field(default=None, max_length=64)
    report_id: UUID | None = None


class UsbPairInput(ApiModel):
    ticket: str = Field(min_length=20, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


class ShowInput(ApiModel):
    report_id: UUID


class ShowResult(ApiModel):
    watching: bool


class ShownReport(ApiModel):
    report_id: UUID | None
    sequence: int


class PairInput(ApiModel):
    code: str = Field(pattern=r"^\d{3} ?\d{3}$")


class HeadsetIdentity(ApiModel):
    paired: bool
    name: str | None = None
    local: bool = False


class HeadsetReport(ApiModel):
    id: UUID
    session_id: UUID
    filename: str
    # The match this log recorded, when the field announced one.
    title: str | None = None
    created_at: datetime
    findings: int
    sample_data: bool
    model_asset_id: UUID | None
    # Findings a person set aside on the computer. The headset leaves them out.
    dismissed_findings: list[str] = []


class QuestCheckInput(ApiModel):
    """What the headset measured about itself. It never contains log or robot data."""

    report_id: UUID | None = None
    seconds: float = Field(ge=1, le=600)
    refresh_hz: float | None = Field(default=None, ge=1, le=240)
    median_fps: float = Field(ge=0, le=500)
    p95_frame_ms: float = Field(ge=0, le=10_000)
    missed_frame_percent: float = Field(ge=0, le=100)
    draw_calls: int = Field(ge=0, le=10_000_000)
    triangles: int = Field(ge=0, le=2**40)
    model_triangles: int | None = Field(default=None, ge=0, le=2**40)
    model_parts: int | None = Field(default=None, ge=0, le=10_000_000)
    view: Literal["nearby", "whole"]
    quality: Literal["balanced", "detail"]
    load_seconds: float | None = Field(default=None, ge=0, le=3600)
    heap_mb: float | None = Field(default=None, ge=0, le=1_000_000)
    user_agent: str = Field(default="", max_length=300)


class QuestCheck(QuestCheckInput):
    id: UUID
    received_at: datetime
    device: str
