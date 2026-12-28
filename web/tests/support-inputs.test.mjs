import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { PipingEngine, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile, checkRecord } from "../src/calculation-record.ts";
import { readProjectBundle } from "../src/types.ts";
import { pruneStressData, verifySupportInputs } from "../src/stress-data.ts";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const live = new PipingEngine(), preview = new PipingEngine();
assert.equal((await live.init()).mode, "wasm");

const guide = { kind: "guide", clearance_m: 0, friction: 0 };
const flex = { kind: "flexible", k_trans_kn_m: [0,0,0], k_rot_knm_rad: [0,0,0] };
function model(support, stressData) {
  const { network } = JSON.parse(read("../../docs/examples/rotation-bend.json"));
  network.edges[1].kind.bend_radius_m = null;
  network.nodes[1].position = [.5,0,0];
  network.nodes[2].position = [.5,.5,0];
  network.nodes[2].support = support;
  network.conditions[0].temperatureC = 280;
  network.conditions[0].cycles = 7000;
  // Thermal movement alone. Drop the example's free-tip moment.
  network.stressData = stressData;
  return network;
}

for (const [field, spelling, support, row, changed] of [
  ["guideStops", "guide_stops", guide, 0, 0.001],
  ["fixedDofs", "fixed_dofs", flex, [true,true,true,true,true,true], [true,true,true,true,true,false]],
  ["oneWayDofs", "one_way_dofs", flex, [-1,-1,0], [-1,1,0]],
]) {
  const data = id => ({ [field]: { [id]: row } });
  const text = network => JSON.stringify({network});

  test(field + " survives save and reopen with its original failure", async () => {
    const network = model(support, data("03"));
    const {bundle} = await live.importText(text(network));
    assert.deepEqual(bundle.network.stressData, data(3));
    assert.deepEqual(network.stressData, data("03"));
    assert.ok(bundle.evaluation.stress.maxRatio > 1);
    const file = await calculatedFile({...bundle, network:toProjectNetwork(bundle.network)});
    assert.ok(await checkRecord(JSON.parse(file)));
    for (const engine of [live, preview]) {
      const {bundle: reopened} = await engine.importText(file);
      assert.deepEqual(reopened.network.stressData, data(3));
      assert.equal(reopened.evaluation.designVerdict, "fail");
    }
  });

  test(field + " cannot disappear into a saved pass on a missing or incompatible node", async () => {
    const {bundle} = await live.importText(text(model(support, {})));
    assert.equal(bundle.evaluation.designVerdict, "pass");
    for (const [kind, id] of [[support,4], [{kind:"free"},3]]) {
      const network = model(kind, data(id));
      const error = new RegExp("(?=.*" + field + ")(?=.*N" + id + ")", "i");
      // Simulate an old project carrying a complete record of an omitted restraint.
      const file = await calculatedFile({...bundle, network});
      assert.ok(await checkRecord(JSON.parse(file)));
      await assert.rejects(preview.importText(file), error);
      await assert.rejects(live.importText(file), error);
      await assert.rejects(live.evaluateWireNetwork(network), error);
      const legacy = readProjectBundle({network:model(support, {})}).network;
      legacy.stressData = data(id);
      legacy.nodes[2].support = id === 3 ? kind : legacy.nodes[2].support;
      await assert.rejects(live.importText(JSON.stringify({network:legacy,evaluation:{}})), error);
    }
    const deleted = model(support, data(4));
    pruneStressData(deleted);
    assert.deepEqual(deleted.stressData[field], {});
  });

  test(field + " rejects wrong wire spellings and a changed or missing response row", async () => {
    const network = model(support, data(3));
    for (const [bad, name] of [
      [{...network,stress_data:data(3),stressData:undefined}, "stress_data"],
      [{...network,stress_data:data(3)}, "stress_data"],
      [model(support, {[spelling]:{3:row}}), spelling],
      [model(support, {...data(3),[spelling]:{3:row}}), spelling],
    ]) {
      const reason = new RegExp(name + "|" + (name === "stress_data" ? "stressData" : field));
      assert.throws(() => readProjectBundle({network:bad}), reason);
      await assert.rejects(live.importText(text(bad)), reason);
    }
    for (const wrong of [{}, {[field]:{3:changed}}]) {
      assert.throws(() => verifySupportInputs(network, model(support, wrong)), new RegExp(field + ".*N3"));
    }
  });
}

test("saved directional inputs retain only well-formed values", () => {
  for (const [field, support, invalid] of [
    ["guideStops", guide, [null, -0.1, NaN, "0", false]],
    ["fixedDofs", flex, [[true], [true,false,true,false,false,0]]],
    ["oneWayDofs", flex, [[0,1], [0,1,2], [0,1,false]]],
  ]) for (const value of invalid) {
    const network = model(support, {[field]:{3:value}});
    assert.throws(() => readProjectBundle({network}), new RegExp(field + ".*N3"));
  }
});
