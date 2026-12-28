import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {open, save, download} from "./workbench.mjs";

test("a missing held moment cannot be exported with an installed substitute", async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1460,height:940});
  const load=async model=>{
    await p.setInputFiles("#file-upload",{name:"rests.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(model))});
    await p.waitForFunction(title=>document.querySelector("#network-title").textContent===title,model.network.name);
    await p.click('[data-workspace="results"]');
    await p.selectOption("#case-select","susHeld:HOT_LIFT");
    await p.click("#btn-reactions");
    for(let i=0; i<4; i++) await p.locator("#inspector-resize").press("ArrowUp");
  };
  async function capture(stem){
    if (!process.env.PRESSURE_SHOTS) return;
    await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
    await p.screenshot({path:process.env.PRESSURE_SHOTS+"/"+stem+".png"});
  }
  const {network}=JSON.parse(await readFile(new URL("../../docs/examples/pressure-rests.json",import.meta.url)));
  await load({network});
  const b=await save(p);
  // Exercise the per-case checks on a legacy file without a calculation record.
  delete b.calculationRecord;
  delete b.solvedBy;
  const supports=b.evaluation.stress.conditionReactions.find(c=>c.conditionId==="HOT_LIFT").reactions;
  const held=supports.find(row=>row.susHeldMomentKnm);
  assert.ok(held);
  const table=p.locator("#report-body");
  const csv=()=>download(p,()=>p.click("#btn-report-csv"));
  assert.equal(await table.locator("tbody tr").count(),supports.length);
  const intact=await csv();
  assert.match(intact,/FX \(kN\).*MZ \(kN·m\)/);
  await capture("06-loads");

  delete held.susHeldMomentKnm;
  b.network.name="Frictional seats · Incomplete held moment";
  await p.route("**/*.wasm",route=>route.abort());
  await p.reload();
  await p.getByText("Static preview",{exact:true}).first().waitFor({state:"attached"});
  await load(b);
  const reason=/Unverified reactions for HOT_LIFT/;
  assert.match(await table.innerText(),reason);
  assert.equal(await table.locator("td.num").count(),0);
  assert.match(await csv(),reason);
  await p.evaluate(()=>{window.print=()=>window.dispatchEvent(new Event("afterprint"));});
  await p.click("#btn-report-print");
  assert.match(await p.locator("#print-root").textContent(),reason);
  await capture("07-loads-missing");
  await p.selectOption("#case-select","ope:COLD_LOW");
  assert.equal(await table.locator("tbody tr").count(),supports.length);
  assert.doesNotMatch(await csv(),reason);
});
