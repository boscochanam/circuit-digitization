import "./style.css";
import { call, MODEL_URL, onWorkerReset } from "./pipeline.js";
import * as W from "./workflow.js";
import { pairScore } from "./metrics.js";

const BASE = import.meta.env.BASE_URL;
const asset = (p) => BASE + String(p).replace(/^\/+/, "");
const $ = (s, root = document) => root.querySelector(s);
const esc = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SVG = "http://www.w3.org/2000/svg";
const NET_COLORS = ["#d1495b", "#2e86ab", "#e09f3e", "#3a7d44", "#8e5bb5", "#00a6a6", "#c75b12", "#4361ee", "#9c6644", "#e85d9e"];
const COMMON = [
  "resistor", "capacitor-unpolarized", "capacitor-polarized", "inductor", "diode", "diode-LED",
  "transistor-BJT", "transistor-FET", "voltage-DC", "voltage-AC", "voltage-battery", "IC", "opamp",
  "switch", "gnd", "vss", "terminal", "junction", "crossover", "text", "unknown",
];
// Classes that guide the join but are not circuit parts in the exported netlist.
const NON_PART = new Set(["text", "junction", "crossover"]);
const STEP_INFO = {
  source: { n: 1, title: "Source" },
  components: { n: 2, title: "Components" },
  wires: { n: 3, title: "Wires" },
  nets: { n: 4, title: "Connections" },
  export: { n: 5, title: "Export" },
};

let classes = null;
let examples = [];
let provenance = null;
let detectorSources = {};
let session = null;
let step = "source";
let tool = "select";
let selected = null;
let focusNet = null;
let hoverNet = null;
let preview = "corrected";
let visited = new Set();
let layer = "image";
let ghost = false;
let labels = true;
let zoom = 1;
let busy = null;
let imageUrl = null;
let stageImages = null;
let reference = null;
let baseline = null;
let pyImage = null;
let drawClass = 37;
let reviewStart = 0;
let reviewEnd = 0;
let focusCls = null;
let armed = false;

// ── Shell ────────────────────────────────────────────────────────────────────
$("#app").innerHTML = `
<a class="skip" href="#workspace">Skip to workspace</a>
<header class="top">
  <a class="brand" href="${BASE}"><strong>Circuit Digitization</strong><span>Assisted demo</span></a>
  <nav aria-label="Research links">
    <a href="${BASE}">Project page</a>
    <a href="https://doi.org/10.1109/ACCESS.2026.3758721">Paper</a>
    <a href="https://github.com/boscochanam/circuit-digitization">Code</a>
  </nav>
  <button id="theme" class="ghost" type="button" aria-label="Toggle colour theme">Theme</button>
</header>
<ol class="stepper" id="stepper" aria-label="Workflow steps"></ol>
<div class="layout">
  <main class="stage" id="workspace" tabindex="-1">
    <div class="toolbar" id="toolbar"></div>
    <div class="canvas-wrap" id="canvas-wrap">
      <div id="canvas" class="canvas"></div>
      <div id="busy" class="busy" hidden><div><p id="busy-text">Working</p><div class="bar"><span id="busy-bar"></span></div></div></div>
    </div>
    <p class="caption" id="caption"></p>
  </main>
  <aside class="panel" id="panel" aria-live="polite"></aside>
</div>
<div id="status" class="sr-only" role="status" aria-live="polite"></div>`;

const say = (t) => ($("#status").textContent = t);

function setTheme(mode) {
  document.documentElement.dataset.theme = mode;
  try {
    localStorage.setItem("theme", mode);
  } catch {
    /* storage unavailable */
  }
}
try {
  const saved = localStorage.getItem("theme");
  if (saved) document.documentElement.dataset.theme = saved;
} catch {
  /* storage unavailable */
}
$("#theme").onclick = () => {
  const dark =
    document.documentElement.dataset.theme === "dark" ||
    (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
  setTheme(dark ? "light" : "dark");
};

// ── Helpers ──────────────────────────────────────────────────────────────────
const nameOf = (cls) => classes?.component_types[String(cls)] ?? `class ${cls}`;
const items = (k) => session?.[k]?.items ?? [];
const centroid = (poly) => [
  poly.reduce((a, p) => a + p[0], 0) / poly.length,
  poly.reduce((a, p) => a + p[1], 0) / poly.length,
];
const fmt = (v) => (v === null || v === undefined ? "–" : v.toFixed(3));
const pyComps = (list) => list.map((c) => ({ cls: c.cls, poly: c.poly }));
const partIds = (list = items("components")) => list.filter((c) => !NON_PART.has(nameOf(c.cls))).map((c) => c.id);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nonPartCls = () =>
  Object.entries(classes.component_types).filter(([, n]) => NON_PART.has(n)).map(([id]) => Number(id));
// Short on-canvas names; the full class name is in the label's tooltip and the panel.
const SHORT = {
  "capacitor-unpolarized": "cap", "capacitor-polarized": "cap+", "capacitor-adjustable": "var cap",
  "diode-LED": "LED", "diode-zener": "zener", "diode-thyrector": "thyrector", "transistor-BJT": "BJT",
  "transistor-FET": "FET", "transistor-photo": "phototr", "voltage-DC": "V DC", "voltage-AC": "V AC",
  "voltage-battery": "battery", "resistor-adjustable": "pot", "resistor-photo": "LDR", "inductor-ferrite": "ind",
  "IC-NE555": "555", "IC-voltage-reg": "reg", "opamp-schmitt": "schmitt", "probe-current": "I probe",
  "probe-voltage": "V probe",
};
const shortName = (cls) => SHORT[nameOf(cls)] ?? nameOf(cls).replace(/^(\w+)[-_].*$/, "$1");

/** Wire ends that meet nothing: no other wire end nearby and outside every component. */
function danglingEnds() {
  if (!session?.wires) return [];
  const r = 10 * (Math.max(session.source.width, session.source.height) / 700);
  const boxes = items("components").map((c) => W.aabb(c.poly));
  const wires = items("wires");
  const out = [];
  for (const w of wires)
    for (const end of ["a", "b"]) {
      const [x, y] = w[end];
      const nearEnd = wires.some((o) =>
        ["a", "b"].some((e) => !(o.id === w.id && e === end) && Math.hypot(o[e][0] - x, o[e][1] - y) <= r));
      const nearBody = wires.some((o) => {
        if (o.id === w.id) return false;
        const [ax, ay] = o.a, [bx, by] = o.b;
        const L = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L));
        return Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y) <= r;
      });
      const inBox = boxes.some(([x0, y0, x1, y1]) => x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r);
      if (!nearEnd && !nearBody && !inBox) out.push({ id: w.id, end, p: [x, y] });
    }
  return out;
}

