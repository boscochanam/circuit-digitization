"""Check that the browser's detector path reproduces Ultralytics on the PyTorch checkpoint.

    python demo/scripts/check_detector.py checkpoint.pt [image ...]

Runs py/assist.py's letterbox and decode with ONNX Runtime on the exported model and
compares every detection (class and the four vertices, in order) with
YOLO(checkpoint).predict(conf=0.5, imgsz=1024). Defaults to the bundled examples.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

DEMO = Path(__file__).resolve().parents[1]
# Same import set as the browser: the scikit-image stub replaces the unused skeleton mode.
sys.path[:0] = [str(DEMO / "py"), str(DEMO / "py" / "stubs"), str(DEMO.parent)]


def main() -> int:
    import onnxruntime as ort
    from ultralytics import YOLO

    import assist

    ckpt, images = sys.argv[1], sys.argv[2:] or sorted(str(p) for p in (DEMO / "public/examples").glob("*.jpg"))
    model = YOLO(ckpt)
    sess = ort.InferenceSession(str(DEMO / "public/models/component-detector.onnx"))
    worst, total = 0.0, 0
    for path in images:
        assist.load_image(Path(path).read_bytes(), True)
        buf, h, w = assist.detector_input()
        x = np.frombuffer(buf, np.float32).reshape(1, 3, h, w)
        out = sess.run(None, {sess.get_inputs()[0].name: x})[0][0].astype(np.float32)
        mine = json.loads(assist.decode_detections(out.tobytes(), out.shape[0]))
        fx, fy = assist._state["frame_scale"]
        res = model.predict(assist._state["bgr"], imgsz=1024, conf=0.5, verbose=False)[0]
        ref = [(assist.MODEL_NAMES[int(c)], [[px * fx, py * fy] for px, py in poly])
               for c, poly in zip(res.obb.cls.tolist(), res.obb.xyxyxyxy.tolist())]
        if len(mine) != len(ref):
            raise SystemExit(f"{path}: {len(mine)} detections, Ultralytics {len(ref)}")
        for m, (name, poly) in zip(sorted(mine, key=lambda d: d["poly"]), sorted(ref, key=lambda r: r[1])):
            if m["model_class"] != name:
                raise SystemExit(f"{path}: class {m['model_class']} vs {name}")
            worst = max(worst, max(np.hypot(a[0] - b[0], a[1] - b[1]) for a, b in zip(m["poly"], poly)))
        total += len(mine)
        print(f"{Path(path).name}: {len(mine)} detections match")
    if worst > 0.5:
        raise SystemExit(f"Largest vertex difference {worst:.3f} px exceeds 0.5 px")
    print(f"{total} detections on {len(images)} images; largest vertex difference {worst:.3f} px")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
