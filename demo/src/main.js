import "./style.css";
import {
  createState,
  edit,
  undo,
  reset,
  graphFor,
  netlist,
  exportGraph,
  provenanceText,
} from "./state.js";
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
let examples = [],
  state,
  selected = null,
  stage = "components",
  mode = "original",
  uploaded = null;
const stages = [
  ["input", "Input"],
  ["components", "Components"],
  ["preprocessed", "Component occlusion"],
  ["threshold", "Sauvola mask"],
  ["closed", "Post-close mask"],
  ["wires", "Wires & endpoints"],
  ["nets", "Connectivity"],
];
$("#app").innerHTML =
  `<header><div class="brand"><span class="mark">↗</span><div><strong>Circuit Atlas</strong><small>INTERACTIVE RESEARCH WORKSPACE</small></div></div><nav aria-label="Research links"><a href="https://doi.org/10.1109/ACCESS.2026.3758721">Paper ↗</a><a href="https://github.com/boscochanam/circuit-digitization">Code ↗</a><a href="https://doi.org/10.5281/zenodo.21274158">Archive ↗</a><a href="https://doi.org/10.5281/zenodo.6385814">Dataset ↗</a></nav><button id="theme" aria-label="Toggle dark mode">Dark mode</button></header>
<div class="shell"><aside class="sidebar"><p class="eyebrow">01 / SOURCE</p><h2>Explore a circuit</h2><div id="gallery"></div><label class="upload">Preview your image<input id="upload" type="file" accept="image/png,image/jpeg,image/webp"></label><p class="hint">Local preview only. Live inference requires a separate Python service.</p><p class="eyebrow">02 / PIPELINE</p><div id="stages"></div><div class="method"><strong>Follow the evidence</strong><p>Annotated components seed wire extraction and endpoint-graph joining. Inspect the prediction before correcting it.</p><a href="/examples/ATTRIBUTION.md">Data & attribution ↗</a></div></aside>
<main id="workspace" tabindex="-1"><div class="workspace-title"><div><p class="eyebrow">ASSISTED DIGITIZATION / EXAMPLE MODE</p><h1 id="title">Loading examples…</h1></div><span class="badge">Runs in your browser</span></div><p id="source-note" class="notice">Annotated components · predicted wires & nets</p><div class="toolbar"><label>Data version <select id="mode"><option value="original">Original prediction</option><option value="corrected">Your corrections</option><option value="reference">Reference annotations</option></select></label><label><input id="boxes" type="checkbox" checked> Components</label><label><input id="endpoints" type="checkbox" checked> Endpoints</label><label>Zoom <input id="zoom" type="range" min="1" max="3" step="0.25" value="1"></label></div><div class="canvases"><section><div class="pane-head"><strong>Source image</strong><span>Benchmark input</span></div><div class="viewport"><img id="source-image" alt="Benchmark circuit input"></div></section><section><div class="pane-head"><strong id="stage-title">Components</strong><span id="view-label">Original prediction</span></div><div class="viewport" id="output"></div></section></div><p id="explanation" class="hint"></p><details class="netlist" open><summary>Structural netlist <span>Component memberships · no values or pin assignments</span></summary><div class="export-tools"><button id="copy">Copy text</button><button id="download">Download netlist</button><button id="json">Export graph JSON</button></div><pre id="netlist"></pre></details><details class="evidence"><summary>Provenance & method limitations</summary><p id="provenance"></p><p>Median-fill occlusion → Sauvola threshold → connected components and PCA endpoints → endpoint graph → degree-budget completion. Plain crossings can create false merges. These examples use annotated boxes; arbitrary-image generalization and simulation equivalence are not established.</p><a id="raw-link">Full raw prediction & pins ↗</a> · <a href="/examples/ATTRIBUTION.md">Dataset licenses ↗</a></details><footer><strong>From Hand-Drawn Schematics to Structural Circuit Netlists</strong><p>Bosco Chanam · Chris Dcosta · Pranavesh Kumar Talupuri · Shwetambari Chiwhane · Ashay Kumar Singh · Arghadeep Das</p><p>IEEE Access companion demo. Editing tools are additions to the published method.</p></footer></main>
<aside class="inspector"><p class="eyebrow">03 / INSPECT & CORRECT</p><h2>Component inspector</h2><p class="hint">Select a box or choose a component. Changes stay in this session.</p><label>Component<select id="component"><option>Select a component</option></select></label><div id="selection"></div><form id="label-form"><label>Component label<input id="label" maxlength="120" required></label><button>Apply label</button></form><h3>Net membership</h3><p class="hint">Add or remove this component from a net. Membership links do not show physical wire routing.</p><div id="memberships"></div><div class="actions"><button id="undo">Undo</button><button id="reset">Reset prediction</button></div><p id="edit-count" class="hint"></p></aside></div><div id="status" role="status" aria-live="polite"></div>`;
function say(text) {
  $("#status").textContent = text;
}
const projectLink = el("a", "Project page");
projectLink.href = "/";
document.querySelector("nav").prepend(projectLink);
function button(text, fn, cls) {
  const n = el("button", text, cls);
  n.type = "button";
  n.onclick = fn;
  return n;
}
function choose(e) {
  if (uploaded) URL.revokeObjectURL(uploaded);
  uploaded = null;
  state = createState(e);
  selected = e.components[0]?.id;
  mode = "original";
  $("#mode").value = mode;
  $("#zoom").value = 1;
  render();
}
for (const [key, title] of stages)
  $("#stages").append(
    button(
      title,
      () => {
        stage = key;
        render();
      },
      "stage",
    ),
  );
