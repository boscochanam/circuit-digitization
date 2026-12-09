// Promise wrapper around the pipeline worker. One request runs at a time.
const base = new URL(import.meta.env.BASE_URL, location.href).href;
export const MODEL_URL = new URL("models/component-detector.onnx", base).href;

let worker = null;
let next = 0;
const pending = new Map();
let chain = Promise.resolve();
let onReset = () => {};
/** Called when the worker is replaced, so callers know its loaded image is gone. */
export const onWorkerReset = (fn) => (onReset = fn);

function stop() {
  worker?.terminate();
  worker = null;
  onReset();
}

function start() {
  worker = new Worker(new URL("./pipeline.worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    if (data.progress) return p.onProgress?.(data.progress);
    pending.delete(data.id);
    if (data.fatal) stop();
    data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || "Pipeline worker failed."));
    pending.clear();
    stop();
  };
}

export function call(type, payload = {}, onProgress) {
  const run = () =>
    new Promise((resolve, reject) => {
      if (!worker) start();
      const id = ++next;
      pending.set(id, { resolve, reject, onProgress });
      const transfer = payload.bytes instanceof Uint8Array ? [payload.bytes.buffer] : [];
      worker.postMessage({ id, type, payload: { base, ...payload } }, transfer);
    });
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}
