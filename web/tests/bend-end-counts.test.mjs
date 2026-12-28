import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, evaluate_network_json } from "../src/wasm/piping_wasm.js";
import { calculatedFile, checkRecord } from "../src/calculation-record.ts";
import { normalizeBundle } from "../src/types.ts";
import { open, save } from "./workbench.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function bend(count) {
  const {network} = JSON.parse(readFileSync(new URL("../../docs/examples/rotation-bend.json",import.meta.url)));
  network.edges[1].kind.bend_radius_m = null;
  network.stressData.cases.OPE1.loads[3][5] = 12;
  network.stressData.sections = {1:{odM:.1143,wallM:.00602,fluidDensityKgM3:998,bendFlangedEnds:count}};
  return network;
}
const run = (network, flangedBendEnds = {}) => JSON.parse(evaluate_network_json(
  JSON.stringify(network), JSON.stringify({stressOptions:{flangedBendEnds}})));
const invalid = /E1: section bendFlangedEnds must be 0, 1 or 2/;

test("a clipped count could give a favourable design result", () => {
  const one = run(bend(1), {"1":1}), two = run(bend(2));
  assert.equal(one.data.evaluation.feasible, false);
  assert.equal(two.data.evaluation.feasible, true);
  assert.ok(one.data.evaluation.stress.maxRatio > two.data.evaluation.stress.maxRatio);
  for (const [net, opts] of [[bend(1),{1:2}], [bend(3),{}], [bend(0),{2:1}], [bend(0),{1:255}]]) {
    const r = run(net, opts);
    assert.equal(r.status, "error");
    assert.equal(r.data, undefined);
    assert.match(r.message, /flangedBendEnds|bendFlangedEnds/);
    assert.throws(() => normalizeBundle({ ...two.data, network: net,
      solvedBy:{constraints:{stressOptions:{flangedBendEnds:opts}}} }), /flangedBendEnds|bendFlangedEnds/);
  }
  for (const command of ["exportCii","exportPcf"]) {
    const r = JSON.parse(execute_command_json(JSON.stringify({command,network:bend(3)})));
    assert.equal(r.status,"error");
    assert.match(r.message,invalid);
  }
});

test("live and static reopening reject an intact legacy calculation with three flanged ends", async t => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1440,height:900});
  // Recreate the old result based on two ends, including the original input of three.
  const {evaluation,report} = run(bend(2)).data;
  const file = await calculatedFile({network:bend(3), evaluation, report,
    solvedBy:{engine:"synthetic",kind:"evaluate",constraints:{}}});
  assert.ok(await checkRecord(JSON.parse(file)));
  for (const mode of ["solved","preview"]) {
    if (mode === "preview") {
      await p.route("**/*.wasm", route => route.abort());
      await p.reload();
      await p.waitForSelector('#solve-status[data-state="preview"]');
    }
    // The current example may be solved with findings, also labelled "failed".
    const state = await p.locator("#solve-status").getAttribute("data-state");
    const previous = await p.locator("#network-title").textContent();
    const before = mode === "solved" && await save(p);
    await p.setInputFiles("#file-upload",{name:"rotation-bend.json",mimeType:"application/json",buffer:Buffer.from(file)});
    await p.getByText(invalid).first().waitFor();
    assert.equal(await p.locator("#network-title").textContent(),previous);
    assert.equal(await p.locator("#solve-status").getAttribute("data-state"),state);
    if (process.env.BEND_SHOTS) await p.screenshot({path:process.env.BEND_SHOTS+"/flanges-"+mode+".png"});
    if (before) {
      const after = await save(p);
      assert.deepEqual(after.network, before.network);
      assert.deepEqual(after.evaluation, before.evaluation);
    }
  }
});
