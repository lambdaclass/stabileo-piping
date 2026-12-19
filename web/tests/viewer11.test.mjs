import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open, save } from "./workbench.mjs";
import { thermalBands } from "../src/temperature-map.ts";
import { nodeTraces } from "../src/pressure-history.ts";

test("heat maps join signed results by run, exclude missing rows and avoid exaggerating tiny gradients",()=>{
  const map={edges:[{edgeId:7,meanFluidC:-11,outerSurfaceC:9},{edgeId:2,meanFluidC:44,outerSurfaceC:9.01}]};
  const fluid=thermalBands(map,"meanFluidC",[2,7,5]);
  assert.deepEqual(fluid.missing,[5]);
  assert.deepEqual(fluid.bands.map(b=>b.ids),[[7],[2]]);
  assert.equal(thermalBands(map,"outerSurfaceC",[2,7]).bands.length,1);
});

test("signed face force uses global normal and friction and does not combine other faces",()=>{
  const face={nodeId:9,gapId:3,relativeM:[0,.001,0],normal:[0,-1,0],normalKn:2,frictionKn:[-.2,0,0]};
  const sample={motions:[{nodeId:9,displacementM:[0,.003,0]}],contacts:[face,{...face,gapId:2,normalKn:30}],stresses:[{edgeId:1,vonMisesMpa:10}]};
  const results=(axis,gap,edge)=>nodeTraces({steps:[sample]},{edges:[{id:1,from:9,to:10}]},9,gap,axis,edge).map(t=>t.values[0]);
  assert.deepEqual(results(1,3,1),[3,1,-2,10]);
  assert.deepEqual(results(0,3,5),[0,0,-.2]);
  assert.deepEqual(results(3,3,1),[3,1,Math.hypot(-.2,-2),10]);
  assert.deepEqual(results(3,undefined,1),[3,10]);
});

test("thermal legend uses the solved condition, changes units and clears for a two-condition range",async t=>{
  const p=await open(t);
  const {network}=await save(p);
  network.name="Thermal map checks";
  network.conditions=[{...network.conditions[0],id:"A",temperatureC:150},{...network.conditions[0],id:"B",temperatureC:90}];
  await p.setInputFiles("#file-upload",{name:"temp.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
  await p.selectOption("#case-select","ope:A");
  await p.click("[data-mode=temperature]");
  const key=p.locator("#color-legend");
  assert.match(await key.innerText(),/Mean fluid · A · 149.*°C/);
  const isolate=async()=>{
    await key.locator(".legend-item").first().click();
    assert.ok(await p.isVisible("#isolation-note"));
  };
  await isolate();
  await key.getByRole("button",{name:"Outer surface"}).click();
  assert.ok(await p.isHidden("#isolation-note"));
  assert.ok(await key.locator(".legend-item").count()>=2);
  await p.selectOption("#quick-select","edge:1");
  assert.match(await key.innerText(),/E1 · .*°C/);
  await isolate();
  await p.click("#btn-units");
  assert.ok(await p.isHidden("#isolation-note"));
  assert.match(await key.innerText(),/Outer surface · A · .*°F/);
  await isolate();
  await p.selectOption("#case-select","ope:B");
  assert.ok(await p.isHidden("#isolation-note"));
  assert.match(await key.innerText(),/Outer surface · B · .*°F/);
  await key.getByRole("button",{name:"Mean fluid"}).click();
  assert.match(await key.innerText(),/Mean fluid · B · 193.*°F/);
  await p.selectOption("#case-select","range:A:B");
  assert.match(await key.innerText(),/single operating condition/);
  assert.equal(await key.locator(".legend-item").count(),0);
});

async function cycle(t,high=8e6,steps=16,guide=false) {
  const p=await open(t);
  await p.setViewportSize({width:1460,height:1020});
  const req=JSON.parse(await readFile("../docs/examples/pressure-bend.json","utf8"));
  req.network.conditions[1].pressurePa=high;
  if(guide) req.network.nodes[1].support={kind:"guide",clearance_m:0.00015,friction:0};
  await p.setInputFiles("#file-upload",{name:"bend.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(req))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,req.network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel=p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByLabel("Review condition").selectOption("LOW");
  await panel.getByLabel("Pressure destination").selectOption("HIGH");
  await panel.getByLabel("Steps per leg").selectOption(String(steps));
  await panel.getByRole("button",{name:"Run pressure cycle"}).click();
  await panel.locator(".bend-check").waitFor();
  return {p,panel};
}

test("picking a curved model node opens its linked traces, seek and clear",async t=>{
  const {p,panel}=await cycle(t);
  await panel.locator(".bend-check summary").click();
  assert.match(await panel.locator(".bend-check").innerText(),/0.0023745 MPa/);
  await panel.getByRole("button",{name:"View cycle in 3D"}).click();
  await p.selectOption("#quick-select","node:5");
  const history=p.locator(".cycle-history");
  await history.waitFor();
  assert.equal(await history.getByLabel("History node").inputValue(),"5");
  await history.getByLabel("History axis").selectOption("2");
  assert.equal(await history.locator("article b").nth(2).innerText(),"0 kN");
  await history.locator("svg").first().click();
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"32");
  assert.notEqual(await history.locator("article b").nth(2).innerText(),"0 kN");
  await p.selectOption("#quick-select","node:3");
  assert.equal(await history.locator("svg").count(),2);
  assert.match(await history.innerText(),/No sampled face/);
  await history.getByLabel("History node").selectOption("2");
  assert.equal(await history.locator("svg").count(),4);
  await p.click("[aria-label='Close pressure playback']");
  assert.equal(await history.count(),0);
});

test("mesh state disagreement identifies and navigates to the base step",async t=>{
  const {panel}=await cycle(t,6275000,2);
  const jump=panel.getByRole("button",{name:/Mesh change · N5 · Step 2 · open → slide/});
  await jump.click();
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"2");
  assert.match(await panel.getByLabel("Pressure contact").locator("option:checked").innerText(),/N5 /);
  assert.match(await panel.locator(".pressure-values").innerText(),/open/);
});

test("zero-flow heat map identifies the temperature actually passed to stress",async t=>{
  const {network}=JSON.parse(await readFile(new URL("../../docs/examples/pressure-bend.json",import.meta.url),"utf8"));
  for(const c of network.conditions) c.temperatureC=150;
  network.nodes.at(-1).hydraulic.demand_m3_s=0;
  const p=await open(t);
  await p.setInputFiles("#file-upload",{name:"cold.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
  await p.selectOption("#case-select","ope:LOW");
  await p.click("[data-mode=temperature]");
  await p.selectOption("#quick-select","edge:1");
  const legend = await p.locator("#color-legend").innerText();
  assert.match(legend,/Stress input differs from fluid on 4 of 4 runs/);
  assert.match(legend,/E1 · 20(\.0+)? °C · Zero flow · Stress input 150(\.0+)? °C/);
});

test("changing a guide face retains the adjacent pipe at the selected node",async t=>{
  const {p,panel}=await cycle(t,8e6,16,true);
  await panel.getByRole("button",{name:"View cycle in 3D"}).click();
  await p.selectOption("#quick-select","node:2");
  const history=p.locator(".cycle-history");
  const pipe=history.getByLabel("Adjacent pipe");
  await pipe.selectOption("2");
  const face=history.getByLabel("History face");
  assert.ok(await face.locator("option").count()>1);
  await face.selectOption({index:1});
  assert.equal(await pipe.inputValue(),"2");
});