async function run(label, fn) {
  busy = { text: label, fraction: null };
  renderBusy();
  try {
    return await fn((p) => {
      busy = p;
      renderBusy();
    });
  } finally {
    busy = null;
    renderBusy();
  }
}
function renderBusy() {
  $("#busy").hidden = !busy;
  // Nothing can change the session while a stage runs on it.
  for (const id of ["#panel", "#stepper", "#toolbar", "#canvas"]) $(id).inert = !!busy;
  if (!busy) return;
  $("#busy-text").textContent = busy.text;
  $("#busy-bar").style.width = busy.fraction === null ? "" : `${Math.round(busy.fraction * 100)}%`;
  $("#busy-bar").classList.toggle("indeterminate", busy.fraction === null);
}

function scoreNow(nets, comps) {
  if (!reference || !nets) return null;
  const mapped = W.netsInReferenceIndex(nets, comps, reference.components);
  return pairScore(mapped, reference.nets, reference.keep);
}

// ── Loading sources ──────────────────────────────────────────────────────────
function parseAnnotations(text, w, h) {
  return text
    .trim()
    .split("\n")
    .map((line, i) => {
      const p = line.trim().split(/\s+/).map(Number);
      // Integer vertices exactly as the benchmark parser (int(x * w)).
      const poly = [0, 2, 4, 6].map((k) => [Math.trunc(p[1 + k] * w), Math.trunc(p[2 + k] * h)]);
      return { id: `c${i}`, cls: p[0], poly, origin: "annotation" };
    });
}

function setImageUrl(url) {
  if (imageUrl?.startsWith("blob:")) URL.revokeObjectURL(imageUrl);
  imageUrl = url;
}
function setStageImages(next) {
  for (const k of ["occluded", "closed"])
    if (stageImages?.[k]?.startsWith("blob:")) URL.revokeObjectURL(stageImages[k]);
  stageImages = next;
}
const blobUrl = (bytes) => URL.createObjectURL(new Blob([bytes], { type: "image/png" }));

let uploadBytes = null; // { key, bytes } of the current upload, to reload after a worker restart
onWorkerReset(() => (pyImage = null));

async function loadIntoPython(bytes, key, onProgress, resize) {
  pyImage = null;
  // The worker takes ownership of the buffer it is sent, so keep our own copy.
  const r = await call("loadImage", { bytes: bytes.slice(), resize }, onProgress);
  pyImage = key;
  return r;
}
async function ensurePyImage(onProgress) {
  if (pyImage === session.source.key) return;
  if (session.source.kind === "upload") {
    if (uploadBytes?.key !== session.source.key) throw new Error("The uploaded image is no longer available. Upload it again.");
    await loadIntoPython(uploadBytes.bytes, session.source.key, onProgress, true);
    return;
  }
  const res = await fetch(asset(session.source.image));
  await loadIntoPython(new Uint8Array(await res.arrayBuffer()), session.source.key, onProgress, false);
}

/** Run the stage on a snapshot and refuse a result whose inputs changed meanwhile. */
function sameInputs(comps, wires) {
  if (items("components") !== comps || (wires && items("wires") !== wires))
    throw new Error("The session changed while the stage ran. Run it again.");
}

async function autoRun(onProgress) {
  const sent = items("components");
  const comps = pyComps(sent);
  const ex = await call("extract", { components: comps }, onProgress);
  const wires = ex.wires.map(([a, b], i) => ({ id: `w${i}`, a, b, origin: "auto" }));
  session = W.withWires(session, wires, sent);
  const joined = await call("join", { wires: ex.wires, components: comps }, onProgress);
  session = W.withJoin(session, joined.nodes, undefined, sent);
  // Applied by the caller only once the whole run has succeeded.
  return { occluded: blobUrl(ex.occluded), closed: blobUrl(ex.closed), origin: ex.closed_origin };
}

function begin(next) {
  session = next;
  selected = null;
  focusNet = null;
  tool = "select";
  layer = "image";
  ghost = false;
  labels = true;
  focusCls = null;
  armed = false;
  visited = new Set(["source", "components"]);
  preview = "corrected";
  zoom = 1;
  step = "components";
  baseline = {
    score: scoreNow(session.nets?.auto, session.components.auto),
    components: session.components.auto.length,
    wires: session.wires?.auto.length ?? 0,
  };
  reviewStart = performance.now();
  reviewEnd = 0;
  render();
  $("#workspace").focus({ preventScroll: true });
}

async function openExample(ex, start) {
  try {
    const [label, raw, ref] = await Promise.all([
      fetch(asset(`examples/${ex.id}.annotations.txt`)).then((r) => r.text()),
      fetch(asset(`examples/${ex.id}.raw.json`)).then((r) => r.json()),
      fetch(asset(`examples/${ex.id}.reference.json`)).then((r) => r.json()),
    ]);
    const annotated = parseAnnotations(label, ex.width, ex.height);
    const nextRef = { nets: ref.nets, keep: ref.electrical_idxs, components: annotated };
    const source = {
      kind: "example", key: `example:${ex.id}`, id: ex.id, title: ex.title, image: ex.image,
      width: ex.width, height: ex.height, start,
    };
    if (start === "annotations") {
      // Precomputed by the same code the browser runs (tests/pyodide-equivalence.mjs).
      const stages = provenance?.examples.find((e) => e.id === ex.id)?.preprocessing_stages;
      setStageImages({
        occluded: asset(`examples/${ex.id}.occluded.png`),
        closed: asset(`examples/${ex.id}.closed.png`),
        origin: stages?.closed.origin_in_image ?? [0, 0],
      });
      const wires = raw.wires.map(([a, b], i) => ({ id: `w${i}`, a, b, origin: "auto" }));
      reference = nextRef;
      setImageUrl(asset(ex.image));
      begin(W.createSession({ source, components: annotated, wires, nodes: raw.nodes, nonPart: nonPartCls(), renumber: true }));
      return;
    }
    const prev = session;
    let next = null;
    let stage = null;
    try {
      await run("Preparing", async (p) => {
        const bytes = new Uint8Array(await (await fetch(asset(ex.image))).arrayBuffer());
        await loadIntoPython(bytes, source.key, p, false);
        // As the paper's end-to-end arm: detect on the original photograph, then map the
        // boxes into this benchmark frame. The bundled copy is a squashed 704 px export.
        const src = detectorSources[ex.id];
        if (src) {
          const orig = new Uint8Array(await (await fetch(asset(src.image))).arrayBuffer());
          await call("detectorSource", { bytes: orig, geometry: src.geometry }, p);
        }
        const dets = await call("detect", { modelUrl: MODEL_URL }, p);
        const comps = dets.map((d, i) => ({ id: `d${i}`, cls: d.cls, poly: d.poly, score: d.score, origin: "detector" }));
        session = W.createSession({ source, components: comps, nonPart: nonPartCls(), renumber: true });
        stage = await autoRun(p);
        next = session;
      });
    } finally {
      session = prev; // unchanged unless the whole run succeeded
    }
    reference = nextRef;
    setImageUrl(asset(ex.image));
    setStageImages(stage);
    begin(next);
  } catch (e) {
    say(e.message);
    showError(e.message);
  }
}

