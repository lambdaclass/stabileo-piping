import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

test("four orthographic views share a pick, zoom and reset without editing the network", async t => {
  const page = await open(t);
  await page.setViewportSize({width:1500, height:910});
  const original = await save(page);
  await page.click("#btn-four-views");
  const dialog = page.getByRole("dialog", {name: "Four linked views"});
  const panes = dialog.locator("canvas");
  assert.equal(await panes.count(), 4);
  const images = () => panes.evaluateAll(list => list.map(c => {
    // Compare a downsampled signature to avoid sending images through Playwright.
    const small = document.createElement("canvas");
    small.width = 80;
    small.height = 40;
    small.getContext("2d").drawImage(c,0,0,80,40);
    return small.toDataURL();
  }));
  const initial = await images();
  assert.equal(new Set(initial).size, 4);
  const plan = panes.nth(1);
  const location = await plan.evaluate(c => {
    // Locate the long horizontal run in plan on the default pump example.
    const x = Math.round(.6*c.width);
    const col = c.getContext("2d").getImageData(x,0,1,c.height).data;
    let peak = 0;
    for (let i=1; i<c.height; i++) if (col[i*4+1] > col[peak*4+1]) peak=i;
    return { x:.6*c.clientWidth, y:(peak+.5)*c.clientHeight/c.height };
  });
  await plan.click({position: location});
  await dialog.locator("footer b", {hasText:"EDGE"}).waitFor();
  const picked = await dialog.locator("footer b").innerText();
  const box = await plan.boundingBox();
  await page.mouse.move(box.x + 10, box.y + box.height - 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 110, box.y + box.height - 12);
  await page.mouse.move(box.x + 10, box.y + box.height - 12);
  await page.mouse.up();
  await dialog.locator("[data-in]").click();
  await dialog.locator("output", {hasText:"1.25×"}).waitFor();
  assert.equal(await dialog.locator("footer b").innerText(), picked);
  assert.ok((await images()).every((v,i) => v !== initial[i]));
  const [file] = await Promise.all([page.waitForEvent("download"), dialog.locator("[data-save]").click()]);
  assert.equal(file.suggestedFilename(), "four-views.png");
  await dialog.locator("[data-fit]").click();
  await dialog.locator("output", {hasText:"1.00×"}).waitFor();
  assert.deepEqual(await images(), initial);
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  await page.click("#btn-four-views");
  await dialog.getByRole("button", {name:/Front/}).click();
  await dialog.waitFor({state:"detached"});
  assert.deepEqual((await save(page)).network, original.network);
});
