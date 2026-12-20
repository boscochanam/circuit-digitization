import "./paper.css";
import { validateExample } from "./examples.js";
const $ = (s) => document.querySelector(s);
const ns = "http://www.w3.org/2000/svg";
function node(tag, attrs) {
  const n = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}
function visualization(example, stage) {
  const svg = node("svg", {
    viewBox: `0 0 ${example.width} ${example.height}`,
    role: "img",
    "aria-label": `${example.title}: ${stage === "reference" ? "human-verified reference" : `predicted ${stage}`}`,
  });
  svg.append(
    node("image", {
      href: example.image,
      width: example.width,
      height: example.height,
    }),
  );
  if (stage === "wires")
    for (const w of example.wires) {
      svg.append(
        node("line", {
          x1: w.a[0],
          y1: w.a[1],
          x2: w.b[0],
          y2: w.b[1],
          stroke: "#e44b35",
          "stroke-width": 3,
        }),
      );
      for (const p of [w.a, w.b])
        svg.append(
          node("circle", { cx: p[0], cy: p[1], r: 3, fill: "#16818c" }),
        );
    }
  else if (stage === "nets" && example.raw) {
    // Each wire takes the colour of the net the join put it in; dots mark the
    // part pins on that net. Nets that reach no part (text, junctions) stay grey.
    const parts = new Set(
      example.nets.flatMap((n) => n.members.map((id) => Number(id.slice(1)))),
    );
    for (const [i, n] of example.raw.nodes.entries()) {
      const pins = n.pins.filter((p) => parts.has(p.component_idx));
      const stroke = pins.length ? `hsl(${(i * 137) % 360} 70% 42%)` : "#9aa0a6";
      for (const k of n.wires) {
        const [a, b] = example.raw.wires[k];
        svg.append(
          node("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke, "stroke-width": 4, "stroke-linecap": "round" }),
        );
      }
      for (const p of pins)
        svg.append(node("circle", { cx: p.x, cy: p.y, r: 5, fill: stroke, stroke: "#fff", "stroke-width": 1.5 }));
    }
  } else {
    // Reference nets have no wire geometry: link part centres along the shortest
    // spanning tree, which shows membership without implying a routed wire.
    const nets = stage === "reference" ? example.referenceNets : example.nets;
    for (const [i, net] of (nets || []).entries()) {
      const pts = net.members
        .map((id) => example.components.find((c) => c.id === id))
        .filter(Boolean)
        .map((c) => [c.bbox[0] + c.bbox[2] / 2, c.bbox[1] + c.bbox[3] / 2]);
      const stroke = `hsl(${(i * 137) % 360} 65% 40%)`;
      const inTree = [0];
      while (inTree.length < pts.length) {
        let best = null;
        for (const a of inTree)
          for (let b = 0; b < pts.length; b++) {
            if (inTree.includes(b)) continue;
            const d = Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]);
            if (!best || d < best.d) best = { a, b, d };
          }
        inTree.push(best.b);
        svg.append(
          node("line", {
            x1: pts[best.a][0], y1: pts[best.a][1], x2: pts[best.b][0], y2: pts[best.b][1],
            stroke, "stroke-width": 3, "stroke-dasharray": "7 4",
          }),
        );
      }
      for (const p of pts)
        svg.append(node("circle", { cx: p[0], cy: p[1], r: 4, fill: stroke }));
    }
  }
  return svg;
}
async function start() {
  try {
    const response = await fetch("examples/index.json");
    if (!response.ok) throw Error("Examples unavailable");
    const examples = (await response.json()).map(validateExample);
    // Full pipeline output (wires, nodes, pins) for the prediction views.
    await Promise.all(
      examples.map(async (e) => {
        const r = await fetch(`examples/${e.id}.raw.json`);
        if (r.ok) e.raw = await r.json();
      }),
    );
    const teaser =
      examples.find((e) => e.id === "c84-d2-p1") || examples.at(-1);
    $("#teaser-wires").append(visualization(teaser, "wires"));
    $("#teaser-nets").append(visualization(teaser, "nets"));
    const select = $("#paper-example");
    select.replaceChildren();
    for (const e of examples) {
      const option = document.createElement("option");
      option.value = e.id;
      option.textContent = e.title;
      select.append(option);
    }
    function render() {
      const e = examples.find((e) => e.id === select.value);
      const stage = $("#paper-stage").value;
      $("#paper-input").src = e.image;
      $("#paper-input").alt = e.title;
      $("#paper-output").replaceChildren();
      $("#paper-output-label").textContent =
        $("#paper-stage").selectedOptions[0].textContent;
      if (["occlusion", "threshold", "closed"].includes(stage)) {
        const img = document.createElement("img");
        img.src =
          stage === "occlusion"
            ? e.preprocessed
            : `examples/${e.id}.${stage}.png`;
        img.alt = `Actual ${stage} preprocessing output for ${e.title}`;
        $("#paper-output").append(img);
      } else $("#paper-output").append(visualization(e, stage));
      $("#paper-caption").textContent =
        stage === "reference"
          ? "Human-verified reference nets, shown separately from predictions. Dashed links join the parts of each net; they show membership, not wire routes."
          : stage === "nets"
            ? "Uncorrected pipeline prediction using annotated component boxes. Wire colour shows the net each wire joined; dots mark the part pins on that net. Grey wires reach no part."
            : stage === "wires"
              ? "Uncorrected CPU prediction: red segments and teal endpoints. Components are supplied annotations, not detector predictions."
              : stage === "occlusion"
                ? "Actual local-median component occlusion in the benchmark image frame."
                : "Actual extraction mask in its native cropped region of interest; crop origins are recorded in the example provenance.";
    }
    select.onchange = render;
    $("#paper-stage").onchange = render;
    render();
  } catch (error) {
    $("#paper-caption").textContent = error.message;
  }
}
start();
