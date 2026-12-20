"""Local real-analysis endpoints, separate from mutable demo scenarios."""

import asyncio
import html
import json
import math
import threading
import time
from uuid import UUID, uuid4

import numpy as np
import pyarrow as pa
import pyarrow.dataset as ds
from ag_ui.core import (
    RunAgentInput,
    RunErrorEvent,
    RunFinishedEvent,
    RunStartedEvent,
    StateDeltaEvent,
    StateSnapshotEvent,
    StepFinishedEvent,
    StepStartedEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    ToolCallArgsEvent,
    ToolCallEndEvent,
    ToolCallStartEvent,
)
from ag_ui.encoder import EventEncoder
from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool

from ..analysis_models import (
    AnalysisJob,
    AnalysisReport,
    AnalysisRequest,
    CarryOverInput,
    FindingReview,
    ModelIdentity,
    ReviewInput,
    RevisionInput,
    RobotRevision,
    SeriesPoint,
    SignalSeries,
    TelemetryBinding,
)
from ..import_models import LogSignal
from ..models import MAX_INTEGER
from ..services import ai_providers, assistant
from ..services.ai_connections import ConnectionProblem
from ..services.analysis_storage import AnalysisStorage
from ..services.model_identity import model_identity
from ..services.robot_context import robot_context
from .ai import resolve_default
from .logs import current, ready, storage
from .model_assets import model_directory

router = APIRouter(prefix="/api/v1", tags=["Diagnostic analysis"])


def repository(request: Request) -> AnalysisStorage:
    storage(request)
    return request.app.state.analysis_storage


def report_value(request: Request, report_id: UUID) -> AnalysisReport:
    try:
        return AnalysisReport.model_validate(
            repository(request).data("analysis_reports", str(report_id))
        )
    except KeyError:
        raise HTTPException(404, "This saved report is no longer available.") from None


@router.get("/robot-model", response_model=ModelIdentity)
def active_model(request: Request, model_asset_id: UUID | None = None):
    return model_identity(model_directory(request, model_asset_id))


@router.get("/sessions/{session_id}/revisions", response_model=list[RobotRevision])
def revisions(session_id: UUID, request: Request):
    current(storage(request), session_id)
    return repository(request).revisions(str(session_id))


def binding_problem(binding: TelemetryBinding, signal: LogSignal) -> str | None:
    """Why a reading cannot have this meaning, or None when it can."""
    if binding.meaning in ("connected", "valid", "fault", "brownout") and (
        signal.data_type != "boolean"
    ):
        return "Choose a boolean signal for a status check."
    if binding.meaning == "voltage" and (
        signal.data_type not in ("float", "double", "int64")
        or binding.unit != "V"
        or binding.threshold is None
    ):
        return "A voltage check needs a numeric signal, volts, and a limit."
    return None


@router.post("/sessions/{session_id}/revisions", response_model=RobotRevision, status_code=201)
def save_revision(session_id: UUID, value: RevisionInput, request: Request):
    logs = storage(request)
    ready(logs, session_id)
    if value.model_fingerprint != active_model(request, value.model_asset_id).fingerprint:
        raise HTTPException(409, "The robot model changed. Reload it before confirming components.")
    for binding in value.bindings:
        try:
            signal = logs.get_signal(str(session_id), binding.signal_id)
        except KeyError:
            raise HTTPException(422, "A binding references a signal from another log.") from None
        if problem := binding_problem(binding, signal):
            raise HTTPException(422, problem)
    return repository(request).save_revision(str(session_id), value)


