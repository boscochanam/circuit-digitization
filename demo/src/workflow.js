// Pure state for the guided workflow. Every step keeps the automatic output next to
// the working copy, so corrections are always counted against what the pipeline did.
export const STEPS = ["components", "wires", "nets", "export"];

const clone = (v) => structuredClone(v);
const fail = (m) => {
  throw new Error(m);
};
const finite = (n) => typeof n === "number" && Number.isFinite(n);
const point = (p) => Array.isArray(p) && p.length === 2 && p.every(finite);

export function boxPoly([x, y, w, h]) {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}
export function aabb(poly) {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function layer(items) {
  return { auto: clone(items), items: clone(items), history: [] };
}
function commit(l, items) {
  if (JSON.stringify(items) === JSON.stringify(l.items)) return l;
  return { ...l, items, history: [...l.history, l.items] };
}

/**
 * Display ids in reading order (top to bottom in bands, then left to right): parts p1..pK,
 * text/junction/crossover boxes j1..jM. The array order, which pipeline indices refer to,
 * is unchanged.
 */
export function readingIds(components, nonPart, height) {
  const skip = new Set(nonPart);
  const band = Math.max(1, height / 25);
  const order = components
    .map((c, i) => {
      const [x0, y0, x1, y1] = aabb(c.poly);
      return { i, row: Math.floor((y0 + y1) / 2 / band), x: (x0 + x1) / 2 };
    })
    .sort((a, b) => a.row - b.row || a.x - b.x);
  const out = components.map((c) => ({ ...c }));
  let p = 0, j = 0;
  for (const { i } of order) out[i].id = skip.has(out[i].cls) ? `j${++j}` : `p${++p}`;
  return out;
}

/** New session. `components` and optionally `wires`/`nodes` come from the pipeline. */
export function createSession({ source, components, wires = null, nodes = null, nonPart = [], renumber = false }) {
  if (renumber) components = readingIds(components, nonPart, source.height);
  if (!source?.width || !source?.height) fail("Source needs image dimensions.");
  const s = {
    source: clone(source),
    components: layer(components),
    wires: wires ? layer(wires) : null,
    nets: null,
    pins: [],
    // Inputs the current wires and nets were computed from, to detect stale stages.
    // Classes that are not electrical parts (text, junction, crossover): they guide the join
    // but are not listed in nets, so net numbering skips nets made only of them.
    nonPart,
    // The pipeline's first fully automatic result. Re-runs after edits replace the
    // working layers, but export and the "Automatic" column keep this one.
    first: { wires: wires ? clone(wires) : null, nets: null },
    // Corrections made on layers that a re-run later replaced, so the log keeps them.
    prior: { wires: { added: 0, removed: 0, changed: 0 }, nets: { added: 0, membership: 0 } },
    wiresFrom: wires ? JSON.stringify(components) : null,
    netsFrom: null,
  };
  return nodes ? withJoin(s, nodes, wires) : s;
}

/**
 * Component-level nets from pipeline nodes (component_idx refers to `components`).
 * Numbered n1..nK with no gaps: nets with more parts first (join order breaks ties),
 * then nets that reach no part at all, which the UI does not list.
 */
export function netsFromNodes(nodes, components, wires, nonPart = []) {
  const skip = new Set(nonPart);
  const nets = nodes.map((n, k) => {
    const members = [...new Set(n.pins.map((p) => components[p.component_idx]?.id).filter(Boolean))];
    const parts = members.filter((id) => !skip.has(components.find((c) => c.id === id)?.cls)).length;
    return {
      k,
      parts,
      members,
      wires: n.wires.map((i) => wires[i]?.id).filter(Boolean),
      pins: n.pins.map((p) => ({ component: components[p.component_idx]?.id, x: p.x, y: p.y })),
    };
  });
  nets.sort((a, b) => b.parts - a.parts || a.k - b.k);
  return nets.map(({ k, parts, ...n }, i) => ({ id: `n${i + 1}`, ...n }));
}

const add = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] + b[k]]));

/** New wires from the extractor. `from` = the components the extraction was run on. */
export function withWires(s, wires, from = s.components.items) {
  const c = corrections({ ...s, prior: undefined });
  return {
    ...s,
    wires: layer(wires),
    nets: null,
    pins: [],
    first: { ...s.first, wires: s.first?.wires ?? clone(wires) },
    prior: s.wires
      ? { wires: add(s.prior.wires, c.wires), nets: add(s.prior.nets, c.nets) }
      : s.prior,
    wiresFrom: JSON.stringify(from),
    netsFrom: null,
  };
}
/** New nets from the join. `from` = the components the join was run on (node indices refer to it). */
export function withJoin(s, nodes, wireItems = s.wires.items, from = s.components.items) {
  const nets = netsFromNodes(nodes, from, wireItems, s.nonPart);
  const c = corrections({ ...s, prior: undefined });
  return {
    ...s,
    nets: layer(nets),
    first: { ...s.first, nets: s.first?.nets ?? clone(nets) },
    prior: s.nets ? { ...s.prior, nets: add(s.prior.nets, c.nets) } : s.prior,
    netsFrom: JSON.stringify([from, wireItems]),
  };
}

