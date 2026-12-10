"""Bounded WPILOG decoding with immutable record locations and Parquet output."""

import json
import math
import struct
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import pyarrow as pa
import pyarrow.dataset as ds
import pyarrow.parquet as pq
from wpiutil.log import DataLogReader, DataLogRecord

from ..import_models import LogRecord, LogSignal, RecordPage

MAX_RECORDS = 1_000_000
MAX_SIGNALS = 10_000
MAX_VALUE_BYTES = 65_536
MAX_PARSE_SECONDS = 60
SCHEMA = pa.schema(
    [
        ("ordinal", pa.int64()),
        ("signal_id", pa.int64()),
        ("timestamp_us", pa.int64()),
        ("value", pa.string()),
        ("quality", pa.string()),
        ("byte_offset", pa.int64()),
        ("byte_length", pa.int64()),
        ("metadata", pa.string()),
        ("number_value", pa.float64()),
        ("integer_value", pa.int64()),
    ]
)


class ImportCancelled(Exception):
    pass


class TruncatedLog(ValueError):
    pass


@dataclass(frozen=True)
class Frame:
    ordinal: int
    offset: int
    length: int


def frames(path: Path) -> Iterator[Frame]:
    """Validate framing independently; the native reader may stop at a damaged tail."""
    size = path.stat().st_size
    with path.open("rb") as stream:
        header = stream.read(12)
        if len(header) != 12 or header[:6] != b"WPILOG":
            raise ValueError("This is not a WPILib .wpilog file. Choose a robot log and try again.")
        version, extra_size = struct.unpack_from("<HI", header, 6)
        if version != 0x0100:
            raise ValueError("This log version is not supported yet. Use a WPILOG 1.0 export.")
        if extra_size > 1_048_576 or 12 + extra_size > size:
            raise ValueError("The log header is incomplete or too large. Export the log again.")
        stream.seek(extra_size, 1)
        ordinal = 0
        while stream.tell() < size:
            offset = stream.tell()
            bits = stream.read(1)[0]
            if bits & 0x80:
                raise TruncatedLog("An invalid record header interrupted the log.")
            entry_size, payload_size, timestamp_size = (
                (bits & 3) + 1,
                ((bits >> 2) & 3) + 1,
                ((bits >> 4) & 7) + 1,
            )
            entry = stream.read(entry_size)
            payload_length = stream.read(payload_size)
            timestamp = stream.read(timestamp_size)
            if (
                len(entry) != entry_size
                or len(payload_length) != payload_size
                or len(timestamp) != timestamp_size
            ):
                raise TruncatedLog(
                    "The end of the log is incomplete. Earlier records are available."
                )
            data_size = int.from_bytes(payload_length, "little")
            if stream.tell() + data_size > size:
                raise TruncatedLog(
                    "The end of the log is incomplete. Earlier records are available."
                )
            stream.seek(data_size, 1)
            ordinal += 1
            if ordinal > MAX_RECORDS:
                raise TruncatedLog(
                    "This log exceeds the supported record count. Earlier records are available."
                )
            yield Frame(ordinal, offset, stream.tell() - offset)


def unit_from_metadata(metadata: str) -> str | None:
    try:
        parsed = json.loads(metadata)
        if isinstance(parsed, dict):
            unit = parsed.get("unit", parsed.get("units"))
            if isinstance(unit, str) and len(unit) <= 80:
                return unit
    except (ValueError, RecursionError):
        pass
    return None