/** Pixel size from the browser's own decoder, to refuse very large images before Python. */
function imageSize(file) {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
    img.onerror = () => resolve(null);
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

async function openUpload(file) {
  if (!file) return;
  if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > 25 * 1024 * 1024) {
    showError("Choose a PNG or JPEG image under 25 MB.");
    return;
  }
  const size = await imageSize(file);
  if (!size) return showError("The file could not be decoded as an image.");
  if (size[0] * size[1] > 40e6) return showError("The image is larger than 40 megapixels. Resize it and try again.");
  const prev = session;
  let next = null;
  let png = null;
  let stage = null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const key = `upload:${file.name}:${file.size}:${file.lastModified}`;
  try {
    await run("Preparing", async (p) => {
      const loaded = await loadIntoPython(bytes, key, p, true);
      png = loaded.png;
      const meta = loaded.meta;
      const source = {
        kind: "upload", key, title: file.name, width: meta.width, height: meta.height, start: "detector",
        original: [meta.original_width, meta.original_height], resized: meta.resized,
      };
      const dets = await call("detect", { modelUrl: MODEL_URL }, p);
      const comps = dets.map((d, i) => ({ id: `d${i}`, cls: d.cls, poly: d.poly, score: d.score, origin: "detector" }));
      session = W.createSession({ source, components: comps, nonPart: nonPartCls(), renumber: true });
      stage = await autoRun(p);
      next = session;
    });
  } catch (e) {
    session = prev;
    showError(e.message);
    return;
  }
  reference = null;
  uploadBytes = { key, bytes };
  setImageUrl(blobUrl(png));
  setStageImages(stage);
  begin(next);
}

function showError(message) {
  const box = $("#error");
  if (box) {
    box.textContent = message;
    box.hidden = false;
  }
  say(message);
}

// ── Step transitions ─────────────────────────────────────────────────────────
async function goTo(target) {
  if (target === step) return;
  const order = ["source", "components", "wires", "nets", "export"];
  if (order.indexOf(target) > order.indexOf("components") && !session) return;
  try {
    // Edits on the current layers (not ones a re-run already replaced).
    const live = W.corrections({ ...session, prior: undefined });
    const wireEdits = session.wires ? live.wires.added + live.wires.removed + live.wires.changed : 0;
    const netEdits = session.nets ? live.nets.added + live.nets.membership : 0;
    if (["wires", "nets", "export"].includes(target) && W.wiresStale(session)) {
      const lost = [wireEdits && "wire", netEdits && "connection"].filter(Boolean);
      if (lost.length && !confirm(`Your components changed, so wires are extracted again and nets re-joined. Your ${lost.join(" and ")} corrections will be replaced (they stay in the correction log). Continue?`))
        return;
      await run("Extracting wires", async (p) => {
        await ensurePyImage(p);
        const sent = items("components");
        const ex = await call("extract", { components: pyComps(sent) }, p);
        sameInputs(sent);
        setStageImages({ occluded: blobUrl(ex.occluded), closed: blobUrl(ex.closed), origin: ex.closed_origin });
        session = W.withWires(session, ex.wires.map(([a, b], i) => ({ id: `w${i}`, a, b, origin: "auto" })), sent);
      });
    }
    if (["nets", "export"].includes(target) && W.netsStale(session)) {
      const c = W.corrections({ ...session, prior: undefined }).nets;
      if (session.nets && c.added + c.membership > 0 && !confirm("Your wires changed, so nets are joined again. Your connection corrections will be replaced (they stay in the correction log). Continue?"))
        return;
      await run("Joining wires into nets", async (p) => {
        await ensurePyImage(p);
        const sent = items("components");
        const sentWires = items("wires");
        const joined = await call("join", { wires: sentWires.map((w) => [w.a, w.b]), components: pyComps(sent) }, p);
        sameInputs(sent, sentWires);
        session = W.withJoin(session, joined.nodes, sentWires, sent);
      });
    }
  } catch (e) {
    showError(e.message);
    return;
  }
  if (target === "export" && !reviewEnd) reviewEnd = performance.now();
  step = target;
  visited.add(target);
  tool = "select";
  selected = null;
  focusNet = null;
  focusCls = null;
  armed = false;
  if (target !== "wires" && layer !== "image") layer = "image";
  render();
  $("#workspace").focus({ preventScroll: true });
}

// ── Rendering ────────────────────────────────────────────────────────────────
function render() {
  renderStepper();
  renderToolbar();
  renderCanvas();
  renderPanel();
  renderBusy();
}

function stepState(key) {
  if (!session) return key === "source" ? "current" : "locked";
  if (key === step) return "current";
  if (key === "wires" && W.wiresStale(session)) return "stale";
  if (key === "nets" && W.netsStale(session)) return "stale";
  return "open";
}

function renderStepper() {
  const c = session ? W.corrections(session) : null;
  const counts = c && {
    components: c.components.added + c.components.removed + c.components.changed,
    wires: c.wires.added + c.wires.removed + c.wires.changed,
    nets: c.nets.added + c.nets.membership,
  };
  const order = Object.keys(STEP_INFO);
  $("#stepper").innerHTML = Object.entries(STEP_INFO)
    .map(([key, s]) => {
      const st = stepState(key);
      const n = counts?.[key];
      const done = session && key !== step && visited.has(key) && order.indexOf(key) < order.indexOf(step) && st !== "stale";
      return `<li><button type="button" data-step="${key}" class="step ${st} ${done ? "done" : ""}" ${st === "locked" ? "disabled" : ""} ${key === step ? 'aria-current="step"' : ""}>
        <span class="num" aria-hidden="true">${done ? "✓" : s.n}</span><span class="label">${s.title}</span>
        ${n ? `<span class="count">${plural(n, "edit")}</span>` : ""}
        ${st === "stale" ? '<span class="stale" title="Earlier steps changed: this step runs again when you open it">re-runs</span>' : ""}
      </button></li>`;
    })
    .join("");
  for (const b of $("#stepper").querySelectorAll("button")) b.onclick = () => goTo(b.dataset.step);
}

