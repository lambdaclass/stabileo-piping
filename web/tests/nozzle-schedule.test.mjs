import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { nozzleSchedule, vesselPoints } from "../src/nozzle-schedule.ts";
import { tablesToCsv, tableToHtml } from "../src/reports.ts";
import { open, download } from "./workbench.mjs";

const si = { head: name => name, fmt: (_, n, digits) => n.toFixed(digits) };
function model() {
  const network = { name: "Schedule", conditions: [{id:"COLD"}, {id:"HOT"}],
    nodes: ["anchor", "anchor", "flexible", "rest"].map((kind,i) => ({id:i+1, support:{kind}})),
    edges: [{id:9, name:"P-100", kind:{kind:"pump"}, from:1, to:2}] };
  const load = { fx:1, fy:-2, fz:0, mx:3, my:0, mz:-4 };
  const loads = [{ nodeId:1, pumpEdgeId:9, operating:true, basis:"common", load },
    { nodeId:3, operating:false, basis:"common", load }];
  const nozzleLoadSets = [{conditionId:"HOT", converged:true, splitSupportState:false, frictionlessRepeat:false,
    initialStiffnessOnly:false, loads}];
  return {network, evaluation:{stress:{nozzleLoadSets}}};
}

test("nozzle report uses signed global loads and never fills from a different condition or a pump anchor", () => {
  const b = model();
  assert.deepEqual(vesselPoints(b.network).map(n=>n.id),[3]);
  const tag = '=1,"<x>"';
  const table = nozzleSchedule(b,si,new Map([[1,"Wrong"],[3,tag],[4,"Rest"]]));
  assert.equal(table.rows.length,12);
  assert.ok(table.rows.every(row => row.length === table.columns.length));
  const csv = tablesToCsv([table]);
  assert.ok(csv.includes(createHash("sha256").update(JSON.stringify(b.network)).digest("hex")));
  assert.match(csv,/P-100,Suction E9,N1,HOT,OPE,Model,1.0000,-2.0000,0.0000,3.0000,0.0000,-4.0000/);
  assert.match(csv,/N1,COLD,OPE,Model,(—,){6}Unavailable/);
  assert.match(csv,/N2,HOT,OPE,Model,(—,){6}Unavailable/);
  assert.ok(csv.includes('"\'=1,""<x>""",Vessel,N3,HOT,SUS'));
  assert.doesNotMatch(csv,/Wrong|Rest/);
  assert.doesNotMatch(tableToHtml(table,()=>""),/<x>/);
});

test("missing, ambiguous or nonfinite nozzle vectors stay unavailable and diagnostic states stay marked", () => {
  const b = model();
  const sets = b.evaluation.stress.nozzleLoadSets;
  const csv = () => tablesToCsv([nozzleSchedule(b,si,new Map())]);
  sets[0].initialStiffnessOnly = true;
  assert.match(csv(),/Initial stiffness/);
  sets.push({...sets[0],frictionlessRepeat:true,converged:false});
  assert.match(csv(),/μ = 0,.*Unconverged/);
  sets.pop();
  sets[0].loads.push(sets[0].loads[0]);
  assert.doesNotMatch(csv(),/1\.0000/);
  sets[0].loads.pop();
  sets[0].loads[0].load.fz = Infinity;
  assert.doesNotMatch(csv(),/1\.0000|Infinity/);
  sets[0].loads[0].load.fz = 0;
  sets.push(sets[0]);
  assert.doesNotMatch(csv(),/1\.0000/);
  delete b.evaluation.stress.nozzleLoadSets;
  assert.match(csv(),/Unavailable/);
});

test("scheduled pump and vessel vectors survive CSV, print and unit changes and reset on solve", async t => {
  const p = await open(t);
  await p.setViewportSize({ width:1600, height:1000 });
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","nozzles");
  const report = p.locator("#report-body");
  assert.doesNotMatch(await report.innerText(),/Vessel\s+N17|Unavailable/);
  assert.equal(await p.locator('#nozzle-point option[value="5"]').count(),0);
  await p.selectOption("#nozzle-point","17");
  await p.fill("#nozzle-tag","V-201");
  await p.click("#nozzle-assign [type=submit]");
  await p.click('[data-layout="table"]');
  const csv = async (id="btn-report-csv") => download(p,()=>p.click("#"+id));
  const before = await csv();
  assert.match(before,/PUMP_A,Discharge E4,N5,OPE1,SUS · installed/);
  assert.match(before,/V-201,Vessel,N17,OPE1,OPE · held/);
  assert.match(before,/V-201,Vessel,N17,OPE1,OPE · installed,Model,-?\d/);
  assert.match(before,/V-201,Vessel,N17,OPE1,SUS · held,Model,-?\d/);
  assert.match(before,/V-201,Vessel,N17,OPE1,SUS · installed/);
  assert.ok((await csv("btn-report-csv-all")).includes(before.trim()));
  const row = report.locator('tr').filter({hasText:"V-201"}).first();
  const fz = async () => Number(await row.locator("td").nth(8).innerText());
  const kn = await fz();
  assert.ok(kn < -1);
  await p.click("#btn-units");
  assert.ok(Math.abs(await fz() - kn*224.808943) < .02);
  assert.match(await csv(),/FX \(lb\)/);
  await p.evaluate(()=>{window.print=()=>window.dispatchEvent(new Event("afterprint"));});
  await p.click("#btn-report-print");
  assert.equal(await p.locator("#print-root tr").filter({hasText:"V-201"}).count(),4);
  await row.locator("button").click();
  assert.equal(await p.getAttribute('button[data-layout="split"]',"aria-pressed"),"true");
  await p.click("#nozzle-tags button");
  assert.doesNotMatch(await report.innerText(),/V-201/);
  await p.selectOption("#nozzle-point","17");
  await p.fill("#nozzle-tag","V-201");
  await p.click("#nozzle-assign [type=submit]");
  await p.click("#btn-solve");
  await p.waitForFunction(()=>!document.querySelector("#btn-solve").disabled && !document.querySelector("#nozzle-tags button"));
});

test("a failed edit cannot relabel old nozzle loads with the edited network fingerprint", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1600, height:1000});
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","nozzles");
  await p.evaluate(() => { window.print = () => window.dispatchEvent(new Event("afterprint")); });
  await p.click("#btn-report-print");
  for (const id of ["report-body","print-root"]) {
    assert.match(await p.locator("#"+id).textContent(), /Network SHA-256/);
  }
  await p.evaluate(() => {
    const input = document.querySelector("#op-corrosion");
    input.value = "1000";
    input.dispatchEvent(new Event("change"));
  });
  await p.waitForSelector('#btn-undo[title*="unsolved"]');
  for (const id of ["btn-report-print","btn-report-csv","btn-report-csv-all"]) {
    assert.ok(await p.isDisabled("#"+id));
  }
  await p.click("#btn-units");
  await p.dispatchEvent("#btn-report-print","click");
  for (const id of ["report-body","print-root"]) {
    assert.equal(await p.locator("#"+id).textContent(), "");
  }
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-report-print:enabled", {state:"attached"});
  assert.match(await p.locator("#report-body").textContent(), /Network SHA-256/);
});
