"""The Debrief server as the desktop app starts it.

`debrief-server --port N --data-dir D --models-dir M --frontend-dist F` serves the app on
127.0.0.1. `debrief-server worker ...` runs the log import worker; a packaged app has no
`python -m`, so the server starts its worker through this same executable.
"""

import argparse
import multiprocessing
import sys
from pathlib import Path


def main() -> int:
    multiprocessing.freeze_support()
    if len(sys.argv) > 1 and sys.argv[1] == "worker":
        from backend.app import import_worker

        sys.argv = [sys.argv[0], *sys.argv[2:]]
        import_worker.main()
        return 0
    parser = argparse.ArgumentParser(prog="debrief-server")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--models-dir", type=Path, required=True)
    parser.add_argument("--frontend-dist", type=Path, required=True)
    args = parser.parse_args()
    import uvicorn

    from backend.app.main import create_app

    app = create_app(
        frontend_dist=args.frontend_dist, models_dir=args.models_dir, data_dir=args.data_dir
    )
    uvicorn.run(app, host="127.0.0.1", port=args.port, workers=1, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