function svgNode(tag, attrs) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}
function render() {
  if (!state) return;
  const graph = graphFor(state, mode);
  const e = state.original;
  const disabled = !!uploaded;
  $("#title").textContent = uploaded ? "Your image · local preview" : e.title;
  $("#source-note").textContent = uploaded
    ? "Preview only · no detection or netlist generated"
    : "Annotated components · predicted wires & nets · no automatic component detection";
  $("#source-image").src = uploaded || e.image;
  $("#source-image").alt = uploaded
    ? "Locally selected circuit image"
    : e.title;
  $("#view-label").textContent = uploaded
    ? "Inference unavailable"
    : $("#mode").selectedOptions[0].textContent;
  $("#stage-title").textContent = stages.find((s) => s[0] === stage)[1];
  [...$("#stages").children].forEach((n, i) => {
    n.classList.toggle("active", stages[i][0] === stage);
    n.setAttribute("aria-pressed", String(stages[i][0] === stage));
  });
  $("#output").replaceChildren();
  if (uploaded) {
    const img = el("img");
    img.src = uploaded;
    img.alt = "Local image preview; no inference";
    $("#output").append(img);
  } else if (["threshold", "closed"].includes(stage)) {
    const img = el("img");
    img.src = `/examples/${e.id}.${stage}.png`;
    img.alt = `Actual ${stage} mask in cropped region of interest`;
    $("#output").append(img);
  } else {
    const svg = svgNode("svg", {
      viewBox: `0 0 ${e.width} ${e.height}`,
      role: "img",
      "aria-label": `${stage} visualization`,
      class: "circuit",
    });
    svg.style.width = `${Number($("#zoom").value) * 100}%`;
    svg.append(
      svgNode("image", {
        href:
          stage === "preprocessed" && e.preprocessed ? e.preprocessed : e.image,
        width: e.width,
        height: e.height,
      }),
    );
    if (graph && stage === "nets") {
      graph.nets.forEach((net, i) => {
        const pts = net.members
          .map((id) => graph.components.find((c) => c.id === id))
          .filter(Boolean)
          .map((c) => [c.bbox[0] + c.bbox[2] / 2, c.bbox[1] + c.bbox[3] / 2]);
        const color = `hsl(${(i * 137) % 360} 65% 43%)`;
        for (const p of pts.slice(1))
          svg.append(
            svgNode("line", {
              x1: pts[0][0],
              y1: pts[0][1],
              x2: p[0],
              y2: p[1],
              stroke: color,
              "stroke-width": 3,
              "stroke-dasharray": "7 5",
            }),
          );
      });
    }
    if (graph && stage === "wires")
      for (const w of graph.wires) {
        svg.append(
          svgNode("line", {
            x1: w.a[0],
            y1: w.a[1],
            x2: w.b[0],
            y2: w.b[1],
            stroke: "#008b83",
            "stroke-width": 3,
          }),
        );
        if ($("#endpoints").checked)
          for (const p of [w.a, w.b])
            svg.append(
              svgNode("circle", {
                cx: p[0],
                cy: p[1],
                r: 4,
                fill: "#df6d2d",
                stroke: "white",
                "stroke-width": 1,
              }),
            );
      }
    if (
      graph &&
      $("#boxes").checked &&
      ["components", "wires", "nets"].includes(stage)
    )
      for (const c of graph.components) {
        const [x, y, w, h] = c.bbox;
        const g = svgNode("g", {
          tabindex: "0",
          role: "button",
          "aria-label": `Inspect ${c.id} ${c.label}`,
          class: "component-box",
        });
        g.append(
          svgNode("rect", {
            x,
            y,
            width: w,
            height: h,
            fill: c.id === selected ? "#008b8330" : "transparent",
            stroke: c.id === selected ? "#e47732" : "#16839a",
            "stroke-width": c.id === selected ? 4 : 2,
          }),
        );
        const text = svgNode("text", {
          x,
          y: Math.max(12, y - 4),
          fill: "#07596a",
          "font-size": 12,
          "paint-order": "stroke",
          stroke: "white",
          "stroke-width": 3,
        });
        text.textContent = c.id;
        g.append(text);
        g.onclick = () => {
          selected = c.id;
          render();
        };
        g.onkeydown = (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            selected = c.id;
            render();
            $("#component").focus();
          }
        };
        svg.append(g);
      }
    $("#output").append(svg);
  }
  $("#explanation").textContent = uploaded
    ? "No server is connected. Choose a benchmark example to explore genuine pipeline output."
    : stage === "nets"
      ? "Dashed links show shared net membership between component centers, not recovered wire routing or pin identities."
      : stage === "components"
        ? "Component locations and classes are supplied dataset annotations, not model detections."
        : stage === "preprocessed"
          ? "Actual local-median component occlusion. No reference wires are used for prediction."
          : stage === "wires"
            ? "Teal: predicted wire segments. Orange: their endpoints. Reference mode changes nets only; wire segments remain predictions."
            : "Benchmark copy; some inputs are binary stroke maps rather than raw photographs.";
  if (!uploaded && ["threshold", "closed"].includes(stage))
    $("#explanation").textContent =
      "Actual extraction mask in its native cropped region of interest. Crop origins and dimensions are recorded in provenance.json; no full-image overlays are applied to this crop.";
  $("#netlist").textContent = uploaded
    ? "# No inference output for this uploaded image."
    : netlist(graph, mode);
  $("#provenance").textContent = provenanceText(e.provenance);
  $("#raw-link").href = `/examples/${e.id}.raw.json`;
  const select = $("#component");
  select.replaceChildren();
  for (const c of graph?.components || []) {
    const o = el("option", `${c.id} · ${c.label}`);
    o.value = c.id;
    select.append(o);
  }
  select.value = selected || "";
  const c = graph?.components.find((c) => c.id === selected);
  $("#selection").textContent = c
    ? `Box: ${c.bbox.map(Math.round).join(", ")} px`
    : "Select a component to inspect.";
  $("#label").value = c?.label || "";
  $("#memberships").replaceChildren();
  for (const n of graph?.nets || []) {
    const label = el("label", undefined, "member");
    const input = el("input");
    input.type = "checkbox";
    input.checked = n.members.includes(selected);
    input.disabled = disabled || !c || mode !== "corrected";
    input.onchange = () =>
      apply({
        type: "membership",
        componentId: selected,
        netId: n.id,
        add: input.checked,
      });
    label.append(
      input,
      document.createTextNode(`${n.id} (${n.members.length})`),
    );
    $("#memberships").append(label);
  }
  for (const n of [
    select,
    $("#label"),
    ...$("#label-form").querySelectorAll("button"),
  ])
    n.disabled = disabled || !c;
  $("#label-form button").disabled = disabled || !c || mode !== "corrected";
  $("#label").disabled = disabled || !c || mode !== "corrected";
  $("#undo").disabled = disabled || !state.history.length;
  $("#reset").disabled =
    disabled ||
    JSON.stringify(state.corrected) === JSON.stringify(state.original);
  $("#edit-count").textContent =
    mode === "corrected"
      ? "Editing your working copy. Original prediction is preserved."
      : "Choose “Your corrections” to edit.";
  for (const id of ["copy", "download", "json"])
    $("#" + id).disabled = disabled || !graph;
  $("#mode").disabled = disabled;
  if ($("#new-net")) $("#new-net").disabled = disabled || mode !== "corrected";
}
function apply(action) {
  try {
    state = edit(state, action);
    render();
    say("Correction applied to your working copy.");
  } catch (e) {
    say(e.message);
  }
}
const newNet = button("Add empty net", () => {
  let i = 1;
  while (state.corrected.nets.some((n) => n.id === `user-net-${i}`)) i++;
  apply({ type: "createNet", netId: `user-net-${i}` });
});
newNet.id = "new-net";
$("#memberships").after(newNet);
newNet.disabled = true;
$("#component").onchange = (e) => {
  selected = e.target.value;
  render();
};
$("#mode").onchange = (e) => {
  mode = e.target.value;
  render();
};
for (const id of ["boxes", "endpoints", "zoom"]) $("#" + id).oninput = render;
$("#label-form").onsubmit = (e) => {
  e.preventDefault();
  apply({ type: "label", componentId: selected, label: $("#label").value });
};
$("#undo").onclick = () => {
  state = undo(state);
  render();
  say("Undid last change.");
};
$("#reset").onclick = () => {
  state = reset(state);
  render();
  say("Restored original prediction.");
};
function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = el("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#netlist").textContent);
    say("Netlist copied.");
  } catch {
    say("Clipboard unavailable. Use Download netlist.");
  }
};
$("#download").onclick = () =>
  download(
    $("#netlist").textContent,
    `${state.original.id}-${mode}.net.txt`,
    "text/plain",
  );
