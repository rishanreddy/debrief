"""Launcher-managed worker; accepted jobs survive either process restarting."""

import argparse
import logging
import os
import signal
import time
from pathlib import Path

from filelock import FileLock, Timeout

from .analysis_models import AnalysisRequest
from .services.analysis_engine import process_analysis
from .services.analysis_storage import AnalysisStorage
from .services.dslog_import import parse_driver_station
from .services.log_storage import LogStorage
from .services.model_identity import model_identity
from .services.model_uploads import asset_directory, current_asset
from .services.processes import is_running
from .services.robot_context import check_context
from .services.wpilog_import import ImportCancelled, parse_log

logger = logging.getLogger(__name__)


def process_one(storage: LogStorage, *, stopping=lambda: False, after_import=None) -> bool:
    session_id = storage.claim()
    if session_id is None:
        return False
    folder = storage.folder(session_id)
    temporary = folder / "records.pending.parquet"
    try:
        source = storage.get(session_id)
        stopped = lambda: stopping() or storage.cancelled(session_id)  # noqa: E731
        if source.format == "driver_station":
            result = parse_driver_station(
                {item.role: storage.source_path(session_id, item.role) for item in source.files},
                temporary,
                cancelled=stopped,
            )
        else:
            result = parse_log(
                storage.source_path(session_id, "wpilog"), temporary, cancelled=stopped
            )
        if stopping() or storage.cancelled(session_id):
            raise ImportCancelled()
        os.replace(temporary, folder / "records.parquet")
        storage.finish(
            session_id,
            signals=result.signals,
            warnings=result.warnings,
            sample_count=result.sample_count,
            first_time_us=result.first_time_us,
            last_time_us=result.last_time_us,
            started_at=getattr(result, "started_at", None),
            summary=getattr(result, "summary", None),
        )
        if after_import:
            try:
                after_import(session_id)
            except Exception:
                logger.error(
                    "Automatic check could not be queued", extra={"session_id": session_id}
                )
    except ImportCancelled:
        if stopping() and not storage.cancelled(session_id):
            # Exclusive-lock recovery requeues this job when the application starts again.
            return True
        storage.fail(session_id, message="Import cancelled.", cancelled=True)
    except ValueError as error:
        storage.fail(session_id, message=str(error))
    except Exception:
        logger.exception("Log import failed", extra={"session_id": session_id})
        storage.fail(
            session_id,
            message="The log could not be opened. Try another export or restart Debrief.",
        )
    finally:
        temporary.unlink(missing_ok=True)
    return True


def first_check(
    analyses: AnalysisStorage, session_id: str, installed: Path | None
) -> AnalysisRequest:
    """The check every log gets as it opens. It knows the robot the team added and the parts they
    already confirmed on it, so its findings have a place on the CAD even on a computer with no AI
    and no internet, and the report is not replaced moments after someone opens it."""
    storage = analyses.logs
    asset = current_asset(storage.directory)
    directory = asset_directory(storage.directory, asset.id) if asset else installed
    if directory is None:
        return AnalysisRequest()
    signals = storage.signal_page(session_id, search="", offset=0, limit=10000).items
    asset_id = asset.id if asset else None
    try:
        fingerprint = model_identity(directory).fingerprint
        context = check_context(directory, signals)
    except OSError:
        logger.warning("The robot model could not be read for the first check")
        return AnalysisRequest()
    # An open page may already have carried them over, so use whichever copy is saved.
    analyses.carry_over(session_id, fingerprint, asset_id)
    saved = analyses.revisions(session_id)
    return AnalysisRequest(
        model_asset_id=asset_id,
        model_context=context,
        revision_id=next(
            (item.id for item in saved if item.model_fingerprint == fingerprint), None
        ),
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--models-dir", type=Path, help="A robot model installed by hand")
    parser.add_argument("--parent-pid", type=int)
    args = parser.parse_args()
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    def should_stop() -> bool:
        return stopping or bool(args.parent_pid and not is_running(args.parent_pid))

    try:
        with FileLock(str(args.data_dir / "worker.lock"), timeout=0):
            storage = LogStorage(args.data_dir)
            try:
                storage.recover()
                analyses = AnalysisStorage(storage)
                analyses.recover()
                while not should_stop():
                    imported = process_one(
                        storage,
                        stopping=should_stop,
                        after_import=lambda session_id: analyses.submit(
                            session_id,
                            first_check(analyses, session_id, args.models_dir),
                            "initial-basic-check-1",
                        ),
                    )
                    analyzed = process_analysis(analyses, stopping=should_stop)
                    if not imported and not analyzed:
                        time.sleep(0.2)
            finally:
                storage.close()
    except Timeout:
        # Another API instance already owns the single local worker.
        return


if __name__ == "__main__":
    main()
