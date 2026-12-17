"""Download Google's `adb`, which the desktop app uses to reach a headset over USB.

The version and checksums are pinned. To update, take the new version's archive names from
https://dl.google.com/android/repository/repository2-3.xml and recompute each SHA-256.
`adb` is Apache-2.0; its NOTICE.txt ships beside it.
"""

import hashlib
import io
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

VERSION = "37.0.4"
ARCHIVES = {
    "darwin": ("darwin", "afc79bd65189cd57bbd55ee86cecbf5ceac7df986eb44c089fe20b2797112045"),
    "linux": ("linux", "dc3b78d8707b2163a510bc6a4715315e7735df71282d5112544fceeb96ad9ec8"),
    "win32": ("win", "03970b47fa3fa4115287c1ed1a47226bbee4d7af467abf42b31ddcdbac02722a"),
}
WANTED = {
    "darwin": ["adb", "lib64/libc++.dylib", "NOTICE.txt"],
    "linux": ["adb", "lib64/libc++.so", "NOTICE.txt"],
    "win32": ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt"],
}
DESTINATION = Path(__file__).resolve().parent / "platform-tools"


def fetch(system: str = sys.platform, destination: Path = DESTINATION) -> None:
    name, expected = ARCHIVES[system]
    stamp = destination / ".version"
    wanted = f"{VERSION} {system}"
    if stamp.is_file() and stamp.read_text() == wanted:
        return
    url = f"https://dl.google.com/android/repository/platform-tools_r{VERSION}-{name}.zip"
    with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 - a fixed address
        data = response.read()
    found = hashlib.sha256(data).hexdigest()
    if found != expected:
        raise SystemExit(f"{url} does not match its pinned checksum (got {found}).")
    shutil.rmtree(destination, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for member in WANTED[system]:
            target = destination / member
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(f"platform-tools/{member}"))
            if member.startswith("adb"):
                target.chmod(0o755)
    stamp.write_text(wanted)
    print(f"adb {VERSION} is ready in {destination}")


if __name__ == "__main__":
    fetch()
