// Browser detector start on the examples, end to end, against the paper's stored n=31 run
// (docs/research/experiments/revision2/e2e_detected_n31.json, arm "orig@0.5"): the same
// Pyodide decode, wasm ONNX Runtime and decoding as the site. Needs the exported model.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPyodide } from "pyodide";
import * as ort from "onnxruntime-web";
import { PY_PACKAGES } from "../src/pipeline-packages.js";
import * as W from "../src/workflow.js";
import { pairScore } from "../src/metrics.js";
const root = new URL("../public/", import.meta.url);
const rd = (p) => new Uint8Array(readFileSync(new URL(p, root)));
const py = await loadPyodide();
await py.loadPackage(PY_PACKAGES, { messageCallback: () => {} });
py.unpackArchive(rd("py/pipeline.zip"), "zip");
const assist = py.pyimport("assist");
ort.env.wasm.numThreads = 1;
const sess = await ort.InferenceSession.create(rd("models/component-detector.onnx"), { executionProviders: ["wasm"] });
const srcs = JSON.parse(readFileSync(new URL("examples/detector_sources.json", root)));
const run = JSON.parse(readFileSync(new URL("../../docs/research/experiments/revision2/e2e_detected_n31.json", root)));
for (const ex of JSON.parse(readFileSync(new URL("examples/index.json", root)))) {
  assist.load_image(rd(`examples/${ex.id}.jpg`), false);
  assist.load_detector_source(rd(srcs[ex.id].image), JSON.stringify(srcs[ex.id].geometry));
  const [buf, h, w] = assist.detector_input().toJs();
  const o = (await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", new Float32Array(buf.slice().buffer), [1, 3, h, w]) }))[sess.outputNames[0]];
  const dets = JSON.parse(assist.decode_detections(new Uint8Array(o.data.buffer.slice(0)), o.dims[1]));
  const paper = run.per_image[`${ex.id.toUpperCase().replaceAll("-", "_")}_jpg`];
  const comps = dets.map((d, i) => ({ id: `d${i}`, cls: d.cls, poly: d.poly }));
  const [wj] = assist.extract_current(JSON.stringify(comps.map((c) => ({ cls: c.cls, poly: c.poly })))).toJs();
  const wires = JSON.parse(wj).wires;
  const joined = JSON.parse(assist.join(JSON.stringify(wires), JSON.stringify(comps.map((c) => ({ cls: c.cls, poly: c.poly })))));
  const ws = wires.map(([a, b], i) => ({ id: `w${i}`, a, b }));
  const nets = W.netsFromNodes(joined.nodes, comps, ws, []);
  const ref = JSON.parse(readFileSync(new URL(`examples/${ex.id}.reference.json`, root)));
  const lines = readFileSync(new URL(`examples/${ex.id}.annotations.txt`, root), "utf8").trim().split("\n");
  const refComps = lines.map((l, i) => { const p = l.trim().split(/\s+/).map(Number); return { id: `c${i}`, cls: p[0], poly: [0, 2, 4, 6].map((k) => [Math.trunc(p[1 + k] * ex.width), Math.trunc(p[2 + k] * ex.height)]) }; });
  const s = pairScore(W.netsInReferenceIndex(nets, comps, refComps), ref.nets, ref.electrical_idxs);
  const a = paper.arms["orig@0.5"];
  assert.equal(dets.length, paper.conf["0.5"].orig.n_det, `${ex.id}: detection count`);
  assert.equal(wires.length, a.wires, `${ex.id}: wire count`);
  assert.deepEqual([s.tp, s.fp, s.fn], [a.tp, a.fp, a.fn], `${ex.id}: pair counts differ from the paper`);
  console.log(`${ex.id}: dets ${dets.length} (paper ${paper.conf["0.5"].orig.n_det}); wires ${wires.length} (paper ${a.wires}); TP/FP/FN ${s.tp}/${s.fp}/${s.fn} F1 ${s.f1.toFixed(3)} (paper ${a.tp}/${a.fp}/${a.fn} F1 ${a.f1.toFixed(3)})`);
}
