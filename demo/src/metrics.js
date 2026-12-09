// Mirror of the benchmark's component-pair score (join_eval_real_f1.gt_pairs + prf),
// checked against the Python original by tests/pyodide-equivalence.mjs.
function pairs(groups, keep) {
  const out = new Set();
  for (const g of groups) {
    const m = [...new Set(g.filter((i) => keep.has(i)))].sort((a, b) => a - b);
    for (let i = 0; i < m.length; i++) for (let j = i + 1; j < m.length; j++) out.add(`${m[i]},${m[j]}`);
  }
  return out;
}

/** nets: arrays of reference indices; reference: [[componentIdx, pin], ...] per net. */
export function pairScore(nets, reference, keepList) {
  const keep = new Set(keepList);
  const got = pairs(nets, keep);
  const gt = pairs(reference.map((net) => net.map(([ci]) => Number(ci))), keep);
  if (!gt.size && !got.size) return { precision: 1, recall: 1, f1: 1, tp: 0, fp: 0, fn: 0 };
  const tp = [...gt].filter((p) => got.has(p)).length;
  const precision = got.size ? tp / got.size : gt.size ? 0 : 1;
  const recall = gt.size ? tp / gt.size : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1, tp, fp: got.size - tp, fn: gt.size - tp };
}
