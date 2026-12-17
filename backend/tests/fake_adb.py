"""A stand-in for `adb` with a Quest on the cable. It keeps its state in a JSON file beside it.

The tests (and the browser journeys) change that file to plug and unplug headsets, and read
from it which ports were forwarded and which page the headset was asked to open.
"""

import json
import os
import shlex
import sys
from pathlib import Path

STATE = Path(__file__).with_suffix(".json")
QUEST = "1WMHHFAKE0001          device usb:1-1 product:eureka model:Quest_3 device:eureka"


def main(arguments: list[str]) -> int:
    state = json.loads(STATE.read_text()) if STATE.is_file() else {}
    state.setdefault("devices", [QUEST])
    state.setdefault("forwarded", [])
    state.setdefault("opened", [])
    state.setdefault("calls", [])
    state["calls"].append(" ".join(arguments))
    if arguments[:1] == ["-s"]:
        arguments = arguments[2:]
    code = 0
    if state.get("broken"):
        print("error: protocol fault", file=sys.stderr)
        code = 1
    elif arguments[:1] == ["devices"]:
        print("List of devices attached", *state["devices"], sep="\n")
    elif arguments == ["reverse", "--list"]:
        print(*(f"UsbFfs {port} {port}" for port in state["forwarded"]), sep="\n")
    elif arguments[:2] == ["reverse", "--remove"]:
        state["forwarded"] = [port for port in state["forwarded"] if port != arguments[2]]
    elif arguments[:1] == ["reverse"]:
        state["forwarded"].append(arguments[1])
    elif arguments[:3] == ["shell", "am", "start"]:
        # The headset's shell would read the address; do the same.
        state["opened"].append(shlex.split(arguments[arguments.index("-d") + 1])[0])
        print("Starting: Intent")
    # Replaced whole, so a test reading at the same moment never sees half a file.
    temporary = STATE.with_suffix(f".{os.getpid()}.tmp")
    temporary.write_text(json.dumps(state))
    temporary.replace(STATE)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
