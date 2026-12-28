import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { engine, networkCommandPayload } from "../src/engine.ts";
import { initSync } from "../src/wasm/piping_wasm.js";

const read = path => readFileSync(new URL(path,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode,"wasm");
const {bundle}=await engine.importText(read("../../docs/examples/cooling-water-p101.json").toString());
bundle.network.conditions[0].temperatureC=140;
const hydraulicOptions={useFluidProperties:true,includeLossDetails:true};
const margin = b => b.evaluation.hydraulics.pumps.find(p=>p.edgeId===18).marginM;

for(const [action,args] of [
  ["optimizeSupports",[]],
  ["optimizeSupportsExact",[]],
  ["optimizeDiameters",[]],
  ["sizeExpansionLoop",[10,[1,0,0]]],
]) {
  test(action+" preserves the water model in its own coupled result", async () => {
    const result=await engine[action](structuredClone(bundle.network),...args);
    // The optimizer can legitimately change the diameter, support layout or geometry.
    // Compare to a fresh solve on its returned network, not the original network.
    const expected=await engine[action](structuredClone(bundle.network),...args,{hydraulicOptions});
    const {bundle:view,...search}=result;
    const {bundle:explicit,...referenceSearch}=expected;
    delete search.solveMs;
    delete referenceSearch.solveMs;
    assert.deepEqual(search,referenceSearch);
    assert.deepEqual(view.network,explicit.network);
    const fresh=(await engine.evaluate(view.network,{hydraulicOptions})).bundle;
    assert.equal(margin(view),margin(fresh));
    assert.equal(view.evaluation.designVerdict,fresh.evaluation.designVerdict);
    assert.ok(margin(view)<0);
    assert.deepEqual(view.evaluation.issues,fresh.evaluation.issues);
    assert.ok(view.evaluation.hydraulics.edges.every(e=>e.fluidState?.temperatureC===140));
    assert.deepEqual(view.solvedBy.constraints.hydraulicOptions,hydraulicOptions);
  });
}

for (const request of [
  {command:"relievePumpNozzles",maxRests:1},
  {command:"sizeExpansionLoop",edgeId:10,side:[1,0,0]},
]) {
  test(request.command+" submits the water model before reviewing the returned network", async () => {
    const payload=networkCommandPayload(bundle.network,request);
    const raw=await engine.runNetworkCommand(bundle.network,request);
    const ref=await engine.runCommand({...payload,constraints:{...payload.constraints,hydraulicOptions}});
    const npsh=data=>data.evaluation.hydraulics.edges.find(e=>e.edgeId===18).npshMarginM;
    assert.ok(npsh(ref)<0);
    assert.equal(npsh(raw),npsh(ref));
    assert.equal(raw.evaluation.feasible,false);
    assert.deepEqual(payload.constraints.hydraulicOptions,hydraulicOptions);
  });
}
