r"""Build honest static examples from identity-matched local benchmark images.

Run with the existing research environment, without downloading anything:
  ..\circuit-digitization\.venv\Scripts\python.exe -B demo/scripts/extract_examples.py
Use --data-repo to select another local checkout containing roboflow_test2.
"""
from __future__ import annotations

import argparse
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import shutil
import sys

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "demo/public/examples"
sys.path.insert(0, str(REPO))

CASES = (
    ("C5_D1_P1_jpg", "Simple two-resistor loop"),
    ("C29_D2_P4_jpg", "Bridge rectifier with switched load"),
    ("C84_D2_P1_jpg", "Dense transistor circuit on paper"),
)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def text_digest(path):
    """Line-ending-independent hash for text sources (CRLF checkouts hash like LF)."""
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def project_nodes(nodes, electrical):
    """Component-only projection; retain singleton nets, do not merge nodes."""
    result = []
    for node in nodes:
        members = sorted({p["component_idx"] for p in node["pins"]} & electrical)
        if members:
            result.append({"id": f"net-{node['node_id']}",
                           "members": [f"c{i}" for i in members]})
    return result


def same_memberships(predicted, reference):
    """Ignore arbitrary net IDs/order, but retain duplicate member groups."""
    return sorted(tuple(sorted(n["members"])) for n in predicted) == sorted(
        tuple(sorted(n["members"])) for n in reference)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-repo", type=Path, default=REPO.parent / "circuit-digitization")
    args = parser.parse_args()
    # Imports deliberately happen only for generation, not for static validation.
    import cv2
    from wire_detection.benchmark.build_net_gt import parse_components
    from wire_detection.benchmark.join_eval_134 import CFG, detect_wires
    from wire_detection.benchmark.experiment_harness import (
        build_component_mask, crop_to_roi, normalize_image, sauvola_binary, build_binary_masks,
    )
    from wire_detection.core.component_classes import COMPONENT_TYPES
    from wire_detection.core.join_strategies import (
        make_pins, make_pins_junction_aware, run_strategy,
    )

    metadata_path = REPO / "docs/research/experiments/revision2/per_image_inputs_n31.json"
    reference_path = REPO / "ground_truth/real_nets_verified.json"
    metadata = json.loads(metadata_path.read_text())["images"]
    references = json.loads(reference_path.read_text())
    OUT.mkdir(parents=True, exist_ok=True)
    examples, audit = [], []
    for stem, title in CASES:
        rec = metadata[stem]
        label = REPO / "ground_truth/component_labels" / f"{stem}.txt"
        matches = list((args.data_repo / "roboflow_test2").glob(f"*/labels/{rec['hdc_label']}"))
        if len(matches) != 1:
            raise RuntimeError(f"{stem}: expected exactly one recorded identity label, got {matches}")
        paired_label = matches[0]
        if paired_label.read_text() != label.read_text():
            raise RuntimeError(f"{stem}: paired label differs from committed benchmark annotation")
        image = paired_label.parent.parent / "images" / paired_label.with_suffix(".jpg").name
        gray = cv2.imread(str(image), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            raise RuntimeError(f"Missing clean image: {image}")
        h, w = gray.shape
        if [w, h] != rec["img_wh"]:
            raise RuntimeError(f"{stem}: recorded coordinate dimensions do not match image")
        components = parse_components(label.read_text(), w, h)
        if len(components) != references[stem]["n_components"]:
            raise RuntimeError(f"{stem}: component order/count mismatch")

        # No reference nets or reference wires enter either prediction function.
        wires = detect_wires(gray, components)
        pins, netlist = run_strategy(
            "scale_completion", wires, components,
            std_pins=make_pins(wires, components),
            junc_pins=make_pins_junction_aware(wires, components),
        )
        raw = {
            "strategy": "scale_completion", "config": asdict(CFG),
            "wires": [[[float(x), float(y)] for x, y in wire] for wire in wires],
            "pins": [asdict(pin) for pin in pins],
            "nodes": [asdict(node) for node in netlist.nodes],
            "pin_to_node": [{"component": ci, "pin": pin, "node": node}
                            for (ci, pin), node in netlist.pin_to_node.items()],
        }
        electrical = set(references[stem]["electrical_idxs"])
        name = stem.removesuffix("_jpg").lower().replace("_", "-")
        occluded = build_component_mask(gray, components, CFG.occlusion_margin)
        cropped, ox, oy = crop_to_roi(occluded, components, CFG.crop_padding)
        normalized = normalize_image(cropped, CFG.normalize_mode)
        assert CFG.threshold_method == "sauvola" and not CFG.fallback_ks
        assert not CFG.extra_threshold_methods and CFG.dual_threshold_k is None
        assert not CFG.threshold_union_with_clahe
        threshold = sauvola_binary(normalized, CFG.sauvola_k, CFG.sauvola_window)
        masks = build_binary_masks(normalized, CFG)
        assert len(masks) == 1
        stages = {}
        for stage, pixels, origin, description in (
            ("occluded", occluded, [0, 0], "Full-frame local-median component occlusion"),
            ("threshold", threshold, [ox, oy], "Native ROI Sauvola binary, before close; white foreground"),
            ("closed", masks[0], [ox, oy], "Native ROI threshold plus morphological close, actual extraction mask"),
        ):
            path = OUT / f"{name}.{stage}.png"
            if not cv2.imwrite(str(path), pixels):
                raise RuntimeError(f"Failed to save preprocessing stage: {path}")
            assert (cv2.imread(str(path), cv2.IMREAD_GRAYSCALE) == pixels).all()
            stages[stage] = {"image": f"examples/{path.name}", "sha256": digest(path),
                             "width": pixels.shape[1], "height": pixels.shape[0],
                             "origin_in_image": origin, "description": description}
        shutil.copyfile(image, OUT / f"{name}.jpg")
        shutil.copyfile(label, OUT / f"{name}.annotations.txt")
        write_json(OUT / f"{name}.raw.json", raw)
        write_json(OUT / f"{name}.reference.json", references[stem])
        example = {
            "id": name, "title": title, "image": f"examples/{name}.jpg",
            "preprocessed": f"examples/{name}.occluded.png",
            "width": w, "height": h,
            "provenance": (
                "Clean CGHD-1152-derived Roboflow benchmark image (not a GT overlay). "
                "Component boxes/labels are dataset annotations, NOT detector predictions. "
                "Wires and nets are fresh, uncorrected CPU pipeline predictions using those "
                "annotations (best_candidate_v4 / scale_completion), NOT end-to-end detection. "
                "Reference nets are separate human-verified annotations. Coordinates use the "
                f"paired {w}x{h} image; ROI offsets restored. See ATTRIBUTION.md and {name}.raw.json."
            ),
            "components": [{"id": f"c{i}", "label": COMPONENT_TYPES.get(cls, f"class-{cls}"),
                            "bbox": [x1, y1, x2 - x1, y2 - y1]}
                           for i, (cls, vertices, (x1, y1, x2, y2)) in enumerate(components)],
            "wires": [{"id": f"w{i}", "a": a, "b": b}
                      for i, (a, b) in enumerate(raw["wires"])],
            "nets": project_nodes(raw["nodes"], electrical),
            "referenceNets": [
                {"id": f"reference-{i}",
                 "members": [f"c{ci}" for ci in sorted({int(p[0]) for p in net} & electrical)]}
                for i, net in enumerate(references[stem]["nets"])
            ],
        }
        examples.append(example)
        audit.append({
            "id": name, "benchmark_id": stem,
            "image_source": image.relative_to(args.data_repo.resolve()).as_posix(),
            "image_sha256": digest(image), "image_contains_embedded_gt": False,
            "paired_label": rec["hdc_label"], "paired_label_equals_committed": True,
            "annotation_source": label.relative_to(REPO).as_posix(),
            "annotation_sha256": text_digest(label), "coordinate_dimensions": [w, h],
            "coordinate_transform": "None beyond benchmark's existing resize/orientation. "
                "parse_components int(normalized vertex * dimension), then OBB -> AABB. "
                "detect_wires restores crop origin to every endpoint.",
            "components_kind": "ground-truth annotations, not model detections",
            "wires_kind": "fresh raw CPU predictions conditioned on annotated components",
            "nets_kind": "fresh raw CPU scale_completion nodes; electrical-component projection",
            "reference_kind": "separate human-verified pin-level reference; component projection",
            "electrical_indices": sorted(electrical),
            "preprocessing_stages": stages,
            "projected_memberships_match_reference": same_memberships(
                example["nets"], example["referenceNets"]),
            "component_projection_warning": "Members omit pin identities; one component may belong "
                "to several nets. Empty non-electrical nodes are omitted; singletons retained. "
                "Full raw nodes/pins and reference pins are preserved in separate sidecars.",
        })
        print(f"{name}: {len(components)} annotated components, {len(wires)} raw wires, "
              f"{len(example['nets'])} projected raw nets, {len(example['referenceNets'])} reference nets; "
              f"projected memberships match={audit[-1]['projected_memberships_match_reference']}")

    write_json(OUT / "index.json", examples)
    sources = ["wire_detection/benchmark/join_eval_134.py",
               "wire_detection/benchmark/experiment_harness.py",
               "wire_detection/benchmark/build_net_gt.py",
               "wire_detection/core/join_strategies.py", "wire_detection/core/join_graph.py",
               "wire_detection/core/component_assignment.py", "wire_detection/core/component_classes.py"]
    write_json(OUT / "provenance.json", {
        "stored_results_inspected": {
            "per_image_inputs_n31": "Dimensions, identity filename, statistics only; no pixels or raw geometry.",
            "e2e_detected_n31": "Aggregate evaluation/decomposition; not used as detection geometry.",
            "vlm_clean_rerun_n31_nets": "Stored raw VLM memberships exist; not mixed with fresh pipeline output.",
            "net_gt_ui_overlays": "Embedded GT wire strokes; explicitly excluded as original images.",
            "paper_pipeline_panels": "Composite GT-conditioned illustrations; not used as original images.",
        },
        "limitations": ["No local detector checkpoint or ultralytics: no new component detection.",
                        "Raw-image-to-benchmark transforms are not reconstructed; only exact paired export used.",
                        "Two examples are binary stroke-map exports, one is a photograph; none has GT overlays.",
                        "No confidence scores or simulated electrical values are invented.",
                        "No reference-connectivity-based image selection, snapping, filtering, or prediction repair. "
                        "Display projection uses the benchmark's annotated electrical-component subset."],
        "redistribution_status": "Original CGHD Zenodo record 6385814 lists CC BY 4.0 and credited creators. "
            "Historical Roboflow export terms and complete chain of custody remain unverified. "
            "Attribution is supplied, not certification of redistribution clearance.",
        "pipeline_source_sha256": {p: text_digest(REPO / p) for p in sources},
        "metadata_sha256": text_digest(metadata_path), "reference_sha256": text_digest(reference_path),
        "examples": audit,
    })
    from validate_examples import validate
    validate(OUT)


if __name__ == "__main__":
    main()