function renderToolbar() {
  const bar = $("#toolbar");
  if (!session || step === "source") {
    bar.innerHTML = "";
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const tools =
    step === "components"
      ? [["select", "Select"], ["draw", "Draw box"]]
      : step === "wires"
        ? [["select", "Select / move"], ["draw", "Draw wire"]]
        : [];
  const layers =
    step === "wires"
      ? [["image", "Image"], ["occluded", "Occlusion"], ["mask", "Mask"]]
      : [];
  bar.innerHTML = `
    <div class="group" role="group" aria-label="Tools">${tools
      .map(([k, t]) => `<button type="button" data-tool="${k}" aria-pressed="${tool === k}">${t}</button>`)
      .join("")}</div>
    ${layers.length ? `<div class="group seg" role="group" aria-label="Background"><span class="seg-label">Background</span>${layers
      .map(([k, t]) => `<button type="button" data-layer="${k}" aria-pressed="${layer === k}" title="${{ image: "The drawing", occluded: "Components masked out before thresholding", mask: "The binary mask the extractor read" }[k]}">${t}</button>`)
      .join("")}</div>` : ""}
    <label class="check" title="Off: labels show on hover"><input type="checkbox" id="labels" ${labels ? "checked" : ""}> Labels</label>
    ${["components", "wires"].includes(step) ? `<label class="check"><input type="checkbox" id="ghost" ${ghost ? "checked" : ""}> Show removed</label>` : ""}
    <div class="group zoom" role="group" aria-label="Zoom">
      <button type="button" data-zoom="-1" aria-label="Zoom out">−</button>
      <span>${Math.round(zoom * 100)}%</span>
      <button type="button" data-zoom="1" aria-label="Zoom in">+</button>
    </div>`;
  for (const b of bar.querySelectorAll("[data-tool]"))
    b.onclick = () => {
      tool = b.dataset.tool;
      selected = null;
      render();
    };
  for (const b of bar.querySelectorAll("[data-layer]"))
    b.onclick = () => {
      layer = b.dataset.layer;
      renderToolbar();
      renderCanvas();
    };
  for (const b of bar.querySelectorAll("[data-zoom]"))
    b.onclick = () => {
      zoom = Math.min(4, Math.max(1, zoom + Number(b.dataset.zoom) * 0.5));
      renderToolbar();
      renderCanvas();
    };
  $("#labels").onchange = (e) => {
    labels = e.target.checked;
    renderCanvas();
  };
  const g = $("#ghost");
  if (g)
    g.onchange = () => {
      ghost = g.checked;
      renderCanvas();
    };
}

const node = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  parent?.append(n);
  return n;
};

function renderCanvas() {
  const host = $("#canvas");
  host.replaceChildren();
  $("#caption").textContent = "";
  if (!session || step === "source") {
    host.classList.add("empty");
    renderSourcePicker(host);
    return;
  }
  host.classList.remove("empty");
  const { width: w, height: h } = session.source;
  const k = Math.max(w, h) / 700;
  const svg = node("svg", {
    viewBox: `0 0 ${w} ${h}`,
    class: `circuit tool-${tool} step-${step} ${labels ? "" : "dense"} ${focusCls !== null && step === "components" ? "focusing" : ""}`,
    role: "img",
    "aria-label": `${STEP_INFO[step].title} on ${session.source.title}`,
  });
  // Zoom 100% fits the whole drawing in the canvas; larger zooms scroll.
  svg.style.width = `${zoom * 100}%`;
  svg.style.height = `calc(${zoom} * var(--canvas-h))`;
  svg.style.setProperty("--k", k);
  const bg = layer === "occluded" && stageImages?.occluded ? stageImages.occluded : imageUrl;
  node("image", { href: bg, width: w, height: h, class: layer === "mask" ? "dim" : "" }, svg);
  if (layer === "mask" && stageImages?.closed) {
    const img = new Image();
    img.onload = () => {
      node("image", {
        href: stageImages.closed, x: stageImages.origin[0], y: stageImages.origin[1],
        width: img.naturalWidth, height: img.naturalHeight, class: "mask",
      }, overlayRoot);
    };
    img.src = stageImages.closed;
  }
  const overlayRoot = node("g", {}, svg);
  const draw = node("g", { class: "overlay" }, svg);

  const comps = items("components");
  if (step === "components") {
    if (ghost)
      for (const c of session.components.auto)
        if (!comps.some((x) => x.id === c.id))
          node("polygon", { points: c.poly.join(" "), class: "comp removed" }, draw);
    for (const c of comps) drawComponent(draw, c, k, false, true);
    $("#caption").textContent =
      session.source.start === "annotations"
        ? "Boxes are the benchmark's annotated components, the input behind the paper's 0.884."
        : session.source.kind === "example"
          ? "Detector output at confidence 0.5 on the original CGHD photograph, mapped into this benchmark frame, as in the paper's end-to-end evaluation."
          : "Detector output at confidence 0.5, as in the paper's end-to-end evaluation. The browser decodes JPEGs slightly differently from the paper's native run, so a few boxes or scores can differ.";
  } else if (step === "wires") {
    for (const c of comps) node("polygon", { points: c.poly.join(" "), class: "comp faint" }, draw);
    if (ghost && session.wires)
      for (const wr of session.wires.auto)
        if (!items("wires").some((x) => x.id === wr.id))
          node("line", { x1: wr.a[0], y1: wr.a[1], x2: wr.b[0], y2: wr.b[1], class: "wire removed" }, draw);
    for (const wr of items("wires")) drawWire(draw, wr);
    for (const d of danglingEnds()) node("circle", { cx: d.p[0], cy: d.p[1], class: "dangling" }, draw);
    $("#caption").textContent =
      layer === "mask"
        ? "The binary mask the extractor actually used, inside its cropped region."
        : layer === "occluded"
          ? "Components are filled with the local median before thresholding, so symbol strokes are not read as wires."
          : "Each segment is one extracted wire. Red rings mark wire ends that meet nothing: likely gaps.";
  } else {
    const netOf = new Map();
    items("nets").forEach((n, i) => n.wires.forEach((id) => netOf.set(id, i)));
    const shown = hoverNet ?? focusNet;
    for (const wr of items("wires")) {
      const i = netOf.get(wr.id);
      const dim = shown !== null && items("nets")[i]?.id !== shown;
      node("line", {
        x1: wr.a[0], y1: wr.a[1], x2: wr.b[0], y2: wr.b[1],
        class: `wire net ${dim ? "dim" : ""}`,
        style: `stroke:${i === undefined ? "var(--muted)" : NET_COLORS[i % NET_COLORS.length]}`,
      }, draw);
    }
    const parts = new Set(partIds());
    const inShown = new Set(shown ? items("nets").find((n) => n.id === shown)?.members ?? [] : []);
    for (const c of comps) drawComponent(draw, c, k, !parts.has(c.id), true, inShown.has(c.id));
    items("nets").forEach((n, i) => {
      if (shown !== null && n.id !== shown) return;
      for (const p of n.pins.filter((p) => parts.has(p.component)))
        node("circle", { cx: p.x, cy: p.y, r: 4.5 * k, class: "pin", style: `fill:${NET_COLORS[i % NET_COLORS.length]}` }, draw);
    });
    $("#caption").textContent =
      "Wire colour shows the net each wire joined. Dots mark the part pins on that net.";
  }
  host.append(svg);
  fitOverlay(svg);
  bindPointer(svg, draw);
}

/** Overlay strokes and labels keep a fixed on-screen size, and labels never overlap. */
function fitOverlay(svg) {
  const { width: w, height: h } = session.source;
  const r = svg.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const scale = Math.min(r.width / w, r.height / h);
  svg.style.setProperty("--k", 1 / scale);
  const compact = r.width < 560;
  svg.classList.toggle("compact", compact);
  // On narrow screens only the id fits; the panel names the class.
  if (compact) for (const t of svg.querySelectorAll(".comp-label")) t.textContent = t.dataset.id;
  const placed = [];
  const order = [...svg.querySelectorAll(".comp-label")].sort(
    (a, b) => (b.closest(".selected, .lit") ? 1 : 0) - (a.closest(".selected, .lit") ? 1 : 0),
  );
  for (const t of order) {
    if (getComputedStyle(t).display === "none") continue;
    const b = t.getBBox();
    const hit = placed.some((p) => b.x < p.x + p.width && p.x < b.x + b.width && b.y < p.y + p.height && p.y < b.y + b.height);
    if (hit && !t.closest(".selected")) t.classList.add("culled");
    else placed.push(b);
    if (b.y < 0) t.setAttribute("dy", "1em");
  }
}
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => session && step !== "source" && renderCanvas(), 150);
});

