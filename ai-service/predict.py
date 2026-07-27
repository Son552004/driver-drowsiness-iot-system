"""Run inference with a trained YOLO11 checkpoint (default: newest best.pt)."""

import argparse
from pathlib import Path

from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent
RUNS_DIR = ROOT / "drowsy_runs"


def newest_best_pt() -> Path | None:
    candidates = sorted(RUNS_DIR.glob("exp*/weights/best.pt"), key=lambda p: p.stat().st_mtime)
    return candidates[-1] if candidates else None


def main() -> None:
    parser = argparse.ArgumentParser(description="YOLO predict: image, folder, video, or webcam.")
    parser.add_argument(
        "--weights",
        type=Path,
        default=None,
        help="Path to best.pt (default: newest under drowsy_runs/*/weights/best.pt).",
    )
    parser.add_argument(
        "--source",
        type=str,
        default="0",
        help=(
            'PC webcam: "0". Phone as IP camera: stream URL from IP Webcam / similar app, '
            'e.g. http://192.168.1.10:8080/video. Also: image path, folder, video file.'
        ),
    )
    parser.add_argument("--device", type=str, default="0", help='CUDA device, e.g. "0" or "cpu".')
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--conf", type=float, default=0.25)
    args = parser.parse_args()

    weights = args.weights or newest_best_pt()
    if not weights or not weights.is_file():
        raise SystemExit(f"No weights found. Train first or pass --weights path/to/best.pt")

    model = YOLO(str(weights))
    src = args.source
    use_stream = src.startswith(("http://", "https://", "rtsp://"))
    results = model.predict(
        source=src,
        imgsz=args.imgsz,
        conf=args.conf,
        device=args.device,
        stream=use_stream,
        save=True,
        project=str(ROOT / "predict_runs"),
        name="exp",
    )
    if use_stream:
        for _ in results:
            pass


if __name__ == "__main__":
    main()