export const wiresStale = (s) => !s.wires || s.wiresFrom !== JSON.stringify(s.components.items);
export const netsStale = (s) =>
  wiresStale(s) || !s.nets || s.netsFrom !== JSON.stringify([s.components.items, s.wires.items]);

function nextId(items, prefix) {
  let i = 1;
  while (items.some((x) => x.id === `${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}
const within = (s, [x, y]) => x >= 0 && y >= 0 && x <= s.source.width && y <= s.source.height;

export function editComponents(s, action) {
  const items = clone(s.components.items);
  if (action.type === "add") {
    const [x, y, w, h] = action.box ?? [];
    if (![x, y, w, h].every(finite) || w < 4 || h < 4) fail("Draw a box at least 4 px wide and tall.");
    const poly = boxPoly([x, y, w, h]);
    if (!poly.every((p) => within(s, p))) fail("The box must stay inside the image.");
    const prefix = (s.nonPart ?? []).includes(action.cls) ? "j" : "p";
    // Never reuse an automatic id, so a deleted and a new box are not taken as one change.
    items.push({ id: nextId([...items, ...s.components.auto], prefix), cls: action.cls, label: action.label, poly, origin: "user" });
  } else {
    const i = items.findIndex((c) => c.id === action.id);
    if (i < 0) fail("Unknown component.");
    if (action.type === "delete") items.splice(i, 1);
    else if (action.type === "relabel") {
      if (!Number.isInteger(action.cls)) fail("Choose a component class.");
      items[i] = { ...items[i], cls: action.cls, label: action.label };
    } else fail("Unknown component edit.");
  }
  return { ...s, components: commit(s.components, items) };
}

export function editWires(s, action) {
  if (!s.wires) fail("Wires have not been extracted yet.");
  const items = clone(s.wires.items);
  if (action.type === "add") {
    if (!point(action.a) || !point(action.b)) fail("A wire needs two points.");
    if (!within(s, action.a) || !within(s, action.b)) fail("Wire endpoints must stay inside the image.");
    if (Math.hypot(action.a[0] - action.b[0], action.a[1] - action.b[1]) < 3) fail("Draw a longer wire.");
    items.push({ id: nextId(items, "uw"), a: action.a, b: action.b, origin: "user" });
  } else {
    const i = items.findIndex((w) => w.id === action.id);
    if (i < 0) fail("Unknown wire.");
    if (action.type === "delete") items.splice(i, 1);
    else if (action.type === "move") {
      if (!["a", "b"].includes(action.end) || !point(action.to) || !within(s, action.to))
        fail("Move the endpoint inside the image.");
      items[i] = { ...items[i], [action.end]: action.to.map((v) => Math.round(v * 10) / 10) };
    } else fail("Unknown wire edit.");
  }
  return { ...s, wires: commit(s.wires, items) };
}

export function editNets(s, action) {
  if (!s.nets) fail("Nets have not been computed yet.");
  const items = clone(s.nets.items);
  if (action.type === "create") {
    items.push({ id: nextId(items, "user-net-"), members: [], wires: [], pins: [] });
  } else if (action.type === "membership") {
    const net = items.find((n) => n.id === action.net);
    if (!net) fail("Unknown net.");
    if (!s.components.items.some((c) => c.id === action.component)) fail("Unknown component.");
    net.members = action.add
      ? [...new Set([...net.members, action.component])]
      : net.members.filter((m) => m !== action.component);
  } else fail("Unknown net edit.");
  return { ...s, nets: commit(s.nets, items) };
}

export function undo(s, step) {
  const l = s[step];
  if (!l?.history.length) return s;
  return { ...s, [step]: { ...l, items: l.history.at(-1), history: l.history.slice(0, -1) } };
}
export function resetStep(s, step) {
  const l = s[step];
  if (!l) return s;
  return { ...s, [step]: commit(l, clone(l.auto)) };
}

/** Corrections relative to the automatic output of each step. */
export function corrections(s) {
  const diff = (l, same) => {
    if (!l) return { added: 0, removed: 0, changed: 0 };
    const auto = new Map(l.auto.map((x) => [x.id, x]));
    const now = new Map(l.items.map((x) => [x.id, x]));
    return {
      added: l.items.filter((x) => !auto.has(x.id)).length,
      removed: l.auto.filter((x) => !now.has(x.id)).length,
      changed: l.items.filter((x) => auto.has(x.id) && !same(auto.get(x.id), x)).length,
    };
  };
  const components = diff(s.components, (a, b) => a.cls === b.cls);
  const wires = diff(s.wires, (a, b) => JSON.stringify([a.a, a.b]) === JSON.stringify([b.a, b.b]));
  let membership = 0;
  if (s.nets) {
    const auto = new Map(s.nets.auto.map((n) => [n.id, n]));
    for (const n of s.nets.items) {
      const before = auto.get(n.id)?.members ?? [];
      membership += n.members.filter((m) => !before.includes(m)).length;
      membership += before.filter((m) => !n.members.includes(m)).length;
    }
  }
  let nets = { added: s.nets ? s.nets.items.filter((n) => !s.nets.auto.some((a) => a.id === n.id)).length : 0, membership };
  let wiresAll = wires;
  if (s.prior) {
    wiresAll = add(wires, s.prior.wires);
    nets = add(nets, s.prior.nets);
  }
  const total =
    components.added + components.removed + components.changed +
    wiresAll.added + wiresAll.removed + wiresAll.changed +
    nets.added + nets.membership;
  return { components, wires: wiresAll, nets, total };
}

/** Greedy max-IoU matching of boxes (AABB IoU >= thr), as the paper's end-to-end scoring. */
export function matchBoxes(current, reference, thr = 0.3) {
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
    const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const inter = ix * iy;
    const u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
    return u > 0 ? inter / u : 0;
  };
  const pairs = [];
  current.forEach((c, i) =>
    reference.forEach((r, j) => {
      const v = iou(aabb(c.poly), aabb(r.poly));
      if (v >= thr) pairs.push([v, i, j]);
    }),
  );
  pairs.sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2]);
  const map = new Map();
  const used = new Set();
  for (const [, i, j] of pairs) {
    if (map.has(i) || used.has(j)) continue;
    map.set(i, j);
    used.add(j);
  }
  return map;
}

/** Nets as reference-index member lists, for scoring against reference nets. */
export function netsInReferenceIndex(nets, components, reference) {
  const map = matchBoxes(components, reference);
  const index = new Map(components.map((c, i) => [c.id, i]));
  return nets.map((n) =>
    n.members.map((id) => map.get(index.get(id))).filter((j) => j !== undefined),
  );
}

export function exportSession(s, info) {
  const c = corrections(s);
  const nameOf = (cls) => info?.component_types?.[String(cls)] ?? `class-${cls}`;
  return {
    format: "circuit-digitization/assisted-v1",
    notice:
      "Structural connectivity only: component memberships, no component values, device models or pin-level simulation semantics.",
    // Coordinates are in the working frame (width x height). For uploads, divide by
    // `scale` to map them onto the original image.
    source: {
      kind: s.source.kind, title: s.source.title, width: s.source.width, height: s.source.height,
      start: s.source.start,
      original_width: s.source.original?.[0] ?? s.source.width,
      original_height: s.source.original?.[1] ?? s.source.height,
      scale: s.source.original ? s.source.width / s.source.original[0] : 1,
    },
    pipeline: info?.config ?? null,
    corrections: c,
    components: s.components.items.map((x) => ({
      id: x.id,
      class: nameOf(x.cls),
      origin: x.origin,
      score: x.score ?? null,
      polygon: x.poly,
    })),
    wires: s.wires?.items.map((w) => ({ id: w.id, a: w.a, b: w.b, origin: w.origin })) ?? [],
    nets: s.nets?.items.map((n) => ({ id: n.id, members: n.members })) ?? [],
    automatic: {
      components: s.components.auto.map((x) => ({ id: x.id, class: nameOf(x.cls), polygon: x.poly })),
      wires: (s.first?.wires ?? s.wires?.auto ?? []).map((w) => ({ id: w.id, a: w.a, b: w.b })),
      nets: (s.first?.nets ?? s.nets?.auto ?? []).map((n) => ({ id: n.id, members: n.members, pins: n.pins })),
    },
  };
}

/** Structural netlist over `parts` (component ids); single-part nets are kept and marked. */
export function netlistText(s, info, which = "corrected") {
  const nameOf = (cls) => info?.component_types?.[String(cls)] ?? `class-${cls}`;
  const auto = which === "automatic";
  const comps = auto ? s.components.auto : s.components.items;
  const keep = new Set(s.parts ?? comps.map((c) => c.id));
  const nets = ((auto ? s.first?.nets ?? s.nets?.auto : s.nets?.items) ?? [])
    .map((n) => ({ id: n.id, members: n.members.filter((m) => keep.has(m)) }))
    .filter((n) => n.members.length);
  const c = corrections(s);
  const byId = (a, b) => a.localeCompare(b, "en", { numeric: true });
  for (const n of nets) n.members.sort(byId);
  return [
    "# Structural netlist: which parts share a net (not SPICE).",
    `# ${String(s.source.title).replace(/[\u0000-\u001f\u007f]+/g, " ")} | ${auto ? "automatic pipeline output" : `with ${c.total} correction${c.total === 1 ? "" : "s"}`}`,
    ...comps.filter((x) => keep.has(x.id)).sort((a, b) => byId(a.id, b.id)).map((x) => `PART ${x.id} ${JSON.stringify(nameOf(x.cls))}`),
    ...nets.map((n) => `NET ${n.id} ${n.members.join(" ")}${n.members.length === 1 ? "  # one part only" : ""}`),
  ].join("\n");
}
