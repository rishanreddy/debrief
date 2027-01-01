"""The logs the Driver Station saved on this computer, so nobody has to hunt for the file.

The Driver Station writes to one fixed folder on Windows. Debrief only ever reads it: a chosen
log is copied into Debrief's own data, and the original stays where the Driver Station left it.
"""

import os
import sys
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from . import driver_station as ds
from .dslog_import import match_title

# The match is announced when the field connects, near the start of even a long log.
HEAD_BYTES = 256 * 1024


@dataclass(frozen=True)
class StationFile:
    name: str
    path: Path
    size: int
    modified_ns: int


def folders() -> list[Path]:
    """Where to look, or nothing on a computer that is not a Driver Station."""
    override = os.getenv("DEBRIEF_DS_LOGS")
    if override is not None:
        places = [Path(override)] if override else []
    elif sys.platform == "win32":
        shared = Path(os.getenv("PUBLIC") or r"C:\Users\Public")
        root = shared / "Documents" / "FRC" / "Log Files"
        places = [root / "DSLogs", root]
    else:
        places = []
    return [place for place in places if place.is_dir()]


def find() -> list[StationFile]:
    """Every event log, newest first. The Driver Station starts each name with its date."""
    found: dict[str, StationFile] = {}
    for folder in folders():
        try:
            with os.scandir(folder) as entries:
                for entry in entries:
                    if not entry.name.lower().endswith(".dsevents") or entry.name in found:
                        continue
                    if entry.is_symlink() or not entry.is_file():
                        continue
                    facts = entry.stat()
                    if facts.st_size > ds.HEADER_BYTES:
                        found[entry.name] = StationFile(
                            entry.name, Path(entry.path), facts.st_size, facts.st_mtime_ns
                        )
        except OSError:
            continue
    return sorted(found.values(), key=lambda item: item.name, reverse=True)


@lru_cache(maxsize=512)
def _read(path: Path, size: int, modified_ns: int) -> tuple[str | None, str | None]:
    with path.open("rb") as source:
        head = source.read(HEAD_BYTES)
    try:
        started = ds.read_header(head).isoformat().replace("+00:00", "Z")
    except ds.NotADriverStationLog:
        started = None
    return started, match_title(head.decode("utf-8", "replace"))


def describe(item: StationFile) -> tuple[str | None, str | None]:
    """When a log started and which match it is. Unknown while the file cannot be read yet."""
    try:
        return _read(item.path, item.size, item.modified_ns)
    except OSError:
        return None, None