def decode(record: DataLogRecord, data_type: str) -> tuple[str, str, float | None, int | None]:
    if record.getSize() > MAX_VALUE_BYTES:
        return (
            "Value too large to decode; the original record is preserved.",
            "unsupported",
            None,
            None,
        )
    scalar = {
        "boolean": (1, record.getBoolean),
        "int64": (8, record.getInteger),
        "float": (4, record.getFloat),
        "double": (8, record.getDouble),
    }
    arrays = {
        "boolean[]": (1, record.getBooleanArray),
        "int64[]": (8, record.getIntegerArray),
        "float[]": (4, record.getFloatArray),
        "double[]": (8, record.getDoubleArray),
    }
    try:
        if data_type in scalar:
            size, read = scalar[data_type]
            if record.getSize() != size:
                raise ValueError("Incorrect scalar size")
            value = read()
            if data_type == "boolean":
                if record.getRaw()[0] not in (0, 1):
                    raise ValueError("Invalid boolean")
                return str(value).lower(), "decoded", None, None
            if isinstance(value, float) and not math.isfinite(value):
                return str(value), "invalid", None, None
            return str(value), "decoded", float(value), value if data_type == "int64" else None
        if data_type in ("string", "json"):
            return record.getString(), "decoded", None, None
        if data_type in arrays:
            width, read = arrays[data_type]
            if record.getSize() % width:
                raise ValueError("Incorrect array size")
            if data_type == "boolean[]" and any(value not in (0, 1) for value in record.getRaw()):
                raise ValueError("Invalid boolean array")
            values = read()
            return json.dumps(values, allow_nan=False), "decoded", None, None
        if data_type == "string[]":
            raw = record.getRaw()
            if len(raw) < 4:
                raise ValueError("Incomplete array")
            count = int.from_bytes(raw[:4], "little")
            if count > 4096:
                raise ValueError("Array exceeds supported size")
            offset = 4
            for _ in range(count):
                if offset + 4 > len(raw):
                    raise ValueError("Incomplete string length")
                length = int.from_bytes(raw[offset : offset + 4], "little")
                offset += 4 + length
                if offset > len(raw):
                    raise ValueError("Incomplete string")
            if offset != len(raw):
                raise ValueError("Invalid trailing data")
            return json.dumps(record.getStringArray(), ensure_ascii=False), "decoded", None, None
        return (
            f"Unsupported {data_type} payload ({record.getSize()} bytes); original preserved.",
            "unsupported",
            None,
            None,
        )
    except (ValueError, TypeError, UnicodeError, OverflowError):
        return "This record could not be decoded; the original is preserved.", "invalid", None, None


@dataclass
class ParsedLog:
    signals: list[LogSignal]
    warnings: list[str]
    sample_count: int
    first_time_us: int | None
    last_time_us: int | None


