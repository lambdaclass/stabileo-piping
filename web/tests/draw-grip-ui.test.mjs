import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { join } from "node:path";

test("Lift above the exchanger with both endpoints pinned, cancel a move and keep one undo", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await save(page);
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  await d.locator("[name=from]").selectOption("12");
  await d.locator("[name=to]").selectOption("14");
  const grip = d.locator(".dp-lift");
  await grip.waitFor();
  assert.match(await d.locator(".dp-check").innerText(), /bay/i);
  const drag = async (px) => {
    const { x, y, width, height } = await grip.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height / 2 - px, { steps: 7 });
  };
  const shot = async (name) => {
    if (process.env.STUDY_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + ".png") });
    }
  };
  await shot("lift-blocked");
  await drag(7);
  await page.mouse.up();
  assert.equal(await d.locator("[name=elevation]").inputValue(), "Direct");
  assert.ok(await grip.isVisible());
  await drag(110);
  await shot("lift-drag");
  await page.mouse.up();
  await d.locator(".dp-apply:enabled").waitFor({ timeout: 6000 });
  const via = d.locator("[name=via]");
  const height = Number(await via.inputValue());
  assert.ok(height >= 4);
  await shot("lifted");
  await drag(40);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(Number(await via.inputValue()), height);
  await d.locator("[name=grid]").selectOption("250");
  await grip.press("ArrowUp");
  assert.equal(Number(await via.inputValue()), Number((height + 0.25).toFixed(3)));
  await d.locator(".dp-apply:enabled").click();
  await d.waitFor({ state: "detached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.deepEqual(after.network.nodes.slice(0, before.network.nodes.length), before.network.nodes);
  assert.equal(after.network.edges.length, before.network.edges.length + 4);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  assert.deepEqual((await save(page)).network, before.network);
});
