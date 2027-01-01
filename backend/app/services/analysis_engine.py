"""Evidence-first checks and bounded, resumable, provider-independent discovery."""

import hashlib
import json
import logging
import math
import re
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from uuid import uuid4

import pyarrow.dataset as ds

from ..analysis_models import (
    AIProposals,
    AnalysisReport,
    ComponentReference,
    Coverage,
    ModelPart,
    Provenance,
    RealFinding,
    RobotRevision,
    SourceReference,
    SuggestedPart,
)
from ..import_models import LogRecord
from . import ai_providers
from .ai_connections import AIConnections, ConnectionProblem
from .analysis_storage import AnalysisStorage
from .driver_station_checks import DriverStationChecks
from .frc_context import devices_in_log
from .notable import SECTION_RECORDS, Notable
from .robot_context import DEVICES, KIND_WEIGHT, words
from .sample_log import sample_log

logger = logging.getLogger(__name__)
MAX_FINDINGS = 100
PROMPT_VERSION = "discovery-with-locations-10"


class SourceChanged(ValueError):
    pass


MESSAGE = re.compile(r"\b(timeout|disconnected|brownout|overcurrent|overheat|error|fault)\b", re.I)
NEGATIVE = re.compile(r"\b(no|without|not an?)\s+(active\s+)?(errors?|faults?|brownouts?)\b", re.I)


def record_sections(path) -> Iterator[list[LogRecord]]:
    scanner = ds.dataset(path, format="parquet").scanner(
        columns=list(LogRecord.model_fields),
        batch_size=128,
        batch_readahead=1,
        fragment_readahead=1,
    )
    section: list[LogRecord] = []
    size = 0
    for batch in scanner.to_batches():
        for row in batch.to_pylist():
            record = LogRecord.model_validate(row)
            weight = min(len(record.value), 800) + 300
            if section and (len(section) >= 96 or size + weight > 24000):
                yield section
                section, size = [], 0
            section.append(record)
            size += weight
    if section:
        yield section


def reference(record: LogRecord, names: dict[int, str]) -> SourceReference:
    return SourceReference(
        ordinal=record.ordinal,
        signal_id=record.signal_id,
        signal_name=names[record.signal_id],
        timestamp_us=record.timestamp_us,
        value=record.value[:800],
        byte_offset=record.byte_offset,
        byte_length=record.byte_length,
    )


def make_finding(
    *,
    records: list[LogRecord],
    names: dict[int, str],
    revision: RobotRevision | None,
    origin: str,
    category: str,
    severity: str,
    title: str,
    hypotheses: list[str],
    checks: list[str],
    limitations: list[str],
    observation: str | None = None,
    interval: tuple[int, int] | None = None,
) -> RealFinding:
    evidence = [reference(record, names) for record in records[:12]]
    bound = (
        {binding.signal_id: binding.component_id for binding in revision.bindings}
        if revision
        else {}
    )
    component_ids = {bound[item.signal_id] for item in records if item.signal_id in bound}
    components = (
        [
            ComponentReference(id=item.id, name=item.name)
            for item in revision.components
            if item.id in component_ids
        ]
        if revision
        else []
    )
    if not components:
        limitations = [*limitations, "No physical component has been confirmed for these readings."]
    return RealFinding(
        id=str(uuid4()),
        origin=origin,
        category=category,
        severity=severity,
        title=title,
        observation=observation
        or "; ".join(f"{item.signal_name}: {item.value}" for item in evidence),
        hypotheses=hypotheses,
        components=components,
        start_us=interval[0] if interval else min(item.timestamp_us for item in evidence),
        end_us=interval[1] if interval else max(item.timestamp_us for item in evidence),
        evidence=evidence,
        recommended_checks=checks,
        limitations=limitations,
    )


