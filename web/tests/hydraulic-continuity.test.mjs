import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine, PipingEngine, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile, checkRecord } from "../src/calculation-record.ts";
import { ModelHistory, snapshotNetwork, importNotes } from "../src/history.ts";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({module: read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode,"wasm");
const fixture = name => JSON.parse(read("../../docs/examples/"+name+".json")).network;
const margin = b => b.evaluation.hydraulics.pumps.find(p => p.edgeId === 18).marginM;
const withK = b => b.evaluation.hydraulics.edges.filter(e=>e.minorLossK !== undefined).length;

async function reopen(b) {
  const text = await calculatedFile({...b, network:toProjectNetwork(b.network)});
  assert.equal(await checkRecord(JSON.parse(text)), true);
  const result = await engine.importText(text);
  assert.equal(result.solveError, undefined);
  assert.equal(snapshotNetwork(result.bundle.network),snapshotNetwork(b.network));
  return result.bundle;
}

async function undoTemperatureEdit(b) {
  const history = new ModelHistory();
  history.reset(snapshotNetwork(b.network), importNotes(b));
  const edit = structuredClone(b.network);
  edit.conditions[0].temperatureC -= 1;
  const edited = (await engine.evaluateStored(edit, undefined, true)).bundle;
  assert.ok(history.record(snapshotNetwork(edited.network), "Temperature", importNotes(edited)));
  const target = history.adjacent(-1);
  const undo = (await engine.evaluateStored(JSON.parse(target.snapshot))).bundle;
  assert.equal(snapshotNetwork(undo.network),target.snapshot);
  history.undo();
  return {undo,edited};
}

test("HX-201 keeps all calculated K values through project import and undo", async () => {
  const first=(await engine.evaluateWireNetwork(fixture("industrial-station"),{hydraulicOptions:{includeLossDetails:true}})).bundle;
  assert.equal(withK(first),first.network.edges.length);
  assert.equal(first.network.edges.length,63);
  const reopened=await reopen(first);
  const {undo} = await undoTemperatureEdit(reopened);
  for (const view of [undo,reopened]) {
    assert.equal(withK(view),withK(first));
    assert.equal(view.evaluation.hydraulics.edges.find(e=>e.edgeId===2).minorLossK,0.3);
    assert.deepEqual(view.evaluation.hydraulics, first.evaluation.hydraulics);
  }
});

async function hotWater() {
  const source=fixture("cooling-water-p101");
  const {bundle} = await engine.importText(JSON.stringify({network:source}));
  bundle.network.conditions[0].temperatureC=140;
  const hot=(await engine.evaluateStored(bundle.network, undefined, true)).bundle;
  assert.ok(margin(hot)<0);
  assert.equal(hot.evaluation.designVerdict,"fail");
  return hot;
}

function assertHot(view, reference) {
  assert.equal(snapshotNetwork(view.network),snapshotNetwork(reference.network));
  assert.equal(view.evaluation.designVerdict,"fail");
  assert.equal(view.evaluation.overallPass,false);
  assert.equal(margin(view),margin(reference));
  assert.match(view.report,/\*\*Design Check:\*\* FAIL/);
  assert.ok(view.evaluation.hydraulics.edges.every(e=>e.fluidState?.temperatureC===140));
  assert.deepEqual(view.evaluation.hydraulics,reference.evaluation.hydraulics);
}

test("P-101 evaluates wire inputs with the same water properties as a normal edit", async () => {
  const hot=await hotWater();
  const wire=(await engine.evaluateWireNetwork(toProjectNetwork(hot.network))).bundle;
  assertHot(wire,hot);
});

test("P-101 placing zero supports cannot clear a failed NPSH check", async () => {
  const hot=await hotWater();
  const {bundle,addedSupports}=await engine.placeSupports(hot.network);
  assert.equal(addedSupports,0);
  const opened=await reopen(bundle);
  const {edited,undo}=await undoTemperatureEdit(opened);
  assert.ok(margin(edited)>0);
  assert.equal(edited.evaluation.designVerdict,"pass");
  for (const result of [opened,undo,bundle]) assertHot(result,hot);
});

test("explicit per-call hydraulic overrides are respected, but a saved result cannot disable a new check", async () => {
  const hot=await hotWater();
  const {bundle}=await engine.placeSupports(hot.network,{hydraulicOptions:{useFluidProperties:false,includeLossDetails:false}});
  assert.equal(bundle.solvedBy.constraints.hydraulicOptions.useFluidProperties,false);
  assert.equal(bundle.solvedBy.constraints.hydraulicOptions.includeLossDetails,false);
  assert.ok(bundle.evaluation.hydraulics.edges.every(e=>e.fluidState===undefined));
  const text=JSON.stringify({network:toProjectNetwork(hot.network),evaluation:bundle.evaluation,
    solvedBy:{...bundle.solvedBy,constraints:{...bundle.solvedBy.constraints,requireNpshPositive:false}}});
  assertHot((await engine.importText(text)).bundle,hot);
});

test("static review refuses an intact calculation which omitted the selected fluid model", async () => {
  const hot = await hotWater();
  const preview = new PipingEngine();
  const file = b => calculatedFile({...b, network:toProjectNetwork(b.network)});
  const {bundle} = await engine.placeSupports(hot.network,{hydraulicOptions:{useFluidProperties:false}});
  const old = await file(bundle);
  assert.equal(await checkRecord(JSON.parse(old)),true);
  await assert.rejects(preview.importText(old), /selected fluid model/);
  delete bundle.solvedBy.constraints.hydraulicOptions;
  await assert.rejects(preview.importText(await file(bundle)), /selected fluid model/);
  assert.equal((await preview.importText(await file(hot))).bundle.evaluation.designVerdict,"fail");
  assertHot((await engine.importText(old)).bundle,hot);
});

test("editing one hydraulic option preserves the remaining operating defaults", async () => {
  const hot = await hotWater();
  const {bundle} = await engine.placeSupports(hot.network, {hydraulicOptions:{
    conditionId:hot.network.conditions[0].id, useFluidProperties:undefined,
  }});
  assertHot(bundle, hot);
  assert.equal(bundle.solvedBy.constraints.hydraulicOptions.conditionId,hot.network.conditions[0].id);
});
