"""Browser entry points for the assisted pipeline.

Runs under Pyodide and calls the repository's own pipeline code unchanged:
wire extraction is ``join_eval_134.detect_wires`` (best_candidate_v4) and the join
is ``run_strategy("scale_completion")``, the configuration reported in the paper.
Inputs and outputs are plain JSON so the JavaScript side never sees Python objects.
"""
from __future__ import annotations

import json
from dataclasses import asdict

import cv2
import numpy as np

from wire_detection.benchmark.experiment_harness import (
    build_binary_masks,
    build_component_mask,
    crop_to_roi,
    normalize_image,
)
from wire_detection.benchmark.join_eval_134 import CFG, detect_wires
from wire_detection.core.join_strategies import (
    make_pins,
    make_pins_junction_aware,
    run_strategy,
)

STRATEGY = "scale_completion"


def _components(items):
    """JSON components -> the pipeline's (cls, 4 int vertices, int AABB) tuples."""
    comps = []
    for c in items:
        poly = [(int(x), int(y)) for x, y in c["poly"]]
        xs = [p[0] for p in poly]
        ys = [p[1] for p in poly]
        comps.append((int(c["cls"]), poly, (min(xs), min(ys), max(xs), max(ys))))
    return comps


def _gray(buf, w, h):
    return np.frombuffer(bytes(buf), dtype=np.uint8).reshape((h, w)).copy()


def _png(a):
    ok, enc = cv2.imencode(".png", a)
    if not ok:
        raise RuntimeError("PNG encoding failed")
    return enc.tobytes()


def extract(gray_buf, w, h, components_json):
    """Wire extraction on the user-confirmed components. Returns JSON and stage PNGs."""
    gray = _gray(gray_buf, w, h)
    # A box drawn or detected wholly outside the frame has no pixels to occlude, and
    # OpenCV aborts on the empty region (fatal under Pyodide). Benchmark inputs never
    # have one, so dropping them leaves the paper's path unchanged.
    def inside(poly):
        xs, ys = [p[0] for p in poly], [p[1] for p in poly]
        return max(xs) > 0 and max(ys) > 0 and min(xs) < w and min(ys) < h
    comps = _components([c for c in json.loads(components_json) if inside(c["poly"])])
    wires = detect_wires(gray, comps)
    occluded = build_component_mask(gray, comps, CFG.occlusion_margin)
    if comps:
        cropped, ox, oy = crop_to_roi(occluded, comps, CFG.crop_padding)
    else:
        cropped, ox, oy = occluded, 0, 0
    closed = build_binary_masks(normalize_image(cropped, CFG.normalize_mode), CFG)[0]
    out = {
        "wires": [[[float(x), float(y)] for x, y in wire] for wire in wires],
        "closed_origin": [int(ox), int(oy)],
    }
    return json.dumps(out), _png(occluded), _png(closed)


def join(wires_json, components_json):
    """Endpoint-graph join with degree-budget completion on the confirmed wires."""
    wires = [((float(a[0]), float(a[1])), (float(b[0]), float(b[1])))
             for a, b in json.loads(wires_json)]
    comps = _components(json.loads(components_json))
    pins, netlist = run_strategy(
        STRATEGY, wires, comps,
        std_pins=make_pins(wires, comps),
        junc_pins=make_pins_junction_aware(wires, comps),
    )
    return json.dumps({
        "strategy": STRATEGY,
        "pins": [asdict(p) for p in pins],
        "nodes": [asdict(n) for n in netlist.nodes],
    })


# ── Image intake and detector pre/post-processing ──────────────────────────────
# Uploaded photos follow the paper's held-out protocol: EXIF-corrected, long side
# resized to 1024 px with INTER_AREA. Detector input mirrors Ultralytics LetterBox
# (centered, pad 114, INTER_LINEAR) at the training imgsz of 1024, and detections
# are filtered at the deployment threshold 0.5 used for the end-to-end result.
LONG_SIDE = 1024
MAX_PIXELS = 40_000_000  # larger decodes can exhaust WebAssembly memory
DET_SIZE = 1024
DET_CONF = 0.5
# Detector class names -> benchmark (CGHD) class ids, as detected_boxes_eval.py.
MODEL_NAMES = ["resistor", "terminal", "crossover", "capacitor", "diode", "transistor",
               "switch", "inductor", "voltage_source", "text", "junction", "gnd", "vss",
               "integrated_circuit", "operational_amplifier", "other"]
