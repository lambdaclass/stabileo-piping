import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, load_example_bundle_json } from "../src/wasm/piping_wasm.js";
import { drawOptions } from "../src/draw-pipe.ts";
import { normalizeBundle } from "../src/types.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const net = normalizeBundle(JSON.parse(load_example_bundle_json("pump-to-vessel")).data).network;
const bridge = { from: 12, to: 14, viaZ: 6 };
test("A direct route hits the bay. Both raised paths preserve the original nodes and include exactly three elbow losses", () => {
  const before = structuredClone(net);
  const [blocked] = drawOptions(net, { from: 12, to: 14 });
  assert.equal(blocked.conflicts.length, 2);
  assert.match(blocked.conflicts[0], /Exchanger Bay/);
  const trials = drawOptions(net, bridge);
  assert.deepEqual(
    trials.map((t) => t.order),
    ["Z → X → Y → Z", "Z → Y → X → Z"],
  );
  for (const t of trials) {
    assert.equal(t.conflicts.length, 0);
    assert.equal(t.runs.length, 4);
    assert.equal(t.network.nodes.length, net.nodes.length + 3);
    assert.equal(t.runs.at(-1).to, 14);
    assert.ok(Math.abs(t.length - (12.6 - 3 * 0.225 * (2 - Math.PI / 2))) < 1e-10);
    assert.deepEqual(
      t.runs.map((e) => e.kind.bendRadiusM),
      [0.225, 0.225, 0.225, undefined],
    );
    assert.deepEqual(
      t.runs.flatMap((e) => e.hydraulicData?.fittings ?? []),
      Array(3).fill({ kind: "elbow90", radiusRatio: 1.5 }),
    );
  }
  assert.deepEqual(net, before);
});
test("A beam rules out only the affected elbow order and the clear route comes first", () => {
  const rack = {
    name: "Steel",
    omitted: 0,
    beams: [],
    boxes: [{ id: "M1", min: [13, -0.2, 5.8], max: [14, 0.2, 6.2] }],
  };
  const [good, bad] = drawOptions(net, bridge, rack);
  assert.equal(good.order, "Z → Y → X → Z");
  assert.deepEqual(good.conflicts, []);
  assert.match(bad.conflicts.join(), /M1/);
});
test("End demand and insulation belong to the new pipe. Existing nodes keep their boundaries", () => {
  const n = structuredClone(net);
  n.edges.find((e) => e.id === 14).kind.insulationThicknessM = 0.06;
  const [t] = drawOptions(n, { from: 14, to: [20, 2.5, 6], demandLps: 4 });
  assert.equal(t.network.nodes.at(-1).hydraulic.demandM3S, 0.004);
  assert.equal(t.network.nodes.at(-2).hydraulic.demandM3S, 0);
  assert.ok(t.runs.every((e) => e.kind.insulationThicknessM === 0.06));
  assert.deepEqual(t.network.nodes.slice(0, n.nodes.length), n.nodes);
  assert.throws(() => drawOptions(net, { ...bridge, demandLps: 2 }), /boundary/);
});
test("Do not invent a tie at an occupied port, a bend, an oblique branch or coincident coordinates", () => {
  for (const id of [3, 5, 13])
    assert.throws(() => drawOptions(net, { from: id, to: [20, 0, 5] }), /station|occupied|bend/);
  assert.throws(() => drawOptions(net, { from: 14, to: [16, 6, 3.2] }), /perpendicular/);
  assert.throws(() => drawOptions(net, { from: 12, to: [16, 2.5, 3.2] }), /Snap/);
  assert.throws(() => drawOptions(net, { from: 14, to: [16.1, 2.5, 3.2] }), /150 mm/);
  assert.throws(() => drawOptions(net, { ...bridge, viaZ: NaN }), /finite/);
  assert.throws(() => drawOptions({ ...net, stressData: { cases: { HOT: {} } } }, bridge), /recorded stress/);
  assert.throws(() => drawOptions({ ...net, nodes: [...net.nodes, net.nodes[0]] }, bridge), /duplicate/);
});
