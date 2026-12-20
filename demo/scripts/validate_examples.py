"""Validate the static contract and lossless raw/reference separation (stdlib only)."""
import hashlib
import json
import math
from pathlib import Path
import struct


def validate(root):
    examples = json.loads((root / "index.json").read_text(encoding="utf-8"))
    audit = json.loads((root / "provenance.json").read_text(encoding="utf-8"))
    assert isinstance(examples, list) and len(examples) == 3
    assert len({e["id"] for e in examples}) == 3
    for e, record in zip(examples, audit["examples"]):
        assert e["id"] == record["id"]
        assert isinstance(e["provenance"], str) and "NOT detector predictions" in e["provenance"]
        image = root / Path(e["image"]).name
        assert hashlib.sha256(image.read_bytes()).hexdigest() == record["image_sha256"]
        assert [e["width"], e["height"]] == record["coordinate_dimensions"] == [704, 704]
        assert record["image_contains_embedded_gt"] is False
        stages = record["preprocessing_stages"]
        assert e["preprocessed"] == stages["occluded"]["image"]
        for name, stage in stages.items():
            content = (root / Path(stage["image"]).name).read_bytes()
            assert hashlib.sha256(content).hexdigest() == stage["sha256"]
            assert content[:8] == b"\x89PNG\r\n\x1a\n"
            assert list(struct.unpack(">II", content[16:24])) == [stage["width"], stage["height"]]
            x, y = stage["origin_in_image"]
            assert 0 <= x < x + stage["width"] <= e["width"]
            assert 0 <= y < y + stage["height"] <= e["height"]
        assert stages["occluded"]["origin_in_image"] == [0, 0]
        assert [stages["occluded"][k] for k in ["width", "height"]] == [e["width"], e["height"]]
        assert all(stages["threshold"][k] == stages["closed"][k]
                   for k in ["width", "height", "origin_in_image"])
        annotation = root / f"{e['id']}.annotations.txt"
        assert hashlib.sha256(annotation.read_bytes().replace(b"\r\n", b"\n")).hexdigest() == record["annotation_sha256"]
        ids = {c["id"] for c in e["components"]}
        assert len(ids) == len(e["components"])
        for c, line in zip(e["components"], annotation.read_text().splitlines(), strict=True):
            vertices = list(map(float, line.split()[1:]))
            xs = [int(v * e["width"]) for v in vertices[::2]]
            ys = [int(v * e["height"]) for v in vertices[1::2]]
            assert c["bbox"] == [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]
            x, y, w, h = c["bbox"]
            assert 0 <= x < x + w <= e["width"] and 0 <= y < y + h <= e["height"]
        raw = json.loads((root / f"{e['id']}.raw.json").read_text())
        assert e["wires"] == [{"id": f"w{i}", "a": a, "b": b}
                              for i, (a, b) in enumerate(raw["wires"])]
        assert e["wires"] and e["nets"]
        for wire in e["wires"]:
            for x, y in [wire["a"], wire["b"]]:
                assert math.isfinite(x) and math.isfinite(y)
                assert 0 <= x <= e["width"] and 0 <= y <= e["height"]
        from extract_examples import project_nodes, same_memberships
        keep = set(record["electrical_indices"])
        assert e["nets"] == project_nodes(raw["nodes"], keep)
        reference = json.loads((root / f"{e['id']}.reference.json").read_text())
        expected = [{"id": f"reference-{i}",
                     "members": [f"c{ci}" for ci in sorted({int(p[0]) for p in net} & keep)]}
                    for i, net in enumerate(reference["nets"])]
        assert e["referenceNets"] == expected
        assert record["projected_memberships_match_reference"] == same_memberships(e["nets"], expected)
        for collection in [e["nets"], e["referenceNets"]]:
            assert len({n["id"] for n in collection}) == len(collection)
            assert all(set(n["members"]) <= ids for n in collection)
    assert [r["projected_memberships_match_reference"] for r in audit["examples"]] == [True, False, False]
    print("Validated 3 examples: hashes, coordinates, preprocessing PNGs/ROI origins, raw/reference separation and outcomes.")


if __name__ == "__main__":
    validate(Path(__file__).resolve().parents[1] / "public/examples")
