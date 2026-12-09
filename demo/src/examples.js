// Validation for the static example records in public/examples/index.json.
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
    /^[a-z][a-z0-9+.-]*:/i.test(e.image) ||
    e.image.startsWith("/") ||
    e.image.split("/").includes("..")
  )
    fail("Example image must be a relative local path.");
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
