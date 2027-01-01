"""Private original files, durable import state, and a bounded signal index."""

import shutil
from datetime import UTC, datetime
from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from filelock import FileLock
from pydantic import TypeAdapter
from sqlalchemy.dialects.sqlite import insert

from ..import_models import ImportPage, LogImport, LogSignal, SignalPage

IMPORT_ADAPTER = TypeAdapter(LogImport)
TERMINAL = ("ready", "partial", "failed", "cancelled")


class LogStorage:
    def __init__(self, directory: Path):
        self.directory = directory.resolve()
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.engine = sa.create_engine(
            # Named before the app became Debrief; renaming it would hide every saved log.
            sa.URL.create("sqlite", database=str(self.directory / "robodiag.sqlite3")),
            connect_args={"check_same_thread": False, "timeout": 10},
        )

        @sa.event.listens_for(self.engine, "connect")
        def configure(dbapi_connection, _):
            dbapi_connection.execute("PRAGMA foreign_keys=ON")
            dbapi_connection.execute("PRAGMA journal_mode=WAL")
            dbapi_connection.execute("PRAGMA busy_timeout=10000")

        with FileLock(str(self.directory / "migration.lock"), timeout=15):
            config = Config()
            config.set_main_option(
                "script_location", str(Path(__file__).resolve().parents[2] / "migrations")
            )
            with self.engine.begin() as connection:
                config.attributes["connection"] = connection
                command.upgrade(config, "head")
        metadata = sa.MetaData()
        self.imports = sa.Table("log_imports", metadata, autoload_with=self.engine)
        self.signals = sa.Table("log_signals", metadata, autoload_with=self.engine)

    def close(self) -> None:
        self.engine.dispose()

    def folder(self, session_id: str) -> Path:
        return self.directory / session_id

    @staticmethod
    def summary(row: sa.RowMapping) -> LogImport:
        common = {
            key: row[key]
            for key in (
                "id",
                "filename",
                "origin",
                "created_at",
                "size_bytes",
                "sha256",
                "status",
                "format",
                "files",
            )
        }
        if row["status"] in ("ready", "partial"):
            common.update(
                {
                    key: row[key]
                    for key in (
                        "sample_count",
                        "signal_count",
                        "first_time_us",
                        "last_time_us",
                        "warnings",
                        "started_at",
                        "summary",
                    )
                }
            )
        elif row["status"] == "failed":
            common["message"] = row["message"]
        return IMPORT_ADAPTER.validate_python(common)

    def get(self, session_id: str) -> LogImport:
        with self.engine.connect() as connection:
            row = (
                connection.execute(sa.select(self.imports).where(self.imports.c.id == session_id))
                .mappings()
                .first()
            )
        if row is None:
            raise KeyError(session_id)
        return self.summary(row)

    def list_imports(self, *, offset: int, limit: int) -> ImportPage:
        with self.engine.connect() as connection:
            rows = (
                connection.execute(
                    sa.select(self.imports)
                    .order_by(self.imports.c.created_at.desc(), self.imports.c.id.desc())
                    .offset(offset)
                    .limit(limit + 1)
                )
                .mappings()
                .all()
            )
        return ImportPage(
            items=[self.summary(row) for row in rows[:limit]],
            next_offset=offset + limit if len(rows) > limit else None,
        )

    def opened_station_logs(self) -> set[tuple[str, int]]:
        """Name and size of each uploaded Driver Station log. One that has grown since counts as
        new, because the Driver Station was still writing it."""
        table = self.imports
        with self.engine.connect() as connection:
            rows = connection.execute(
                sa.select(table.c.filename, table.c.size_bytes).where(
                    table.c.format == "driver_station", table.c.origin == "uploaded"
                )
            )
            return {(name, size) for name, size in rows}

    def accept(
        self,
        *,
        session_id: str,
        filename: str,
        origin: str,
        size_bytes: int,
        sha256: str,
        format: str = "wpilog",
        files: list[dict] | None = None,
    ) -> LogImport:
        with self.engine.begin() as connection:
            connection.execute(
                insert(self.imports)
                .values(
                    id=session_id,
                    filename=filename,
                    origin=origin,
                    size_bytes=size_bytes,
                    sha256=sha256,
                    format=format,
                    files=files or [],
                    created_at=datetime.now(UTC).isoformat(),
                    status="queued",
                    warnings=[],
                )
                .on_conflict_do_nothing(index_elements=["sha256", "origin"])
            )
            row = (
                connection.execute(
                    sa.select(self.imports).where(
                        self.imports.c.sha256 == sha256, self.imports.c.origin == origin
                    )
                )
                .mappings()
                .one()
            )
        if row["id"] != session_id:
            shutil.rmtree(self.folder(session_id), ignore_errors=True)
        return self.summary(row)

    def recover(self) -> None:
        # Called only while holding the exclusive worker lock. No other parser is active.
        with self.engine.begin() as connection:
            connection.execute(
                self.imports.update()
                .where(self.imports.c.status == "processing", self.imports.c.attempts >= 3)
                .values(
                    status="failed",
                    message=(
                        "This log repeatedly interrupted reading. "
                        "Export another copy and try again."
                    ),
                )
            )
            connection.execute(
                self.imports.update()
                .where(self.imports.c.status == "processing")
                .values(status="queued")
            )

    def claim(self) -> str | None:
        with self.engine.begin() as connection:
            session_id = connection.scalar(
                sa.select(self.imports.c.id)
                .where(self.imports.c.status == "queued")
                .order_by(self.imports.c.created_at)
                .limit(1)
            )
            if session_id:
                connection.execute(
                    self.imports.update()
                    .where(self.imports.c.id == session_id)
                    .values(status="processing", attempts=self.imports.c.attempts + 1)
                )
        return session_id

    def cancelled(self, session_id: str) -> bool:
        with self.engine.connect() as connection:
            return bool(
                connection.scalar(
                    sa.select(self.imports.c.cancel_requested).where(
                        self.imports.c.id == session_id
                    )
                )
            )

    def cancel(self, session_id: str) -> LogImport:
        current = self.get(session_id)
        if current.status not in TERMINAL:
            with self.engine.begin() as connection:
                connection.execute(
                    self.imports.update()
                    .where(
                        self.imports.c.id == session_id,
                        self.imports.c.status.in_(("queued", "processing")),
                    )
                    .values(cancel_requested=True)
                )
        return self.get(session_id)

    def retry(self, session_id: str) -> LogImport:
        with self.engine.begin() as connection:
            changed = (
                connection.execute(
                    self.imports.update()
                    .where(
                        self.imports.c.id == session_id,
                        self.imports.c.status.in_(("failed", "cancelled")),
                    )
                    .values(status="queued", attempts=0, cancel_requested=False, message=None)
                    .returning(self.imports)
                )
                .mappings()
                .first()
            )
        return self.summary(changed) if changed else self.get(session_id)

    def finish(
        self,
        session_id: str,
        *,
        signals: list[LogSignal],
        warnings: list[str],
        sample_count: int,
        first_time_us: int | None,
        last_time_us: int | None,
        started_at: str | None = None,
        summary: dict | None = None,
    ) -> None:
        with self.engine.begin() as connection:
            connection.execute(self.signals.delete().where(self.signals.c.session_id == session_id))
            if signals:
                connection.execute(
                    self.signals.insert(),
                    [{"session_id": session_id, **signal.model_dump()} for signal in signals],
                )
            connection.execute(
                self.imports.update()
                .where(self.imports.c.id == session_id)
                .values(
                    status="partial" if warnings else "ready",
                    warnings=warnings,
                    sample_count=sample_count,
                    signal_count=len(signals),
                    first_time_us=first_time_us,
                    last_time_us=last_time_us,
                    started_at=started_at,
                    summary=summary,
                )
            )

    def source_path(self, session_id: str, role: str) -> Path:
        """Where a session keeps one of its original files."""
        return self.folder(session_id) / f"source.{role}"

    def fail(self, session_id: str, *, message: str, cancelled: bool = False) -> None:
        with self.engine.begin() as connection:
            connection.execute(
                self.imports.update()
                .where(self.imports.c.id == session_id)
                .values(
                    status="cancelled" if cancelled else "failed",
                    message=message,
                )
            )

    def signal_page(self, session_id: str, *, search: str, offset: int, limit: int) -> SignalPage:
        query = sa.select(self.signals).where(self.signals.c.session_id == session_id)
        if search:
            query = query.where(self.signals.c.name.icontains(search, autoescape=True))
        with self.engine.connect() as connection:
            rows = (
                connection.execute(
                    query.order_by(self.signals.c.name, self.signals.c.id)
                    .offset(offset)
                    .limit(limit + 1)
                )
                .mappings()
                .all()
            )
        return SignalPage(
            items=[self.signal(row) for row in rows[:limit]],
            next_offset=offset + limit if len(rows) > limit else None,
        )

    @staticmethod
    def signal(row: sa.RowMapping) -> LogSignal:
        return LogSignal.model_validate({key: row[key] for key in LogSignal.model_fields})

    def get_signal(self, session_id: str, signal_id: int) -> LogSignal:
        with self.engine.connect() as connection:
            row = (
                connection.execute(
                    sa.select(self.signals).where(
                        self.signals.c.session_id == session_id,
                        self.signals.c.id == signal_id,
                    )
                )
                .mappings()
                .first()
            )
        if row is None:
            raise KeyError(signal_id)
        return self.signal(row)

    def remove(self, session_id: str) -> None:
        with self.engine.begin() as connection:
            result = connection.execute(
                self.imports.delete().where(
                    self.imports.c.id == session_id,
                    self.imports.c.status.in_(TERMINAL),
                )
            )
        if not result.rowcount:
            raise ValueError("Cancel the import and wait for it to stop before removing it.")
        shutil.rmtree(self.folder(session_id), ignore_errors=True)