function drawComponent(parent, c, k, faint = false, withId = false, lit = false) {
  const g = node("g", {
    class: `comp-g ${c.id === selected ? "selected" : ""} ${faint ? "faint" : ""} ${lit ? "lit" : ""}`,
    "data-comp": c.id,
    tabindex: step === "export" ? "-1" : "0",
    role: "button",
    "aria-label": `${nameOf(c.cls)} ${c.id}`,
  }, parent);
  node("polygon", { points: c.poly.join(" "), class: `comp origin-${c.origin}` }, g);
  if (NON_PART.has(nameOf(c.cls))) g.classList.add("nonpart");
  if (focusCls !== null && c.cls === focusCls) g.classList.add("lit");
  node("title", {}, g).textContent = `${c.id} ${nameOf(c.cls)}`;
  if (!faint || c.id === selected) {
    const [x, y] = [Math.min(...c.poly.map((p) => p[0])), Math.min(...c.poly.map((p) => p[1]))];
    const t = node("text", { x, y, dy: "-0.3em", class: "comp-label", "data-id": c.id }, g);
    t.textContent = withId ? `${c.id} ${shortName(c.cls)}` : shortName(c.cls);
  }
  g.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selected = c.id;
      render();
    }
  });
}

function drawWire(parent, wr) {
  const sel = wr.id === selected;
  node("line", { x1: wr.a[0], y1: wr.a[1], x2: wr.b[0], y2: wr.b[1], class: "wire-hit", "data-wire": wr.id }, parent);
  node("line", {
    x1: wr.a[0], y1: wr.a[1], x2: wr.b[0], y2: wr.b[1],
    class: `wire origin-${wr.origin} ${sel ? "selected" : ""}`, "data-wire": wr.id,
  }, parent);
  for (const end of ["a", "b"])
    node("circle", {
      cx: wr[end][0], cy: wr[end][1], class: `end ${sel ? "handle" : ""}`, "data-wire": wr.id, "data-end": end,
    }, parent);
}

function toImage(svg, e) {
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  const { width, height } = session.source;
  return [Math.min(width, Math.max(0, p.x)), Math.min(height, Math.max(0, p.y))];
}
function snap(p, exclude) {
  const r = 9 * (Math.max(session.source.width, session.source.height) / 700);
  let best = null;
  for (const w of items("wires"))
    for (const end of ["a", "b"]) {
      if (exclude && exclude.id === w.id && exclude.end === end) continue;
      const d = Math.hypot(w[end][0] - p[0], w[end][1] - p[1]);
      if (d <= r && (!best || d < best.d)) best = { d, p: [...w[end]] };
    }
  return best ? best.p : p.map((v) => Math.round(v * 10) / 10);
}

function bindPointer(svg, draw) {
  let drag = null;
  svg.onpointerdown = (e) => {
    if (e.button !== 0 || busy) return;
    const p = toImage(svg, e);
    const t = e.target;
    if (step === "components" && tool === "draw") {
      drag = { kind: "box", p0: p, el: node("rect", { class: "draft", x: p[0], y: p[1], width: 0, height: 0 }, draw) };
    } else if (step === "wires" && tool === "draw") {
      const s = snap(p);
      drag = { kind: "wire", p0: s, el: node("line", { class: "draft", x1: s[0], y1: s[1], x2: s[0], y2: s[1] }, draw) };
    } else if (step === "wires" && t.dataset.end && t.dataset.wire === selected) {
      drag = { kind: "move", id: t.dataset.wire, end: t.dataset.end, el: t };
    } else {
      const comp = t.closest?.("[data-comp]")?.dataset.comp;
      const wire = t.dataset?.wire;
      if (["components", "nets"].includes(step)) selected = comp ?? null;
      else if (step === "wires") selected = wire ?? null;
      if (step === "nets" && comp) {
        const n = items("nets").find((x) => x.members.includes(comp));
        focusNet = null;
        if (n && items("nets").filter((x) => x.members.includes(comp)).length === 1) focusNet = n.id;
      }
      render();
      return;
    }
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  svg.onpointermove = (e) => {
    if (!drag) return;
    const p = toImage(svg, e);
    if (drag.kind === "box") {
      const [x0, y0] = drag.p0;
      drag.el.setAttribute("x", Math.min(x0, p[0]));
      drag.el.setAttribute("y", Math.min(y0, p[1]));
      drag.el.setAttribute("width", Math.abs(p[0] - x0));
      drag.el.setAttribute("height", Math.abs(p[1] - y0));
    } else if (drag.kind === "wire") {
      drag.el.setAttribute("x2", p[0]);
      drag.el.setAttribute("y2", p[1]);
    } else {
      drag.el.setAttribute("cx", p[0]);
      drag.el.setAttribute("cy", p[1]);
      drag.p = p;
    }
  };
  const finish = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    const p = toImage(svg, e);
    try {
      if (d.kind === "box") {
        const [x0, y0] = d.p0;
        const box = [Math.round(Math.min(x0, p[0])), Math.round(Math.min(y0, p[1])), Math.round(Math.abs(p[0] - x0)), Math.round(Math.abs(p[1] - y0))];
        if (box[2] < 4 || box[3] < 4) return render();
        session = W.editComponents(session, { type: "add", box, cls: drawClass });
        selected = session.components.items.at(-1).id;
        say(`Added ${nameOf(drawClass)}.`);
      } else if (d.kind === "wire") {
        const b = snap(p);
        if (Math.hypot(b[0] - d.p0[0], b[1] - d.p0[1]) < 3) return render();
        session = W.editWires(session, { type: "add", a: d.p0, b });
        selected = session.wires.items.at(-1).id;
        say("Added a wire.");
      } else if (d.p) {
        session = W.editWires(session, { type: "move", id: d.id, end: d.end, to: snap(d.p, d) });
        say("Moved the endpoint.");
      }
    } catch (err) {
      say(err.message);
    }
    render();
  };
  svg.onpointerup = finish;
  svg.onpointercancel = () => {
    drag = null;
    render();
  };
}

