import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { join } from "node:path";

test("Pick two straight pipe stations, move both tee locations, solve, then undo the whole bypass", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await save(page);
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  const shot = async (name) => {
    if (process.env.STUDY_SHOTS) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + ".png") });
    }
  };
  const station = d.locator("[name=fromStation]");
  await d.locator(".dp-pick").click();
  await shot("tap-pick");
  await d.locator('button[data-edge="12"]').click({ timeout: 4000 });
  await d.locator('button[data-edge="15"]').click({ timeout: 4000 });
  await station.fill("2.499");
  await d.getByLabel("Tie-in on E12").press("ArrowRight");
  assert.equal(Number(await station.inputValue()), 2.5);
  await d.locator("[name=toStation]").fill("1.25");
  await d.locator("[name=elevation]").selectOption("Via Z");
  await d.locator("[name=via]").fill("6");
  await shot("tap-trial");
  await d.locator(".dp-apply:enabled").waitFor({ timeout: 5000 });
  await station.fill("0.01");
  assert.equal(await d.locator(".dp-apply").isEnabled(), false);
  assert.match(await d.locator(".dp-check").innerText(), /E12 needs/);
  assert.equal(await d.locator(".dp-results").innerText(), "");
  await station.fill("2.5");
  await d.locator(".dp-apply:enabled").waitFor({ timeout: 5000 });
  await shot("tap-solved");
  await d.locator(".dp-apply").click();
  await d.waitFor({ state: "detached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.deepEqual(after.network.nodes.slice(0, before.network.nodes.length), before.network.nodes);
  assert.equal(after.network.edges.length, before.network.edges.length + 6);
  for (const [n, x] of [
    [18, [9.5, 0, 3.2]],
    [19, [16, 3.75, 3.2]],
  ]) {
    assert.deepEqual(after.network.nodes.find((p) => p.id === n).position, x);
    assert.equal(after.network.edges.filter((e) => e.from === n || e.to === n).length, 3);
  }
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  assert.deepEqual((await save(page)).network, before.network);
});
