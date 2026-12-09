import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../src/workflow.js";

const source = { kind: "example", title: "t", width: 100, height: 100, start: "annotations" };
const comps = [
  { id: "c0", cls: 37, poly: W.boxPoly([10, 10, 10, 10]), origin: "annotation" },
  { id: "c1", cls: 4, poly: W.boxPoly([60, 60, 10, 10]), origin: "annotation" },
];
const wires = [{ id: "w0", a: [20, 15], b: [60, 65], origin: "auto" }];
const nodes = [
  { node_id: 0, wires: [0], pins: [{ component_idx: 0, x: 20, y: 15 }, { component_idx: 1, x: 60, y: 65 }] },
];
const fresh = () => W.createSession({ source, components: comps, wires, nodes });

test("a session starts with no corrections and nothing stale", () => {
  const s = fresh();
  assert.equal(W.corrections(s).total, 0);
  assert.equal(W.wiresStale(s), false);
  assert.equal(W.netsStale(s), false);
  assert.deepEqual(s.nets.items[0].members, ["c0", "c1"]);
  assert.equal(s.nets.items[0].id, "n1");
  assert.deepEqual(s.nets.items[0].wires, ["w0"]);
});

test("component edits are counted and make wires and nets stale", () => {
  let s = W.editComponents(fresh(), { type: "add", box: [30, 30, 8, 8], cls: 19 });
  s = W.editComponents(s, { type: "relabel", id: "c0", cls: 38 });
  s = W.editComponents(s, { type: "delete", id: "c1" });
  assert.deepEqual(W.corrections(s).components, { added: 1, removed: 1, changed: 1 });
  assert.equal(W.wiresStale(s), true);
  assert.equal(W.netsStale(s), true);
  assert.equal(s.components.items.at(-1).origin, "user");
  assert.throws(() => W.editComponents(s, { type: "add", box: [95, 95, 10, 10], cls: 1 }), /inside/);
  assert.throws(() => W.editComponents(s, { type: "add", box: [5, 5, 2, 2], cls: 1 }), /4 px/);
});

test("undo and reset restore earlier states without losing history", () => {
  const s0 = fresh();
  const s1 = W.editComponents(s0, { type: "delete", id: "c0" });
  assert.deepEqual(W.undo(s1, "components").components.items, s0.components.items);
  const r = W.resetStep(s1, "components");
  assert.deepEqual(r.components.items, s0.components.items);
  assert.equal(r.components.history.length, 2);
  assert.equal(W.resetStep(s0, "components").components, s0.components);
});

test("wire edits: add, move with rounding, delete; nets go stale", () => {
  let s = W.editWires(fresh(), { type: "add", a: [1, 1], b: [40, 1] });
  s = W.editWires(s, { type: "move", id: "w0", end: "a", to: [21.234, 15.06] });
  assert.deepEqual(s.wires.items[0].a, [21.2, 15.1]);
  s = W.editWires(s, { type: "delete", id: "uw1" });
  assert.deepEqual(W.corrections(s).wires, { added: 0, removed: 0, changed: 1 });
  assert.equal(W.wiresStale(s), false);
  assert.equal(W.netsStale(s), true);
  assert.throws(() => W.editWires(s, { type: "add", a: [1, 1], b: [2, 1] }), /longer/);
});

test("net membership edits and new nets are counted", () => {
  let s = W.editNets(fresh(), { type: "membership", net: "n1", component: "c1", add: false });
  s = W.editNets(s, { type: "create" });
  s = W.editNets(s, { type: "membership", net: "user-net-1", component: "c1", add: true });
  // Leaving n0 and joining the new net are two membership changes.
  assert.deepEqual(W.corrections(s).nets, { added: 1, membership: 2 });
  assert.equal(W.corrections(s).total, 3);
  assert.throws(() => W.editNets(s, { type: "membership", net: "nope", component: "c1", add: true }), /Unknown net/);
});

test("box matching is greedy max-IoU with the 0.3 threshold", () => {
  const ref = [{ poly: W.boxPoly([0, 0, 10, 10]) }, { poly: W.boxPoly([50, 50, 10, 10]) }];
  const cur = [{ poly: W.boxPoly([1, 1, 10, 10]) }, { poly: W.boxPoly([80, 80, 5, 5]) }, { poly: W.boxPoly([52, 52, 10, 10]) }];
  assert.deepEqual([...W.matchBoxes(cur, ref)], [[0, 0], [2, 1]]);
  const nets = [{ members: ["a", "b", "c"] }];
  const comps = cur.map((c, i) => ({ ...c, id: "abc"[i] }));
  assert.deepEqual(W.netsInReferenceIndex(nets, comps, ref), [[0, 1]]);
});

