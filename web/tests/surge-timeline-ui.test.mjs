import assert from "node:assert/strict";
import test from "node:test";
import { open, download } from "./workbench.mjs";

async function run(page,reaches,points) {
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.selectOption("#surge-event","valve:11");
  await page.check("#surge-history");
  for (const [name,v] of Object.entries({duration:0.2,tc:0.05,dlf:0,modes:20,reaches,points,probes:"10,11,2"}))
    await page.fill("#surge-"+name, String(v));
  await page.click(".surge-form button[type=submit]");
  const panel=page.getByRole("region",{name:"Synchronized surge history"});
  await panel.waitFor();
  return panel;
}

test("shared cursor, saved-only steps, probe changes and peak buttons all update one timeline",async t=>{
  const page=await open(t);
  await page.setViewportSize({width:1540,height:1040});
  const panel=await run(page,16,20);
  assert.match(await panel.innerText(),/Head peak uses saved samples only/);
  const slider=panel.getByLabel("Shared history cursor");
  const head=panel.locator("tbody tr").first().locator("td").first();
  const local=panel.locator(".st-motion td").first();
  const component=panel.getByLabel("Timeline motion component");
  assert.equal(await component.inputValue(),"|u|");
  await slider.press("Home");
  await slider.press("ArrowRight");
  assert.equal(await head.textContent(),"—");
  assert.notEqual(await local.textContent(),"—");
  assert.ok(await panel.locator("tbody i").first().isHidden());
  await panel.getByLabel("Shared steps only").check();
  assert.notEqual(await head.textContent(),"—");
  await slider.press("End");
  const time=await panel.locator("output").textContent();
  await panel.getByLabel("Timeline head probe").selectOption("11");
  await component.selectOption("Y");
  assert.match(await panel.locator(".st-motion th").textContent(),/N11 uY/);
  assert.equal(await panel.locator("output").textContent(),time);
  await panel.locator("tbody svg").first().click();
  assert.notEqual(await panel.locator("output").textContent(),time);
  assert.notEqual(await head.textContent(),"—");
  const csv=await download(page,()=>panel.getByRole("button",{name:"Export timeline CSV"}).click());
  const records=csv.trim().split("\r\n").slice(1).map(s=>s.split(","));
  assert.ok(records.every(r=>r[1]==="11" && r[6]==="true"));
  assert.ok(records.every(r=>r[8]==="node" && Number(r[12])===Math.hypot(...r.slice(9,12).map(Number))));
  assert.ok(records.some(r=>r[2]==="" && r[3]==="false"));
  assert.equal(records.filter(r=>r[3]==="true").length, 1 + Number(await slider.getAttribute("max")));
  await panel.getByRole("button",{name:/Peak Stress use/}).click();
  const peak=records.reduce((best,row)=>Number(row[5]) > Number(best[5]) ? row : best);
  assert.equal((await panel.locator("output").getAttribute("title")).split(" ")[0],peak[0]);
  assert.equal(await panel.locator(".st-stress td").first().textContent(), String(Number((100*Number(peak[5])).toPrecision(6))));
  await panel.getByRole("button",{name:/Peak N11 uY/}).click();
  const yPeak=records.reduce((best,row)=>Math.abs(row[10]) > Math.abs(best[10]) ? row : best);
  assert.ok(Number(yPeak[10])<0);
  assert.equal((await panel.locator("output").getAttribute("title")).split(" ")[0],yPeak[0]);
  assert.equal(await local.textContent(), String(Number((1000*Number(yPeak[10])).toPrecision(6))));
  await component.selectOption("|u|");
  assert.equal(await local.textContent(), String(Number((1000*Number(yPeak[12])).toPrecision(6))));
  await panel.getByLabel("Timeline head probe").selectOption("2");
  await component.selectOption("Y");
  assert.match(await panel.innerText(),/Bend midpoint/);
  assert.match(await panel.innerText(),/Trace flattened/);
  assert.ok(Math.abs(Number(await local.textContent())) < 1e-9);
  await page.fill("#surge-duration","0.4");
  assert.equal(await panel.count(),0);
});

test("dense sampling hides the redundant filter and CSV preserves an unverified modal estimate",async t=>{
  const page=await open(t);
  const panel=await run(page,1,10000);
  assert.ok(await panel.getByLabel("Shared steps only").isHidden());
  assert.match(await panel.innerText(),/Unverified structural estimate/);
  const csv=await download(page,()=>panel.getByRole("button",{name:"Export timeline CSV"}).click());
  const records=csv.trim().split("\r\n").slice(1).map(s=>s.split(","));
  assert.ok(records.length>1);
  assert.ok(records.every(r=>r[3]==="true" && r[6]==="false" && r[7].includes("coarseTimeStep")));
});
