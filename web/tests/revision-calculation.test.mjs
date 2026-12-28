import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { engine } from "../src/engine.ts";
import { initSync, pipe_metal_area_m2 } from "../src/wasm/piping_wasm.js";
import { readProjectBundle } from "../src/types.ts";
import { compare } from "../src/revision-input.ts";
import { compareQuantities } from "../src/revision-quantities.ts";
import { compareBom } from "../src/revision-bom.ts";
import { runRevision } from "../src/revision-run.ts";
import { line } from "./pressure-wall-models.mjs";

// Exercise the actual worker's message handler against the previous two
// calls, using one local WASM instance and the same structured-clone boundary.
test("revision worker matches history and saved-file solves and ignores saved readings", async t => {
  initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url))});
  await engine.init();
  assert.equal(engine.mode, "wasm");
  let response;
  const original = globalThis.self;
  globalThis.self = {postMessage(data) { response = structuredClone(data); }};
  t.after(() => { if (original === undefined) delete globalThis.self; else globalThis.self = original; });
  await import("../src/revision-comparison.worker.ts");
  const wire = line(12, 8);
  wire.fluid.propertyModel = {kind:"water"};
  const previous = readProjectBundle({network:wire}).network;
  const current = structuredClone(previous);
  current.conditions[1].temperatureC += 12;
  const file = { network:wire, evaluation:{feasible:true,stress:{maxRatio:-1}}, report:"old" };
  async function send(view, fromHistory = false) {
    response = undefined;
    const text = JSON.stringify(fromHistory ? previous : file);
    await self.onmessage({data:structuredClone({view,fromHistory,text,current})});
    assert.ok(response);
    return response;
  }
  const readings = ({network,evaluation}) => ({network,evaluation});
  for (const history of [true,false]) {
    const before = history ? await engine.evaluate(previous) : await engine.evaluateWireNetwork(wire, {
      hydraulicOptions:{useFluidProperties:true,includeLossDetails:true},
    });
    const after = await engine.evaluate(current);
    const result = await send("results",history);
    assert.deepEqual(result,{result:{view:"results",before:readings(before.bundle),
      after:readings(after.bundle),changes:compare(previous,current)}});
    assert.ok(result.result.changes.some(row => row.field === "temperatureC"));
    assert.equal(result.result.before.evaluation.stress.conditionStresses.length,2);
    if (history) continue;
    assert.deepEqual(await send("quantities"),{result:{view:"quantities",
      rows:compareQuantities(before.bundle,after.bundle,pipe_metal_area_m2)}});
    const left = before.bundle.network, right = after.bundle.network;
    const command = {command:"generateBom"};
    const oldBom = await engine.runNetworkCommand(left,command);
    const newBom = await engine.runNetworkCommand(right,command);
    assert.deepEqual(await send("bom"),{result:{view:"bom",rows:compareBom(oldBom,newBom,left,right)}});
  }
  // These inputs must still reach the original validation paths.
  delete wire.nodes[0].hydraulic.total_head_m;
  const missing = await send("results");
  assert.match(missing.error,/total_head_m/);
  assert.ok(!("result" in missing));
  delete wire.conditions[0].pressurePa;
  assert.match((await send("bom")).error,/pressurePa/);
});

test("abort, failure and wrong-view replies settle once and release the revision worker", async t => {
  let worker;
  const previous = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { worker = this; this.stops = 0; }
    postMessage(request) { this.request = request; }
    terminate() { this.stops++; }
  };
  t.after(() => { if (previous === undefined) delete globalThis.Worker; else globalThis.Worker = previous; });
  const job = {view:"results"};
  assert.equal(await runRevision(job,AbortSignal.abort()),undefined);
  assert.equal(worker,undefined);
  const controller = new AbortController();
  const pending = runRevision(job,controller.signal);
  controller.abort();
  worker.onmessage({data:{result:{view:"results"}}});
  assert.equal(await pending,undefined);
  assert.equal(worker.stops,1);
  for(const [reply,pattern] of [
    [{error:"invalid model"},/invalid model/],
    [{result:{view:"bom",rows:[]}},/interrupted/],
  ]) {
    const attempt = runRevision(job,new AbortController().signal);
    worker.onmessage({data:reply});
    await assert.rejects(attempt,pattern);
    assert.equal(worker.stops,1);
  }
});
