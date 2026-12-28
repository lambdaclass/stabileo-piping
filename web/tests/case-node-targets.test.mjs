import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initSync, evaluate_network_json, execute_command_json, import_text_and_solve_json, solve_modal_json,
} from "../src/wasm/piping_wasm.js";

const read = name => readFileSync(new URL(name, import.meta.url));
initSync({module: read("../src/wasm/piping_wasm_bg.wasm")});
const command = (command, extra = {}) => network =>
  execute_command_json(JSON.stringify({command, network, ...extra}));
const routes = {
  validate: command("validate"),
  solveStress: command("solveStress"),
  evaluate: net => evaluate_network_json(JSON.stringify(net), "{}"),
  import: network => import_text_and_solve_json(JSON.stringify({network})),
  generateReport: command("generateReport", {constraints:{}}),
  supportLoadSheet: command("supportLoadSheet"),
  solveOccasional: command("solveOccasional", {loadCase:{name:"X", accelerationG:[0.3,0,0], kFactor:1.33}}),
  solveHydrotest: command("solveHydrotest", {testPressurePa:1e6}),
  modal: net => solve_modal_json(JSON.stringify(net), "{}"),
  exportCii: command("exportCii"),
};

function model(inputs, condition = "OPE1") {
  const {network} = JSON.parse(read("../../docs/examples/rotation-bend.json"));
  // Remove the redundant radius at the free tip to isolate the load check.
  network.edges[1].kind.bend_radius_m = null;
  network.stressData.cases = {[condition]:inputs};
  return network;
}

const moment = [0,0,0,0,0,80];
test("the public cantilever responds to a real end moment and verifies without it", () => {
  for (const run of [routes.solveStress, routes.evaluate, routes.import, routes.generateReport]) {
    const unloaded = JSON.parse(run(model({})));
    const loaded = JSON.parse(run(model({loads:{3:moment}})));
    assert.equal(unloaded.status, "ok", unloaded.message);
    assert.equal(loaded.status, "ok", loaded.message);
    const stress = data => data.evaluation?.stress ?? data;
    assert.equal(stress(unloaded.data).passed, true);
    assert.equal(stress(loaded.data).passed, false);
    assert.ok(stress(unloaded.data).maxRatio < 1 && stress(loaded.data).maxRatio > 1);
    if (loaded.data.evaluation) assert.equal(loaded.data.evaluation.feasible, false);
  }
});

for (const [name, run] of Object.entries(routes)) {
  test(name + " rejects stale vector targets before any result", () => {
    const good = JSON.parse(run(model({loads:{3:moment}, movements:{1:[0,null,null,null,null,null]}})));
    assert.equal(good.status, "ok", good.message);
    function reject(net, expected) {
      const r = JSON.parse(run(net));
      assert.equal(r.status, "error", name);
      assert.equal(r.data, undefined);
      const reason = r.details?.validationErrors?.[0]?.message ?? r.details?.[0]?.message ?? r.message;
      assert.match(reason, expected);
    }
    reject(model({loads:{4:moment}}), /OPE1.*loads.*N4/);
    reject(model({movements:{4:[null,null,0,null,null,null]}}), /OPE1 N4 Z.*prescribed movements/);
    // CII has a separate, explicit warning policy for unused operating slots.
    if (name !== "exportCii") reject(model({loads:{3:moment}}, "ope1"), /unknown operating condition 'ope1'/);
  });
}