class Rules:
    def __init__(self, revision: RobotRevision | None, names: dict[int, str], *, messages=True):
        self.revision, self.names = revision, names
        self.bindings = {item.signal_id: item for item in revision.bindings} if revision else {}
        self.runs: dict[int, list[LogRecord]] = {}
        self.findings: list[RealFinding] = []
        self.limits: set[str] = set()
        self.message_groups: set[tuple[int, str]] = set()
        self.messages = messages

    def emit(self, **values) -> None:
        if len(self.findings) >= MAX_FINDINGS:
            self.limits.add(
                "Only the first hundred findings are shown. Narrow the log before checking again."
            )
            return
        self.findings.append(
            make_finding(names=self.names, revision=self.revision, origin="rule", **values)
        )

    def end_run(self, signal_id: int) -> None:
        records = self.runs.pop(signal_id, [])
        if not records:
            return
        binding = self.bindings[signal_id]
        if (
            len(records) < binding.minimum_samples
            or records[-1].timestamp_us - records[0].timestamp_us
            < binding.minimum_duration_ms * 1000
        ):
            return
        title = {
            "connected": "Controller reports a connection loss",
            "valid": "Sensor reports invalid data",
            "fault": "A configured fault flag is active",
            "brownout": "Robot reports a brownout",
            "voltage": "Voltage is below the configured limit",
        }[binding.meaning]
        self.emit(
            records=[records[0], records[-1]] if len(records) > 1 else records,
            category=binding.meaning,
            severity="warning",
            title=title,
            hypotheses=[
                "The recorded status needs inspection. It does not identify a failed physical part."
            ],
            checks=[
                "Disable the robot before touching hardware.",
                "Check the affected device's power, connectors, and wiring.",
                "Compare the status with the device's own diagnostic tools, then test again.",
            ],
            limitations=["Only explicitly configured signals and recorded intervals were checked."],
        )

    def consume(self, record: LogRecord) -> None:
        binding = self.bindings.get(record.signal_id)
        if binding and binding.meaning != "context":
            if record.quality != "decoded":
                self.end_run(record.signal_id)
                self.limits.add(
                    "Unreadable readings interrupt status checks; their gaps were not inferred."
                )
                return
            bad = False
            if binding.meaning == "voltage":
                if binding.unit != "V" or binding.threshold is None:
                    self.limits.add(
                        "A voltage check needs an explicit volt unit and a configured limit."
                    )
                    return
                try:
                    number = float(record.value)
                    bad = math.isfinite(number) and number < binding.threshold
                except ValueError:
                    return
            elif record.value in ("true", "false"):
                bad = record.value == (
                    "false" if binding.meaning in ("connected", "valid") else "true"
                )
            else:
                self.limits.add("A configured status signal is not a decoded boolean.")
                return
            run = self.runs.get(record.signal_id, [])
            if run and record.timestamp_us < run[-1].timestamp_us:
                self.end_run(record.signal_id)
                self.limits.add(
                    "Times move backward in part of this log. Checks do not span that boundary."
                )
                run = []
            if bad:
                # Retain a bounded run while preserving sample count for debounce.
                run.append(record)
                if len(run) > 1001:
                    run.pop(1)
                self.runs[record.signal_id] = run
            else:
                self.end_run(record.signal_id)
        if (
            self.messages
            and record.quality == "decoded"
            and MESSAGE.search(record.value)
            and not NEGATIVE.search(record.value)
        ):
            key = (record.signal_id, record.value)
            if key not in self.message_groups:
                self.message_groups.add(key)
                if len(self.message_groups) > MAX_FINDINGS:
                    self.limits.add("Repeated message groups exceed the displayed finding limit.")
                    return
                self.emit(
                    records=[record],
                    category="log_message",
                    severity="info",
                    title="A log message needs review",
                    hypotheses=[],
                    checks=[
                        "Read the original message and nearby readings.",
                        "Confirm the message's meaning with the logging code or device manual.",
                    ],
                    limitations=["A message mentioning a fault is not proof that hardware failed."],
                )


# Words every robot has, so sharing one says nothing about which part a reading belongs to.
GENERIC = frozenset(
    "robot motor motors controller controllers connected status state value values signal sensor "
    "voltage current enabled error errors fault faults valid input inputs output outputs data log "
    "message messages system can bus device devices mode speed position velocity temperature time "
    "timestamp".split()
)


def distinctive(value: str) -> set[str]:
    return words(value) - GENERIC


def match_score(part: ModelPart, signal_name: str) -> int:
    signal = distinctive(signal_name)
    return len(distinctive(part.name) & signal) * 3 + len(distinctive(part.assembly) & signal)


def locate_by_name(finding: RealFinding, parts) -> SuggestedPart | None:
    """Offer a part only when exactly one candidate shares distinctive words with the evidence.
    Two equally good parts, or none, stay unresolved. The result is never presented as verified."""
    scored = [
        (match_score(part, ref.signal_name), part, ref)
        for part in parts
        for ref in finding.evidence
    ]
    best = max((score for score, _, _ in scored), default=0)
    if best == 0:
        return None
    winners = {part.id for score, part, _ in scored if score == best}
    if len(winners) != 1:
        return None
    _, part, ref = next(item for item in scored if item[0] == best)
    shared = sorted(
        (distinctive(part.name) | distinctive(part.assembly)) & distinctive(ref.signal_name)
    )
    return SuggestedPart(
        **part.model_dump(),
        signal_id=ref.signal_id,
        explanation=(
            f'The recorded signal "{ref.signal_name[:200]}" and the part "{part.name[:200]}" '
            f"both mention {', '.join(shared)}. This is a match by name, not verified wiring."
        ),
        confidence="uncertain",
    )


