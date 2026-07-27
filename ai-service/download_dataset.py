"""Download Roboflow dataset export (YOLOv11 layout). Requires ROBOFLOW_API_KEY."""

import os
import sys
from pathlib import Path

from dotenv import load_dotenv
from roboflow import Roboflow

ROOT = Path(__file__).resolve().parent

WORKSPACE_SLUG = "drowsiness-detection-uhhz5"
PROJECT_SLUG = "drownsy-dectetion-v2"
VERSION = 5
EXPORT_FORMAT = "yolov11"


def main() -> None:
    load_dotenv(ROOT / ".env")
    api_key = os.environ.get("ROBOFLOW_API_KEY", "").strip()
    if not api_key:
        env_file = ROOT / ".env"
        print(
            f"Missing ROBOFLOW_API_KEY.\n"
            f"  Add one line to {env_file}:\n"
            f"    ROBOFLOW_API_KEY=your_key\n"
            f"  Or in this shell: $env:ROBOFLOW_API_KEY='your_key'",
            file=sys.stderr,
        )
        sys.exit(1)

    rf = Roboflow(api_key=api_key)
    project = rf.workspace(WORKSPACE_SLUG).project(PROJECT_SLUG)
    version = project.version(VERSION)
    version.download(EXPORT_FORMAT)
    print("Download finished.")


if __name__ == "__main__":
    main()