// ── Source step ──────────────────────────────────────────────────────────────
function renderSourcePicker(host) {
  host.innerHTML = `
    <div class="source">
      <h1>Digitize a hand-drawn circuit</h1>
      <p class="lede">The pipeline runs end to end in your browser. Then you check each stage, fix what it got wrong, and export a structural netlist.</p>
      <label class="drop" id="drop">
        <input id="upload" type="file" accept="image/png,image/jpeg">
        <span class="button-like">Choose an image</span>
        <span>or drop a photo or scan here. PNG or JPEG; it never leaves your device.</span>
      </label>
      <p id="error" class="error" hidden></p>
      <h2>Or start from a benchmark circuit</h2>
      <p class="hint">“Paper's boxes” starts from the annotated components behind the paper's 0.884. “Detector” runs the trained detector first, the end-to-end path (0.602 in the paper).</p>
      <div class="examples">${examples
        .map(
          (ex) => `
        <article class="example">
          <img src="${asset(ex.image)}" alt="" loading="lazy" width="160" height="160">
          <div>
            <h3>${esc(ex.title)}</h3>
            <div class="row">
              <button type="button" class="primary" data-ex="${ex.id}" data-start="annotations">Paper's boxes</button>
              <button type="button" data-ex="${ex.id}" data-start="detector">Detector</button>
            </div>
          </div>
        </article>`,
        )
        .join("")}</div>
    </div>`;
  $("#upload", host).onchange = (e) => openUpload(e.target.files[0]);
  const drop = $("#drop", host);
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add("over");
  };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    openUpload(e.dataTransfer.files[0]);
  };
  for (const b of host.querySelectorAll("[data-ex]"))
    b.onclick = () => openExample(examples.find((x) => x.id === b.dataset.ex), b.dataset.start);
}

// ── Panel ────────────────────────────────────────────────────────────────────
function classOptions(current) {
  const all = Object.entries(classes.component_types).sort((a, b) => a[1].localeCompare(b[1]));
  const common = COMMON.map((n) => all.find(([, v]) => v === n)).filter(Boolean);
  const opt = ([id, n]) => `<option value="${id}" ${Number(id) === current ? "selected" : ""}>${esc(n)}</option>`;
  return `<optgroup label="Common">${common.map(opt).join("")}</optgroup><optgroup label="All CGHD classes">${all.map(opt).join("")}</optgroup>`;
}

function changeList() {
  const c = W.corrections(session);
  return [
    [c.components.added, "part added", "parts added"],
    [c.components.removed, "part removed", "parts removed"],
    [c.components.changed, "class changed", "classes changed"],
    [c.wires.added, "wire drawn", "wires drawn"],
    [c.wires.removed, "wire removed", "wires removed"],
    [c.wires.changed, "wire moved", "wires moved"],
    [c.nets.added, "net added", "nets added"],
    [c.nets.membership, "membership change", "membership changes"],
  ]
    .filter(([n]) => n)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
}

/** Nets that reach at least one part, for counts. */
const partNets = (nets, comps) => {
  const parts = new Set(partIds(comps));
  return (nets ?? []).filter((n) => n.members.some((m) => parts.has(m))).length;
};

/** Automatic versus corrected, always at the top of the rail. */
function scoreStrip() {
  const autoC = session.components.auto, nowC = items("components");
  const fresh = session.nets && !W.netsStale(session);
  const rows = [
    ["Parts", partIds(autoC).length, partIds(nowC).length],
    ["Wires", session.first.wires ? session.first.wires.length : null, session.wires ? items("wires").length : null],
    ["Nets", session.first.nets ? partNets(session.first.nets, autoC) : null, fresh ? partNets(items("nets"), nowC) : null],
  ];
  let f1 = "";
  if (reference) {
    const now = fresh ? scoreNow(items("nets"), nowC) : null;
    const auto = baseline?.score;
    const d = now && auto ? now.f1 - auto.f1 : null;
    const title = now ? `TP ${now.tp}, FP ${now.fp}, FN ${now.fn}` : "Updates when the connections step runs again";
    f1 = `<tr class="f1" title="${title}"><th scope="row">F1 vs reference</th><td>${fmt(auto?.f1)}</td><td>${now ? fmt(now.f1) : "–"}${d ? ` <em class="${d > 0 ? "up" : "down"}">${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(3)}</em>` : ""}</td></tr>`;
  }
  const cell = (v) => (v === null ? "–" : v);
  return `
    <table class="strip">
      <thead><tr><th></th><th scope="col">Automatic</th><th scope="col">Yours</th></tr></thead>
      <tbody>${f1}${rows.map(([k, a, n]) => `<tr><th scope="row">${k}</th><td>${cell(a)}</td><td class="${a !== null && n !== null && a !== n ? "diff" : ""}">${cell(n)}</td></tr>`).join("")}</tbody>
    </table>`;
}