def locate_by_message(
    finding: RealFinding, parts, details: dict[int, str] | None = None
) -> SuggestedPart | None:
    """Offer a device when the recorded messages and exactly one device in the CAD share two or
    more distinctive words, such as "power distribution". `details` holds each record's report
    details, where a stack trace names the code that failed. Used only when AI placed nothing.
    The result is a match by name, never presented as verified."""
    details = details or {}
    text = " ".join(
        f"{ref.signal_name} {ref.value} {details.get(ref.ordinal, '')}" for ref in finding.evidence
    )
    spoken = distinctive(re.sub(r"\d+", " ", text))
    scored = [
        (len(distinctive(part.name) & spoken), part)
        for part in parts
        if part.kind in DEVICES and part.node_id is not None
    ]
    best = max((score for score, _ in scored), default=0)
    if best < 2:
        return None
    winners = [part for score, part in scored if score == best]
    if len({part.name for part in winners}) != 1:
        return None
    part = winners[0]
    shared = sorted(distinctive(part.name) & spoken)
    ref = next(
        (
            item
            for item in finding.evidence
            if distinctive(f"{item.value} {details.get(item.ordinal, '')}") & set(shared)
        ),
        finding.evidence[0],
    )
    return SuggestedPart(
        **part.model_dump(),
        signal_id=ref.signal_id,
        explanation=(
            f'The recorded messages and the part "{part.name[:200]}" both mention '
            f"{', '.join(shared)}. This is a match by name, not verified wiring."
        ),
        confidence="uncertain",
    )


# Where FRC teams start checking for each kind of problem, as the part names to look for in the
# robot's CAD. The first kind of issue that matches decides; its parts are tried in order.
CONTROLLER = re.compile(r"roborio|\brio\b|systemcore|robot controller", re.I)
WHERE_TO_LOOK = (
    (
        re.compile(r"color[ _]sensor", re.I),
        (re.compile(r"colou?r.?sensor", re.I), CONTROLLER),
        "A color sensor problem is checked at the sensor and its cable to the robot controller.",
    ),
    (
        re.compile(r"\brail\b", re.I),
        (CONTROLLER,),
        "The counted power rails belong to the robot controller and feed what is wired to it.",
    ),
    (
        re.compile(r"radio[ _]firmware", re.I),
        (re.compile(r"\bradio\b|\bvh-?\d+", re.I),),
        "Radio firmware is updated on the robot radio.",
    ),
    (
        re.compile(r"\bCAN\b|_can\b"),
        (re.compile(r"power distribution|\bpd[hp]\b", re.I), CONTROLLER),
        "CAN problems are traced along the CAN bus, which commonly ends at the power distribution "
        "hub.",
    ),
    (
        re.compile(r"brownout|voltage|battery|breaker|power", re.I),
        (
            re.compile(r"\bbattery\b", re.I),
            re.compile(r"\bbreaker\b", re.I),
            re.compile(r"power distribution|\bpd[hp]\b", re.I),
        ),
        "Brownouts and low voltage are traced at the battery, the main breaker, and power "
        "distribution.",
    ),
    (
        re.compile(r"communicat|comms|\bradio\b|\blink\b|disconnect", re.I),
        (re.compile(r"\bradio\b|\bvh-?\d+", re.I), CONTROLLER),
        "Lost communication is traced at the robot radio, its power, and its cable to the robot "
        "controller.",
    ),
    (
        re.compile(
            r"overrun|loop|watchdog|exception|crash|storage|disk|memory|software|code|subsystem"
            r"|motor_safety",
            re.I,
        ),
        (CONTROLLER,),
        "Robot code timing, crashes, and storage problems are checked at the robot controller.",
    ),
)
# Issues that have no place on any robot CAD, such as the driver's own controls.
OFF_ROBOT = re.compile(r"joystick|controller input|driver control|gamepad|operator", re.I)


def location_note(finding: RealFinding, parts) -> str | None:
    """Say why an issue is not on the robot model, instead of leaving it unexplained."""
    text = f"{finding.title} {finding.category}"
    if OFF_ROBOT.search(text):
        return "Driver controls are on the driver station, not on the robot."
    absent = (
        "was recognized among this report's CAD candidates. If it is present, use Assign to a part "
        "to confirm its location. This finding remains available without a location."
    )
    if WHERE_TO_LOOK[0][0].search(text):
        # Reached only when neither the sensor nor the controller it plugs into was found.
        return f"No color sensor {absent}"
    if WHERE_TO_LOOK[-1][0].search(text) and not any(
        CONTROLLER.search(f"{p.name} {p.role or ''}") for p in parts
    ):
        return f"Robot code runs on the roboRIO. No roboRIO {absent}"
    return None