@router.post("/sessions/{session_id}/revisions/carry-over", response_model=RobotRevision | None)
def carry_over(session_id: UUID, value: CarryOverInput, request: Request):
    """Reuse what the team already confirmed for this robot model, matching signals by name."""
    logs = storage(request)
    ready(logs, session_id)
    if value.model_fingerprint != active_model(request, value.model_asset_id).fingerprint:
        raise HTTPException(409, "The robot model changed. Reload it before confirming components.")
    repo = repository(request)
    if any(
        item.model_fingerprint == value.model_fingerprint
        for item in repo.revisions(str(session_id))
    ):
        return None
    here = {
        signal.name: signal
        for signal in logs.signal_page(str(session_id), search="", offset=0, limit=10000).items
    }
    for earlier in repo.recent_revisions(excluding=str(session_id)):
        if earlier.model_fingerprint != value.model_fingerprint:
            continue
        kept = []
        for binding in earlier.bindings:
            try:
                before = logs.get_signal(str(earlier.session_id), binding.signal_id)
            except KeyError:
                continue
            # Only an identical name and type counts. A look-alike is never assumed to match.
            match = here.get(before.name)
            if match is None or match.data_type != before.data_type:
                continue
            moved = binding.model_copy(update={"signal_id": match.id})
            if binding_problem(moved, match) is None:
                kept.append(moved)
        if kept:
            return repo.save_revision(
                str(session_id),
                RevisionInput(
                    name=earlier.name,
                    model_fingerprint=earlier.model_fingerprint,
                    hierarchy_key=earlier.hierarchy_key,
                    components=earlier.components,
                    bindings=kept,
                    model_asset_id=value.model_asset_id,
                ),
            )
    return None


@router.post("/sessions/{session_id}/analyses", response_model=AnalysisJob, status_code=202)
def submit(
    session_id: UUID,
    value: AnalysisRequest,
    request: Request,
    idempotency_key: str = Header(min_length=1, max_length=100),
):
    logs = storage(request)
    ready(logs, session_id)
    repo = repository(request)
    if value.revision_id:
        try:
            revision = RobotRevision.model_validate(
                repo.data("robot_revisions", str(value.revision_id))
            )
        except KeyError:
            raise HTTPException(
                404, "This component configuration is no longer available."
            ) from None
        if str(revision.session_id) != str(session_id):
            raise HTTPException(422, "Choose a configuration for the selected log.")
        if revision.model_fingerprint != active_model(request, value.model_asset_id).fingerprint:
            raise HTTPException(
                409, "The robot model changed. Confirm the component assignments again."
            )
    if value.connection_id:
        connections = request.app.state.ai_connections
        try:
            connection = connections.get(str(value.connection_id))
            if connection.usage_source != "local" and not value.allow_external:
                raise HTTPException(422, "Allow the selected AI provider to review this log first.")
            available = ai_providers.models(connections, connection)
            if value.model_id not in {model.id for model in available}:
                raise HTTPException(
                    422,
                    "This model is not available to this AI account. Refresh the list.",
                )
        except KeyError:
            raise HTTPException(404, "This AI connection is no longer available.") from None
        except (HTTPException, ConnectionProblem):
            raise
        except Exception:
            raise HTTPException(
                502, "This account's models could not be verified. Reconnect or try later."
            ) from None
    if value.based_on_report_id:
        parent = report_value(request, value.based_on_report_id)
        if parent.session_id != session_id:
            raise HTTPException(422, "Choose a report for this log.")
        if (
            parent.model_context
            and parent.model_context.fingerprint
            != active_model(request, value.model_asset_id).fingerprint
        ):
            raise HTTPException(
                409,
                "The robot model changed. Analyze the log again before confirming this location.",
            )
    # Model candidates are always read by the server, never accepted from a caller.
    context = None
    if value.connection_id:
        signals = logs.signal_page(str(session_id), search="", offset=0, limit=10000).items
        context = robot_context(
            model_directory(request, value.model_asset_id), signals, value.robot_description
        )
        if context.kind == "placeholder" and current(logs, session_id).origin != "sample":
            context = context.model_copy(
                update={
                    "parts": [],
                    "total_parts": 0,
                    "limitation": "Upload your robot CAD to suggest physical locations. "
                    "The practice robot does not identify parts in your uploaded log.",
                }
            )
    elif value.model_asset_id:
        model_directory(request, value.model_asset_id)
    value = value.model_copy(update={"model_context": context})
    try:
        return repo.submit(str(session_id), value, idempotency_key)
    except KeyError:
        raise HTTPException(404, "This saved log is no longer available.") from None
    except ValueError as error:
        raise HTTPException(409, str(error)) from None