MODEL_TO_GT = {"resistor": 37, "capacitor": 4, "diode": 8, "transistor": 47, "inductor": 14,
               "voltage_source": 55, "integrated_circuit": 16, "operational_amplifier": 28,
               "other": 51, "gnd": 13, "text": 44, "junction": 19, "terminal": 43,
               "switch": 42, "vss": 56, "crossover": 5}

_state = {}


def load_image(file_buf, resize=True):
    """Load an image as the paper's held-out evaluation does and keep it for later stages.

    Wires: cv2 grayscale decode (EXIF-corrected), long side resized to 1024 px with
    INTER_AREA, also when smaller (cghd_eval.py). Detector: the full-resolution colour
    original, with boxes mapped into the working frame (e2e_detected.py, "orig" arm).
    `resize=False` keeps the frame as is, for the benchmark examples, which the paper
    ran at their own size. Transparent pixels are flattened onto white, so a drawing
    exported with a transparent background keeps dark strokes on a light page; opaque
    images take the unchanged decode path.
    Returns JSON {width, height, original_width, original_height, resized} and a PNG of
    the working frame, so overlays are drawn on exactly the pixels the pipeline sees."""
    raw = np.frombuffer(bytes(file_buf), dtype=np.uint8)
    rgba = cv2.imdecode(raw, cv2.IMREAD_UNCHANGED) if raw[:4].tobytes() == b"\x89PNG" else None
    if rgba is not None and rgba.ndim == 3 and rgba.shape[2] == 4 and rgba[:, :, 3].min() < 255:
        a = rgba[:, :, 3:4].astype(np.float32) / 255.0
        bgr = np.clip(rgba[:, :, :3] * a + 255.0 * (1.0 - a) + 0.5, 0, 255).astype(np.uint8)
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    else:
        bgr = cv2.imdecode(raw, cv2.IMREAD_COLOR)
        gray = cv2.imdecode(raw, cv2.IMREAD_GRAYSCALE)
    if bgr is None or gray is None:
        raise ValueError("The file could not be decoded as an image.")
    if bgr.shape[0] * bgr.shape[1] > MAX_PIXELS:
        raise ValueError("The image is larger than 40 megapixels. Resize it and try again.")
    H, W = gray.shape
    w, h = W, H
    view = bgr
    if resize:
        s = LONG_SIDE / max(W, H)
        w, h = int(round(W * s)), int(round(H * s))
        if min(w, h) < 32:
            raise ValueError("The image is too narrow to process. Crop it closer to the drawing.")
        gray = cv2.resize(gray, (w, h), interpolation=cv2.INTER_AREA)
        view = cv2.resize(bgr, (w, h), interpolation=cv2.INTER_AREA)
    _state.update(bgr=bgr, gray=gray, frame_scale=(w / W, h / H), geometry=None)
    meta = {"width": w, "height": h, "original_width": W, "original_height": H,
            "resized": (w, h) != (W, H)}
    return json.dumps(meta), _png(view)


