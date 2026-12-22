"""The Debrief server as the desktop app starts it.

`debrief-server --port N --data-dir D --models-dir M --frontend-dist F` serves the app on
127.0.0.1. `debrief-server worker ...` runs the log import worker; a packaged app has no
`python -m`, so the server starts its worker through this same executable. With
`--parent-pid`, the server stops when the desktop app ends, however it ends.
"""

import argparse
import errno
import multiprocessing
import socket
import sys
import threading
import time
from pathlib import Path


def stop_with_parent(server, parent: int) -> None:
    """A desktop app that crashed or was force-quit cannot stop its server. Left running, it keeps
    the port, the next start gets another address, and the window loses its saved choices."""
    from backend.app.services.processes import is_running

    while is_running(parent):
        time.sleep(1)
    server.should_exit = True


def main() -> int:
    multiprocessing.freeze_support()
    if len(sys.argv) > 1 and sys.argv[1] == "worker":
        from backend.app import import_worker

        sys.argv = [sys.argv[0], *sys.argv[2:]]
        import_worker.main()
        return 0
    parser = argparse.ArgumentParser(prog="debrief-server")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--desktop", action="store_true", help="Start the desktop app's backend")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--models-dir", type=Path, required=True)
    parser.add_argument("--frontend-dist", type=Path, required=True)
    parser.add_argument("--parent-pid", type=int, help="With --desktop: stop when this ends")
    args = parser.parse_args()
    import uvicorn

    from backend.app.main import create_app

    app = create_app(
        frontend_dist=args.frontend_dist,
        models_dir=args.models_dir,
        data_dir=args.data_dir,
        desktop_sign_in=args.desktop,
    )
    if not args.desktop:
        uvicorn.run(app, host="127.0.0.1", port=args.port, workers=1, log_level="warning")
        return 0

    # Keep the socket reserved from the moment we choose a port until the server shuts down.
    with socket.socket() as listener:
        if sys.platform == "win32":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", args.port))
        except OSError as error:
            if error.errno != errno.EADDRINUSE and getattr(error, "winerror", None) != 10013:
                raise
            listener.bind(("127.0.0.1", 0))
        print(f"DEBRIEF_PORT={listener.getsockname()[1]}", flush=True)
        # A review still streaming to a closing window must not keep the port taken.
        config = uvicorn.Config(app, log_level="warning", timeout_graceful_shutdown=5)
        server = uvicorn.Server(config)
        if args.parent_pid:
            threading.Thread(
                target=stop_with_parent, args=(server, args.parent_pid), daemon=True
            ).start()
        server.run(sockets=[listener])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