@router.get("/jobs/{job_id}", response_model=AnalysisJob)
def job(job_id: UUID, request: Request):
    try:
        return repository(request).job(str(job_id))
    except KeyError:
        raise HTTPException(404, "This check is no longer available.") from None


FINISHED = ("completed", "partial", "failed", "cancelled")


@router.post("/jobs/{job_id}/agent", include_in_schema=False)
async def review_run(job_id: UUID, request: Request):
    """The review as an AG-UI run, so any AG-UI client can follow it live: a step for each stage,
    a state snapshot whenever progress or the problems found so far change, then the result.
    Providers, credentials, and validation stay on this server; only results are streamed."""
    analyses = repository(request)
    try:
        first = await run_in_threadpool(analyses.job, str(job_id))
    except KeyError:
        raise HTTPException(404, "This check is no longer available.") from None
    try:
        given = RunAgentInput.model_validate(await request.json())
        thread, run = given.thread_id, given.run_id
    except ValueError:
        thread, run = str(first.session_id), str(job_id)
    encoder = EventEncoder(accept=request.headers.get("accept"))

    async def events():
        yield encoder.encode(RunStartedEvent(threadId=thread, runId=run))
        stage, last, found = None, None, []
        started = time.monotonic()
        while True:
            try:
                job = await run_in_threadpool(analyses.job, str(job_id))
            except KeyError:
                yield encoder.encode(RunErrorEvent(message="This check is no longer available."))
                return
            if job.stage != stage:
                if stage is not None:
                    yield encoder.encode(StepFinishedEvent(stepName=stage))
                stage = job.stage
                yield encoder.encode(StepStartedEvent(stepName=stage))
            if job.status not in FINISHED:
                found = await run_in_threadpool(analyses.progress, str(job.session_id), str(job_id))
            state = {
                "status": job.status,
                "stage": job.stage,
                "completed": job.completed_chunks,
                "total": job.total_chunks,
                "found": found,
                "report_id": str(job.report_id) if job.report_id else None,
            }
            if last is None:
                yield encoder.encode(StateSnapshotEvent(snapshot=state))
            elif state != last:
                # After the first snapshot only what changed is sent, as a JSON Patch.
                changes = [
                    {"op": "replace", "path": f"/{key}", "value": value}
                    for key, value in state.items()
                    if last.get(key) != value
                ]
                yield encoder.encode(StateDeltaEvent(delta=changes))
            last = state
            if job.status in FINISHED:
                yield encoder.encode(StepFinishedEvent(stepName=stage))
                if job.status == "failed":
                    message = job.message or "The check could not finish. Try again."
                    yield encoder.encode(RunErrorEvent(message=message, code="review_failed"))
                else:
                    result = {"status": job.status, "report_id": state["report_id"]}
                    yield encoder.encode(
                        RunFinishedEvent(threadId=thread, runId=run, result=result)
                    )
                return
            # A page that left, or a review that never ends, must not hold the connection.
            if await request.is_disconnected() or time.monotonic() - started > 1800:
                return
            await asyncio.sleep(0.3)

    return StreamingResponse(
        events(), media_type=encoder.get_content_type(), headers={"Cache-Control": "no-store"}
    )


SHOW_ON_ROBOT = "show_on_robot"


async def watch(request: Request, stop: threading.Event) -> None:
    """Stop the AI request when the page goes away or the person presses Stop."""
    while not stop.is_set():
        if await request.is_disconnected():
            stop.set()
            return
        await asyncio.sleep(0.4)