def load_detector_source(file_buf, geometry_json):
    """Detect on a different image than the working frame: the original photograph behind a
    benchmark example, as the paper's end-to-end arm does (e2e_detected.py, "orig"). Boxes
    are mapped into the benchmark frame with that image's stored geometry (map_point)."""
    raw = np.frombuffer(bytes(file_buf), dtype=np.uint8)
    bgr = cv2.imdecode(raw, cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError("The original photograph could not be decoded.")
    g = json.loads(geometry_json)
    if (bgr.shape[1], bgr.shape[0]) != (g["W"], g["H"]):
        raise ValueError("The original photograph does not match its stored geometry.")
    _state.update(bgr=bgr, geometry=g)


_SWAP = ("transpose", "rot90cw", "rot90ccw", "antitranspose")


def _map_point(g, x, y):
    """e2e_detected.map_point: dihedral transform, stretch to the benchmark frame, affine."""
    W, H, t = g["W"], g["H"], g["transform"]
    x1, y1 = {
        "id": (x, y), "fliplr": (W - x, y), "flipud": (x, H - y), "rot180": (W - x, H - y),
        "transpose": (y, x), "rot90cw": (H - y, x), "rot90ccw": (y, W - x),
        "antitranspose": (H - y, W - x),
    }[t]
    W1, H1 = (H, W) if t in _SWAP else (W, H)
    x2, y2 = x1 * g["bench_w"] / W1, y1 * g["bench_h"] / H1
    M = g["Minv"]
    return M[0][0] * x2 + M[0][1] * y2 + M[0][2], M[1][0] * x2 + M[1][1] * y2 + M[1][2]


def detector_input():
    """Float32 NCHW RGB tensor in [0, 1], letterboxed for DET_SIZE. Returns (bytes, h, w)."""
    img = _state["bgr"]
    h, w = img.shape[:2]
    r = min(DET_SIZE / h, DET_SIZE / w)
    nw, nh = round(w * r), round(h * r)
    # Minimum rectangle (stride 32), as Ultralytics uses for the PyTorch checkpoint
    # in the paper's evaluation; the ONNX export has dynamic height and width.
    dw, dh = ((DET_SIZE - nw) % 32) / 2, ((DET_SIZE - nh) % 32) / 2
    top, bottom = round(dh - 0.1), round(dh + 0.1)
    left, right = round(dw - 0.1), round(dw + 0.1)
    if (w, h) != (nw, nh):
        img = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    img = cv2.copyMakeBorder(img, top, bottom, left, right, cv2.BORDER_CONSTANT,
                             value=(114, 114, 114))
    _state["letterbox"] = (r, left, top, w, h)
    chw = np.ascontiguousarray(img[:, :, ::-1].transpose(2, 0, 1), dtype=np.float32) / 255.0
    return chw.tobytes(), int(chw.shape[1]), int(chw.shape[2])


def decode_detections(out_buf, n, conf=DET_CONF):
    """End-to-end YOLO26-OBB output rows (cx, cy, w, h, score, class, angle) -> components."""
    rows = np.frombuffer(bytes(out_buf), dtype=np.float32).reshape((n, 7))
    r, left, top, w, h = _state["letterbox"]
    fx, fy = _state["frame_scale"]
    comps = []
    for cx, cy, bw, bh, score, cls, ang in rows:
        if score < conf:
            continue
        cx, cy = (cx - left) / r, (cy - top) / r
        bw, bh = bw / r, bh / r
        c, s = np.cos(ang), np.sin(ang)
        vx, vy = (bw / 2 * c, bw / 2 * s), (-bh / 2 * s, bh / 2 * c)
        pts = [(cx + vx[0] + vy[0], cy + vx[1] + vy[1]), (cx + vx[0] - vy[0], cy + vx[1] - vy[1]),
               (cx - vx[0] - vy[0], cy - vx[1] - vy[1]), (cx - vx[0] + vy[0], cy - vx[1] + vy[1])]
        g = _state.get("geometry")
        if g:
            # Integer vertices, as to_comps in the paper's end-to-end evaluation.
            pts = [tuple(int(v) for v in _map_point(g, float(x), float(y))) for x, y in pts]
        else:
            pts = [(x * fx, y * fy) for x, y in pts]
        name = MODEL_NAMES[int(cls)]
        comps.append({"cls": MODEL_TO_GT[name], "model_class": name,
                      "score": round(float(score), 4),
                      "poly": [[float(x), float(y)] for x, y in pts]})
    return json.dumps(comps)


def extract_current(components_json):
    """Wire extraction on the working frame loaded by load_image."""
    gray = _state["gray"]
    h, w = gray.shape
    return extract(gray.tobytes(), w, h, components_json)


# ── Metadata and scoring ───────────────────────────────────────────────────────
def info():
    """Class names, the detector's merged classes and the pipeline settings."""
    from wire_detection.core.component_classes import COMPONENT_TYPES
    return json.dumps({
        "component_types": {str(k): v for k, v in COMPONENT_TYPES.items()},
        "model_classes": [{"name": n, "cls": MODEL_TO_GT[n]} for n in MODEL_NAMES],
        "config": {"wires": CFG.name, "join": STRATEGY, "detector_conf": DET_CONF,
                   "detector_imgsz": DET_SIZE, "upload_long_side": LONG_SIDE},
    })


def electrical(components_json):
    """Indices scored by the benchmark: SPICE-active parts (R/C/L/V/D/Q/U)."""
    from wire_detection.benchmark.build_net_gt import electrical_indices
    return json.dumps(electrical_indices(_components(json.loads(components_json))))


def score(nets_json, reference_json, keep_json):
    """Component-pair precision/recall/F1 of component-level nets against reference
    nets, with the benchmark's own pair construction and prf()."""
    from itertools import combinations
    from wire_detection.benchmark.join_eval_real_f1 import gt_pairs, prf
    keep = set(json.loads(keep_json))
    got = set()
    for members in json.loads(nets_json):
        got.update(combinations(sorted({int(m) for m in members if int(m) in keep}), 2))
    gt = gt_pairs(json.loads(reference_json), keep)
    p, r, f1 = prf(gt, got)
    tp = len(gt & got)
    return json.dumps({"precision": p, "recall": r, "f1": f1,
                       "tp": tp, "fp": len(got) - tp, "fn": len(gt) - tp})
