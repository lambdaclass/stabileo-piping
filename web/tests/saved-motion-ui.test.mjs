import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {open, save, download} from "./workbench.mjs";

async function capture(page, stem) {
  if (!process.env.PRESSURE_SHOTS) return;
  await page.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
  await page.screenshot({path:process.env.PRESSURE_SHOTS+"/"+stem+".png"});
}

test("a damaged motion record cannot display or export a false zero in static preview",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1460,height:940});
  const load=async model=>{
    await p.setInputFiles("#file-upload",{name:"contact.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(model))});
    await p.waitForFunction(title=>document.querySelector("#network-title").textContent===title,model.network.name);
    await p.click('[data-workspace="results"]');
    await p.selectOption("#case-select","range:HIGH:LIFT");
    await p.click("#btn-motion");
  };
  const {network}=JSON.parse(await readFile(new URL("../../docs/examples/pressure-contact.json",import.meta.url)));
  await load({network});
  const b=await save(p);
  // Exercise the per-case checks on a legacy file without a calculation record.
  delete b.calculationRecord;
  delete b.solvedBy;
  const table=p.locator("#report-body");
  const downloadTable=()=>download(p,()=>p.click("#btn-report-csv"));
  assert.match(await downloadTable(),/15\.33,0\.0000,-0\.2635/);
  assert.equal(await p.isEnabled("#btn-deformed"),true);
  await capture(p,"04-travel");

  const slice=b.evaluation.stress.conditionDisplacements.find(c=>c.conditionId==="LIFT");
  delete slice.displacements.find(d=>d.nodeId===2).ope;
  b.network.name="Unilateral rest · Missing operating motion";
  await p.route("**/*.wasm",route=>route.abort());
  await p.reload();
  await p.getByText("Static preview",{exact:true}).first().waitFor({state:"attached"});
  await load(b);
  const unavailable=/Displacements unavailable/;
  assert.equal(await p.isEnabled("#btn-deformed"),false);
  assert.match(await table.innerText(),unavailable);
  assert.equal(await table.locator("td.num").count(),0);
  const csv=await downloadTable();
  assert.match(csv,unavailable);
  assert.doesNotMatch(csv,/2 Tip|15\.33/);
  await p.evaluate(()=>{window.print=()=>window.dispatchEvent(new Event("afterprint"));});
  await p.click("#btn-report-print");
  assert.match(await p.locator("#print-root").textContent(),unavailable);
  await capture(p,"05-missing");
  await p.selectOption("#case-select","ope:HIGH");
  assert.equal(await p.isEnabled("#btn-deformed"),true);
  assert.match(await downloadTable(),/2 Tip/);
});
