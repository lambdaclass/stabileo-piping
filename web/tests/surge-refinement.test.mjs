import assert from "node:assert/strict";
import test from "node:test";
import { compareModalRuns } from "../src/surge-refinement.ts";
import { open,download } from "./workbench.mjs";

const run = (modes, flip=1) => ({
  historyTimesS:[0,2], history:[{nodeId:4,headM:[100,99]}], pass:true,
  structuralHistory:{
    timesS:[0,1,2], governingRatio:[.01,.4,.15], maxDisplacementM:[0,.005,.001],
    frequenciesHz:Array.from({length:modes},(_,i)=>2*i+1),
    verified:true, verificationIssues:[], reducedModes:1, reducedPeakRatio:.4,
    probeMotion:[{nodeId:4,point:"bendMidpoint",translationM:[[0,0,0],[.003*flip,.004*flip,0],[0,0,.001]]}]
  }
});

test("two equal peak magnitudes can reverse at the unsaved hydraulic instant",()=>{
  const a=run(2), b=run(4,-1);
  b.structuralHistory.verified=false;
  b.structuralHistory.verificationIssues=["modeSensitive"];
  b.columnSeparation={timeS:0};
  b.warnings=["Cavity"];
  const result=compareModalRuns(a,b);
  assert.deepEqual(result.probes,[{id:4, point:"bendMidpoint", peak:10, time:1, xyz:[-6,-8,0]}]);
  assert.equal(result.runs[1].issues,"modeSensitive");
  assert.equal(result.runs[1].separation,true);
  assert.deepEqual(result.runs[1].warnings,["Cavity"]);
  assert.equal(result.runs[0].ratio,.4);
  assert.equal(result.samples,3);
  assert.deepEqual(a,run(2));
});

test("missing, stale or incomparable motion cannot appear as a quiet comparison",()=>{
  const a=run(4);
  assert.throws(()=>compareModalRuns(a,run(3)), /more modes/);
  for (const [change,reason] of [
    [b=>b.structuralHistory.timesS[1]=1.000001,/clocks/],
    [b=>b.history[0].headM[1]=98,/heads/],
    [b=>b.structuralHistory.probeMotion[0].point="node",/locations/],
    [b=>b.structuralHistory.probeMotion=[],/locations/],
    [b=>b.structuralHistory.probeMotion[0].translationM[2][0]=NaN,/Incomplete/],
    [b=>b.structuralHistory.frequenciesHz=[],/Incomplete/],
  ]) {
    const b=run(5);
    change(b);
    assert.throws(()=>compareModalRuns(a,b),reason);
  }
  delete a.structuralHistory.probeMotion;
  const b=run(5); delete b.structuralHistory.probeMotion;
  assert.deepEqual(compareModalRuns(a,b).probes,[]);
});

test("Water Hammer reruns only on request, preserves the first solve and clears comparison on edit",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width:1500,height:1040});
  await p.locator("#btn-open-surge").evaluate(b=>b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event","valve:11");
  await p.check("#surge-history");
  for (const [name,v] of Object.entries({duration:0.2,tc:0.05,dlf:0,modes:8,reaches:4,points:100,probes:"10,11,13"}))
    await p.fill("#surge-"+name,String(v));
  await p.click(".surge-form button[type=submit]");
  const area=p.locator(".surge-refine");
  const save=()=>download(p,()=>p.getByRole("button",{name:"Export timeline CSV"}).click());
  const before=await save();
  assert.equal(await area.locator("table").count(),0);
  await area.getByRole("button",{name:"Compare with 16 modes"}).click();
  await area.waitFor({state:"visible"});
  await p.waitForFunction(()=>document.querySelector(".surge-refine button")?.hidden ||
    !document.querySelector(".surge-refine button")?.disabled);
  const text=await area.innerText();
  assert.match(text,/471 structural samples/);
  assert.match(text,/N13 · bend midpoint.*ΔXYZ/);
  assert.match(text,/Sensitive to mode count/);
  assert.match(text,/Column separation/);
  assert.equal(await area.locator("tr").filter({hasText:/Peak stress ratio|Stress checks/}).locator(".sr-flag").count(),2);
  assert.deepEqual(await area.locator("tr").filter({hasText:"Retained modes"}).locator("td").allTextContents(),["8","16"]);
  assert.equal(await p.inputValue("#surge-modes"),"8");
  assert.equal(await save(),before);
  if (process.env.NAV_SHOTS) {
    await area.screenshot({path:process.env.NAV_SHOTS+"/modes.png"});
    await area.locator("summary").last().click();
    await area.screenshot({path:process.env.NAV_SHOTS+"/warnings.png"});
  }
  await p.fill("#surge-tc","0.1");
  assert.equal(await area.count(),0);
});