def locate_by_issue(finding: RealFinding, parts) -> list[SuggestedPart]:
    """Where to start checking for this kind of issue, when nothing names a part. Never presented
    as the cause: it is the usual first place to look, chosen from the issue, not a reading."""
    text = f"{finding.title} {finding.category}"
    devices = [
        part
        for part in parts
        if part.kind in ("electronics", "sensor") and part.node_id is not None
    ]
    for issue, places, reason in WHERE_TO_LOOK:
        if not issue.search(text):
            continue
        chosen: list[ModelPart] = []
        for place in places:
            match = next(
                (part for part in devices if place.search(f"{part.name} {part.role or ''}")), None
            )
            if match and match not in chosen:
                chosen.append(match)
        return [
            SuggestedPart(
                **part.model_dump(),
                signal_id=finding.evidence[0].signal_id,
                explanation=(
                    f"{reason} Start with this part. Debrief chose it from the kind of issue, "
                    "not from a recorded reading of this part."
                ),
                confidence="uncertain",
            )
            for part in chosen[:3]
        ]
    return []


def validate_proposals(
    proposals: AIProposals, records: list[LogRecord], *, names, revision, parts=()
):
    allowed = {item.ordinal: item for item in records}
    allowed_parts = {item.id: item for item in parts}
    findings, rejected = [], 0
    for proposal in proposals.findings:
        if any(ordinal not in allowed for ordinal in proposal.evidence_ordinals):
            rejected += 1
            continue
        # Free prose cannot publish fabricated measurements. Original values are server-owned.
        if re.search(r"\d", proposal.title + proposal.hypothesis):
            rejected += 1
            continue
        if any(len(item) > 800 for item in [*proposal.recommended_checks, *proposal.limitations]):
            rejected += 1
            continue
        finding = make_finding(
            records=[allowed[value] for value in dict.fromkeys(proposal.evidence_ordinals)],
            names=names,
            revision=revision,
            origin="llm",
            category=proposal.category,
            severity=proposal.severity,
            title=proposal.title,
            hypotheses=[proposal.hypothesis],
            checks=proposal.recommended_checks,
            limitations=[
                *proposal.limitations,
                "AI proposed this explanation. A person must verify the cause.",
            ],
        )
        if proposal.part_ids and not finding.components:
            cited = {item.signal_id for item in finding.evidence}
            if any(identity not in allowed_parts for identity in proposal.part_ids) or (
                # A signal the model names must be cited evidence. Leaving it out is tolerated:
                # the server chooses among the cited signals and says the match is uncertain.
                proposal.mapping_signal_id is not None and proposal.mapping_signal_id not in cited
            ):
                rejected += 1
                finding.limitations.append(
                    "An AI location was rejected because it was not verified against the model."
                )
            else:
                incomplete = (
                    proposal.mapping_signal_id is None or not proposal.mapping_reason.strip()
                )
                first = allowed_parts[proposal.part_ids[0]]
                signal_id = (
                    proposal.mapping_signal_id
                    or max(
                        finding.evidence, key=lambda ref: match_score(first, ref.signal_name)
                    ).signal_id
                )
                finding.suggested_parts = [
                    SuggestedPart(
                        **allowed_parts[identity].model_dump(),
                        signal_id=signal_id,
                        explanation=proposal.mapping_reason.strip()
                        or "AI associated this problem with this part but did not explain why.",
                        confidence="uncertain" if incomplete else proposal.mapping_confidence,
                    )
                    for identity in dict.fromkeys(proposal.part_ids)
                ]
                finding.limitations.append(
                    "AI suggested a location from names and context. "
                    "The physical association is not confirmed."
                )
        elif not proposal.part_ids and not finding.components:
            reason = (proposal.mapping_reason or "").lower()
            is_unmapped = (
                "no part" in reason
                or "system" in reason
                or "software" in reason
                or "code" in reason
                or "cannot identify" in reason
                or "unmapped" in reason
            )
            if is_unmapped:
                finding.location_note = (
                    proposal.mapping_reason.strip()
                    or "System or software issue with no matching physical CAD part."
                )
            elif guess := locate_by_name(finding, parts):
                finding.suggested_parts = [guess]
                finding.limitations.append(
                    "Debrief matched a location by name because AI named none. "
                    "The physical association is not confirmed."
                )
            else:
                finding.location_note = (
                    location_note(finding, parts)
                    or "System or software issue with no matching physical CAD part."
                )
        findings.append(finding)
    return findings, rejected