@router.post("/sessions/{session_id}/ask", include_in_schema=False)
async def ask_about_finding(session_id: UUID, request: Request):
    """A question about one finding, as an AG-UI agent run. The run's state names the report and
    finding, its messages carry the conversation, and its last message is the question. The
    answer streams back as an assistant message; parts worth looking at arrive as calls to the
    page's show_on_robot tool, when the page offers it."""
    try:
        given = RunAgentInput.model_validate(await request.json())
    except ValueError:
        raise HTTPException(
            422, "Send an AG-UI run with your question as its last message."
        ) from None
    state = given.state if isinstance(given.state, dict) else {}
    last = given.messages[-1] if given.messages else None
    question = (
        last.content.strip()
        if last and last.role == "user" and isinstance(last.content, str)
        else ""
    )
    if not 0 < len(question) <= 1000:
        raise HTTPException(422, "Ask a question of up to 1,000 characters.")
    try:
        report = report_value(request, UUID(str(state.get("report_id"))))
    except ValueError:
        raise HTTPException(422, "Choose a finding to ask about.") from None
    finding = next((item for item in report.findings if item.id == state.get("finding_id")), None)
    if report.session_id != session_id or finding is None:
        raise HTTPException(404, "This finding is no longer available.")
    history = [
        {"role": item.role, "content": item.content[:1000]}
        for item in given.messages[:-1]
        if item.role in ("user", "assistant") and isinstance(item.content, str) and item.content
    ]
    offers_tool = any(tool.name == SHOW_ON_ROBOT for tool in given.tools)
    thread, run = given.thread_id, given.run_id
    encoder = EventEncoder(accept=request.headers.get("accept"))

    async def events():
        yield encoder.encode(RunStartedEvent(threadId=thread, runId=run))
        choice = await run_in_threadpool(resolve_default, request)
        if choice.state != "ready" or not choice.connection or not choice.model_id:
            message = choice.message or "Connect AI in AI setup, then ask again."
            yield encoder.encode(RunErrorEvent(message=message, code="ai_not_ready"))
            return
        step = f"Asking {choice.connection.name}"
        yield encoder.encode(StepStartedEvent(stepName=step))
        stop = threading.Event()
        watcher = asyncio.create_task(watch(request, stop))
        try:
            text, parts = await run_in_threadpool(
                lambda: assistant.ask(
                    request.app.state.ai_connections,
                    choice.connection,
                    choice.model_id,
                    report,
                    finding,
                    question,
                    history,
                    timeout=110 if choice.connection.usage_source == "local" else 60,
                    cancelled=stop.is_set,
                )
            )
        except ConnectionProblem as error:
            yield encoder.encode(StepFinishedEvent(stepName=step))
            yield encoder.encode(RunErrorEvent(message=str(error), code="ai_failed"))
            return
        finally:
            stop.set()
            watcher.cancel()
        message_id = str(uuid4())
        yield encoder.encode(TextMessageStartEvent(messageId=message_id, role="assistant"))
        yield encoder.encode(TextMessageContentEvent(messageId=message_id, delta=text))
        yield encoder.encode(TextMessageEndEvent(messageId=message_id))
        for part in parts if offers_tool else []:
            call = str(uuid4())
            arguments = {"part_id": part.id, "name": part.name, "node_id": part.node_id}
            yield encoder.encode(
                ToolCallStartEvent(
                    toolCallId=call, toolCallName=SHOW_ON_ROBOT, parentMessageId=message_id
                )
            )
            yield encoder.encode(ToolCallArgsEvent(toolCallId=call, delta=json.dumps(arguments)))
            yield encoder.encode(ToolCallEndEvent(toolCallId=call))
        yield encoder.encode(StepFinishedEvent(stepName=step))
        result = {"shown": [part.id for part in parts] if offers_tool else []}
        yield encoder.encode(RunFinishedEvent(threadId=thread, runId=run, result=result))

    return StreamingResponse(
        events(), media_type=encoder.get_content_type(), headers={"Cache-Control": "no-store"}
    )


