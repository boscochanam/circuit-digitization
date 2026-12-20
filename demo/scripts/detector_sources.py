"""Copy the original CGHD photos behind the bundled examples, with the paper's geometry.

The paper's end-to-end arm (wire_detection/benchmark/revision2/e2e_detected.py, "orig")
runs the detector on the EXIF-corrected original photograph and maps each box into the
704 x 704 benchmark frame: dihedral transform, stretch, then the fitted affine (Minv).
The browser's "Detector" start on an example does the same, so it needs the originals
and those per-image parameters, taken here from the stored n=31 run.

    python demo/scripts/detector_sources.py --cghd ~/cghd_orig/cghd
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from pathlib import Path

from PIL import Image, ImageOps

DEMO = Path(__file__).resolve().parents[1]
REPO = DEMO.parent
RUN = REPO / "docs/research/experiments/revision2/e2e_detected_n31.json"
KEYS = ("W", "H", "bench_w", "bench_h", "transform", "Minv")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cghd", type=Path, required=True, help="local CGHD1152 checkout (drafter_*/images)")
    args = ap.parse_args()
    run = json.loads(RUN.read_text())["per_image"]
    examples = json.loads((DEMO / "public/examples/index.json").read_text())
    out = {}
    for ex in examples:
        g = run[f"{ex['id'].upper().replace('-', '_')}_jpg"]["geometry"]
        src = next(args.cghd.glob(f"drafter_*/images/{g['stem']}.jpg"))
        w, h = ImageOps.exif_transpose(Image.open(src)).size
        assert (w, h) == (g["W"], g["H"]), (src, (w, h), (g["W"], g["H"]))
        dst = DEMO / f"public/examples/{ex['id']}.original.jpg"
        shutil.copyfile(src, dst)
        out[ex["id"]] = {
            "image": f"examples/{dst.name}",
            "source": f"CGHD1152 {src.parent.parent.name}/images/{src.name} (unmodified)",
            "sha256": hashlib.sha256(dst.read_bytes()).hexdigest(),
            "geometry": {k: g[k] for k in KEYS},
            "geometry_source": f"{RUN.relative_to(REPO)} per_image.{g['stem']}_jpg.geometry",
        }
    path = DEMO / "public/examples/detector_sources.json"
    path.write_text(json.dumps(out, indent=2) + "\n")
    print(f"wrote {path.relative_to(REPO)} and {len(out)} originals")


if __name__ == "__main__":
    main()