def parse_log(source: Path, output: Path, *, cancelled: Callable[[], bool]) -> ParsedLog:
    started = time.monotonic()
    # Validate the header before invoking native decoding.
    frame_iterator = frames(source)
    try:
        first = next(frame_iterator)
    except StopIteration:
        first = None
    reader = DataLogReader(str(source))
    if not reader.isValid():
        raise ValueError("The robot log could not be read. Export the log again and try again.")
    records = iter(reader)
    active: dict[int, tuple[LogSignal, str]] = {}
    signals: list[LogSignal] = []
    warnings: set[str] = set()
    batch: list[dict] = []
    total = 0
    first_time: int | None = None
    last_time: int | None = None

    def check() -> None:
        if cancelled():
            raise ImportCancelled()
        if time.monotonic() - started > MAX_PARSE_SECONDS:
            raise TruncatedLog("Reading reached the time limit. Earlier records are available.")

    def all_frames() -> Iterator[Frame]:
        if first is not None:
            yield first
        yield from frame_iterator

    with pq.ParquetWriter(output, SCHEMA, compression="zstd") as writer:
        try:
            for frame in all_frames():
                if frame.ordinal % 512 == 1:
                    check()
                try:
                    record = next(records)
                except StopIteration:
                    raise TruncatedLog(
                        "The reader stopped before the end. Earlier records are available."
                    ) from None
                if record.isControl():
                    if record.getSize() > MAX_VALUE_BYTES:
                        raise TruncatedLog("An oversized entry description interrupted the log.")
                    try:
                        if record.isStart():
                            start = record.getStartData()
                            if start.entry == 0 or start.entry in active:
                                raise ValueError("Ambiguous entry identity")
                            if len(signals) >= MAX_SIGNALS:
                                raise TruncatedLog(
                                    "The log has too many signals. Earlier records are available."
                                )
                            signal = LogSignal(
                                id=frame.ordinal,
                                name=start.name,
                                data_type=start.type,
                                unit=unit_from_metadata(start.metadata),
                                sample_count=0,
                                first_time_us=None,
                                last_time_us=None,
                            )
                            signals.append(signal)
                            active[start.entry] = (signal, start.metadata)
                        elif record.isFinish():
                            active.pop(record.getFinishEntry(), None)
                        elif record.isSetMetadata():
                            metadata = record.getSetMetadataData()
                            if metadata.entry in active:
                                signal, _ = active[metadata.entry]
                                active[metadata.entry] = (signal, metadata.metadata)
                                # A changing unit is not a uniform unit for the signal.
                                if signal.unit != unit_from_metadata(metadata.metadata):
                                    signal.unit = None
                                    warnings.add(
                                        "Some signal metadata changes during the log; "
                                        "inspect record details for the original units."
                                    )
                        else:
                            warnings.add(
                                "Some control records are unsupported; "
                                "the original file is preserved."
                            )
                    except TruncatedLog:
                        raise
                    except (ValueError, TypeError, UnicodeError):
                        raise TruncatedLog(
                            "An invalid entry description interrupted the log."
                        ) from None
                    continue
                if record.getEntry() not in active:
                    warnings.add("Some records have no valid signal description and were skipped.")
                    continue
                signal, metadata = active[record.getEntry()]
                timestamp = record.getTimestamp()
                if timestamp > 2**53 - 1:
                    warnings.add("Some timestamps exceed the supported range and were skipped.")
                    continue
                value, quality, number, integer = decode(record, signal.data_type)
                if quality != "decoded":
                    warnings.add(
                        "Some values are invalid, too large, or unsupported; "
                        "their original records remain available."
                    )
                signal.sample_count += 1
                signal.first_time_us = (
                    min(signal.first_time_us, timestamp)
                    if signal.first_time_us is not None
                    else timestamp
                )
                signal.last_time_us = (
                    max(signal.last_time_us, timestamp)
                    if signal.last_time_us is not None
                    else timestamp
                )
                first_time = min(first_time, timestamp) if first_time is not None else timestamp
                last_time = max(last_time, timestamp) if last_time is not None else timestamp
                batch.append(
                    {
                        "ordinal": frame.ordinal,
                        "signal_id": signal.id,
                        "timestamp_us": timestamp,
                        "value": value,
                        "quality": quality,
                        "byte_offset": frame.offset,
                        "byte_length": frame.length,
                        "metadata": metadata,
                        "number_value": number,
                        "integer_value": integer,
                    }
                )
                total += 1
                if len(batch) >= 256:
                    writer.write_table(pa.Table.from_pylist(batch, schema=SCHEMA))
                    batch.clear()
            check()
        except TruncatedLog as error:
            if not total:
                raise ValueError(str(error)) from error
            warnings.add(str(error))
        if batch:
            writer.write_table(pa.Table.from_pylist(batch, schema=SCHEMA))
    return ParsedLog(signals, sorted(warnings), total, first_time, last_time)


def read_records(
    path: Path,
    *,
    signal_id: int | None = None,
    after: int = 0,
    limit: int = 100,
    ordinal: int | None = None,
) -> RecordPage:
    query = ds.field("ordinal") > after
    if signal_id is not None:
        query = query & (ds.field("signal_id") == signal_id)
    if ordinal is not None:
        query = query & (ds.field("ordinal") == ordinal)
    rows: list[LogRecord] = []
    columns = list(LogRecord.model_fields)
    scanner = ds.dataset(path, format="parquet").scanner(
        filter=query,
        columns=columns,
        batch_size=limit + 1,
        batch_readahead=1,
        fragment_readahead=1,
    )
    for batch in scanner.to_batches():
        for value in batch.to_pylist():
            rows.append(LogRecord.model_validate(value))
            if len(rows) > limit:
                return RecordPage(items=rows[:limit], next_after=rows[limit - 1].ordinal)
    return RecordPage(items=rows, next_after=None)
