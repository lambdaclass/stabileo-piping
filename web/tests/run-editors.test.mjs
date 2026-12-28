import test from "node:test";
import assert from "node:assert/strict";
import {open, save} from "./workbench.mjs";
import {line} from "./pressure-wall-models.mjs";

test("run editors keep focused cells and keyboard neighbours across large jumps, edits and undo", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width: 1480, height: 950});
  const network = line(240, 8);
  const updated = async action => {
    const done = p.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-"))
      .then(w => w.waitForEvent("close"));
    await Promise.all([done, action()]);
    await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  };
  await updated(() => p.setInputFiles("#file-upload", {
    name:"window.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network})),
  }));
  const table = p.locator("#line-table");
  const cell = (id, field = "x") => table.locator('[data-edge="'+id+'"][data-edit="'+field+'"]');
  const row = id => table.locator('tr[data-select-edge="'+id+'"] .row-select');
  const original = await save(p);
  assert.equal(await table.locator(".row-select").count(), 240);
  assert.ok(await table.locator('[data-edit="dn"]').count() < 80);
  await p.click("#tab-button-line");
  const jump = async id => {
    await row(id).evaluate(el => el.scrollIntoView({block:"center"}));
    await cell(id).waitFor({state:"visible"});
    assert.ok(await table.locator('[data-edit="dn"]').count() < 80);
  };
  // Jump beyond the mounted margin and resize. The button position must
  // survive adding the adjacent editors on either side of each target.
  for (const width of [980,1480]) {
    await p.setViewportSize({width,height:920});
    for (const id of [70,172,39,205]) {
      const top = await row(id).evaluate(el => {
        el.scrollIntoView({block:"center",behavior:"instant"});
        return el.getBoundingClientRect().top;
      });
      await cell(id).waitFor({state:"visible"});
      const metrics = await row(id).evaluate(el => {
        const tr=el.closest("tr");
        return {top:el.getBoundingClientRect().top, height:tr.offsetHeight, cells:tr.cells.length};
      });
      assert.equal(metrics.cells,10);
      assert.ok(Math.abs(metrics.top-top)<metrics.height/2, "the target moved during mounting");
    }
  }
  await jump(120);
  const handle = await row(120).elementHandle();
  await row(120).focus();
  await p.keyboard.press("Shift+Tab");
  assert.ok(await cell(119,"sup").evaluate(el => el === document.activeElement));
  await p.keyboard.press("Tab");
  assert.ok(await row(120).evaluate(el => el === document.activeElement));
  await p.keyboard.press("Tab");
  assert.ok(await cell(120).evaluate(el => el === document.activeElement));
  const prior = await cell(120).inputValue();
  await jump(230);
  assert.ok(await cell(120).evaluate(el => el === document.activeElement));
  await p.keyboard.press("Enter");
  assert.ok(await cell(121).evaluate(el => el === document.activeElement));
  await jump(20);
  await row(20).focus();
  await jump(230);
  assert.equal(await cell(120).count(), 0);
  assert.ok(await handle.evaluate(el => el.isConnected));
  await p.selectOption("#quick-select", "edge:120");
  await cell(120).waitFor({state:"visible"});
  assert.equal(await cell(120).inputValue(), prior);
  assert.equal(await row(120).getAttribute("aria-pressed"), "true");
  await cell(120).fill("0,24");
  await jump(230);
  assert.equal(await cell(120).inputValue(), "0,24");
  await updated(() => p.keyboard.press("Enter"));
  assert.ok(await cell(121).evaluate(el => el === document.activeElement));
  if (process.env.EDITOR_SHOTS) {
    await p.mouse.move(1,1);
    await p.screenshot({path:process.env.EDITOR_SHOTS+"/run-120.png"});
  }
  const committed = await save(p);
  // Repeating the offset with a decimal comma must advance without a solve.
  await cell(120).fill("0,2400");
  await p.keyboard.press("Enter");
  assert.ok(await cell(121).evaluate(el => el === document.activeElement));
  const edited = await save(p);
  assert.deepEqual(edited.network, committed.network);
  assert.deepEqual(edited.evaluation, committed.evaluation);
  const nodes = edited.network.nodes;
  assert.ok(Math.abs(nodes[120].position[0] - nodes[119].position[0] - .24) < 1e-9);
  await updated(() => p.click("#btn-undo"));
  assert.deepEqual((await save(p)).network, original.network);
  await jump(120);
  assert.equal(await cell(120).inputValue(), prior);
});
