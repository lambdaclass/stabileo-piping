import test from "node:test";
import assert from "node:assert/strict";
import {open,download} from "./workbench.mjs";

test("a single mode keeps the structural estimate for review without a verification verdict",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(30000);
  await page.setViewportSize({width:1490,height:1150});
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","pump:4");
  await page.check("#surge-history");
  await page.check("#surge-record-reactions");
  for(const [key,v] of Object.entries({duration:.2,wr2:1,rpm:1480,dlf:0,modes:1,reaches:4,probes:"5,7,13",points:100}))
    await page.fill("#surge-"+key,String(v));
  await page.click(".surge-form button[type=submit]");
  const get=name=>download(page,()=>page.getByRole("button",{name,exact:true}).click());
  const record=JSON.parse(await get("Export run record JSON"));
  const rows=async label=>{
    const [fields,...lines]=(await get(label)).trim().split(/\r?\n/);
    const fieldsToCheck=["stress_verified","stress_issues","run_id"].map(key=>fields.split(",").indexOf(key));
    assert.ok(fieldsToCheck.every(i=>i>=0) && lines.length);
    for(const line of lines) {
      const values=line.split(",");
      assert.deepEqual(fieldsToCheck.map(i=>values[i]),["false","modeNotCompared",record.run_id]);
    }
    return lines.length;
  };
  const timeline=await rows("Export timeline CSV");
  const support=await rows("Export support history CSV");
  const within=await page.locator(".surge-results").getByText("Within limit",{exact:true}).count();
  const scope=await page.locator(".surge-timeline .st-scope").innerText();
  await page.locator(".surge-refine button").click();
  await page.locator(".surge-refine table").waitFor();
  const comparison=await page.locator(".surge-refine table").innerText();
  assert.match(comparison,/Stress checks\s+No smaller modal basis\s+No flags/);
  assert.match(comparison,/Support checks\s+Not compared\s+Review/);
  if(process.env.SURGE_SHOTS) {
    await page.locator(".surge-refine").evaluate(el=>el.scrollIntoView({block:"center"}));
    await page.screenshot({path:process.env.SURGE_SHOTS+"/one.png"});
  }
  assert.equal(record.resolved.reducedModes,0);
  assert.equal(record.resolved.reducedPeakRatio,null);
  assert.equal(record.resolved.retainedModes,1);
  assert.equal(record.hydraulics.pass,true);
  assert.ok(record.support_histories.every(s=>s.load_mode_check==="notCompared"));
  assert.equal(record.stress_verified,false);
  assert.equal(record.stress_issues,"modeNotCompared");
  assert.equal(within,0);
  assert.match(scope,/Unverified/i);
  assert.equal(timeline,record.resolved.steps+1);
  assert.equal(support,record.resolved.steps);
  assert.deepEqual(JSON.parse(await get("Export run record JSON")),record);

  await page.fill("#surge-modes","2");
  assert.equal(await page.locator(".surge-trace,.surge-refine,.surge-timeline").count(),0);
  await page.click(".surge-form button[type=submit]");
  const next=JSON.parse(await get("Export run record JSON"));
  assert.notEqual(next.run_id,record.run_id);
  assert.equal(next.resolved.reducedModes,1);
  assert.ok(Number.isFinite(next.resolved.reducedPeakRatio));
  assert.equal(next.stress_verified,true);
  assert.equal(next.stress_issues,"");
  assert.ok(next.support_histories.length && next.support_histories.every(s=>s.load_mode_check==="review"));
});
