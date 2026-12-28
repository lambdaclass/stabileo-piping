import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

test("point and support windows keep keyboard travel, edits and selection across large jumps", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width:1480,height:950});
  const network = line(240,8);
  for (const node of network.nodes) {
    if (node.support.kind === "free") node.support = {kind:"spring", rate_kn_m:60};
  }
  const updated = async action => {
    const done = p.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-"))
      .then(w => w.waitForEvent("close"));
    await Promise.all([done, action()]);
    await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  };
  await updated(() => p.setInputFiles("#file-upload", {
    name:"support-grid.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network})),
  }));
  const original = await save(p);
  const points = p.locator("#points-table");
  const supports = p.locator("#supports-table");
  const row = (table,id) => table.locator('tr[data-select-node="'+id+'"] .row-select');
  const point = (id,axis=0) => points.locator('[data-point="'+id+'"][data-axis="'+axis+'"]');
  const tag = id => points.locator('[data-point-name="'+id+'"]');
  const support = (id,field="rate") => supports.locator('[data-sup-node="'+id+'"][data-sup="'+field+'"]');
  const active = loc => loc.evaluate(el => el === document.activeElement);
  const bounded = async table => {
    assert.equal(await table.locator(".row-select").count(),241);
    assert.ok(await table.locator('input[data-point-name], input[data-sup="name"]').count() < 80);
  };
  const jump = async (table,id) => {
    const at = await row(table,id).evaluate(el => {
      el.scrollIntoView({block:"center",behavior:"instant"});
      return el.getBoundingClientRect().top;
    });
    await (table===points ? tag(id) : support(id,"name")).waitFor({state:"visible"});
    const {top,height} = await row(table,id).evaluate(el => ({
      top:el.getBoundingClientRect().top, height:el.closest("tr").offsetHeight,
    }));
    assert.ok(Math.abs(top-at) < height/2, "mounting moved the target row");
    await bounded(table);
  };
  await bounded(points);
  await bounded(supports);
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="points"]');
  for (const width of [980,1480]) {
    await p.setViewportSize({width,height:920});
    for (const id of [150,39,205,120]) await jump(points,id);
  }
  const handle = await row(points,120).elementHandle();
  await row(points,120).focus();
  await p.keyboard.press("Shift+Tab");
  assert.ok(await active(point(119,2)));
  await p.keyboard.press("Tab");
  assert.ok(await active(row(points,120)));
  await p.keyboard.press("Tab");
  assert.ok(await active(tag(120)));
  await p.keyboard.press("Tab");
  assert.ok(await active(point(120)));
  await jump(points,220);
  assert.ok(await active(point(120)));
  await p.keyboard.press("Enter");
  assert.ok(await active(point(121)));
  await row(points,210).focus();
  await jump(points,40);
  assert.equal(await point(120).count(),0);
  assert.ok(await handle.evaluate(el=>el.isConnected));
  await p.selectOption("#quick-select","node:120");
  await point(120).waitFor({state:"visible"});
  for (const table of [points,supports]) assert.equal(await row(table,120).getAttribute("aria-pressed"),"true");
  const next = String(Number(await point(120).inputValue()) + .003);
  await point(120).fill(next);
  await jump(points,210);
  assert.equal(await point(120).inputValue(),next);
  await updated(() => p.keyboard.press("Enter"));
  assert.ok(await active(point(121)));
  const edited = await save(p);
  assert.equal(edited.network.nodes[119].position[0],Number(next));
  await updated(() => p.click("#btn-undo"));
  assert.deepEqual((await save(p)).network,original.network);
  await p.click("#tab-button-supports");
  await jump(supports,120);
  await row(supports,120).focus();
  await p.keyboard.press("Shift+Tab");
  assert.ok(await active(support(119)));
  await p.keyboard.press("Tab");
  await p.keyboard.press("Enter");
  assert.equal(await row(supports,120).getAttribute("aria-pressed"),"true");
  await p.keyboard.press("Tab");
  assert.ok(await active(support(120,"name")));
  await support(120).focus();
  if (process.env.GRID_SHOTS) await p.screenshot({path:process.env.GRID_SHOTS+"/support.png"});
  await support(120).fill("61");
  await jump(supports,210);
  assert.ok(await active(support(120)));
  assert.equal(await support(120).inputValue(),"61");
  await updated(() => p.keyboard.press("Enter"));
  const modified = await save(p);
  assert.equal(modified.network.nodes[119].support.rate_kn_m,61);
  await updated(() => p.click("#btn-undo"));
  assert.deepEqual((await save(p)).network,original.network);
});