$("#json").onclick = () =>
  download(
    JSON.stringify(exportGraph(state, mode), null, 2),
    `${state.original.id}-${mode}.json`,
    "application/json",
  );
$("#theme").onclick = () => {
  document.documentElement.classList.toggle("dark");
  $("#theme").textContent = document.documentElement.classList.contains("dark")
    ? "Light mode"
    : "Dark mode";
};
$("#upload").onchange = (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(f.type) ||
    f.size > 10 * 1024 * 1024
  ) {
    say("Choose a PNG, JPEG or WebP image under 10 MB.");
    return;
  }
  if (uploaded) URL.revokeObjectURL(uploaded);
  uploaded = URL.createObjectURL(f);
  render();
  say("Local preview loaded. Inference is unavailable for uploads.");
};
window.addEventListener("pagehide", () => {
  if (uploaded) URL.revokeObjectURL(uploaded);
});
async function start() {
  try {
    const res = await fetch("/examples/index.json");
    if (!res.ok) throw Error("Example data could not be loaded.");
    examples = await res.json();
    for (const e of examples) {
      const b = button("", () => choose(e), "example");
      const img = el("img");
      img.src = e.image;
      img.alt = "";
      b.append(img, el("span", e.title));
      $("#gallery").append(b);
    }
    choose(examples[0]);
  } catch (e) {
    $("#title").textContent = "Examples unavailable";
    say(e.message);
  }
}
start();