@router.post("/jobs/{job_id}/cancel", response_model=AnalysisJob)
def cancel_job(job_id: UUID, request: Request):
    current_job = job(job_id, request)
    if current_job.status in ("queued", "processing"):
        repository(request).update_job(str(job_id), cancel_requested=True)
    return job(job_id, request)


@router.get("/sessions/{session_id}/reports", response_model=list[AnalysisReport])
def reports(session_id: UUID, request: Request):
    current(storage(request), session_id)
    return repository(request).reports(str(session_id))


@router.delete("/sessions/{session_id}/reports", status_code=204)
def clear_reports(session_id: UUID, request: Request):
    """Delete a log's results so it can be reviewed again from the start."""
    current(storage(request), session_id)
    try:
        repository(request).clear_results(str(session_id))
    except ValueError as error:
        raise HTTPException(409, str(error)) from None


@router.get("/sessions/{session_id}/jobs", response_model=list[AnalysisJob])
def session_jobs(session_id: UUID, request: Request):
    current(storage(request), session_id)
    repo = repository(request)
    table = repo.tables["analysis_jobs"]
    import sqlalchemy as sa

    with repo.engine.connect() as connection:
        rows = connection.execute(
            sa.select(table)
            .where(table.c.session_id == str(session_id))
            .order_by(table.c.created_at.desc())
            .limit(20)
        ).mappings()
        return [repo.job_model(row) for row in rows]


@router.get("/reports/{report_id}", response_model=AnalysisReport)
def report(report_id: UUID, request: Request):
    return report_value(request, report_id)


@router.post(
    "/reports/{report_id}/findings/{finding_id}/reviews",
    response_model=FindingReview,
    status_code=201,
)
def review(report_id: UUID, finding_id: str, value: ReviewInput, request: Request):
    try:
        return repository(request).review(str(report_id), finding_id, value)
    except KeyError:
        raise HTTPException(404, "This finding is not part of the selected report.") from None


@router.get("/reports/{report_id}/reviews", response_model=list[FindingReview])
def reviews(report_id: UUID, request: Request):
    report_value(request, report_id)
    return repository(request).reviews(str(report_id))


@router.get("/reports/{report_id}/export")
def export(report_id: UUID, request: Request, format: str = Query("html", pattern="^(html|json)$")):
    saved = report_value(request, report_id)
    if format == "json":
        return Response(
            saved.model_dump_json(indent=2),
            media_type="application/json",
            headers={"Content-Disposition": 'attachment; filename="debrief-evidence.json"'},
        )
    escape = html.escape
    findings = "".join(
        f"<section><h2>{escape(item.title)}</h2>"
        f"<p>{escape(item.severity)}; {escape(item.origin)}</p>"
        f"<p>{escape(item.observation)}</p>"
        "<h3>Possible explanations</h3><ul>"
        + "".join(f"<li>{escape(text)}</li>" for text in item.hypotheses)
        + "</ul><h3>Checks</h3><ol>"
        + "".join(f"<li>{escape(text)}</li>" for text in item.recommended_checks)
        + "</ol><h3>Original records</h3><ul>"
        + "".join(
            f"<li>Record {ref.ordinal}, {ref.timestamp_us} microseconds, "
            f"byte {ref.byte_offset}, {escape(ref.signal_name)}: {escape(ref.value)}</li>"
            for ref in item.evidence
        )
        + "</ul></section>"
        for item in saved.findings
    )
    limits = "".join(f"<li>{escape(value)}</li>" for value in saved.coverage.limitations)
    markup = f"""<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width"><title>Debrief report</title>
    <style>body{{font:16px/1.6 system-ui;max-width:850px;margin:40px auto;padding:20px}}
    section{{border-top:1px solid #999;margin-top:30px}}
    p,li,code{{overflow-wrap:anywhere}}</style>
    <h1>Debrief diagnostic report</h1><p>{escape(saved.filename)}</p>
    <p>{"Synthetic practice data. " if saved.sample_data else ""}
    Assessment: {escape(saved.assessment)}.
    Causes require human verification.</p>
    <p>Source SHA-256: <code>{saved.source_sha256}</code></p>
    <p>{saved.coverage.checked_records} of {saved.coverage.total_records} readings checked.
    {saved.coverage.ai_reviewed_records} readings included in AI review.</p>
    <h2>Coverage limits</h2><ul>{limits}</ul>{findings}</html>"""
    return HTMLResponse(
        markup,
        headers={
            "Content-Disposition": 'attachment; filename="debrief-report.html"',
            "Content-Security-Policy": (
                "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'"
            ),
        },
    )


