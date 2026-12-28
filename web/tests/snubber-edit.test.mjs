import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync, execute_command_json, export_cii_json} from "../src/wasm/piping_wasm.js";
import {PipingEngine, toProjectNetwork, toWasmNetwork} from "../src/engine.ts";
import {calculatedFile, checkRecord} from "../src/calculation-record.ts";
import {editRigidSnubbers, rigidSnubberAxis} from "../src/stress-data.ts";

const read = file => readFileSync(new URL(file, import.meta.url));
initSync({module: read("../src/wasm/piping_wasm_bg.wasm")});
const engine = new PipingEngine();
assert.equal((await engine.init()).mode, "wasm");

test("axis toggles keep off-axis and elastic snubbers, signed components and order", () => {
  for (let axis = 0; axis < 3; axis++) {
    const direction = [0, 0, 0];
    direction[axis] = -2;
    const elastic = {direction, stiffnessKnM: 271.5};
    const tilted = {direction: [...direction]};
    tilted.direction[(axis + 1) % 3] = -1e-12;
    const list = [tilted, {direction}, elastic];
    const original = structuredClone(list);
    assert.deepEqual(list.map(rigidSnubberAxis), [-1, axis, -1]);
    assert.deepEqual(editRigidSnubbers(list, axis, true), original);
    const off = editRigidSnubbers(list, axis, false);
    assert.deepEqual(off, [original[0], original[2]]);
    const added = editRigidSnubbers(off, axis, true);
    assert.deepEqual(added.map(rigidSnubberAxis), [-1, -1, axis]);
    assert.deepEqual(editRigidSnubbers(added, axis, false), off);
    assert.deepEqual(list, original);
  }
});

function occasional(network) {
  const response = JSON.parse(execute_command_json(JSON.stringify({
    command: "solveOccasional", network: toWasmNetwork(network),
    loadCase: {name: "Synthetic tip thrust", nodalForcesN: [[3, [3000, 6500, 0]]]},
  })));
  assert.equal(response.status, "ok", response.message);
  assert.equal(response.data.verified, true);
  return response.data;
}

for (const format of ["JSON", "CII"]) {
  test(format + " clearing X must not remove a second snubber and clear an occasional overload", async () => {
    const {network} = JSON.parse(read("../../docs/examples/rotation-bend.json"));
    network.edges[1].kind.bend_radius_m = null;
    network.stressData = {snubbers: {3: [{direction: [-1,-0.00004,0]}, {direction: [-2,0,0]}]}};
    const text = format === "JSON" ? JSON.stringify({network})
      : JSON.parse(export_cii_json(JSON.stringify(network), "{}")).data.cii;
    const {bundle} = await engine.importText(text);
    const net = bundle.network;
    const list = net.stressData.snubbers[3];
    // CII can normalize vector length. Preserve the imported components exactly.
    const tilted = structuredClone(list.find(s => s.direction[1] !== 0));
    assert.ok(tilted.direction[0] < 0 && tilted.direction[1] < 0);
    assert.equal(net.nodes.find(n => n.id === 3).support.kind, "free");
    assert.equal(occasional(net).passed, true);

    const removed = structuredClone(net);
    delete removed.stressData.snubbers[3];
    assert.equal(occasional(removed).passed, true);

    net.stressData.snubbers[3] = editRigidSnubbers(list, 0, false);
    assert.deepEqual(net.stressData.snubbers[3], [tilted]);
    const solved = (await engine.evaluate(net)).bundle;
    const file = await calculatedFile({...solved, network: toProjectNetwork(solved.network)});
    assert.ok(await checkRecord(JSON.parse(file)));
    const reopened = (await engine.importText(file)).bundle.network;
    assert.deepEqual(reopened.stressData.snubbers[3], [tilted]);
    const result = occasional(reopened);
    assert.equal(result.passed, false);
    assert.ok(result.governingRatio > 1);
    assert.ok(result.reactions.find(r => r.nodeId === 3).occForceKn[0] < -1);
  });
}
