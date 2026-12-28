import test from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";

test("E17 mesh limit stays visible and follows the recorded support run into JSON", async t => {
  const page = await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1510,height:1050});
  const {network} = await save(page);
  network.name = "Long span · modal mesh";
  network.nodes.find(n=>n.id===17).position[0] = 420;
  await page.setInputFiles("#file-upload",{name:"long-span.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await page.waitForFunction(() => document.querySelector("#network-title").textContent.includes("Long span"));
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","valve:11");
  await page.check("#surge-history");
  await page.check("#surge-record-reactions");
  for (const [key,v] of Object.entries({duration:.2,tc:.05,dlf:0,modes:2,reaches:4,points:100,probes:"5,7,13"}))
    await page.fill("#surge-"+key,String(v));
  await page.click(".surge-form button[type=submit]");
  const detail = page.locator(".surge-mesh.trace-warning");
  await detail.waitFor();
  assert.match(await detail.innerText(), /Target 10 Hz.*Highest mode.*Division limit at E17/);
  if (process.env.SURGE_SHOTS) {
    await detail.evaluate(el => el.scrollIntoView({block:"center"}));
    await page.screenshot({path:process.env.SURGE_SHOTS+"/span-mesh.png"});
  }
  const get = name => download(page,()=>page.getByRole("button",{name,exact:true}).click());
  const record = JSON.parse(await get("Export run record JSON"));
  assert.deepEqual(record.resolved.meshRefinement.limitedEdgeIds,[17]);
  assert.equal(record.resolved.meshRefinement.targetHz,10);
  assert.ok(record.resolved.meshRefinement.highestHz < 10);
  assert.equal(record.stress_verified,false);
  assert.match(record.stress_issues,/spanMeshLimit/);
  const [header,...rows] = (await get("Export support history CSV")).trim().split(/\r?\n/);
  const fields = header.split(",");
  assert.equal(rows.length,record.resolved.steps);
  for (const row of rows) {
    const cells = row.split(",");
    assert.equal(cells[fields.indexOf("run_id")],record.run_id);
    assert.equal(cells[fields.indexOf("stress_issues")],record.stress_issues);
  }
});
