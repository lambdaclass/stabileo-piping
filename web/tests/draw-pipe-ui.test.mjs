import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { join } from "node:path";
async function shot(page, name) {
  if (process.env.STUDY_SHOTS) {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + ".png") });
  }
}
test("Draw a bypass over the exchanger, check the live network and undo the entire change", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await save(page);
  await page.click("#btn-draw-pipe");
  const panel = page.locator("#draw-pipe");
  await shot(page, "start");
  await panel.locator('.dp-nodes [data-id="12"]').click();
  await panel.locator('.dp-nodes [data-id="14"]').click();
  await shot(page, "blocked");
  assert.equal(await panel.locator(".dp-apply").isEnabled(), false);
  assert.match(await panel.locator(".dp-check").textContent(), /bay/i);
  await panel.locator(".dp-higher").click();
  await panel.locator(".dp-apply:enabled").waitFor();
  assert.equal(await panel.locator("[name=via]").inputValue(), "4");
  assert.match(await panel.locator(".dp-geometry").textContent(), /8\.31 m/);
  await shot(page, "shorter");
  await panel.locator(".dp-routes button").last().click();
  assert.match(await panel.locator(".dp-check").textContent(), /Exchanger Bay/);
  assert.equal(await panel.locator(".dp-apply").isEnabled(), false);
  await panel.locator("[name=via]").fill("6");
  await shot(page, "draw");
  await panel.locator(".dp-apply:enabled").waitFor();
  assert.equal(await panel.locator(".dp-routes button").count(), 2);
  assert.match(await panel.locator(".dp-geometry").textContent(), /12\.31 m/);
  await panel.locator(".dp-routes button").last().click();
  await panel.locator(".dp-apply:enabled").waitFor();
  await shot(page, "draw2");
  await panel.locator(".dp-apply").click();
  await panel.waitFor({ state: "detached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.equal(after.network.edges.length, before.network.edges.length + 4);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  assert.deepEqual((await save(page)).network, before.network);
});

test("Place an endpoint on the plan grid, change its demand and cancel an obsolete trial", async (t) => {
  const page = await open(t);
  const before = await save(page);
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  const field = (name) => d.locator("[name=" + name + "]");
  await field("from").selectOption("14");
  await d.getByLabel("Drawing view").selectOption("Plan");
  await field("grid").selectOption("250");
  await field("Z").fill("6");
  const area = await d.locator(".dp-surface").boundingBox();
  await page.mouse.click(area.x + area.width * 0.53, area.y + area.height * 0.25);
  for (const name of ["X", "Y"]) {
    const value = await field(name).inputValue();
    assert.ok(value);
    assert.ok(Number.isInteger(Number(value) * 4));
  }
  assert.equal(await field("Z").inputValue(), "6");
  await field("X").fill("20");
  await field("Y").fill("2.5");
  await field("demand").fill("4");
  await d.locator(".dp-apply:enabled").waitFor();
  const first = await d.locator(".dp-results b").first().innerText();
  await d.locator(".dp-routes button").last().click();
  await d.locator(".dp-apply:enabled").waitFor();
  assert.notEqual(await d.locator(".dp-results b").first().innerText(), first);
  await shot(page, "new-end");
  await field("demand").fill("5");
  await field("demand").fill("-1");
  await page.waitForTimeout(450);
  assert.equal(await d.locator(".dp-apply").isEnabled(), false);
  assert.equal(await d.locator(".dp-results").innerText(), "");
  await page.keyboard.press("Escape");
  await d.waitFor({ state: "detached" });
  assert.deepEqual((await save(page)).network, before.network);
});
