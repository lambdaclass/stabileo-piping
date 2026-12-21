import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {open,save} from "./workbench.mjs";

test("Move equipment rebuilds both pipe connections with an atomic Undo",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1520,height:950});
  const before=(await save(page)).network;
  await page.locator("#toast-stack .toast").filter({hasText:"Model saved"}).first().click();
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-ed-relocate");
  const dialog=page.locator("#relocate"), apply=dialog.locator('[type=submit]');
  await dialog.getByText("Snap to geometry").click();
  await dialog.getByLabel("Snap target").fill("N5");
  await dialog.getByLabel("Snap axes").selectOption("X");
  await dialog.getByRole("button",{name:"Snap",exact:true}).click();
  assert.equal(await dialog.getByLabel("ΔX").inputValue(),"750");
  await dialog.getByText("Snap to geometry").click();
  await dialog.getByLabel("ΔX").fill("900");
  assert.match(await dialog.locator(".move-result").innerText(),/E3.*2 ×/);
  await dialog.locator('[type=checkbox]').check();
  await dialog.getByLabel("ΔX").fill("1050");
  assert.ok(await apply.isDisabled());
  if(process.env.STUDY_SHOTS) {
    await page.waitForTimeout(750);
    await page.screenshot({path:join(process.env.STUDY_SHOTS,"pump-move.png")});
  }
  await dialog.locator('[type=checkbox]').check();
  await apply.click();
  await page.waitForSelector("#btn-undo:enabled");
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const after=(await save(page)).network;
  assert.equal(after.nodes.length,before.nodes.length+4);
  assert.deepEqual(after.nodes.find(n=>n.id===5).position,[6.05,-2.5,1]);
  assert.equal(after.edges.length,before.edges.length+4);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(page)).network,before);
});