@router.get("/sessions/{session_id}/series", response_model=SignalSeries)
def series(
    session_id: UUID,
    request: Request,
    signal_id: int = Query(gt=0, le=MAX_INTEGER),
    max_points: int = Query(400, ge=8, le=1000),
):
    logs = storage(request)
    ready(logs, session_id)
    try:
        signal = logs.get_signal(str(session_id), signal_id)
    except KeyError:
        raise HTTPException(404, "Choose a signal from this log.") from None
    if signal.data_type not in ("double", "float", "int64"):
        return SignalSeries(
            signal=signal,
            points=[],
            total_readings=signal.sample_count,
            downsampled=False,
            limitation="This signal is available in the readings table.",
        )
    try:
        scanner = ds.dataset(
            logs.folder(str(session_id)) / "records.parquet", format="parquet"
        ).scanner(
            filter=ds.field("signal_id") == signal_id,
            columns=["ordinal", "timestamp_us", "number_value", "integer_value"],
            batch_size=2048,
            batch_readahead=1,
            fragment_readahead=1,
        )
    except (OSError, pa.ArrowException):
        raise HTTPException(
            409, "Saved readings are missing or damaged. Download the original and import it again."
        ) from None
    points, bucket = [], []
    bucket_size = max(1, math.ceil(signal.sample_count / max(1, max_points // 4)))
    previous = -1

    def flush():
        if not bucket:
            return
        values = np.array([item.value for item in bucket])
        indices = sorted({0, len(bucket) - 1, int(np.argmin(values)), int(np.argmax(values))})
        points.extend(bucket[index] for index in indices)
        bucket.clear()

    for batch in scanner.to_batches():
        for row in batch.to_pylist():
            if row["timestamp_us"] < previous:
                return SignalSeries(
                    signal=signal,
                    points=[],
                    total_readings=signal.sample_count,
                    downsampled=False,
                    limitation="Times move backward. Use the table to preserve their order.",
                )
            previous = row["timestamp_us"]
            if row["integer_value"] is not None and abs(row["integer_value"]) > 2**53 - 1:
                return SignalSeries(
                    signal=signal,
                    points=[],
                    total_readings=signal.sample_count,
                    downsampled=False,
                    limitation="These integers need the exact precision shown in the table.",
                )
            if row["number_value"] is not None:
                bucket.append(
                    SeriesPoint(
                        timestamp_us=row["timestamp_us"],
                        value=row["number_value"],
                        ordinal=row["ordinal"],
                    )
                )
                if len(bucket) >= bucket_size:
                    flush()
            else:
                return SignalSeries(
                    signal=signal,
                    points=[],
                    total_readings=signal.sample_count,
                    downsampled=False,
                    limitation="Some readings are invalid. Use the table to preserve the gaps.",
                )
    flush()
    return SignalSeries(
        signal=signal,
        points=points,
        total_readings=signal.sample_count,
        downsampled=len(points) < signal.sample_count,
        limitation=None,
    )
