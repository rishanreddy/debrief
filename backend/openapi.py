"""Write the API's OpenAPI contract, which the frontend's TypeScript types are generated from."""

import json
import sys
from pathlib import Path

from backend.app.main import create_app

if __name__ == "__main__":
    Path(sys.argv[1]).write_text(json.dumps(create_app().openapi(), indent=2) + "\n")
