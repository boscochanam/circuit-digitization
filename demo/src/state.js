const clone = (value) => structuredClone(value);
const fail = (message) => {
  throw new Error(message);
};
const finite = (value) => typeof value === "number" && Number.isFinite(value);

export function validateExample(input) {
  const e = clone(input);
  if (!e || typeof e.id !== "string" || !e.id || typeof e.title !== "string")
    fail("Example needs an id and title.");
  if (
    typeof e.image !== "string" ||
    !e.image.startsWith("/") ||
    e.image.startsWith("//")
  )
    fail("Example image must be a local absolute path.");
  if (![e.width, e.height].every((n) => finite(n) && n > 0))
    fail("Invalid image dimensions.");
  const inBounds = ([x, y]) =>
    x >= 0 && y >= 0 && x <= e.width && y <= e.height;
  for (const key of ["components", "wires", "nets"])
    if (!Array.isArray(e[key])) fail(`Missing ${key} array.`);
  const checkIds = (items) => {
    const ids = new Set();
    for (const item of items) {
      if (typeof item.id !== "string" || !item.id || ids.has(item.id))
        fail("Missing or duplicate id.");
      ids.add(item.id);
    }
    return ids;
  };
  const ids = checkIds(e.components);
  for (const c of e.components) {
    if (
      typeof c.label !== "string" ||
      !Array.isArray(c.bbox) ||
      c.bbox.length !== 4 ||
      !c.bbox.every(finite) ||
      c.bbox[2] <= 0 ||
      c.bbox[3] <= 0
    )
      fail("Invalid component box or label.");
    if (
      !inBounds(c.bbox) ||
      !inBounds([c.bbox[0] + c.bbox[2], c.bbox[1] + c.bbox[3]])
    )
      fail("Component box outside image bounds.");
  }
  checkIds(e.wires);
  for (const w of e.wires)
    for (const p of [w.a, w.b]) {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(finite))
        fail("Invalid wire endpoints.");
      if (!inBounds(p)) fail("Wire endpoint outside image bounds.");
    }
  for (const nets of [e.nets, e.referenceNets].filter((n) => n !== undefined)) {
    if (!Array.isArray(nets)) fail("Invalid reference nets.");
    checkIds(nets);
    for (const n of nets) {
      if (!Array.isArray(n.members) || n.members.some((id) => !ids.has(id)))
        fail("Net references an unknown component.");
      n.members = [...new Set(n.members)];
    }
  }
  return e;
}

export function createState(example) {
  const original = validateExample(example);
  return { original, corrected: clone(original), history: [] };
}

export function edit(state, action) {
  const next = clone(state.corrected);
  if (action.type === "createNet") {
    if (
      typeof action.netId !== "string" ||
      !action.netId.trim() ||
      action.netId.length > 120
    )
      fail("Use a net id between 1 and 120 characters.");
    const id = action.netId.trim();
    if (next.nets.some((n) => n.id === id)) fail("Net id already exists.");
    next.nets.push({ id, members: [] });
    return {
      ...state,
      corrected: next,
      history: [...state.history, clone(state.corrected)],
    };
  }
  const c = next.components.find((c) => c.id === action.componentId);
  if (!c) fail("Unknown component.");
  if (action.type === "label") {
    if (
      typeof action.label !== "string" ||
      !action.label.trim() ||
      action.label.length > 120
    )
      fail("Use a label between 1 and 120 characters.");
    c.label = action.label.trim();
  } else if (action.type === "membership") {
    const net = next.nets.find((n) => n.id === action.netId);
    if (!net) fail("Unknown net.");
    net.members = action.add
      ? [...new Set([...net.members, c.id])]
      : net.members.filter((id) => id !== c.id);
  } else fail("Unknown edit.");
  if (JSON.stringify(next) === JSON.stringify(state.corrected)) return state;
  return {
    ...state,
    corrected: next,
    history: [...state.history, clone(state.corrected)],
  };
}

export function undo(state) {
  if (!state.history.length) return state;
  return {
    ...state,
    corrected: clone(state.history.at(-1)),
    history: state.history.slice(0, -1),
  };
}
export function reset(state) {
  if (JSON.stringify(state.corrected) === JSON.stringify(state.original))
    return state;
  return {
    ...state,
    corrected: clone(state.original),
    history: [...state.history, clone(state.corrected)],
  };
}
export function graphFor(state, mode) {
  if (!["original", "corrected", "reference"].includes(mode))
    fail("Unknown graph mode.");
  if (mode === "corrected") return state.corrected;
  if (mode === "reference")
    return state.original.referenceNets === undefined
      ? null
      : { ...state.original, nets: state.original.referenceNets };
  return state.original;
}
export function exportGraph(state, mode) {
  const graph = graphFor(state, mode);
  if (!graph) fail("Reference connectivity is unavailable.");
  const count = mode === "corrected" ? correctionCount(state) : 0;
  return {
    ...clone(graph),
    view: mode,
    sourceProvenance: clone(state.original.provenance ?? null),
    correctionCount: count,
    hasCorrections: count > 0,
    notice:
      "Structural connectivity only. No component values, device models, or pin-level simulation semantics.",
  };
}
export function correctionCount(state) {
  let count = state.corrected.components.filter(
    (c) =>
      state.original.components.find((o) => o.id === c.id)?.label !== c.label,
  ).length;
  const before = new Map(state.original.nets.map((n) => [n.id, n]));
  for (const net of state.corrected.nets) {
    const original = before.get(net.id);
    if (!original) {
      count += 1 + net.members.length;
      continue;
    }
    count += net.members.filter((id) => !original.members.includes(id)).length;
    count += original.members.filter((id) => !net.members.includes(id)).length;
  }
  return count;
}
export function netlist(graph, mode = "original") {
  if (!graph) return "# Reference connectivity not supplied.";
  return [
    "# Structural circuit netlist | " + mode,
    "# Not SPICE. Component membership only; no pin assignments or values.",
    "# Labels are JSON-quoted; source IDs are retained.",
    ...graph.components.map(
      (c) => `COMPONENT ${JSON.stringify(c.id)} ${JSON.stringify(c.label)}`,
    ),
    ...graph.nets.map(
      (n) =>
        `NET ${JSON.stringify(n.id)} ${n.members.map((id) => JSON.stringify(id)).join(" ")}`,
    ),
  ].join("\n");
}
export function provenanceText(value) {
  return typeof value === "string"
    ? value
    : JSON.stringify(value ?? "Provenance not supplied", null, 2);
}
