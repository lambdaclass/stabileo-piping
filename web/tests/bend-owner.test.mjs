import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { calculatedFile, checkRecord } from "../src/calculation-record.ts";
import { normalizeBundle } from "../src/types.ts";
import { open, save } from "./workbench.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
const run = req => JSON.parse(execute_command_json(JSON.stringify(req)));
const message = /N2: E1 and E2 both declare a bend/i;
function model() {
  const net = run({command:"loadExample",name:"pump-to-vessel"}).data;
  const pipe = net.edges[1];
  [pipe.from,pipe.to] = [pipe.to,pipe.from];
  net.name = "Two incoming pipes";
  return net;
}
function corner() {
  const net = model();
  net.nodes.length = 3;
  net.edges.length = 2;
  net.nodes[2].support = {kind:"anchor"};
  net.nodes[2].hydraulic = {kind:"reservoir",total_head_m:81.98};
  net.conditions[0].temperatureC = net.installTemperatureC;
  net.conditions[0].pressurePa = 1e5;
  return net;
}
const surge = {
  command:"analyzeSurge",
  event:{kind:"pumpTrip",edgeId:4,inertia:{inertiaKgM2:1,speedRpm:1480}},
  options:{historyNodes:[1,5,7,17],maxHistoryPoints:100,minReaches:4,durationS:.2,demandModel:"orifice",fluidBulkModulusPa:2190000000},
  stress:{timeHistory:true,modes:2,recordSupportHistory:true,recordProbeMotion:true,damping:.03,dynamicLoadFactor:2},
};
const report = {command:"generateReport",constraints:{}};
const section = {odM:.1683,wallM:.00711,fluidDensityKgM3:1000};

for (const request of [report,surge,{command:"exportPcf"},{command:"exportCii"}]) {
  test(request.command + " cannot select one of two bend declarations by pipe ID or order",()=>{
    const net = request===surge ? model() : corner();
    const control = run({...request,network:net});
    assert.equal(control.status,"ok",control.message);
    if (request===report) assert.equal(normalizeBundle({network:net,evaluation:control.data.evaluation}).evaluation.designVerdict,"pass");
    if (request===surge) assert.equal(control.data.structuralHistory.supportHistory.length,4);
    for (const [r,stressData] of [
      [5,{}], [.2525,{}], [.2525,{miterBends:{2:{joints:0}}}], [.2525,{miterBends:{2:{joints:2}}}],
      [.2525,{sections:{2:{...section,bendFlangedEnds:2}}}], [.2525,{sections:{2:{...section,bendFlexibilityFactor:3}}}],
    ]) {
      const network = structuredClone(net);
      network.edges[1].kind.bend_radius_m = r;
      network.stressData = stressData;
      for (const order of [network.edges,network.edges.toReversed()]) {
        const bad = run({...request,network:{...network,edges:order}});
        assert.equal(bad.status,"error",request.command+" silently chose a bend");
        assert.match(bad.message,message);
      }
    }
    // The second pipe may legitimately own the bend by itself.
    net.edges[1].kind.bend_radius_m = net.edges[0].kind.bend_radius_m;
    delete net.edges[0].kind.bend_radius_m;
    const other = run({...request,network:net});
    assert.equal(other.status,"ok",other.message);
  });
}

test("a legacy saved PASS cannot be displayed for an ambiguous bend",()=>{
  const network = corner();
  const {evaluation} = run({...report,network}).data;
  for (const key of ["bendRadiusM","bend_radius_m"]) {
    network.edges[1].kind[key] = .2525;
    assert.throws(()=>normalizeBundle({network,evaluation,report:"**Design Check:** PASS"}),message);
    delete network.edges[1].kind[key];
  }
});

test("the run editor identifies the existing bend and keeps the solved revision",async t=>{
  const p = await open(t);
  await p.setViewportSize({width:1490,height:940});
  const network = corner();
  await p.setInputFiles("#file-upload",{name:"two-inlets.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent==="Two incoming pipes");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const before = (await save(p)).network;
  await p.selectOption("#quick-select","edge:2");
  await p.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
  await p.fill("#ed-e-bend","5");
  await p.press("#ed-e-bend","Tab");
  await p.getByText(/N2 already has a bend on E1/).waitFor();
  assert.equal(await p.inputValue("#ed-e-bend"),"0");
  assert.ok(await p.isEnabled("#btn-export-md"));
  if (process.env.RUN_EDITOR_SHOTS) {
    await p.mouse.move(1,1);
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await p.screenshot({path:process.env.RUN_EDITOR_SHOTS+"/bend-owner.png"});
  }
  assert.deepEqual((await save(p)).network,before);
});

test("a conflicting file preserves the open model even with an intact historical calculation record",async t=>{
  const p = await open(t);
  p.setDefaultTimeout(20000);
  const network = corner();
  // Simulate the earlier result, computed using E1 alone even when E2 claimed N2 too.
  const {evaluation,markdown} = run({...report,network}).data;
  network.edges[1].kind.bend_radius_m = .2525;
  const file = await calculatedFile({network,evaluation,report:markdown,solvedBy:{engine:"synthetic",kind:"evaluate",constraints:{}}});
  assert.ok(await checkRecord(JSON.parse(file)));
  for (const mode of ["solved","preview"]) {
    if (mode==="preview") {
      await p.route("**/*.wasm", route=>route.abort());
      await p.reload();
      await p.waitForSelector('#solve-status[data-state="preview"]');
    }
    const state = await p.locator("#solve-status").getAttribute("data-state");
    const previous = await p.locator("#network-title").textContent();
    await p.setInputFiles("#file-upload",{name:"legacy.json",mimeType:"application/json",buffer:Buffer.from(file)});
    await p.getByText(message).first().waitFor();
    assert.equal(await p.locator("#network-title").textContent(),previous);
    assert.equal(await p.locator("#solve-status").getAttribute("data-state"),state);
  }
});
