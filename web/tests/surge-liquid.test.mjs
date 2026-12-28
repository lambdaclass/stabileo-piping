import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, load_example_bundle_json } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
function ok(response) {
  assert.equal(response.status, "ok", response.message);
  return response.data;
}
const send = request => JSON.parse(execute_command_json(JSON.stringify(request)));
const steady = network => ok(send({ command: "solveHydraulics", network, options: { useFluidProperties: true } }));
const trip = network => ({
  command: "analyzeSurge", network, event: { kind: "pumpTrip", edgeId: 4 },
  options: { durationS: 0.3, minReaches: 8, freezeLiquid: true },
  hydraulicOptions: { useFluidProperties: true },
});
function reject(request) {
  const reply = send(request);
  assert.equal(reply.status, "error", "The transient must reject this liquid input");
  assert.ok(reply.message?.length);
  assert.doesNotMatch(reply.message, /invalid command json/i);
}

// The fluid editor evaluated water at 32 °C. Editing only the operating
// temperature leaves the original constants in the project at 32 °C.
const network = ok(JSON.parse(load_example_bundle_json("pump-to-vessel"))).network;
const model = { kind: "water" };
const cold = ok(send({ command: "evaluateFluidProperties", model, temperatureC: 32, pressureAbsPa: 1_601_325 }));
network.fluid = { name: "Water", propertyModel: model, ...cold.properties };
network.conditions[0].temperatureC = 160;
const initial = steady(network);
const state = initial.edges[0].fluidState;
const constant = { ...network, fluid: { name: "Water", ...state.properties } };
function reference(request, fluid = constant.fluid) {
  const { freezeLiquid, ...options } = request.options;
  return ok(send({ ...request, network: { ...request.network, fluid }, options, hydraulicOptions: {} }));
}

test("E4 pump trip exposes an unsafe fallback to the stored 32 °C constants", () => {
  assert.ok(initial.converged);
  assert.equal(initial.edges.length, network.edges.length);
  assert.equal(state.temperatureC, 160);
  assert.equal(state.pressureAbsPa, 1_601_325);
  for (const edge of initial.edges) assert.deepEqual(edge.fluidState, state);
  const stale = reference(trip(network), { name: "Water", ...cold.properties });
  assert.equal(stale.pass, true);
  assert.ok(!stale.columnSeparation);
  assert.ok(stale.minPressurePa + 101_325 < state.properties.vaporPressurePa);
  const current = reference(trip(network));
  assert.equal(current.pass, false);
  assert.ok(current.columnSeparation);
  assert.ok(current.frozenLiquid == null);
});

test("a liquid model requires both explicit switches", () => {
  for (const [freezeLiquid, useFluidProperties] of [
    [undefined, undefined], [undefined, true], [false, true], [true, undefined], [true, false],
  ]) {
    const request = trip(network);
    request.options.freezeLiquid = freezeLiquid;
    request.hydraulicOptions.useFluidProperties = useFluidProperties;
    reject(request);
  }
});

test("frozen water reproduces a manual constant liquid and the steady vapour floor", () => {
  for (const minReaches of [4, 8, 16, 32]) {
    const request = trip(network);
    request.options.minReaches = minReaches;
    const expected = reference(request);
    const actual = ok(send(request));
    assert.deepEqual(actual.frozenLiquid, state);
    assert.equal(actual.pass, false);
    for (const key of ["joukowsky", "minPressurePa", "maxPressurePa", "columnSeparation", "steps", "timeStepS", "legs"]) {
      assert.deepEqual(actual[key], expected[key], key + " at " + minReaches + " reaches");
    }
    const j = actual.joukowsky;
    const rho = j.pressureChangePa / (j.velocityChangeMS * j.waveSpeedMS);
    assert.ok(Math.abs(rho - state.properties.densityKgM3) < 1e-9);
    assert.ok(Math.abs(actual.columnSeparation.absolutePressurePa - state.properties.vaporPressurePa) < 1e-6);
    assert.ok(Math.abs(actual.minPressurePa + 101_325 - state.properties.vaporPressurePa) < 1e-6);
  }
});

test("structural time history uses the same hydraulic liquid and column separation", () => {
  const request = trip(network);
  Object.assign(request.options, { durationS: 0.06, minReaches: 16, historyNodes: [1] });
  request.stress = { timeHistory: true, recordSupportHistory: true, recordProbeMotion: true, modes: 12, damping: 0.03 };
  const expected = reference(request);
  const actual = ok(send(request));
  assert.deepEqual(actual.frozenLiquid, state);
  assert.deepEqual(actual.columnSeparation, expected.columnSeparation);
  assert.equal(actual.pass, false);
  assert.deepEqual(actual.legs, expected.legs);
  assert.deepEqual(actual.structuralHistory.timesS, expected.structuralHistory.timesS);
  assert.ok(actual.structuralHistory.supportHistory.length > 0);
});

test("one different pipe temperature or absolute pressure prevents a uniform freeze", () => {
  for (const hydraulicData of [{ temperatureC: 120 }, { pressureAbsPa: 1_401_325 }]) {
    const mixed = structuredClone(network);
    mixed.edges.find(e => e.id === 3).hydraulicData = hydraulicData;
    const solution = steady(mixed);
    assert.equal(solution.edges.filter(e => e.fluidState.temperatureC !== state.temperatureC ||
      e.fluidState.pressureAbsPa !== state.pressureAbsPa).length, 1);
    reject(trip(mixed));
  }
});

test("a uniform state with a property warning cannot be frozen", () => {
  const invalid = structuredClone(network);
  invalid.conditions[0].pressurePa = 100_000;
  const solution = steady(invalid);
  assert.ok(solution.warnings.some(w => /IF97 liquid range/i.test(w)));
  for (const edge of solution.edges) assert.deepEqual(edge.fluidState, solution.edges[0].fluidState);
  reject(trip(invalid));
});

test("constant liquid inputs disclose the wave basis and reject negative absolute vapor pressure", () => {
  const request = {...trip(constant),options:{durationS:.06,fluidBulkModulusPa:1.9e9}};
  const data = ok(send(request));
  assert.equal(data.liquidBasis.source,"projectConstants");
  assert.equal(data.liquidBasis.fluidBulkModulusPa,1.9e9);
  assert.equal(data.liquidBasis.densityKgM3,constant.fluid.densityKgM3);
  const invalid = structuredClone(request);
  invalid.network.fluid.vaporPressurePa = -1;
  reject(invalid);
});

test("the JSON temperature map reaches the uniformity check before a transient starts", () => {
  const request = trip(network);
  request.hydraulicOptions.edgeTemperaturesC = {1:160,3:140};
  assert.match(send(request).message,/uniform liquid.*E3/);
  request.hydraulicOptions.edgeTemperaturesC = {9999:160};
  assert.match(send(request).message,/Unknown edge/);
});

test("a different section density cannot silently change structural loads", () => {
  const imported = structuredClone(network);
  imported.stressData = {...imported.stressData,sections:{
    1:{odM:.1683,wallM:.00711,fluidDensityKgM3:998.2}
  }};
  const request = trip(imported);
  assert.equal(ok(send(request)).pass,false);
  request.stress = {dynamicLoadFactor:2};
  assert.match(send(request).message,/E1.*section fluid density/);
});
