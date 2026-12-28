import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, load_example_bundle_json, evaluate_network_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle, DEFAULT_CONSTRAINTS } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { route, connections, readings, rank } from "../src/pump-routing.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const search = { pumps: [4, 6], travel: [1, 0, 0], minInletDn: 6, minStraightM: 0.15, elbowUsd: 180 };

function trial(offset, outletFraction, useFluidProperties = true) {
  const net = normalizeBundle(JSON.parse(load_example_bundle_json("pump-to-vessel")).data).network;
  net.fluid.propertyModel = { kind: "water" };
  net.conditions[0].temperatureC = 32;
  for (const e of net.edges.filter((e) => [7, 9].includes(e.id))) e.hydraulicData = { temperatureC: 120 };
  const pattern = { offset: [offset, 0, 0], angle: 45, inletFraction: 0.7, outletFraction };
  const moved = route(net, search, pattern);
  const paths = connections(net, search.pumps).map((pair) =>
    moved.routes.filter((r) => pair.includes(r.source)).flatMap((r) => r.ids),
  );
  const reply = JSON.parse(evaluate_network_json(
    JSON.stringify(toWasmNetwork(moved.network)),
    JSON.stringify({ ...DEFAULT_CONSTRAINTS, hydraulicOptions: { useFluidProperties, includeLossDetails: true } }),
  ));
  assert.ok(reply.data, reply.message);
  const bundle = normalizeBundle(reply.data);
  const hyd = bundle.evaluation.hydraulics;
  assert.equal(hyd.converged, true);
  const measure = () => readings(bundle, search.pumps, moved.elbows * search.elbowUsd, paths);
  return { pattern, hyd, paths, bundle, measure, metrics: measure() };
}

// Independent of the signed reference head. Pressure difference includes lift.
// The remaining head includes both wall friction and each elbow exactly once.
function observedLoss({ bundle, hyd, paths }) {
  const node = (id) => hyd.nodes.find((n) => n.nodeId === id);
  return Math.max(...paths.map((path) => path.reduce((sum, id) => {
    const edge = bundle.network.edges.find((e) => e.id === id);
    const result = hyd.edges.find((e) => e.edgeId === id);
    const rho = result.fluidState?.properties.densityKgM3 ?? bundle.network.fluid.densityKgM3;
    const from = node(edge.from), to = node(edge.to);
    const loss = (from.pressurePa - to.pressurePa) / (rho * 9.80665) - (to.elevationM - from.elevationM);
    return sum + Math.abs(loss);
  }, 0)));
}

test("loss ranking removes hydrostatic lift before comparing hot discharge offsets", () => {
  const shorter = trial(0.75, 0.35);
  const longer = trial(1, 0.5);
  assert.ok(shorter.hyd.edges.some((e) => e.fluidState?.temperatureC === 120));
  for (const key of ["verdict", "dutyNeedsReview", "decision"])
    assert.equal(shorter.metrics[key], longer.metrics[key]);
  assert.ok(observedLoss(shorter) < observedLoss(longer));
  assert.equal(rank([longer, shorter], "loss")[0].pattern.offset[0], 0.75);
  for (const row of [shorter, longer])
    assert.ok(Math.abs(row.metrics.loss - observedLoss(row)) < 1e-7);
});

test("constant-property routes still include elbow and wall losses once", () => {
  const row = trial(0.75, 0.35, false);
  assert.equal(row.hyd.referenceFluid, undefined);
  assert.ok(Math.abs(row.metrics.loss - observedLoss(row)) < 1e-7);
});

test("missing local state on a hot line leaves the comparison incomplete", () => {
  const row = trial(0.75, 0.35);
  const hot = row.hyd.edges.find((e) => row.paths.flat().includes(e.edgeId) && e.fluidState?.temperatureC === 120);
  delete hot.fluidState;
  const readings = row.measure();
  assert.equal(readings.loss, undefined);
  assert.equal(readings.dutyNeedsReview, true);
  assert.ok(readings.reasons.includes("Incomplete comparison."));
});

test("split discharge legs inherit temperature without duplicating the second elbow", () => {
  const { bundle, paths } = trial(0.75, 0.35);
  for (const path of paths) {
    const discharge = path.map((id) => bundle.network.edges.find((e) => e.id === id))
      .filter((edge) => edge.hydraulicData?.temperatureC === 120);
    assert.deepEqual(discharge.map((e) => e.hydraulicData.fittings?.length ?? 0), [1, 1, 0]);
  }
});

test("a layout strainer stays on its original run when a transverse move would split it", () => {
  const net = normalizeBundle(JSON.parse(load_example_bundle_json("pump-to-vessel")).data).network;
  net.edges.find((e) => e.id === 7).strainer = {
    kind: "y", flow: "forward", lengthMm: 450, bodyDiaMm: 250, branchDiaMm: 150,
    projectionMm: 350, pullMm: 500, rollDeg: 0,
  };
  const original = structuredClone(net);
  const pattern = { offset: [0.75, 0, 0], angle: 45, inletFraction: 0.7, outletFraction: 0.35 };
  assert.throws(() => route(net, search, pattern), /strainer on E7/);
  assert.deepEqual(net, original);
});

test("incomplete or ambiguous route evidence never becomes a zero loss", () => {
  const row = trial(0.75, 0.35);
  const { hyd, paths } = row;
  const first = paths[0];
  paths[0] = [];
  assert.equal(row.measure().loss, undefined);
  paths[0] = [...first, first[0]];
  assert.equal(row.measure().loss, undefined);
  paths[0] = first;
  hyd.edges.push(hyd.edges[0]);
  assert.equal(row.measure().loss, undefined);
  hyd.edges.pop();
  delete hyd.referenceFluid;
  assert.equal(row.measure().loss, undefined);
});
