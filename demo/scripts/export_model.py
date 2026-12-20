"""Export the published component detector to the ONNX file the browser loads.

    python demo/scripts/export_model.py [checkpoint.pt]

Downloads the checkpoint from Hugging Face at a pinned revision when no path is given,
checks its SHA-256, and writes demo/public/models/component-detector.onnx with dynamic
height and width, so the browser can use the same minimum-rectangle letterbox as
Ultralytics' PyTorch inference in the paper's evaluation.
"""
from __future__ import annotations

import hashlib
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

REPO = "boscochanam/circuit-component-detector"
REVISION = "931b16d5123eef3900992cbeec2728c45d16a7d4"
FILE = "yolo26m_obb_16class_aug.pt"
SHA256 = "d700b33f90191968af9f7f2798fff5e90a3f1ea473b811adc241bc570987264d"
OUT = Path(__file__).resolve().parents[1] / "public/models/component-detector.onnx"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    from ultralytics import YOLO

    with tempfile.TemporaryDirectory() as tmp:
        ckpt = Path(tmp) / FILE
        if len(sys.argv) > 1:
            shutil.copyfile(sys.argv[1], ckpt)
        else:
            url = f"https://huggingface.co/{REPO}/resolve/{REVISION}/{FILE}"
            urllib.request.urlretrieve(url, ckpt)
        if sha256(ckpt) != SHA256:
            raise SystemExit(f"{FILE}: SHA-256 mismatch; expected the published checkpoint")
        onnx = YOLO(str(ckpt)).export(format="onnx", imgsz=1024, opset=17, simplify=True, dynamic=True)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(onnx, OUT)
    print(f"{OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
