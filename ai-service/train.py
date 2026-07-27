"""Train Ultralytics YOLO11 on the Roboflow YOLOv11 export.

Notes:
- On Windows, use workers=0: DataLoader subprocesses each reload PyTorch/CUDA and can
  exhaust the page file (WinError 1455 / nvperf_host.dll).
- To continue training after stopping, resume from the newest `last.pt` checkpoint.
"""

from pathlib import Path

from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent
DATA_YAML = ROOT / "Drownsy-Dectetion-v2-5" / "data.yaml"
RUNS_DIR = ROOT / "drowsy_runs"


def newest_last_pt() -> Path | None:
    candidates = sorted(RUNS_DIR.glob("exp*/weights/last.pt"), key=lambda p: p.stat().st_mtime)
    return candidates[-1] if candidates else None


def main() -> None:
    if not DATA_YAML.is_file():
        raise SystemExit(
            f"Missing {DATA_YAML}. Change DATA_YAML in train.py or run download_dataset.py."
        )

    last_pt = newest_last_pt()
    if last_pt and last_pt.is_file():
        model = YOLO(str(last_pt))
        resume = True
    else:
        model = YOLO("yolo11n.pt")
        resume = False

    model.train(
        data=str(DATA_YAML),
        epochs=100,
        imgsz=640,
        batch=16,
        device=0,
        workers=0,
        patience=20,
        project=str(RUNS_DIR),
        name="exp1",
        resume=resume,
    )


if __name__ == "__main__":
    main()
