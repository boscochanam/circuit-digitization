// Runs the browser pipeline (Pyodide + repository Python) on the bundled examples
// and requires wires and nets identical to the native CPU outputs in *.raw.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPyodide } from "pyodide";
import { PY_PACKAGES } from "../src/pipeline-packages.js";
import { pairScore } from "../src/metrics.js";

const root = new URL("../public/", import.meta.url);
// Per-image component-pair TP/FP/FN of the deployed join ("full:baseline") in
// docs/research/experiments/revision2/n31_arms.json.
const PAPER_COUNTS = {
  "c5-d1-p1": [3, 0, 0],
  "c29-d2-p4": [13, 2, 4],
  "c84-d2-p1": [25, 0, 8],
};
const examples = JSON.parse(readFileSync(new URL("examples/index.json", root)));
const py = await loadPyodide();
await py.loadPackage(PY_PACKAGES, { messageCallback: () => {} });
py.unpackArchive(new Uint8Array(readFileSync(new URL("py/pipeline.zip", root))), "zip");
const assist = py.pyimport("assist");

for (const ex of examples) {
  const raw = JSON.parse(readFileSync(new URL(`examples/${ex.id}.raw.json`, root)));
  const label = readFileSync(new URL(`examples/${ex.id}.annotations.txt`, root), "utf8");
  const jpg = new Uint8Array(readFileSync(new URL(`examples/${ex.id}.jpg`, root)));
  assist.load_image(jpg, false); // benchmark examples run at their own size
  // Same integer vertices as parse_components in the native extractor.
  const comps = label.trim().split("\n").map((line) => {
    const p = line.trim().split(/\s+/).map(Number);
    const poly = [0, 2, 4, 6].map((i) => [Math.trunc(p[1 + i] * ex.width), Math.trunc(p[2 + i] * ex.height)]);
    return { cls: p[0], poly };
  });
  const [wiresJson] = assist.extract_current(JSON.stringify(comps)).toJs();
  const wires = JSON.parse(wiresJson).wires;
  assert.deepEqual(wires, raw.wires, `${ex.id}: wires differ from native output`);
  const joined = JSON.parse(assist.join(JSON.stringify(wires), JSON.stringify(comps)));
  assert.deepEqual(joined.nodes, raw.nodes, `${ex.id}: nets differ from native output`);
  assert.deepEqual(joined.pins, raw.pins, `${ex.id}: pins differ from native output`);
  const ref = JSON.parse(readFileSync(new URL(`examples/${ex.id}.reference.json`, root)));
  const keep = JSON.parse(assist.electrical(JSON.stringify(comps)));
  assert.deepEqual(keep, ref.electrical_idxs, `${ex.id}: electrical subset differs`);
  const members = joined.nodes.map((n) => n.pins.map((p) => p.component_idx));
  const s = JSON.parse(assist.score(JSON.stringify(members), JSON.stringify(ref.nets), JSON.stringify(keep)));
  assert.deepEqual([s.tp, s.fp, s.fn], PAPER_COUNTS[ex.id], `${ex.id}: pair counts differ from the paper`);
  // The browser's JavaScript mirrors must agree with the repository's Python.
  const js = pairScore(members, ref.nets, keep);
  assert.deepEqual(js, s, `${ex.id}: JS pair score differs from Python`);
  for (let trial = 0; trial < 25; trial++) {
    // Random regroupings, including empty and singleton nets.
    const shuffled = keep.map((k) => [k, Math.floor(((trial + 1) * 7919 * (k + 3)) % 5)]);
    const groups = [0, 1, 2, 3, 4].map((g) => shuffled.filter(([, x]) => x === g).map(([k]) => k));
    const py = JSON.parse(assist.score(JSON.stringify(groups), JSON.stringify(ref.nets), JSON.stringify(keep)));
    assert.deepEqual(pairScore(groups, ref.nets, keep), py, `${ex.id}: JS/Python score mismatch on trial ${trial}`);
  }
  console.log(`${ex.id}: ${wires.length} wires, ${joined.nodes.length} nets identical to native; TP/FP/FN ${s.tp}/${s.fp}/${s.fn} as in the paper`);
}

// Uploads follow cghd_eval.py: the long side becomes 1024 px, also when the image is smaller.
{
  const jpg = new Uint8Array(readFileSync(new URL(`examples/${examples[0].id}.jpg`, root)));
  const meta = JSON.parse(assist.load_image(jpg, true).toJs()[0]);
  assert.equal(Math.max(meta.width, meta.height), 1024, "upload frame is not resized to 1024 px");
  // A component wholly outside the frame must not abort OpenCV (fatal under Pyodide).
  const out = JSON.parse(assist.extract_current(JSON.stringify([{ cls: 37, poly: [[-50, -50], [-10, -50], [-10, -10], [-50, -10]] }])).toJs()[0]);
  assert.ok(Array.isArray(out.wires));
  console.log("Upload resize and out-of-frame component guard behave as intended.");
}