def apply_locations(proposals, records, targets, parts):
    """Attach autonomous tags to observed issues without promoting them to confirmed mappings."""
    allowed = {record.ordinal: record for record in records}
    candidates = {part.id: part for part in parts}
    rejected = 0
    for location in proposals.locations:
        finding = targets.get(location.finding_id)
        cited = set(location.evidence_ordinals)
        target_refs = {ref.ordinal: ref for ref in finding.evidence} if finding else {}
        if (
            finding is None
            or not cited.issubset(allowed)
            or not any(
                ordinal in target_refs
                and target_refs[ordinal].signal_id == location.mapping_signal_id
                for ordinal in cited
            )
            or any(part_id not in candidates for part_id in location.part_ids)
            or not location.mapping_reason.strip()
        ):
            rejected += 1
            continue
        if finding.components or finding.suggested_parts:
            continue
        finding.suggested_parts = [
            SuggestedPart(
                **candidates[part_id].model_dump(),
                signal_id=location.mapping_signal_id,
                explanation=location.mapping_reason.strip(),
                confidence=location.mapping_confidence,
            )
            for part_id in dict.fromkeys(location.part_ids)
        ]
        finding.limitations.append(
            "AI matched this observed issue to CAD names and assembly context automatically. "
            "The physical association is not confirmed."
        )
    return rejected


def shared(findings: list[RealFinding]) -> list[dict]:
    """What the live review shows while it runs: each problem so far and where to look. An issue
    AI found again in a later section is listed once, as the finished report will list it."""
    listed, seen = [], set()
    for finding in findings:
        places = finding.components or finding.suggested_parts
        key = (finding.category.casefold(), tuple(item.id for item in places))
        if places and key in seen:
            continue
        seen.add(key)
        listed.append(
            {
                "id": finding.id,
                "title": finding.title,
                "severity": finding.severity,
                "origin": finding.origin,
                "places": [item.name for item in places][:3],
            }
        )
    return listed[:40]


