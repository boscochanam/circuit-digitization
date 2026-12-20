// Runs the assisted pipeline off the main thread.
// Python stages execute the repository's own code under Pyodide (see py/assist.py);
// the component detector runs as ONNX in ONNX Runtime Web (WebAssembly, CPU).
// Both runtimes are served from this site (scripts/vendor-runtime.mjs).
import { PY_PACKAGES } from "./pipeline-packages.js";

let pyReady = null;
let detReady = null;
let assist = null;

const progress = (id, text, fraction = null) =>
  self.postMessage({ id, progress: { text, fraction } });

function python(id, base) {
  pyReady ??= (async () => {
    progress(id, "Loading Python runtime");
    const indexURL = new URL("pyodide/", base).href;
    const { loadPyodide } = await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`);
    const py = await loadPyodide({ indexURL });
    progress(id, "Loading OpenCV, NumPy, SciPy and scikit-learn");
    await py.loadPackage(PY_PACKAGES, { messageCallback: () => {} });
    progress(id, "Loading the pipeline code");
    const res = await fetch(new URL("py/pipeline.zip", base));
    if (!res.ok) throw new Error("Pipeline code could not be loaded.");
    py.unpackArchive(new Uint8Array(await res.arrayBuffer()), "zip");
    assist = py.pyimport("assist");
    return py;
  })();
  pyReady.catch(() => (pyReady = null));
  return pyReady;
}

async function cachedFetch(id, url, label) {
  let cache = null;
  try {
    cache = await caches.open("circuit-demo-models-v1");
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch {
    cache = null;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${label} could not be downloaded (${res.status}).`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    progress(
      id,
      `Downloading ${label} (${(got / 1e6).toFixed(0)}${total ? ` of ${(total / 1e6).toFixed(0)}` : ""} MB, once)`,
      total ? got / total : null,
    );
  }
  const bytes = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    bytes.set(c, o);
    o += c.length;
  }
  try {
    await cache?.put(url, new Response(bytes));
  } catch {
    /* Storage full or unavailable: keep working without the cache. */
  }
  return bytes;
}

function detector(id, base, modelUrl) {
  detReady ??= (async () => {
    const ortUrl = new URL("ort/", base).href;
    const ort = await import(/* @vite-ignore */ `${ortUrl}ort.wasm.min.mjs`);
    ort.env.wasm.wasmPaths = ortUrl;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    const bytes = await cachedFetch(id, modelUrl, "the component detector");
    progress(id, "Starting the component detector");
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    return { ort, session };
  })();
  detReady.catch(() => (detReady = null));
  return detReady;
}

const json = (s) => JSON.parse(s);

const handlers = {
  async init({ base }, id) {
    await python(id, base);
    return json(assist.info());
  },
  async loadImage({ base, bytes, resize = true }, id) {
    await python(id, base);
    progress(id, "Reading the image");
    const [meta, png] = assist.load_image(bytes, resize).toJs();
    return { meta: json(meta), png: png.slice() };
  },
  async detectorSource({ base, bytes, geometry }, id) {
    await python(id, base);
    progress(id, "Reading the original photograph");
    assist.load_detector_source(bytes, JSON.stringify(geometry));
    return true;
  },
  async detect({ base, modelUrl }, id) {
    await python(id, base);
    const { ort, session } = await detector(id, base, modelUrl);
    progress(id, "Detecting components");
    const [buf, h, w] = assist.detector_input().toJs();
    const input = new ort.Tensor("float32", new Float32Array(buf.slice().buffer), [1, 3, h, w]);
    const out = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
    const rows = out.dims[1];
    return json(assist.decode_detections(new Uint8Array(out.data.buffer.slice(0)), rows));
  },
  async extract({ base, components }, id) {
    await python(id, base);
    progress(id, "Extracting wires");
    const [out, occluded, closed] = assist.extract_current(JSON.stringify(components)).toJs();
    return { ...json(out), occluded: occluded.slice(), closed: closed.slice() };
  },
  async join({ base, wires, components }, id) {
    await python(id, base);
    progress(id, "Joining wire endpoints into nets");
    return json(assist.join(JSON.stringify(wires), JSON.stringify(components)));
  },
};

self.onmessage = async ({ data: { id, type, payload } }) => {
  try {
    const result = await handlers[type](payload, id);
    const transfer = [result?.png, result?.occluded, result?.closed]
      .filter((b) => b instanceof Uint8Array)
      .map((b) => b.buffer);
    self.postMessage({ id, result }, transfer);
  } catch (e) {
    const text = String(e?.message ?? e);
    // After a fatal error (e.g. an OpenCV abort) Pyodide cannot be used again;
    // the page starts a fresh worker for the next request.
    const fatal = /fatal error/i.test(text);
    const message = fatal
      ? "The pipeline stopped on this input and was restarted. Try a different image or fewer edits."
      : text.split("\n").filter(Boolean).at(-1) || "Pipeline error";
    self.postMessage({ id, error: message, fatal });
  }
};
