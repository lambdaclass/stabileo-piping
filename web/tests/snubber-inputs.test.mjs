import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { PipingEngine, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile, checkRecord } from "../src/calculation-record.ts";
import { readProjectBundle } from "../src/types.ts";
import { pruneStressData, verifySupportInputs } from "../src/stress-data.ts";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const live = new PipingEngine(), preview = new PipingEngine();
assert.equal((await live.init()).mode, "wasm");
const rigid = { direction: [-1, 0, 0] };
const flexible = { ...rigid, stiffnessKnM: 10 };
const text = network => JSON.stringify({network});
function model(snubbers) {
  const {network} = JSON.parse(read("../../docs/examples/rotation-bend.json"));
  network.edges[1].kind.bend_radius_m = null;
  network.stressData = {snubbers};
  return network;
}

function occasional(network, forceN) {
  const response = JSON.parse(execute_command_json(JSON.stringify({
    command: "solveOccasional", network,
    loadCase: {name: "Synthetic thrust", nodalForcesN: [[3, [forceN, 0, 0]]]},
  })));
  assert.equal(response.status, "ok", response.message);
  assert.equal(response.data.verified, true);
  return response.data;
}

test("a finite snubber keeps its overload through calculation, save and reopen", async () => {
  const source = model({"03": [flexible]});
  const {bundle} = await live.importText(text(source));
  assert.deepEqual(bundle.network.stressData.snubbers, {3: [flexible]});
  assert.equal(occasional(model({3: [rigid]}), 5000).passed, true);
  const file = await calculatedFile({...bundle, network: toProjectNetwork(bundle.network)});
  assert.ok(await checkRecord(JSON.parse(file)));
  for (const engine of [live, preview]) {
    const {bundle: reopened} = await engine.importText(file);
    assert.deepEqual(reopened.network.stressData.snubbers, {3: [flexible]});
    const evaluated = (await live.evaluate(reopened.network)).bundle;
    assert.deepEqual(evaluated.network.stressData.snubbers, {3: [flexible]});
    assert.equal(occasional(toProjectNetwork(evaluated.network), 5000).passed, false);
  }
});

async function rejectProject(snubbers, reason) {
  const network = model(snubbers);
  await assert.rejects(live.importText(text(network)), reason);
  await assert.rejects(live.evaluateWireNetwork(network), reason);
  const {bundle} = await live.importText(text(model({})));
  const legacy = {...bundle.network, stressData: {snubbers}};
  await assert.rejects(live.importText(JSON.stringify({network: legacy, evaluation: {}})), reason);
  // A project from an older engine can have an intact digest despite an omitted device.
  const file = await calculatedFile({...bundle, network});
  assert.ok(await checkRecord(JSON.parse(file)));
  await assert.rejects(preview.importText(file), reason);
  await assert.rejects(live.importText(file), reason);
}

test("generated bend nodes and missing nodes cannot own project snubbers", async () => {
  // The solver can create N5 internally, although the input ends at N3.
  // Silently removing the N5 row used to clear the overload at this force.
  assert.equal(occasional(model({}), 3070).passed, true);
  for (const id of [5, 997]) {
    await rejectProject({[id]: [rigid]}, new RegExp("(?=.*snubber)(?=.*" + id + ")", "i"));
    const edited = model({[id]: [rigid]});
    pruneStressData(edited);
    assert.deepEqual(edited.stressData.snubbers, {});
  }
});

test("unknown or conflicting stiffness fields cannot be discarded into a rigid pass", async () => {
  for (const field of ["stiffness_kn_m", "stiffnessKNm"]) {
    await rejectProject({3: [{...rigid, [field]: 10}]}, new RegExp(field));
    await rejectProject({3: [{...flexible, [field]: 100}]}, new RegExp(field));
  }
});

test("saved devices need three finite components, usable length and positive stiffness", () => {
  for (const rows of [null, {}, [null], [[]], [{}],
    ...[[0,0,0], [1], [1,0,0,0], [1,0,null], [1,0,false], [1,0,"2"], [1e200,0,0],
      [1e-200,0,0], [1,0,NaN]].map(direction => [{direction}]),
    ...[0, -1, "10", false, Infinity, NaN].map(stiffnessKnM => [{...rigid, stiffnessKnM}]),
  ]) assert.throws(() => readProjectBundle({network: model({3: rows})}), /snubber.*N3/i);
  const network = model({3: [{...rigid, stiffnessKnM: null}]});
  assert.deepEqual(readProjectBundle({network}).network.stressData.snubbers, {3: [rigid]});
  assert.equal(network.stressData.snubbers[3][0].stiffnessKnM, null);
});

test("numeric aliases cannot collide or hide a changed, reordered or missing device", async () => {
  await rejectProject({3: [rigid], "03": [flexible]}, /duplicate.*3/i);
  const input = model({"+003": [rigid, flexible]});
  verifySupportInputs(input, model({3: [rigid, flexible]}));
  for (const rows of [[], [rigid], [flexible, rigid], [rigid, rigid],
    [rigid, {...flexible, stiffnessKnM: 10.00001}], [rigid, {...flexible, direction: [1,0,0]}],
  ]) assert.throws(() => verifySupportInputs(input, model({3: rows})), /snubbers.*N3/i);
  assert.throws(() => verifySupportInputs(input, model({})), /snubbers.*N3/i);
  assert.throws(() => verifySupportInputs(input, model({2: [rigid], 3: [rigid, flexible]})), /snubbers.*N2/i);
  const empty = model({});
  delete empty.stressData;
  assert.throws(() => verifySupportInputs(empty, model({2: [rigid]})), /snubbers.*N2/i);
  verifySupportInputs(undefined, model({2: [rigid]})); // CII has no source JSON network
});
