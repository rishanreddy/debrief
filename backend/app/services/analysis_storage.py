"""Short transactions; report and configuration snapshots are never updated."""

import hashlib
import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

import sqlalchemy as sa
from filelock import FileLock

from ..analysis_models import (
    AnalysisJob,
    AnalysisReport,
    AnalysisRequest,
    FindingReview,
    ReviewInput,
    RevisionInput,
    RobotRevision,
    TelemetryBinding,
)
from ..import_models import LogResult, LogSignal
from .log_storage import LogStorage


def conclusive(report: AnalysisReport) -> bool:
    """A Driver Station log never holds every reading, so its checks always have limits. Reading
    all of it and finding nothing is still a real result for that kind of file."""
    coverage = report.coverage
    return report.assessment != "incomplete" or (
        report.provenance.parser_version.startswith("driver-station")
        and coverage.read_in_full
        and coverage.ai_completed_chunks == coverage.ai_total_chunks
        and not coverage.ai_rejected_proposals
    )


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


class AnalysisStorage:
    def __init__(self, logs: LogStorage):
        self.logs = logs
        self.engine = logs.engine
        self._submission_lock = FileLock(str(logs.directory / "analysis-submit.lock"), timeout=10)
        metadata = sa.MetaData()
        self.tables = {
            name: sa.Table(name, metadata, autoload_with=self.engine)
            for name in (
                "robot_revisions",
                "analysis_jobs",
                "analysis_reports",
                "analysis_chunks",
                "finding_reviews",
                "ai_connections",
                "oauth_attempts",
            )
        }

    def data(self, table: str, identity: str) -> dict:
        target = self.tables[table]
        with self.engine.connect() as connection:
            result = connection.scalar(sa.select(target.c.data).where(target.c.id == identity))
        if result is None:
            raise KeyError(identity)
        return result

    def put(self, table: str, identity: str, data: dict) -> None:
        target = self.tables[table]
        with self.engine.begin() as connection:
            exists = connection.scalar(sa.select(target.c.id).where(target.c.id == identity))
            if exists:
                connection.execute(target.update().where(target.c.id == identity).values(data=data))
            else:
                connection.execute(target.insert().values(id=identity, data=data))

    def delete(self, table: str, identity: str) -> None:
        target = self.tables[table]
        with self.engine.begin() as connection:
            connection.execute(target.delete().where(target.c.id == identity))

    def values(self, table: str) -> list[dict]:
        with self.engine.connect() as connection:
            return list(connection.scalars(sa.select(self.tables[table].c.data)))

    def save_revision(self, session_id: str, value: RevisionInput) -> RobotRevision:
        revision = RobotRevision(
            **value.model_dump(), id=uuid4(), session_id=session_id, created_at=datetime.now(UTC)
        )
        table = self.tables["robot_revisions"]
        with self.engine.begin() as connection:
            connection.execute(
                table.insert().values(
                    id=str(revision.id),
                    session_id=session_id,
                    created_at=revision.created_at.isoformat(),
                    data=revision.model_dump(mode="json"),
                )
            )
        return revision

    def revisions(self, session_id: str) -> list[RobotRevision]:
        table = self.tables["robot_revisions"]
        with self.engine.connect() as connection:
            rows = connection.scalars(
                sa.select(table.c.data)
                .where(table.c.session_id == session_id)
                .order_by(table.c.created_at.desc())
                .limit(100)
            )
            return [RobotRevision.model_validate(row) for row in rows]

    def recent_revisions(self, *, excluding: str, limit: int = 50) -> list[RobotRevision]:
        """Confirmed assignments from the team's other logs, newest first."""
        table = self.tables["robot_revisions"]
        with self.engine.connect() as connection:
            rows = connection.scalars(
                sa.select(table.c.data)
                .where(table.c.session_id != excluding)
                .order_by(table.c.created_at.desc())
                .limit(limit)
            )
            return [RobotRevision.model_validate(row) for row in rows]

    def carry_over(
        self, session_id: str, fingerprint: str, asset_id: UUID | None
    ) -> RobotRevision | None:
        """Reuse what the team already confirmed for this robot model, matching signals by name."""
        if any(item.model_fingerprint == fingerprint for item in self.revisions(session_id)):
            return None
        here = {
            signal.name: signal
            for signal in self.logs.signal_page(session_id, search="", offset=0, limit=10000).items
        }
        for earlier in self.recent_revisions(excluding=session_id):
            if earlier.model_fingerprint != fingerprint:
                continue
            kept = []
            for binding in earlier.bindings:
                try:
                    before = self.logs.get_signal(str(earlier.session_id), binding.signal_id)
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
                return self.save_revision(
                    session_id,
                    RevisionInput(
                        name=earlier.name,
                        model_fingerprint=earlier.model_fingerprint,
                        hierarchy_key=earlier.hierarchy_key,
                        components=earlier.components,
                        bindings=kept,
                        model_asset_id=asset_id,
                    ),
                )
        return None

    @staticmethod
    def job_model(row) -> AnalysisJob:
        return AnalysisJob.model_validate({name: row[name] for name in AnalysisJob.model_fields})

    def job(self, job_id: str) -> AnalysisJob:
        table = self.tables["analysis_jobs"]
        with self.engine.connect() as connection:
            row = (
                connection.execute(sa.select(table).where(table.c.id == job_id)).mappings().first()
            )
        if row is None:
            raise KeyError(job_id)
        return self.job_model(row)

    def submit(self, session_id: str, request: AnalysisRequest, key: str) -> AnalysisJob:
        with self._submission_lock:
            self.logs.get(session_id)
            return self._submit(session_id, request, key)

    def remove_log(self, session_id: str) -> None:
        with self._submission_lock:
            self.logs.get(session_id)
            jobs = self.tables["analysis_jobs"]
            with self.engine.connect() as connection:
                active = connection.scalar(
                    sa.select(sa.func.count())
                    .select_from(jobs)
                    .where(
                        jobs.c.session_id == session_id, jobs.c.status.in_(("queued", "processing"))
                    )
                )
            if active:
                raise ValueError(
                    "Cancel the active check and wait for it to stop before removing this log."
                )
            self.logs.remove(session_id)

    def _submit(self, session_id: str, request: AnalysisRequest, key: str) -> AnalysisJob:
        table = self.tables["analysis_jobs"]
        digest = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
        with self.engine.begin() as connection:
            existing = (
                connection.execute(
                    sa.select(table).where(
                        table.c.session_id == session_id, table.c.idempotency_key == key
                    )
                )
                .mappings()
                .first()
            )
            if existing:
                if existing["request_hash"] != digest:
                    raise ValueError(
                        "This request was already used for different analysis settings."
                    )
                return self.job_model(existing)
            pending = connection.scalar(
                sa.select(sa.func.count())
                .select_from(table)
                .where(
                    table.c.session_id == session_id, table.c.status.in_(("queued", "processing"))
                )
            )
            if pending:
                raise ValueError(
                    "This log is already being checked. Wait or cancel that check first."
                )
            identity = str(uuid4())
            connection.execute(
                table.insert().values(
                    id=identity,
                    session_id=session_id,
                    created_at=datetime.now(UTC).isoformat(),
                    idempotency_key=key,
                    request_hash=digest,
                    request=request.model_dump(mode="json"),
                    status="queued",
                    stage="Waiting to check the log",
                )
            )
        return self.job(identity)

    # The worker runs in its own process, so what it has found so far is shared through a small
    # file beside the log, which the live review stream reads.
    def _progress_path(self, session_id: str, job_id: str):
        return self.logs.folder(session_id) / f"review-{job_id}.json"

    def share_progress(self, session_id: str, job_id: str, found: list[dict]) -> None:
        path = self._progress_path(session_id, job_id)
        if not path.parent.is_dir():
            return
        pending = path.with_suffix(".pending")
        pending.write_text(json.dumps(found))
        pending.replace(path)

    def progress(self, session_id: str, job_id: str) -> list[dict]:
        try:
            found = json.loads(self._progress_path(session_id, job_id).read_text())
        except (OSError, ValueError):
            return []
        return found if isinstance(found, list) else []

    def clear_progress(self, session_id: str, job_id: str) -> None:
        self._progress_path(session_id, job_id).unlink(missing_ok=True)

    def update_job(self, job_id: str, **values) -> None:
        table = self.tables["analysis_jobs"]
        with self.engine.begin() as connection:
            connection.execute(table.update().where(table.c.id == job_id).values(**values))

    def claim(self) -> tuple[AnalysisJob, AnalysisRequest] | None:
        table = self.tables["analysis_jobs"]
        with self.engine.begin() as connection:
            row = (
                connection.execute(
                    sa.select(table)
                    .where(table.c.status == "queued")
                    .order_by(table.c.created_at)
                    .limit(1)
                )
                .mappings()
                .first()
            )
            if row is None:
                return None
            connection.execute(
                table.update()
                .where(table.c.id == row["id"])
                .values(status="processing", stage="Checking recorded data")
            )
            return self.job_model(row), AnalysisRequest.model_validate(row["request"])

    def cancelled(self, job_id: str) -> bool:
        table = self.tables["analysis_jobs"]
        with self.engine.connect() as connection:
            return bool(
                connection.scalar(sa.select(table.c.cancel_requested).where(table.c.id == job_id))
            )

    def recover(self) -> None:
        table = self.tables["analysis_jobs"]
        with self.engine.begin() as connection:
            # Never replay an in-flight provider request after a crash. Rerun is explicit.
            connection.execute(
                table.update()
                .where(table.c.status == "processing")
                .values(
                    status="failed",
                    stage="Stopped after a restart",
                    message="Check interrupted. Run again to reuse completed AI sections.",
                )
            )

    def publish(self, report: AnalysisReport, status: str, message: str | None) -> None:
        reports, jobs = self.tables["analysis_reports"], self.tables["analysis_jobs"]
        with self.engine.begin() as connection:
            connection.execute(
                reports.insert().values(
                    id=str(report.id),
                    job_id=str(report.job_id),
                    session_id=str(report.session_id),
                    created_at=report.created_at.isoformat(),
                    data=report.model_dump(mode="json"),
                )
            )
            connection.execute(
                jobs.update()
                .where(jobs.c.id == str(report.job_id))
                .values(
                    status=status,
                    stage="Check complete"
                    if status == "completed"
                    else "Check finished with limits",
                    report_id=str(report.id),
                    message=message,
                )
            )

    def reports(self, session_id: str) -> list[AnalysisReport]:
        table = self.tables["analysis_reports"]
        with self.engine.connect() as connection:
            rows = connection.scalars(
                sa.select(table.c.data)
                .where(table.c.session_id == session_id)
                .order_by(table.c.created_at.desc())
                .limit(50)
            )
            return [AnalysisReport.model_validate(row) for row in rows]

    def results(self, session_ids: list[str]) -> dict[str, LogResult]:
        """What the newest report of each log found, leaving out issues a person set aside."""
        table = self.tables["analysis_reports"]
        with self.engine.connect() as connection:
            rows = connection.execute(
                sa.select(table.c.session_id, table.c.id)
                .where(table.c.session_id.in_(session_ids))
                .order_by(table.c.created_at)
            )
            newest = {session_id: report_id for session_id, report_id in rows}
        found = {}
        for session_id, report_id in newest.items():
            aside = set(self.dismissed(report_id))
            report = AnalysisReport.model_validate(self.data("analysis_reports", report_id))
            kept = [item for item in report.findings if item.id not in aside]
            found[session_id] = LogResult(
                issues=len(kept),
                critical=sum(item.severity == "critical" for item in kept),
                conclusive=conclusive(report),
            )
        return found

    def recent_reports(self, limit: int) -> list[AnalysisReport]:
        table = self.tables["analysis_reports"]
        with self.engine.connect() as connection:
            rows = connection.scalars(
                sa.select(table.c.data).order_by(table.c.created_at.desc()).limit(limit)
            )
            return [AnalysisReport.model_validate(row) for row in rows]

    def clear_results(self, session_id: str) -> int:
        """Forget every check of one log: its reports, their notes and decisions, finished jobs,
        and the AI replies kept for reuse, so the next review starts fresh. The log itself, and
        the part locations the team confirmed for it, stay."""
        jobs, reports = self.tables["analysis_jobs"], self.tables["analysis_reports"]
        reviews, chunks = self.tables["finding_reviews"], self.tables["analysis_chunks"]
        with self.engine.begin() as connection:
            active = connection.scalar(
                sa.select(sa.func.count())
                .select_from(jobs)
                .where(jobs.c.session_id == session_id, jobs.c.status.in_(("queued", "processing")))
            )
            if active:
                raise ValueError("Cancel the running check and wait for it to stop first.")
            ids = list(
                connection.scalars(
                    sa.select(reports.c.id).where(reports.c.session_id == session_id)
                )
            )
            if ids:
                connection.execute(reviews.delete().where(reviews.c.report_id.in_(ids)))
            connection.execute(reports.delete().where(reports.c.session_id == session_id))
            connection.execute(jobs.delete().where(jobs.c.session_id == session_id))
            connection.execute(chunks.delete().where(chunks.c.session_id == session_id))
        return len(ids)

    def cached(self, key: str) -> dict | None:
        table = self.tables["analysis_chunks"]
        with self.engine.connect() as connection:
            return connection.scalar(sa.select(table.c.data).where(table.c.key == key))

    def cache(self, session_id: str, key: str, data: dict) -> None:
        table = self.tables["analysis_chunks"]
        with self.engine.begin() as connection:
            connection.execute(table.insert().values(key=key, session_id=session_id, data=data))

    def discard_cached(self, session_id: str, key: str) -> None:
        table = self.tables["analysis_chunks"]
        with self.engine.begin() as connection:
            connection.execute(
                table.delete().where(table.c.key == key, table.c.session_id == session_id)
            )

    def review(self, report_id: str, finding_id: str, value: ReviewInput) -> FindingReview:
        report = AnalysisReport.model_validate(self.data("analysis_reports", report_id))
        if not any(item.id == finding_id for item in report.findings):
            raise KeyError(finding_id)
        review = FindingReview(
            **value.model_dump(),
            id=uuid4(),
            report_id=report_id,
            finding_id=finding_id,
            created_at=datetime.now(UTC),
        )
        table = self.tables["finding_reviews"]
        with self.engine.begin() as connection:
            connection.execute(
                table.insert().values(
                    id=str(review.id), report_id=report_id, data=review.model_dump(mode="json")
                )
            )
        return review

    def dismissed(self, report_id: str) -> list[str]:
        """Findings a person last marked as not a problem. They are kept, only set aside."""
        latest = {item.finding_id: item.status for item in self.reviews(report_id)}
        return sorted(finding for finding, status in latest.items() if status == "dismissed")

    def carry_reviews(self, parent_id: str, report_id: str) -> None:
        """A report derived from another keeps each finding's latest decision and note."""
        latest = {item.finding_id: item for item in self.reviews(parent_id)}
        table = self.tables["finding_reviews"]
        with self.engine.begin() as connection:
            for review in latest.values():
                copy = review.model_copy(update={"id": uuid4(), "report_id": UUID(report_id)})
                connection.execute(
                    table.insert().values(
                        id=str(copy.id), report_id=report_id, data=copy.model_dump(mode="json")
                    )
                )

    def reviews(self, report_id: str) -> list[FindingReview]:
        table = self.tables["finding_reviews"]
        with self.engine.connect() as connection:
            rows = connection.scalars(sa.select(table.c.data).where(table.c.report_id == report_id))
            return sorted(
                (FindingReview.model_validate(row) for row in rows),
                key=lambda item: item.created_at,
            )