function tpLine() {
  if (!session.nets || W.netsStale(session)) return ". Yours updates when the connections step runs again";
  const now = scoreNow(items("nets"), items("components"));
  return now ? ` (yours: TP ${now.tp}, FP ${now.fp}, FN ${now.fn})` : "";
}
function tally(extra = "") {
  const c = W.corrections(session);
  return `
    <section class="tally">
      <h3>Your corrections</h3>
      <p class="changes">${c.total ? `${plural(c.total, "correction")}: ${changeList().join(" · ")}` : "None yet. The automatic result is shown as is."}${extra}</p>
      ${reference ? `<p class="fine">F1 is the component-pair score against the benchmark's human-verified nets${tpLine()}.</p>` : ""}
    </section>`;
}

const ORDER = ["components", "wires", "nets", "export"];
/** Rule-based pointers to likely errors. Problems from earlier steps stay listed until fixed. */
function openIssues() {
  const out = [];
  const at = ORDER.indexOf(step);
  const comps = items("components");
  const parts = new Set(partIds());
  if (at >= 0) {
    // Circuits driven through input terminals legitimately have no source symbol.
    const terminals = comps.filter((c) => nameOf(c.cls) === "terminal").length;
    if (!comps.some((c) => nameOf(c.cls).startsWith("voltage")) && terminals < 2)
      out.push(at === 0
        ? "No battery, supply or input terminals found. If the drawing has one, draw a box for it."
        : "No battery, supply or input terminals in the components. If the drawing has one, go back to Components and draw it.");
    if (!comps.length) out.push("Nothing was detected. Draw boxes for the parts, junctions and terminals.");
  }
  if (at === 0) {
    const low = comps.filter((c) => c.score !== undefined && c.score < 0.6).length;
    if (low) out.push(`${plural(low, "detection")} below 0.60 confidence. Check ${low === 1 ? "it" : "them"} first.`);
  }
  if (at >= 1) {
    const d = danglingEnds().length;
    if (d) out.push(at === 1
      ? `${plural(d, "wire end")} ${d === 1 ? "meets" : "meet"} nothing (red rings). These are likely gaps: draw the missing piece or drag the end onto its wire.`
      : `${plural(d, "wire end")} still ${d === 1 ? "meets" : "meet"} nothing. Fix gaps in the Wires step.`);
  }
  if (at >= 2 && session.nets && !W.netsStale(session)) {
    const nets = items("nets");
    const single = nets.filter((n) => n.members.filter((m) => parts.has(m)).length === 1).length;
    const loose = [...parts].filter((id) => !nets.some((n) => n.members.includes(id))).length;
    const onPart = new Set(nets.filter((n) => n.members.some((m) => parts.has(m))).flatMap((n) => n.wires));
    const stray = items("wires").filter((w) => !onPart.has(w.id)).length;
    if (single) out.push(`${plural(single, "net")} ${single === 1 ? "reaches" : "reach"} only one part. A wire is probably missing.`);
    if (loose) out.push(`${plural(loose, "part")} ${loose === 1 ? "is" : "are"} on no net at all.`);
    if (stray) out.push(`${plural(stray, "wire")} ${stray === 1 ? "reaches" : "reach"} no part. A part may be missing at its end.`);
  }
  return out;
}
function issues() {
  const out = openIssues();
  return out.length ? `<section class="issues"><h3>Likely issues</h3><ul>${out.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></section>` : "";
}

/** Counts per class; selecting one highlights its boxes. */
function classCounts() {
  const n = new Map();
  for (const c of items("components")) n.set(c.cls, (n.get(c.cls) ?? 0) + 1);
  const list = [...n].sort((a, b) => NON_PART.has(nameOf(a[0])) - NON_PART.has(nameOf(b[0])) || b[1] - a[1]);
  return `<div class="classes" role="group" aria-label="Components by class">${list
    .map(([cls, k]) => `<button type="button" data-cls="${cls}" aria-pressed="${focusCls === cls}" class="${NON_PART.has(nameOf(cls)) ? "minor" : ""}">${k} ${esc(nameOf(cls))}</button>`)
    .join("")}</div>`;
}

function stepActions(primary, primaryLabel) {
  const l = session[step];
  return `
    <div class="step-actions">
    <div class="actions">
      <button type="button" id="undo" ${l?.history.length ? "" : "disabled"}>Undo</button>
      <button type="button" id="reset" ${l && JSON.stringify(l.items) !== JSON.stringify(l.auto) ? "" : "disabled"}>Reset step</button>
    </div>
    ${primary ? `<button type="button" class="primary next ${armed ? "armed" : ""}" id="next">${armed ? `Continue with ${plural(openIssues().length, "open issue")}` : primaryLabel}</button>` : ""}
    </div>`;
}

function renderPanel() {
  const panel = $("#panel");
  if (!session || step === "source") {
    panel.innerHTML = `
      <p class="eyebrow">Before you start</p>
      <h2>Automatic first, then assisted</h2>
      <p>Each stage shows what the pipeline produced and asks one question. You correct only what is wrong; the automatic result stays visible next to yours.</p>
      <table class="paper-scores">
        <caption>Component-pair F1 in the paper</caption>
        <tbody>
          <tr><th scope="row">Annotated boxes, 31 benchmark images</th><td>0.884</td></tr>
          <tr><th scope="row">Annotated boxes, 164 held-out photos</th><td>0.711</td></tr>
          <tr><th scope="row">Detector end to end, 31 images</th><td>0.602</td></tr>
        </tbody>
      </table>
      <p class="fine">Your drawing may look very different from the benchmark, which is why every stage can be corrected.</p>
      <p class="fine">Everything runs locally: this repository's Python pipeline under Pyodide and the trained detector under ONNX Runtime Web. The first run downloads about 68 MB of runtime and an 86 MB detector. The detector is stored for later visits; the runtime uses your browser's normal cache.</p>`;
    return;
  }
  const c = items("components");
  const sel = c.find((x) => x.id === selected);
  if (step === "components") {
    panel.innerHTML = `
      <p class="eyebrow">Step 2 of 5</p>
      ${scoreStrip()}
      <h2>Are all components found?</h2>
      <p>Check every symbol. Draw a box around any the ${session.source.start === "annotations" ? "annotation" : "detector"} missed, delete boxes that are not components, and correct wrong classes. Junctions, terminals and text labels count too, because they guide the join.</p>
      ${issues()}
      <label class="field">Class for new boxes<select id="draw-class">${classOptions(drawClass)}</select></label>
      ${sel ? `
        <section class="inspect">
          <h3>${esc(nameOf(sel.cls))} <span class="id">${sel.id}</span></h3>
          <p class="fine">${sel.origin === "user" ? "Drawn by you" : sel.origin === "detector" ? `Detected, confidence ${sel.score.toFixed(2)}` : "Benchmark annotation"}</p>
          <label class="field">Class<select id="relabel">${classOptions(sel.cls)}</select></label>
          <button type="button" id="delete" class="danger">Delete component</button>
        </section>` : `<p class="hint">Select a box to change its class or delete it. Use “Draw box” to add one.</p>`}
      ${classCounts()}
      ${stepActions(true, "Components look right")}
      ${tally()}`;
    $("#draw-class").onchange = (e) => (drawClass = Number(e.target.value));
    for (const b of panel.querySelectorAll("[data-cls]"))
      b.onclick = () => {
        focusCls = focusCls === Number(b.dataset.cls) ? null : Number(b.dataset.cls);
        render();
      };
    if (sel) {
      $("#relabel").onchange = (e) => apply(() => W.editComponents(session, { type: "relabel", id: sel.id, cls: Number(e.target.value) }));
      $("#delete").onclick = () => removeSelected();
    }
  } else if (step === "wires") {
    const wr = items("wires").find((x) => x.id === selected);
    panel.innerHTML = `
      <p class="eyebrow">Step 3 of 5</p>
      ${scoreStrip()}
      <h2>Do the wires follow the drawing?</h2>
      <p>Look for gaps where a stroke was missed, extra segments on text or noise, and endpoints that stop short of a junction. Draw missing segments, delete false ones, and drag an endpoint to where the wire really ends.</p>
      ${issues()}
      ${wr ? `
        <section class="inspect">
          <h3>Wire <span class="id">${wr.id}</span></h3>
          <p class="fine">${wr.origin === "user" ? "Drawn by you" : "Extracted"} · drag the round handles to move its ends.</p>
          <button type="button" id="delete" class="danger">Delete wire</button>
        </section>` : `<p class="hint">Select a wire to move its ends or delete it. Endpoints snap to nearby wire ends.</p>`}
      <p class="count-line">${items("wires").length} wires</p>
      ${stepActions(true, "Wires look right")}
      ${tally()}`;
    if (wr) $("#delete").onclick = () => removeSelected();
  } else if (step === "nets") {
    const parts = new Set(partIds());
    const nets = items("nets")
      .map((n, i) => ({ ...n, i, shown: n.members.filter((m) => parts.has(m)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })) }))
      .filter((n) => n.shown.length || n.id.startsWith("user-net-"));
    panel.innerHTML = `
      <p class="eyebrow">Step 4 of 5</p>
      ${scoreStrip()}
      <h2>Are the right parts connected?</h2>
      <p>Each net lists the parts it connects. Select a part on the drawing to add it to a net or take it out. If a whole stroke is missing, fixing the wire is better than editing membership.</p>
      ${issues()}
      ${sel ? `
        <section class="inspect">
          <h3>${esc(nameOf(sel.cls))} <span class="id">${sel.id}</span></h3>
          <div class="members">${items("nets")
            .map((n, i) => ({ n, i }))
            .filter(({ n }) => n.members.some((m) => parts.has(m)) || n.members.includes(sel.id) || n.id.startsWith("user-net-"))
            .map(({ n, i }) => `<label><input type="checkbox" data-net="${n.id}" ${n.members.includes(sel.id) ? "checked" : ""}><span class="sw" style="background:${NET_COLORS[i % NET_COLORS.length]}"></span>${n.id}</label>`)
            .join("")}</div>
          <button type="button" id="new-net">New net with this part</button>
        </section>` : `<p class="hint">Select a part to edit its nets. Hover or select a net to highlight it.</p>`}
      <ul class="nets">${nets
        .map(
          (n) => `<li><button type="button" data-focus="${n.id}" aria-pressed="${focusNet === n.id}" class="${n.shown.length === 1 ? "single" : ""}">
            <span class="sw" style="background:${NET_COLORS[n.i % NET_COLORS.length]}"></span>
            <span class="nid">${n.id}</span>
            <span class="chips">${n.shown.map((m) => `<b>${m}</b> ${esc(nameOf(c.find((x) => x.id === m)?.cls))}`).join(", ") || "<em>empty</em>"}${n.shown.length === 1 ? ' <span class="tag">one part</span>' : ""}</span>
          </button></li>`,
        )
        .join("")}</ul>
      ${stepActions(true, "Connections look right")}
      ${tally()}`;
    for (const b of panel.querySelectorAll("[data-focus]")) {
      b.onclick = () => {
        focusNet = focusNet === b.dataset.focus ? null : b.dataset.focus;
        hoverNet = null;
        render();
      };
      b.onmouseenter = () => {
        hoverNet = b.dataset.focus;
        renderCanvas();
      };
      b.onmouseleave = () => {
        hoverNet = null;
        renderCanvas();
      };
    }
    for (const box of panel.querySelectorAll("[data-net]"))
      box.onchange = () =>
        apply(() => W.editNets(session, { type: "membership", net: box.dataset.net, component: sel.id, add: box.checked }));
    if (sel)
      $("#new-net").onclick = () =>
        apply(() => {
          const s = W.editNets(session, { type: "create" });
          return W.editNets(s, { type: "membership", net: s.nets.items.at(-1).id, component: sel.id, add: true });
        });
  } else {
    const parts = partIds();
    const view = { ...session, parts: preview === "automatic" ? partIds(session.components.auto) : parts };
    const text = W.netlistText(view, classes, preview);
    const correctedText = W.netlistText({ ...session, parts }, classes);
    const secs = Math.max(0, Math.round(((reviewEnd || performance.now()) - reviewStart) / 1000));
    panel.innerHTML = `
      <p class="eyebrow">Step 5 of 5</p>
      ${scoreStrip()}
      <h2>Export the netlist</h2>
      ${issues()}
      <div class="group seg" role="group" aria-label="Netlist version">
        <button type="button" data-preview="automatic" aria-pressed="${preview === "automatic"}">Automatic</button>
        <button type="button" data-preview="corrected" aria-pressed="${preview === "corrected"}">With corrections</button>
      </div>
      <pre class="netlist" tabindex="0">${esc(text)}</pre>
      <div class="actions wrap">
        <button type="button" id="dl-net" class="primary">Download netlist</button>
        <button type="button" id="dl-json">Download JSON</button>
        <button type="button" id="copy">Copy</button>
      </div>
      <p class="fine">The JSON holds both versions, the correction counts and the pipeline settings. Structural only: which parts share a net, with no values, device models or pin-level simulation semantics.</p>
      ${tally(` <span class="time">Review time ${Math.floor(secs / 60)} min ${secs % 60} s.</span>`)}`;
    for (const b of panel.querySelectorAll("[data-preview]"))
      b.onclick = () => {
        preview = b.dataset.preview;
        renderPanel();
      };
    const stem = (session.source.id ?? session.source.title.replace(/\.[^.]+$/, "")).replace(/[^\w.-]+/g, "_");
    $("#dl-json").onclick = () => {
      const data = W.exportSession(session, classes);
      data.review_seconds = secs;
      data.netlist = { automatic: W.netlistText({ ...session, parts: partIds(session.components.auto) }, classes, "automatic"), corrected: correctedText };
      if (reference) data.reference_score = { automatic: baseline?.score ?? null, corrected: scoreNow(items("nets"), items("components")) };
      download(JSON.stringify(data, null, 2), `${stem}.netlist.json`, "application/json");
    };
    $("#dl-net").onclick = () => download(text, `${stem}${preview === "automatic" ? ".automatic" : ""}.net.txt`, "text/plain");
    $("#copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        say("Netlist copied.");
      } catch {
        say("Clipboard unavailable. Use Download netlist.");
      }
    };
    return;
  }
  $("#undo").onclick = () => apply(() => W.undo(session, step));
  $("#reset").onclick = () => apply(() => W.resetStep(session, step));
  $("#next").onclick = () => {
    if (step === "nets" && !armed && openIssues().length) {
      armed = true;
      renderPanel();
      $("#next").focus();
      say("Issues remain. Press again to continue anyway.");
      return;
    }
    goTo({ components: "wires", wires: "nets", nets: "export" }[step]);
  };
}

function apply(fn) {
  try {
    session = fn();
    armed = false;
    if (selected && !items(step === "wires" ? "wires" : "components").some((x) => x.id === selected)) selected = null;
    render();
  } catch (e) {
    say(e.message);
  }
}
function removeSelected() {
  if (!selected) return;
  if (step === "components") apply(() => W.editComponents(session, { type: "delete", id: selected }));
  else if (step === "wires") apply(() => W.editWires(session, { type: "delete", id: selected }));
  say("Deleted.");
}
function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.addEventListener("keydown", (e) => {
  if (!session || busy || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if ((e.key === "Delete" || e.key === "Backspace") && selected && ["components", "wires"].includes(step)) {
    e.preventDefault();
    removeSelected();
  } else if (e.key === "Escape") {
    selected = null;
    focusNet = null;
    render();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && session[step]) {
    e.preventDefault();
    apply(() => W.undo(session, step));
  }
});
window.addEventListener("pagehide", () => {
  setImageUrl(null);
  setStageImages(null);
});

async function start() {
  render();
  try {
    [classes, examples, provenance] = await Promise.all([
      fetch(asset("py/classes.json")).then((r) => r.json()),
      fetch(asset("examples/index.json")).then((r) => r.json()),
      fetch(asset("examples/provenance.json")).then((r) => r.json()),
      fetch(asset("examples/detector_sources.json")).then((r) => (r.ok ? r.json() : {})),
    ]).then(([a, b, c, d]) => ((detectorSources = d), [a, b, c]));
    render();
    const want = new URLSearchParams(location.search).get("example");
    const ex = examples.find((x) => x.id === want);
    if (ex) openExample(ex, "annotations");
  } catch {
    showError("The example data could not be loaded.");
  }
}
start();
