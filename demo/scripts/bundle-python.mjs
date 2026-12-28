// Packs the pipeline modules the browser needs into public/py/pipeline.zip.
// The zip is generated from the repository sources at build time and never committed,
// so the browser always runs the same code as the paper's evaluation scripts.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const demo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(demo, "..");
const pkg = (dir) =>
  readdirSync(join(repo, dir))
    .filter((f) => f.endsWith(".py"))
    .map((f) => join(dir, f));
const files = [
  ...pkg("wire_detection/core"),
  ...pkg("wire_detection/sdg"),
  ...[
    "__init__.py",
    "experiment_harness.py",
    "reference_pipeline.py",
    "join_eval_134.py",
    "build_net_gt.py",
    "join_eval_real_f1.py",
  ].map((f) => join("wire_detection/benchmark", f)),
];
const entries = Object.fromEntries(
  files.map((f) => [f.split("\\").join("/"), readFileSync(join(repo, f))]),
);
// Numba does not run in the browser: use the uncompiled originals (v1.1.0 code, same results).
for (const f of [
  "core/completion.py",
  "core/join_graph.py",
  "core/netlist.py",
  "benchmark/experiment_harness.py",
])
  entries[`wire_detection/${f}`] = readFileSync(join(demo, "py/uncompiled/wire_detection", f));
delete entries["wire_detection/core/wire_fast.py"];
entries["assist.py"] = readFileSync(join(demo, "py/assist.py"));
// Import-only stand-in; see py/stubs/skimage/__init__.py.
for (const f of ["__init__.py", "morphology.py"])
  entries[`skimage/${f}`] = readFileSync(join(demo, "py/stubs/skimage", f));
// Fixed mtime keeps the archive byte-identical across builds.
const zip = zipSync(entries, { level: 9, mtime: new Date("2026-01-01T00:00:00Z") });
mkdirSync(join(demo, "public/py"), { recursive: true });
writeFileSync(join(demo, "public/py/pipeline.zip"), zip);
// Class names for the UI, parsed from the single source of truth
// (wire_detection/core/component_classes.py).
const classesPy = readFileSync(join(repo, "wire_detection/core/component_classes.py"), "utf8");
const block = classesPy.match(/^COMPONENT_TYPES[^=]*=\s*[{]([\s\S]*?)^[}]/m);
if (!block) throw new Error("COMPONENT_TYPES not found in component_classes.py");
const types = Object.fromEntries([...block[1].matchAll(/(\d+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
writeFileSync(join(demo, "public/py/classes.json"), JSON.stringify({ component_types: types }, null, 1) + "\n");
console.log(`pipeline.zip: ${Object.keys(entries).length} files, ${(zip.length / 1024).toFixed(0)} KiB`);
