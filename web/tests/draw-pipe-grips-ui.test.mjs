import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";

async function shot(page, name) {
  if (!process.env.STUDY_SHOTS) return;
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + ".png") });
}

test("Drag a blocked run past the exchanger, lift just that run, solve and undo", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1550, height: 1000 });
  const before = await save(page);
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  const field = (name) => d.locator('[name="' + name + '"]');
  await field("from").selectOption("12");
  await field("to").selectOption("14");
  await field("elevation").selectOption("Via Z");
  await field("via").fill("5");
  await d.locator(".dp-routes button").getByText("Z → Y → X → Z").click();
  await d.locator(".dp-move").click();
  await page.mouse.move(10, 10);
  assert.match(await d.locator(".dp-check").innerText(), /Exchanger Bay/);
  await shot(page, "runs-blocked");
  const grip = d.locator(".dp-run[aria-pressed=true]");
  const drag = async (dx, dy) => {
    const { x, y, width, height } = await grip.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 12 });
  };
  await drag(322, 92);
  await shot(page, "runs-drag");
  await page.mouse.up();
  await d.locator(".dp-apply:enabled").waitFor({ timeout: 4000 });
  const x = Number(await field("runLocation").inputValue());
  assert.ok(x > 13.5 && x < 15.4);
  assert.equal(await field("run").inputValue(), "2");
  await shot(page, "runs-clear");
  await d.locator("[data-move=Z]").click();
  await drag(0, -175);
  await shot(page, "runs-lift");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await field("runLocation").inputValue(), "5");
  await drag(0, -175);
  await page.mouse.up();
  await d.locator(".dp-apply:enabled").waitFor({ timeout: 6000 });
  const z = Number(await field("runLocation").inputValue());
  assert.ok(z > 6);
  assert.equal(await field("run").locator("option").count(), 7);
  await shot(page, "runs-stepped");
  await d.locator(".dp-restore").click();
  assert.equal(await field("run").locator("option").count(), 5);
  await d.locator(".dp-restore").click();
  assert.match(await d.locator(".dp-check").innerText(), /Exchanger Bay/);
  assert.equal(await d.locator(".dp-apply").isEnabled(), false);
  assert.equal(await d.locator(".dp-results").innerText(), "");
  await d.locator(".dp-repeat").click();
  await d.locator(".dp-repeat").click();
  await d.locator(".dp-apply:enabled").click();
  await d.waitFor({ state: "detached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.deepEqual(after.network.nodes.slice(0, before.network.nodes.length), before.network.nodes);
  assert.deepEqual(
    after.network.nodes.slice(before.network.nodes.length).map((n) => n.position),
    [
      [11.5, 0, 5],
      [x, 0, 5],
      [x, 0, z],
      [x, 2.5, z],
      [x, 2.5, 5],
      [16, 2.5, 5],
    ],
  );
  assert.equal(after.network.edges.length, before.network.edges.length + 7);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  assert.deepEqual((await save(page)).network, before.network);
});

test("Edit coordinates in plan, reject a short bend and recover the original continuous sketch", async (t) => {
  const page = await open(t);
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  await d.getByText("Continuous", { exact: true }).click();
  await d.locator("[name=from]").selectOption("14");
  for (const [axis, length] of [
    ["X", 4],
    ["Z", 3],
    ["Y", -5],
    ["X", 3],
  ]) {
    await d.locator('[data-axis="' + axis + '"]').click();
    await d.locator("[name=distance]").fill(String(length));
    await d.locator("[name=distance]").press("Enter");
  }
  await d.locator(".dp-move").click();
  await d.getByLabel("Drawing view").selectOption("Plan");
  await d.getByLabel("Selected run").selectOption("2");
  await d.locator("[data-move=X]").click();
  const position = d.locator("[name=runLocation]");
  await position.fill("20.1");
  await position.press("Enter");
  assert.match(await d.locator(".dp-hint").innerText(), /150 mm/);
  assert.equal(await position.inputValue(), "20");
  await position.fill("22");
  await d.locator(".dp-set").click();
  assert.equal(await d.locator("[name=run] option").count(), 5);
  await d.locator(".dp-apply:enabled").waitFor();
  await d.locator(".dp-discard").click();
  assert.deepEqual(
    await d.locator(".dp-table input").evaluateAll((items) => items.map((item) => item.valueAsNumber)),
    [4, 3, -5, 3],
  );
  await d.locator(".dp-apply:enabled").waitFor();
  await d.locator(".dp-cancel").click();
});
