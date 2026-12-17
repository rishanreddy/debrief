# PyInstaller build of the Debrief server that the desktop app starts.
# Run from the repository root: uv run pyinstaller packaging/debrief-server.spec --noconfirm
from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
    copy_metadata,
)

hidden = [
    *collect_submodules("backend"),
    # Loaded by name at runtime rather than imported.
    *collect_submodules("keyring.backends"),
    *collect_submodules("uvicorn"),
    "sqlalchemy.dialects.sqlite",
]
# robotpy-wpiutil (the WPILOG reader) loads its native library from a fixed path with ctypes.
binaries = [*collect_dynamic_libs("native.wpiutil"), *collect_dynamic_libs("wpiutil")]
datas = [
    ("../backend/migrations", "backend/migrations"),
    *collect_data_files("certifi"),
    # Pydantic AI reads these packages' versions and its price table at import.
    *collect_data_files("genai_prices"),
    *collect_data_files("pydantic_ai"),
    *copy_metadata("genai_prices"),
    *copy_metadata("pydantic_ai_slim"),
    *copy_metadata("pydantic_graph"),
    # `adb`, for a headset on a USB cable. packaging/platform_tools.py downloads it first.
    ("platform-tools", "platform-tools"),
]

analysis = Analysis(
    ["../backend/server.py"],
    pathex=[".."],
    hiddenimports=hidden,
    binaries=binaries,
    datas=datas,
    excludes=["tkinter", "matplotlib", "IPython", "pytest", "hypothesis", "schemathesis"],
    noarchive=False,
)
pyz = PYZ(analysis.pure)
executable = EXE(
    pyz,
    analysis.scripts,
    [],
    exclude_binaries=True,
    name="debrief-server",
    console=True,
    upx=False,
)
COLLECT(executable, analysis.binaries, analysis.datas, name="debrief-server", upx=False)