def process_analysis(
    storage: AnalysisStorage,
    *,
    stopping: Callable[[], bool] = lambda: False,
    connections: AIConnections | None = None,
) -> bool:
    claimed = storage.claim()
    if claimed is None:
        return False
    job, request = claimed
    identity, session_id = str(job.id), str(job.session_id)
    checked = chunks = ai_chunks = ai_records = calls = rejected_total = 0
    limitations: set[str] = set()
    ai_findings: list[RealFinding] = []
    details: dict[int, str] = {}

    def stopped():
        return stopping() or storage.cancelled(identity)

    connection = None
    try:
        source = storage.logs.get(session_id)
        if source.status not in ("ready", "partial"):
            raise ValueError("Open the log before checking it.")
        # A session can hold several originals. A session saved before that was possible has one.
        for role, expected in [(item.role, item.sha256) for item in source.files] or [
            ("wpilog", source.sha256)
        ]:
            with storage.logs.source_path(session_id, role).open("rb") as original:
                if hashlib.file_digest(original, "sha256").hexdigest() != expected:
                    raise SourceChanged(
                        "The saved original changed. Import an intact copy before checking it."
                    )
        revision = (
            RobotRevision.model_validate(storage.data("robot_revisions", str(request.revision_id)))
            if request.revision_id
            else None
        )
        if revision and str(revision.session_id) != session_id:
            raise ValueError("The component configuration belongs to a different log.")
        if request.based_on_report_id:
            parent = AnalysisReport.model_validate(
                storage.data("analysis_reports", str(request.based_on_report_id))
            )
            if str(parent.session_id) != session_id or parent.source_sha256 != source.sha256:
                raise ValueError("The saved report does not belong to this original log.")
            bindings = {item.signal_id: item.component_id for item in revision.bindings}
            findings = []
            for finding in parent.findings:
                ids = {
                    bindings[item.signal_id]
                    for item in finding.evidence
                    if item.signal_id in bindings
                }
                components = [
                    ComponentReference(id=item.id, name=item.name)
                    for item in revision.components
                    if item.id in ids
                ]
                findings.append(
                    finding.model_copy(
                        update={
                            "components": components,
                            "suggested_parts": [] if components else finding.suggested_parts,
                        }
                    )
                )
            report = parent.model_copy(
                update={
                    "id": uuid4(),
                    "job_id": job.id,
                    "created_at": datetime.now(UTC),
                    "revision": revision,
                    "findings": findings,
                    "provenance": parent.provenance.model_copy(
                        update={"source_report_id": parent.id, "calls_made": 0}
                    ),
                }
            )
            storage.publish(
                report,
                "partial" if parent.assessment == "incomplete" else "completed",
                "Location confirmed. The saved analysis was reused without another AI request.",
            )
            storage.carry_reviews(str(parent.id), str(report.id))
            return True
        signals = storage.logs.signal_page(session_id, search="", offset=0, limit=10000).items
        names = {item.id: item.name for item in signals}
        is_driver_station = source.format == "driver_station"
        has_telemetry = any(item.role == "dslog" for item in source.files)
        rules = Rules(revision, names, messages=not is_driver_station)
        driver_checks = DriverStationChecks(names, rules.emit) if is_driver_station else None
        if is_driver_station:
            limitations.add(
                "Driver Station logs contain robot-wide readings and messages, not complete "
                "individual-device telemetry. Part locations require supporting names or "
                "confirmed mappings."
            )
            if not has_telemetry:
                limitations.add(
                    "An event log has no battery, link, or enabled readings. Brownouts and rail "
                    "faults come from the counts the Driver Station wrote into it."
                )
        elif not revision or not any(binding.meaning != "context" for binding in revision.bindings):
            limitations.add(
                "No device status signals are configured. Basic checks review log messages only."
            )
        if source.status == "partial":
            limitations.update(source.warnings)
        connections = connections or AIConnections(storage)
        failure = None
        if request.connection_id:
            connection = connections.get(str(request.connection_id))
            if connection.usage_source != "local" and not request.allow_external:
                raise ValueError("Choose whether this log may be sent to the selected AI provider.")
            if request.model_context and request.model_context.limitation:
                limitations.add(request.model_context.limitation)
        # One pass reads the whole log for the basic checks and, when AI will review it, scores
        # what changed or went wrong. A log that fits is shown whole, a larger one by what matters.
        capacity = request.max_calls * SECTION_RECORDS
        digest = (
            Notable(signals, keep_everything=source.sample_count <= capacity)
            if connection
            else None
        )
        for section in record_sections(storage.logs.folder(session_id) / "records.parquet"):
            if stopped():
                break
            chunks += 1
            for record in section:
                rules.consume(record)
                if driver_checks:
                    driver_checks.consume(record)
                if digest:
                    digest.consume(record)
            checked += len(section)
        if driver_checks:
            end = None
            if (
                source.summary
                and source.summary.duration_seconds is not None
                and driver_checks.first_telemetry_us is not None
            ):
                end = driver_checks.first_telemetry_us + round(
                    source.summary.duration_seconds * 1_000_000
                )
                if checked < source.sample_count:
                    end = min(end, driver_checks.last_us)
            driver_checks.finish(end)
        for signal_id in list(rules.runs):
            rules.end_run(signal_id)
        planned = digest.sections(request.max_calls) if digest and not stopped() else []
        storage.share_progress(session_id, identity, shared(rules.findings))
        ai_started = time.monotonic()
        for part in planned:
            if stopped():
                break
            section = [record for record, _ in part]
            details.update(
                {item.ordinal: item.metadata[:2000] for item in section if item.metadata}
            )
            notes = {record.ordinal: note for record, note in part if note}
            section_ids = {record.signal_id for record in section}
            section_ordinals = {record.ordinal for record in section}
            # Stable per-scan aliases keep cached replies reusable across report revisions.
            basic_targets = dict(
                list(
                    {
                        f"basic_{index}": finding
                        for index, finding in enumerate(rules.findings)
                        if not finding.components
                        and any(ref.ordinal in section_ordinals for ref in finding.evidence)
                    }.items()
                )[:24]
            )
            selected_bindings = (
                [item for item in revision.bindings if item.signal_id in section_ids]
                if revision
                else []
            )
            selected_components = {item.component_id for item in selected_bindings}
            section_names = " ".join(names[identity] for identity in section_ids)
            vocabulary = words(
                section_names
                + " "
                + request.robot_description
                + (" ".join(item.value[:500] for item in section) if is_driver_station else "")
            )
            candidates = sorted(
                request.model_context.parts if request.model_context else [],
                key=lambda item: (
                    -(
                        len(words(item.name) & vocabulary) * 5
                        + len(
                            words(f"{item.assembly} {item.purpose or ''} {item.role or ''}")
                            & vocabulary
                        )
                        + KIND_WEIGHT[item.kind]
                    ),
                    item.id,
                ),
            )[:24]
            payload = {
                "basic_findings": [
                    {
                        "id": alias,
                        "title": finding.title,
                        "observation": finding.observation,
                        "evidence_ordinals": [
                            ref.ordinal
                            for ref in finding.evidence
                            if ref.ordinal in section_ordinals
                        ],
                    }
                    for alias, finding in basic_targets.items()
                ],
                "records": [
                    {
                        **reference(item, names).model_dump(),
                        **(
                            {"report_details": json.loads(item.metadata)}
                            if is_driver_station and item.metadata
                            else {}
                        ),
                        **({"note": notes[item.ordinal]} if item.ordinal in notes else {}),
                    }
                    for item in section
                ],
                "confirmed_components": [
                    {"id": item.id, "name": item.name}
                    for item in revision.components
                    if item.id in selected_components
                ]
                if revision
                else [],
                "confirmed_bindings": [item.model_dump() for item in selected_bindings],
                "candidate_parts": [item.model_dump() for item in candidates],
                "robot_outline": [item.model_dump() for item in request.model_context.outline]
                if request.model_context
                else [],
                "robot_inventory": request.model_context.inventory.model_dump()
                if request.model_context and request.model_context.inventory
                else None,
                "devices_in_log": devices_in_log(
                    f"{item.value} {item.metadata}" for item in section
                ),
                "robot_description": request.robot_description,
                "model_fingerprint": request.model_context.fingerprint
                if request.model_context
                else None,
                "signal_context": [
                    {
                        "id": item.id,
                        "name": item.name,
                        "data_type": item.data_type,
                        "unit": item.unit,
                    }
                    for item in signals
                    if item.id in section_ids
                ],
            }
            if is_driver_station:
                summary = source.summary.model_dump() if source.summary else None
                if summary and not has_telemetry:
                    # Zero would read as "none happened" when nothing could be measured.
                    summary = {
                        key: summary[key]
                        for key in ("title", "errors", "warnings", "driver_station_version")
                    }
                payload["log_context"] = {
                    "format": "driver_station",
                    "started_at": source.started_at,
                    "summary": summary,
                    "files": [item.role for item in source.files],
                    "time_basis": (
                        "Seconds relative to the Driver Station recording, "
                        "not the robot boot clock. "
                        "Batched event messages share the batch timestamp; robot_seconds is a "
                        "separate robot clock."
                    ),
                    "telemetry": (
                        "Telemetry is sampled every 20 ms and saved on change. "
                        "Values hold until the "
                        "next change. RobotLink indicates whether battery/status reports were "
                        "received. RobotSilent means mode reports were absent for at least half a "
                        "second, not proof that code crashed."
                    )
                    if has_telemetry
                    else (
                        "None. Only the event log was saved, so there are no battery, link, or "
                        "enabled readings. 'Input Voltage Brownouts' and 'Rail Faults' in Driver "
                        "Station text are counts since it connected to the robot."
                    ),
                    "limitations": (
                        "Channels and CAN IDs do not establish a physical part, so a place to "
                        "check is a suggestion, not proven wiring. Do not equate missing data "
                        "with a failed device, or treat normal startup messages as failures."
                    ),
                }
            serialized = json.dumps(payload, sort_keys=True)
            key = hashlib.sha256(
                (
                    source.sha256
                    + str(connection.id)
                    + str(connection.updated_at)
                    + str(request.model_id)
                    + PROMPT_VERSION
                    + serialized
                ).encode()
            ).hexdigest()
            cached = storage.cached(key)
            proposals = AIProposals.model_validate(cached) if cached else None
            remaining = request.time_budget_seconds - (time.monotonic() - ai_started)
            if (
                proposals is None
                and failure is None
                and calls < request.max_calls
                and remaining > 1
            ):
                calls += 1
                storage.update_job(
                    identity,
                    stage="AI is reviewing the most notable events"
                    if not digest.keep_everything
                    else "AI is reviewing the recorded data",
                    completed_chunks=ai_chunks,
                    total_chunks=len(planned),
                )
                try:
                    proposals = ai_providers.discover(
                        connections,
                        connection,
                        request.model_id,
                        payload,
                        # A model on this computer costs nothing to wait for, and laptops are slow.
                        timeout=min(remaining, 110 if connection.usage_source == "local" else 45),
                        cancelled=stopped,
                    )
                    storage.cache(session_id, key, proposals.model_dump())
                except Exception as error:
                    failure = (
                        str(error)
                        if isinstance(error, ConnectionProblem)
                        else ("The AI review stopped. Reconnect or try another model.")
                    )
            if proposals:
                findings, rejected = validate_proposals(
                    proposals, section, names=names, revision=revision, parts=candidates
                )
                rejected += apply_locations(proposals, section, basic_targets, candidates)
                rejected_total += rejected
                # A weak model may repeat a supplied issue while also locating it. Keep the
                # grouped original observation and its automatic tag, rather than another card.
                findings = [
                    finding
                    for finding in findings
                    if not any(
                        target.suggested_parts
                        and target.title.casefold() == finding.title.casefold()
                        and {ref.ordinal for ref in target.evidence}
                        & {ref.ordinal for ref in finding.evidence}
                        for target in basic_targets.values()
                    )
                ]
                room = max(0, MAX_FINDINGS - len(ai_findings))
                ai_findings.extend(findings[:room])
                if len(findings) > room:
                    limitations.add("The AI finding display limit was reached.")
                if rejected:
                    # A requested retry must not replay rejected output.
                    storage.discard_cached(session_id, key)
                    limitations.add(
                        "AI proposals with unverifiable evidence or measurements were rejected."
                    )
                if any(len(record.value) > 800 for record in section):
                    limitations.add(
                        "Long AI inputs were shortened. Original records are available."
                    )
                ai_chunks += 1
                ai_records += len(section)
            storage.share_progress(session_id, identity, shared([*rules.findings, *ai_findings]))
            storage.update_job(identity, completed_chunks=ai_chunks, total_chunks=len(planned))
        if request.model_context and request.model_context.kind == "cad":
            # Every issue should show where to start on the robot, with or without AI. When nothing
            # placed one yet, a clear name match comes first, then the usual place to check for that
            # kind of issue.
            for finding in [*rules.findings, *ai_findings]:
                if finding.components or finding.suggested_parts:
                    continue
                if guess := locate_by_message(finding, request.model_context.parts, details):
                    finding.suggested_parts = [guess]
                    finding.limitations.append(
                        "Debrief matched a location by name. The physical association is not "
                        "confirmed."
                    )
                elif places := locate_by_issue(finding, request.model_context.parts):
                    finding.suggested_parts = places
                    finding.limitations.append(
                        "Debrief suggested where to start checking from the kind of issue. "
                        "The physical cause is not confirmed."
                    )
                else:
                    finding.location_note = location_note(finding, request.model_context.parts)
        # A long log is reviewed in sections, so AI can report one issue once per section. The
        # same kind of issue at the same places is one card, which says how often it was found.
        merged: dict[tuple, RealFinding] = {}
        repeats: dict[str, int] = {}
        unique: list[RealFinding] = []
        for finding in ai_findings:
            key = (finding.category.casefold(), tuple(part.id for part in finding.suggested_parts))
            if not finding.suggested_parts or key not in merged:
                merged.setdefault(key, finding)
                unique.append(finding)
                continue
            repeats[merged[key].id] = repeats.get(merged[key].id, 1) + 1
        for finding in unique:
            if count := repeats.get(finding.id):
                finding.limitations.append(
                    f"AI reported this kind of issue {count} times in different parts of the log. "
                    "This card shows the first."
                )
        ai_findings = unique
        limitations.update(rules.limits)
        if connection and ai_chunks < len(planned):
            limitations.add(
                failure
                or "AI reached its limit. Run again to reuse completed sections and continue."
            )
        if digest and not digest.keep_everything:
            noun = "messages, status changes, and unusual readings"
            limitations.add(
                "AI found no messages, status changes, or unusual readings in this log to review. "
                "Basic checks read every reading."
                if not digest.total
                else f"AI reviewed the {ai_records:,} most notable of {digest.total:,} events in "
                f"this log: {noun}. Ordinary readings were checked by basic checks only."
                if ai_records < digest.total
                else f"AI reviewed all {digest.total:,} notable events in this log: {noun}. "
                "Ordinary readings were checked by basic checks only."
            )
        if checked < source.sample_count:
            limitations.add("The check stopped before all recorded data was reviewed.")
        # Missing explicit telemetry coverage never becomes a green health certificate.
        incomplete = bool(limitations) or checked < source.sample_count
        findings = [*rules.findings, *ai_findings]
        priority = {"critical": 0, "warning": 1, "info": 2}
        findings.sort(key=lambda item: (priority[item.severity], item.origin != "llm"))
        report = AnalysisReport(
            id=uuid4(),
            job_id=job.id,
            session_id=job.session_id,
            filename=source.filename,
            source_sha256=source.sha256,
            sample_data=(
                source.origin == "sample"
                or source.sha256 == hashlib.sha256(sample_log()).hexdigest()
            ),
            created_at=datetime.now(UTC),
            revision=revision,
            model_context=request.model_context,
            model_asset_id=request.model_asset_id,
            assessment="incomplete" if incomplete else "findings" if findings else "no_findings",
            findings=findings,
            coverage=Coverage(
                total_records=source.sample_count,
                checked_records=checked,
                ai_reviewed_records=ai_records,
                ai_total_chunks=len(planned),
                ai_completed_chunks=ai_chunks,
                notable_total=digest.total if digest and not digest.keep_everything else 0,
                notable_reviewed=ai_records if digest and not digest.keep_everything else 0,
                ai_rejected_proposals=rejected_total,
                read_in_full=source.status == "ready" and checked == source.sample_count,
                limitations=sorted(limitations),
            ),
            provenance=Provenance(
                parser_version="driver-station-1" if is_driver_station else "wpilog-1",
                rules_version="driver-station-2" if is_driver_station else "explicit-status-1",
                prompt_version=PROMPT_VERSION,
                connection_id=request.connection_id,
                provider=connection.provider if connection else None,
                model_id=request.model_id,
                request_limit=request.max_calls,
                calls_made=calls,
            ),
        )
        storage.publish(
            report,
            "cancelled" if stopped() else "partial" if incomplete else "completed",
            "Some data or checks were not assessed. See the saved report." if incomplete else None,
        )
        storage.clear_progress(session_id, identity)
    except Exception as error:
        # Provider replies and team log contents must not enter application logs.
        logger.error("Analysis stopped", extra={"job_id": identity})
        storage.update_job(
            identity,
            status="failed",
            stage="Check stopped",
            message=str(error)
            if isinstance(error, SourceChanged)
            else "The check could not finish. Your original log is saved. Try again.",
        )
        storage.clear_progress(session_id, identity)
    return True
