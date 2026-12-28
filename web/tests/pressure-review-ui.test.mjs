import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {open, download, save} from "./workbench.mjs";
import {buildLoadCases, defaultCaseKey, rangeCaseKey} from "../src/load-cases.ts";

async function fixture(t, edit) {
  const {network} = JSON.parse(await readFile(new URL("../../docs/examples/pressure-contact.json", import.meta.url)));
  edit?.(network);
  const p = await open(t);
  await p.setViewportSize({width:1576,height:1000});
  await p.setInputFiles("#file-upload", {name:"pressure.json", mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(n=>document.querySelector("#network-title").textContent === n,network.name);
  const bundle = await save(p);
  await p.click("#tab-button-issues");
  await p.getByRole("button",{name:"Review pressure changes"}).first().click();
  for (let i=0; i<9; i++) await p.locator("#inspector-resize").press("ArrowUp");
  return {p, bundle};
}

async function capture(p, path) {
  if (!process.env.PRESSURE_SHOTS) return;
  await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
  await p.screenshot({path:process.env.PRESSURE_SHOTS+"/"+path+".png"});
}

test("selecting a run follows its exact EXP pair even when two IDs contain a colon",async t=>{
  const {p,bundle} = await fixture(t, n=>{
    n.name="Restrained line · Four operating conditions";
    n.conditions = [["A",24,1e6],["B:C",25,1e6],["A:B",-30,1e6],["C",130,5e5]]
      .map(([id,temperatureC,pressurePa])=>({id,name:id,temperatureC,pressurePa,cycles:7000}));
    n.stressData={};
    n.nodes=[0,2,4].map((x,i)=>({id:i+1,position:[x,0,0],support:{kind:"anchor"},
      hydraulic:i?{kind:"junction",demand_m3_s:i===2?.001:0}:{kind:"reservoir",total_head_m:80}}));
    n.edges=[1,2].map(id=>({...n.edges[0],id,from:id,to:id+1,name:"E"+id}));
  });
  const set=buildLoadCases(bundle);
  const severe=rangeCaseKey("A:B","C");
  const easy=rangeCaseKey("A","B:C");
  assert.equal(new Set(set.cases.map(c=>c.key)).size,set.cases.length);
  assert.notEqual(severe,rangeCaseKey("A%3AB","C"));
  assert.equal(defaultCaseKey(bundle,set),severe);
  assert.equal(await p.inputValue("#case-select"),severe);
  await p.selectOption("#case-select",easy);
  const section=p.locator("#report-body section").filter({hasText:"A:B → C"});
  await section.scrollIntoViewIfNeeded();
  assert.match(await section.innerText(),/112\.8[\s\S]*FAIL/);
  await capture(p,"01-overload");
  await section.locator('[data-pressure-edge="2"]').click();
  assert.equal(await p.inputValue("#case-select"),severe);
  assert.equal(await p.inputValue("#quick-select"),"edge:2");
  await p.selectOption("#report-select","elements");
  const csv=await download(p,()=>p.click("#btn-report-csv"));
  assert.equal((csv.match(/Element stresses/g)??[]).length,1);
  assert.match(csv,/L18 \(EXP\)/);
  assert.doesNotMatch(csv,/L13 \(EXP\)/);
  await capture(p,"02-case");
});

test("a changed support basis and allowance source survive export and print",async t=>{
  const {p,bundle}=await fixture(t);
  const pair=bundle.evaluation.stress.conditionRanges.find(r=>r.fromCondition==="LOW"&&r.toCondition==="LIFT");
  const e=pair.edges[0];
  assert.ok(e.seSupportState && e.saSustained);
  const section=p.locator("#report-body section").filter({hasText:"LOW → LIFT"});
  const cells=await section.locator("tbody td").allTextContents();
  assert.equal(cells[6],e.seSupportState==="operating"?"Held":"Installed");
  assert.equal(cells[7],e.seMpa.toFixed(1));
  assert.equal(cells[8],e.saMpa.toFixed(1));
  assert.equal(cells[10],"INCOMPLETE");
  assert.ok(cells[11].startsWith(e.saSustained.conditionId));
  const csv=await download(p,()=>p.click("#btn-report-csv"));
  assert.ok(csv.includes(cells.join(",")));
  await p.evaluate(()=>{window.print=()=>window.dispatchEvent(new Event("afterprint"));});
  await p.click("#btn-report-print");
  const printed=p.locator("#print-root section").filter({hasText:"Pressure changes · LOW → LIFT"}).last();
  assert.deepEqual(await printed.locator("tbody td").allTextContents(),cells);
  assert.equal(await printed.locator("button").count(),0);
  await capture(p,"03-held");
});
