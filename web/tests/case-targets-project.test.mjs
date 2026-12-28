import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { engine, PipingEngine, liveImport } from "../src/engine.ts";
import { initSync } from "../src/wasm/piping_wasm.js";
import { readProjectBundle } from "../src/types.ts";

const read = name => readFileSync(new URL(name,import.meta.url));
initSync({ module:read("../src/wasm/piping_wasm_bg.wasm") });
assert.equal((await engine.init()).mode,"wasm");
const {network} = JSON.parse(read("../../docs/examples/rotation-bend.json"));
network.edges[1].kind.bend_radius_m = null;
const moment=[0,0,0,0,0,80];
const held=[0,null,null,null,null,null];
const input={loads:{3:moment},movements:{1:held}};
network.stressData.cases.OPE1=input;
const {bundle}=await engine.importText(JSON.stringify({network}));
const legacy=(actions,name="OPE1")=>{
  const project=structuredClone(bundle);
  project.network.stressData.cases={[name]:actions};
  return project;
};

test("preview, recovery and legacy import agree on node numbers without editing the source", async()=>{
  const preview=new PipingEngine();
  const doc=legacy({loads:{"03":moment},movements:{"+1":held}});
  const text=JSON.stringify(doc);
  const converted=liveImport(text);
  assert.equal(JSON.stringify(converted.input),text);
  assert.deepEqual(JSON.parse(converted.wire).network.stressData.cases.OPE1,input);
  for(const reader of [engine,preview]) {
    const {bundle:restored}=await reader.importText(text);
    assert.deepEqual(restored.network.stressData.cases.OPE1,input);
    assert.equal(restored.evaluation.stress.maxRatio,bundle.evaluation.stress.maxRatio);
  }
  const recovered=await engine.evaluate(doc.network);
  assert.deepEqual(recovered.bundle.network.stressData.cases.OPE1,input);
  assert.equal(JSON.stringify(doc),text);
});

test("reject bad targets ahead of pruning even with old saved results", async()=>{
  const preview=new PipingEngine();
  for(const [actions,reason] of [
    [{loads:{4:moment}},/OPE1.*N4/],
    [{movements:{4:held}},/OPE1.*N4/],
    [{movements:{1:held,"+01":held}},/Duplicate.*N1/],
    [{loads:{"03":moment,"+3":moment}},/Duplicate.*N3/],
    [{loads:{"3e0":moment}},/Invalid node key/],
    [{loads:{3:[0,0,0]}},/six components/],
    [{loads:{3:held}},/six components/],
  ]) {
    const doc=legacy(actions);
    const text=JSON.stringify(doc);
    assert.throws(()=>readProjectBundle(doc),reason);
    assert.equal(JSON.stringify(doc),text);
    await assert.rejects(engine.importText(text),reason);
    await assert.rejects(preview.importText(text),reason);
  }
  assert.throws(()=>readProjectBundle(legacy(input,"gone")),/unknown operating condition/);
  assert.doesNotThrow(()=>readProjectBundle(legacy({movements:{4:Array(6).fill(null)}})));
  await assert.rejects(engine.evaluate(legacy({loads:{4:moment}}).network),/OPE1.*N4/);
  await assert.rejects(engine.evaluate(legacy({loads:{3:moment,"03":moment}}).network),/Duplicate.*N3/);
});

test("the implicit DEFAULT case accepts its end moment only without named conditions", async()=>{
  const doc=legacy(input,"DEFAULT");
  assert.throws(()=>readProjectBundle(doc),/unknown operating condition/);
  doc.network.conditions=[];
  assert.deepEqual(readProjectBundle(doc).network.stressData.cases.DEFAULT,input);
  const {bundle:result}=await engine.importText(JSON.stringify(doc));
  assert.ok(result.evaluation.stress.maxRatio>7);
  assert.deepEqual(result.network.stressData.cases.DEFAULT,input);
});

test("legacy conversion and preview keep a single thin section and reject competing joint, run and condition data",async()=>{
  const preview=new PipingEngine();
  const thin={odM:.1143,wallM:.001,fluidDensityKgM3:998};
  const hot={temperatureC:150,pressurePa:0};
  const doc=legacy({edges:{"01":hot}});
  doc.network.stressData.sections={"01":thin};
  doc.network.stressData.joints={"+1":"threaded"};
  const text=JSON.stringify(doc);
  for(const reader of [engine,preview]) {
    const {bundle:result}=await reader.importText(text);
    assert.equal(result.network.stressData.sections[1].wallM,.001);
    assert.equal(result.network.stressData.cases.OPE1.edges[1].temperatureC,150);
    assert.equal(result.network.stressData.joints[1],"threaded");
  }
  assert.deepEqual(liveImport(text).input,JSON.parse(text));
  for(const change of [
    data=>data.sections[1]={...thin,wallM:.006},
    data=>data.joints[1]="doubleWeldedSlipOnFlange",
    data=>data.cases.OPE1.edges[1]={...hot,temperatureC:21},
  ]) {
    const invalid=structuredClone(doc);
    change(invalid.network.stressData);
    for(const reader of [engine,preview])
      await assert.rejects(reader.importText(JSON.stringify(invalid)),/Duplicate numeric ID 1/);
  }
  const twice=text.replace('"OPE1":{', '"OPE1":{},"OPE1":{');
  for (const reader of [engine,preview])
    await assert.rejects(reader.importText(twice),/Duplicate JSON field "OPE1"/);
  assert.throws(()=>readProjectBundle(legacy({edges:{4:hot}})),/OPE1.*unknown edge E4/);
});
