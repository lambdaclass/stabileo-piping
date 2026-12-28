import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, evaluate_network_json, execute_command_json, import_text_and_solve_json } from "../src/wasm/piping_wasm.js";

const read = name => readFileSync(new URL(name, import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const {network} = JSON.parse(read("../../docs/examples/rotation-bend.json"));
network.edges[1].kind.bend_radius_m = null;
const moment = [0,0,0,0,0,80];
const zero = [0,0,0,0,0,0];
const raw = fields => JSON.stringify({...network, stressData:{cases:{OPE1:fields}}});

for (const [name, run] of Object.entries({
  solve: text => execute_command_json('{"command":"solveStress","network":' + text + '}'),
  evaluate: text => evaluate_network_json(text,"{}"),
  import: text => import_text_and_solve_json('{"network":' + text + '}'),
})) {
  test(name + " keeps a single numeric alias and rejects competing vectors", () => {
    for (const key of ["3","03","+3"]) {
      const r = JSON.parse(run(raw({loads:{[key]:moment}})));
      assert.equal(r.status, "ok", r.message);
      const stress = r.data.evaluation?.stress ?? r.data;
      assert.ok(stress.maxRatio > 1);
      if (r.data.network) assert.deepEqual(r.data.network.stressData.cases.OPE1.loads, {3:moment});
    }
    const reject = text => {
      const r = JSON.parse(run(text));
      assert.equal(r.status, "error", name);
      assert.match(r.message, /Duplicate stress case vector for N3/);
    };
    for (const field of ["loads","movements"]) {
      reject(raw({[field]:{"03":moment, 3:zero}}));
      reject(raw({[field]:{"03":moment, 3:zero}}).replace('"03":','"3":'));
    }
  });
}
