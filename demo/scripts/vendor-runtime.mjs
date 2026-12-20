// Copies the browser runtime into public/ so the site is self-contained (same origin,
// no third-party CDN at run time): Pyodide core plus exactly the packages the pipeline
// needs, each verified against the SHA-256 in pyodide-lock.json, and ONNX Runtime Web.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PYODIDE_VERSION, PY_PACKAGES } from "../src/pipeline-packages.js";

const demo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pyo = join(demo, "node_modules/pyodide");
const ort = join(demo, "node_modules/onnxruntime-web/dist");
const outPy = join(demo, "public/pyodide");
const outOrt = join(demo, "public/ort");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const installed = JSON.parse(readFileSync(join(pyo, "package.json"))).version;
if (installed !== PYODIDE_VERSION) throw new Error(`pyodide ${installed} installed, ${PYODIDE_VERSION} expected`);
const lock = JSON.parse(readFileSync(join(pyo, "pyodide-lock.json")));
const norm = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
const byName = new Map(Object.entries(lock.packages).map(([k, v]) => [norm(k), v]));
const need = new Set();
const visit = (name) => {
  const pkg = byName.get(norm(name));
  if (!pkg) throw new Error(`Package ${name} is not in pyodide-lock.json`);
  if (need.has(pkg)) return;
  need.add(pkg);
  pkg.depends.forEach(visit);
};
PY_PACKAGES.forEach(visit);

mkdirSync(outPy, { recursive: true });
mkdirSync(outOrt, { recursive: true });
let bytes = 0;
for (const pkg of need) {
  const cached = join(pyo, pkg.file_name);
  let buf = existsSync(cached) ? readFileSync(cached) : null;
  if (!buf || sha(buf) !== pkg.sha256) {
    const url = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/${pkg.file_name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
    if (sha(buf) !== pkg.sha256) throw new Error(`${pkg.file_name}: SHA-256 mismatch`);
    writeFileSync(cached, buf);
  }
  writeFileSync(join(outPy, pkg.file_name), buf);
  bytes += buf.length;
}
for (const f of ["pyodide.mjs", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) {
  copyFileSync(join(pyo, f), join(outPy, f));
  bytes += readFileSync(join(pyo, f)).length;
}
for (const f of ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  copyFileSync(join(ort, f), join(outOrt, f));
  bytes += readFileSync(join(ort, f)).length;
}
console.log(`runtime: ${need.size} Python packages, ${(bytes / 1e6).toFixed(1)} MB in public/pyodide and public/ort`);
