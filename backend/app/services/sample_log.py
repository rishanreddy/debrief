"""A tiny, explicitly synthetic WPILOG 1.0 file for the first-run walkthrough."""

import json
import struct


def sample_log() -> bytes:
    def record(entry: int, payload: bytes, timestamp: int) -> bytes:
        return b"\x7f" + struct.pack("<IIQ", entry, len(payload), timestamp) + payload

    def text(value: str) -> bytes:
        encoded = value.encode("utf-8")
        return struct.pack("<I", len(encoded)) + encoded

    data = bytearray(b"WPILOG\x00\x01\x00\x00\x00\x00")
    for entry, name, kind, metadata in (
        (1, "Power/BatteryVoltage", "double", json.dumps({"unit": "V"})),
        (2, "Intake/ControllerConnected", "boolean", ""),
        (3, "Messages", "string", ""),
    ):
        payload = b"\x00" + struct.pack("<I", entry) + text(name) + text(kind) + text(metadata)
        data.extend(record(0, payload, 1))
    for second in range(6):
        timestamp = (second + 1) * 1_000_000
        data.extend(
            record(1, struct.pack("<d", [12.6, 12.4, 12.1, 9.4, 11.8, 12.2][second]), timestamp)
        )
        data.extend(record(2, bytes([second not in (3, 4)]), timestamp))
        message = (
            "Synthetic sample: controller timeout"
            if second == 3
            else "Synthetic sample: robot telemetry"
        )
        data.extend(record(3, message.encode(), timestamp))
    return bytes(data)