test("export keeps automatic and corrected output side by side", () => {
  const s = W.editComponents(fresh(), { type: "relabel", id: "c0", cls: 38 });
  const info = { component_types: { 37: "resistor", 38: "resistor-adjustable", 4: "capacitor-unpolarized" } };
  const out = W.exportSession(s, info);
  assert.equal(out.components[0].class, "resistor-adjustable");
  assert.equal(out.automatic.components[0].class, "resistor");
  assert.equal(out.corrections.total, 1);
  const text = W.netlistText({ ...s, parts: ["c0", "c1"] }, info);
  assert.match(text, /^NET n1 c0 c1$/m);
  assert.match(text, /^PART c0 "resistor-adjustable"$/m);
  assert.match(W.netlistText({ ...s, parts: ["c0", "c1"] }, info, "automatic"), /^PART c0 "resistor"$/m);
  const single = W.editNets(s, { type: "membership", net: "n1", component: "c1", add: false });
  assert.match(W.netlistText({ ...single, parts: ["c0", "c1"] }, info), /^NET n1 c0  # one part only$/m);
});

test("nets are numbered n1..nK with part nets first and no gaps", () => {
  const cs = [...comps, { id: "c2", cls: 19, poly: W.boxPoly([40, 40, 4, 4]), origin: "annotation" }];
  const ns = [
    { node_id: 0, wires: [], pins: [{ component_idx: 2, x: 42, y: 42 }] }, // junction only
    { node_id: 1, wires: [], pins: [{ component_idx: 0, x: 20, y: 15 }] }, // one part
    { node_id: 2, wires: [0], pins: [{ component_idx: 0, x: 20, y: 15 }, { component_idx: 1, x: 60, y: 65 }] },
  ];
  const s = W.createSession({ source, components: cs, wires, nodes: ns, nonPart: [19] });
  assert.deepEqual(s.nets.items.map((n) => [n.id, n.members]), [
    ["n1", ["c0", "c1"]],
    ["n2", ["c0"]],
    ["n3", ["c2"]],
  ]);
});

test("a result computed from older components is stale, not silently applied", () => {
  const s0 = fresh();
  const sent = s0.components.items;
  const s1 = W.editComponents(s0, { type: "delete", id: "c1" });
  const s2 = W.withWires(s1, wires, sent);
  assert.equal(W.wiresStale(s2), true);
});

test("re-runs keep the first automatic result and the replaced corrections", () => {
  let s = W.editNets(fresh(), { type: "create" });
  s = W.editWires(s, { type: "delete", id: "w0" });
  s = W.editComponents(s, { type: "relabel", id: "c0", cls: 38 });
  const before = W.corrections(s);
  s = W.withWires(s, [{ id: "w0", a: [21, 15], b: [60, 65], origin: "auto" }]);
  s = W.withJoin(s, nodes);
  const after = W.corrections(s);
  assert.equal(after.wires.removed, 1);
  assert.equal(after.nets.added, 1);
  assert.equal(after.total, before.total);
  const out = W.exportSession(s, null);
  assert.deepEqual(out.automatic.wires[0].a, [20, 15]);
  assert.match(W.netlistText({ ...s, source: { ...s.source, title: "a\nNET evil" } }, null), /# a NET evil \|/);
});

test("display ids follow reading order and are never reused", () => {
  const cs = [
    { id: "d0", cls: 37, poly: W.boxPoly([60, 60, 10, 10]) },
    { id: "d1", cls: 19, poly: W.boxPoly([40, 10, 4, 4]) },
    { id: "d2", cls: 4, poly: W.boxPoly([10, 10, 10, 10]) },
  ];
  let s = W.createSession({ source, components: cs, nonPart: [19], renumber: true });
  assert.deepEqual(s.components.items.map((c) => c.id), ["p2", "j1", "p1"]);
  s = W.editComponents(s, { type: "delete", id: "p2" });
  s = W.editComponents(s, { type: "add", box: [30, 30, 8, 8], cls: 37 });
  assert.equal(s.components.items.at(-1).id, "p3");
  assert.deepEqual(W.corrections(s).components, { added: 1, removed: 1, changed: 0 });
});
