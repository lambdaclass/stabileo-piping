import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, evaluate_network_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle, DEFAULT_CONSTRAINTS } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { insertPump } from "../src/pump-insert.ts";
import { buildNewLine } from "../src/new-model.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const fixture = (file = "straight") =>
  normalizeBundle(JSON.parse(read("../../docs/examples/cooling-water-" + file + ".json"))).network;
const spec = {
  tag: "P-102",
  centreM: 3,
  spanM: 0.9,
  flowM3H: 72,
  designM: 28,
  shutoffM: 34,
  requiredM: 2.8,
  restraint: "free",
  shaft: "left",
  reverse: false,
};

test("A reverse pump exchanges ports, rotates its shaft and keeps the end elbow and loss once", () => {
  const source = fixture();
  source.edges.find((e) => e.id === 4).kind.minorLossK = 2;
  const before = structuredClone(source);
  const { network, pumpId, from, to } = insertPump(source, 4, { ...spec, reverse: true });
  assert.deepEqual(source, before);
  assert.deepEqual(network.stressData.pumps[7], source.stressData.pumps[7]);
  assert.deepEqual(network.stressData.pumps[pumpId], { centerM: [10.5, 4, 4.6], shaftAxis: [0, -1, 0] });
  const [s, d] = [from, to].map((id) => network.nodes.find((n) => n.id === id));
  assert.ok(s.position[0] > d.position[0]);
  assert.equal(s.name, "P-102 SUC");
  assert.equal(d.support.kind, "free");
  const [near, p, far] = network.edges.slice(network.edges.findIndex((e) => e.id === 4));
  assert.equal(p.from, from);
  assert.equal(p.to, to);
  assert.equal(near.to, to);
  assert.equal(far.from, from);
  assert.equal(near.kind.minorLossK + far.kind.minorLossK, 2);
  assert.equal(near.kind.bendRadiusM, undefined);
  assert.equal(near.hydraulicData?.fittings, undefined);
  assert.equal(far.kind.bendRadiusM, 0.229);
  assert.deepEqual(far.hydraulicData.fittings, source.edges.find((e) => e.id === 4).hydraulicData.fittings);
  const right = insertPump(source, 3, { ...spec, centreM: 2, shaft: "right" });
  assert.deepEqual(right.network.stressData.pumps[right.pumpId].shaftAxis, [1, 0, 0]);
});

test("Ineligible runs, duplicate tags, insufficient room and unusable duty data fail before mutation", () => {
  const net = fixture();
  for (const patch of [
    { centreM: 0.5 },
    { spanM: 8 },
    { spanM: 0.001 },
    { tag: " p-101 " },
    { shutoffM: 28 },
    { flowM3H: 0 },
    { requiredM: -1 },
    { designM: NaN },
    { shaft: "" },
  ])
    assert.throws(() => insertPump(net, 4, { ...spec, ...patch }));
  assert.throws(() => insertPump(net, 2, spec), /horizontal/);
  assert.throws(() => insertPump(net, 4, spec, { lines: [{ edge: 4 }] }), /catalog/);
  net.stressData.sections = { 4: {} };
  assert.throws(() => insertPump(net, 4, spec), /sections/);
  delete net.stressData.sections;
  net.edges.find((e) => e.id === 4).hydraulicData.fittings.push({ kind: "elbow90", radiusRatio: 1.5 });
  assert.throws(() => insertPump(net, 4, spec), /fittings/);
  assert.equal(net.edges.length, 8);
});

test("Manual rests cannot survive a turn, vertical leg or missing intermediate station", () => {
  const { fluid } = fixture();
  for (const legs of [
    [
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, 1],
      [0, 0, 1],
    ],
    [[1, 0, 0]],
    [
      [1, 0, 0],
      [-1, 0, 0],
    ],
  ])
    assert.throws(() => buildNewLine({ fluid, legs, restLegs: [1] }), /horizontal straight/);
});

function solve(net) {
  const reply = JSON.parse(
    evaluate_network_json(
      JSON.stringify(toWasmNetwork(net)),
      JSON.stringify({
        ...DEFAULT_CONSTRAINTS,
        hydraulicOptions: { useFluidProperties: true, includeLossDetails: true },
      }),
    ),
  );
  assert.equal(reply.status, "ok", reply.message);
  const { stress, hydraulics, designVerdict } = normalizeBundle(reply.data).evaluation;
  assert.ok(stress.converged && hydraulics.converged);
  return { stress, hydraulics, designVerdict };
}

test("Saved transfer lines solve at the same fixed flow and show the governing nozzle change", () => {
  for (const [file, decision, ratio, port] of [
    ["straight", "fail", 34.2303, "Suction"],
    ["p101", "pass", 0.3976, "Discharge"],
  ]) {
    const net = fixture(file);
    const { stress, hydraulics, designVerdict } = solve(net);
    assert.equal(designVerdict, decision);
    assert.ok(Math.abs(hydraulics.pumps[0].flowM3S - 0.02) < 1e-8);
    const check = stress.pumpChecks[0];
    assert.ok(Math.abs(check.table5 - ratio) < 0.0001);
    assert.ok(Math.abs(check.nozzles.find((n) => n.name === port).componentRatios.fy - ratio) < 0.0001);
  }
});

test("Isolate the temperature change, support placement and sliding friction in the transfer line", () => {
  const cold = fixture();
  cold.conditions[0].temperatureC = cold.installTemperatureC;
  const suction = (net) =>
    solve(net).stress.pumpChecks[0].nozzles.find((n) => n.name === "Suction").applied.fy;
  assert.ok(Math.abs(suction(cold)) < 2); // N
  assert.ok(suction(fixture()) < -106000);
  const noRests = fixture("p101"),
    noFriction = fixture("p101");
  for (const n of noRests.nodes) if (n.support.kind === "rest") n.support = { kind: "free" };
  for (const n of noFriction.nodes) if (n.support.kind === "rest") n.support.friction = 0;
  const unsupported = solve(noRests),
    freeSlide = solve(noFriction);
  assert.equal(unsupported.designVerdict, "fail");
  assert.ok(Math.abs(unsupported.stress.pumpChecks[0].table5 - 3.5887) < 0.0001);
  assert.equal(freeSlide.designVerdict, "pass");
  assert.ok(Math.abs(freeSlide.stress.pumpChecks[0].table5 - 0.3461) < 0.0001);
});

test("an inserted pump inherits the local fluid only and the far bend keeps its own fitting", () => {
  const net = fixture(), liquid = { temperatureC: 73.25, pressureAbsPa: 675432 };
  Object.assign(net.edges.find(e => e.id === 4).hydraulicData, liquid);
  const { network, pumpId } = insertPump(net, 4, spec);
  const pump = network.edges.find(e => e.id === pumpId);
  assert.deepEqual(pump.hydraulicData, liquid);
  assert.deepEqual(network.edges.find(e => e.id === 4).hydraulicData, liquid);
  assert.equal(network.edges.find(e => e.id === pumpId+1).hydraulicData.fittings.length, 1);
  assert.notEqual(pump.hydraulicData, network.edges.find(e => e.id === 4).hydraulicData);
});
