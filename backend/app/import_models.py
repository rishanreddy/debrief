"""Real log imports are separate from simulated diagnostic reports."""

from typing import Annotated, Literal

from pydantic import Field

from .models import ApiModel


class SourceFile(ApiModel):
    """One original file of a session. A Driver Station session has a telemetry file and an
    event file, and a record points into whichever file it was read from."""

    role: Literal["wpilog", "dslog", "dsevents"]
    name: str
    size_bytes: int
    sha256: str


class LogSummary(ApiModel):
    """Facts read from a Driver Station log, for the saved-log list and the page heading."""

    title: str | None = None
    duration_seconds: float | None = None
    enabled_seconds: float | None = None
    minimum_battery_volts: float | None = None
    brownouts: int = 0
    comms_drops_enabled: int = 0
    comms_drops: int = 0
    errors: int = 0
    warnings: int = 0
    driver_station_version: str | None = None
    board: str | None = None


class ImportBase(ApiModel):
    id: str
    filename: str
    origin: Literal["uploaded", "sample"]
    created_at: str
    size_bytes: int
    sha256: str
    format: Literal["wpilog", "driver_station"] = "wpilog"
    files: list[SourceFile] = Field(default_factory=list)


class PendingImport(ImportBase):
    status: Literal["queued", "processing"]


class LogResult(ApiModel):
    """What the newest check of a log found, without the issues a person set aside."""

    issues: int
    critical: int
    # Finding nothing means something only when the check could read everything it needed.
    conclusive: bool


class ReadyImport(ImportBase):
    status: Literal["ready", "partial"]
    sample_count: int
    signal_count: int
    first_time_us: int | None
    last_time_us: int | None
    warnings: list[str]
    started_at: str | None = None
    summary: LogSummary | None = None
    # Filled in for the saved-log list only. None until a check has finished.
    result: LogResult | None = None


class FailedImport(ImportBase):
    status: Literal["failed"] = "failed"
    message: str


class CancelledImport(ImportBase):
    status: Literal["cancelled"] = "cancelled"


LogImport = Annotated[
    PendingImport | ReadyImport | FailedImport | CancelledImport, Field(discriminator="status")
]


class ImportPage(ApiModel):
    items: list[LogImport]
    next_offset: int | None


class StationLog(ApiModel):
    """A log in the Driver Station's own folder that Debrief has not opened yet."""

    name: str
    started_at: str | None
    title: str | None
    size_bytes: int


class StationLogs(ApiModel):
    items: list[StationLog]
    more: bool


class StationLogChoice(ApiModel):
    name: str = Field(min_length=1, max_length=200)


class LogSignal(ApiModel):
    id: int
    name: str
    data_type: str
    unit: str | None
    sample_count: int
    first_time_us: int | None
    last_time_us: int | None
    # Which original file holds this signal's records, or None for a session's only file.
    source: str | None = None


class SignalPage(ApiModel):
    items: list[LogSignal]
    next_offset: int | None


class LogRecord(ApiModel):
    ordinal: int
    signal_id: int
    timestamp_us: int
    value: str
    quality: Literal["decoded", "unsupported", "invalid"]
    byte_offset: int
    byte_length: int
    metadata: str


class RecordPage(ApiModel):
    items: list[LogRecord]
    next_after: int | None


class LogEvidence(ApiModel):
    source: ImportBase
    signal: LogSignal
    record: LogRecord
