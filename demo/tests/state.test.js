import test from "node:test";
import assert from "node:assert/strict";
import {
  createState,
  validateExample,
  edit,
  undo,
  reset,
  graphFor,
  exportGraph,
  netlist,
  correctionCount,
} from "../src/state.js";

const example = () => ({
  id: "fixture",
  title: "Unit test fixture",
  image: "/examples/fixture.png",
  width: 100,
  height: 80,
  provenance: "Synthetic test fixture only",
  components: [
    { id: "c0", label: "resistor", bbox: [10, 10, 20, 10] },
    { id: "c1", label: "capacitor", bbox: [60, 30, 10, 20] },
  ],
  wires: [{ id: "w0", a: [30, 15], b: [60, 35] }],
  nets: [
    { id: "n0", members: ["c0"] },
    { id: "n1", members: ["c1"] },
  ],
  referenceNets: [{ id: "r0", members: ["c0", "c1"] }],
});

test("validation and state creation isolate every nested original object", () => {
  const source = example();
  const state = createState(source);
  state.corrected.components[0].bbox[0] = 99;
  state.corrected.nets[0].members.push("c1");
  assert.deepEqual(state.original, source);
  source.components[0].label = "changed upstream";
  assert.equal(state.original.components[0].label, "resistor");
});

test("label edit is immutable; no-op edits do not add history", () => {
  const state = createState(example());
  const changed = edit(state, {
    type: "label",
    componentId: "c0",
    label: " R1 ",
  });
  assert.equal(changed.corrected.components[0].label, "R1");
  assert.equal(state.corrected.components[0].label, "resistor");
  assert.equal(changed.history.length, 1);
  assert.equal(
    edit(changed, { type: "label", componentId: "c0", label: "R1" }),
    changed,
  );
  assert.throws(
    () => edit(state, { type: "label", componentId: "c0", label: " " }),
    /label/,
  );
  assert.throws(
    () => edit(state, { type: "label", componentId: "missing", label: "R1" }),
    /Unknown component/,
  );
});

test("membership add/remove is idempotent and leaves independent reference untouched", () => {
  const state = createState(example());
  const added = edit(state, {
    type: "membership",
    componentId: "c0",
    netId: "n1",
    add: true,
  });
  assert.deepEqual(added.corrected.nets[1].members, ["c1", "c0"]);
  assert.equal(
    edit(added, {
      type: "membership",
      componentId: "c0",
      netId: "n1",
      add: true,
    }),
    added,
  );
  const removed = edit(added, {
    type: "membership",
    componentId: "c0",
    netId: "n0",
    add: false,
  });
  assert.deepEqual(removed.corrected.nets[0].members, []);
  assert.deepEqual(
    removed.original.referenceNets,
    state.original.referenceNets,
  );
  assert.throws(
    () =>
      edit(state, {
        type: "membership",
        componentId: "c0",
        netId: "missing",
        add: true,
      }),
    /Unknown net/,
  );
});

test("undo and reset preserve complete snapshots; reset can itself be undone", () => {
  const initial = createState(example());
  const label = edit(initial, {
    type: "label",
    componentId: "c0",
    label: "R1",
  });
  const membership = edit(label, {
    type: "membership",
    componentId: "c0",
    netId: "n1",
    add: true,
  });
  assert.deepEqual(undo(membership), label);
  assert.deepEqual(undo(label), initial);
  assert.equal(undo(initial), initial);
  const restored = reset(membership);
  assert.deepEqual(restored.corrected, initial.corrected);
  assert.deepEqual(undo(restored), membership);
  assert.equal(reset(initial), initial);
});

test("export reports actual outstanding differences rather than action history", () => {
  let state = createState(example());
  state = edit(state, { type: "label", componentId: "c0", label: "R1" });
  state = edit(state, { type: "label", componentId: "c0", label: "R2" });
  assert.equal(correctionCount(state), 1);
  assert.equal(exportGraph(state, "corrected").correctionCount, 1);
  const restored = exportGraph(reset(state), "corrected");
  assert.equal(restored.correctionCount, 0);
  assert.equal(restored.hasCorrections, false);
  assert.equal(exportGraph(state, "original").hasCorrections, false);
});

test("mode selection keeps original, reference, and corrected connectivity distinct", () => {
  const state = createState(example());
  assert.deepEqual(graphFor(state, "reference").nets, example().referenceNets);
  assert.deepEqual(graphFor(state, "original").nets, example().nets);
  for (const mode of ["bogus", undefined, "prediction"])
    assert.throws(() => graphFor(state, mode), /Unknown graph mode/);
  assert.throws(() => exportGraph(state, "bogus"), /Unknown graph mode/);
  const source = example();
  delete source.referenceNets;
  const missing = createState(source);
  assert.equal(graphFor(missing, "reference"), null);
  assert.throws(() => exportGraph(missing, "reference"), /unavailable/);
  assert.match(netlist(null), /not supplied/);
});

test("new net supports undo, duplicate rejection, and safe arbitrary ids", () => {
  const state = createState(example());
  const added = edit(state, { type: "createNet", netId: " user-net " });
  assert.deepEqual(added.corrected.nets.at(-1), {
    id: "user-net",
    members: [],
  });
  assert.equal(correctionCount(added), 1);
  assert.deepEqual(undo(added), state);
  assert.throws(
    () => edit(added, { type: "createNet", netId: "user-net" }),
    /already exists/,
  );
  assert.throws(() => edit(state, { type: "createNet", netId: " " }), /net id/);
});

test("structural netlist JSON-quotes labels and explicitly disclaims SPICE", () => {
  const state = edit(createState(example()), {
    type: "label",
    componentId: "c0",
    label: "<img src=x onerror=alert(1)>\nNET fake",
  });
  const output = netlist(state.corrected, "corrected");
  assert.match(output, /Not SPICE/);
  assert.match(output, /\\nNET fake/);
  assert.equal(
    output.split("\n").filter((line) => line.startsWith("NET ")).length,
    2,
  );
  const exported = exportGraph(state, "corrected");
  assert.equal(exported.view, "corrected");
  exported.nets[0].members.push("c1");
  assert.deepEqual(state.corrected.nets[0].members, ["c0"]);
});

test("validation rejects malformed schema, duplicate ids, dangling memberships, and nonfinite coordinates", () => {
  for (const mutate of [
    (e) => {
      e.width = 0;
    },
    (e) => {
      e.image = "//remote/image.png";
    },
    (e) => {
      e.components[0].bbox[2] = -2;
    },
    (e) => {
      e.components[0].bbox[0] = NaN;
    },
    (e) => {
      e.wires[0].a = [Infinity, 0];
    },
    (e) => {
      e.wires[0].b = [0];
    },
    (e) => {
      e.components[1].id = "c0";
    },
    (e) => {
      e.nets[0].members = ["unknown"];
    },
  ]) {
    const source = example();
    mutate(source);
    assert.throws(() => validateExample(source));
  }
});

test("all component corners and wire endpoints must remain in declared coordinate bounds", () => {
  for (const mutate of [
    (e) => {
      e.components[0].bbox[0] = -1;
    },
    (e) => {
      e.components[0].bbox = [95, 10, 10, 10];
    },
    (e) => {
      e.components[0].bbox = [10, 75, 10, 10];
    },
    (e) => {
      e.wires[0].a = [-1, 0];
    },
    (e) => {
      e.wires[0].b = [101, 80];
    },
  ]) {
    const source = example();
    mutate(source);
    assert.throws(() => validateExample(source), /bounds/);
  }
  const source = example();
  source.wires[0].b = [100, 80];
  assert.deepEqual(validateExample(source), source);
});
