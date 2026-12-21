import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { join } from "node:path";
test("Pick off center, slide along the pipe, cancel a drag and nudge on the grid without editing the original", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const original = await save(page);
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  const shot = async (name) => {
    if (process.env.STUDY_SHOTS) {
      await page.waitForTimeout(450);
      await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + ".png") });
    }
  };
  const center = async (l) => {
    const { x, y, width, height } = await l.boundingBox();
    return [x + width / 2, y + height / 2];
  };
  await d.locator("[name=from]").selectOption("11");
  const [ax, ay] = await center(d.locator('button[data-id="11"]'));
  await d.locator("[name=from]").selectOption("12");
  const [bx, by] = await center(d.locator('button[data-id="12"]'));
  await d.locator("[name=from]").selectOption("");
  const leg = (m) => [((bx - ax) * m) / 4.5, ((by - ay) * m) / 4.5];
  await d.locator(".dp-pick").click();
  const [x, y] = leg(1);
  await page.mouse.move(ax + x, ay + y);
  await shot("pipe-pick");
  await d.locator(".dp-target:visible").waitFor({ timeout: 1500 });
  assert.match(await d.locator(".dp-target").innerText(), /E12/);
  await page.mouse.click(ax + x, ay + y);
  const field = d.locator("[name=fromStation]");
  const at = () => field.inputValue().then(Number);
  assert.ok(Math.abs((await at()) - 1) < 0.11);
  await d.locator('button[data-edge="15"]').click();
  await d.locator("[name=elevation]").selectOption("Via Z");
  await d.locator("[name=via]").fill("6");
  const grip = d.locator(".dp-station[data-slot=A]");
  const drag = async (distance) => {
    const [x, y] = await center(grip),
      [dx, dy] = leg(distance);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
  };
  const base = await at();
  await drag(1.5);
  assert.equal(await at(), base + 1.5);
  await shot("pipe-slide");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await at(), base);
  await drag(1.5);
  await page.mouse.up();
  await grip.press("ArrowRight");
  assert.equal(await at(), Number((base + 1.6).toFixed(3)));
  await d.locator(".dp-apply:enabled").waitFor();
  await shot("pipe-placed");
  await d.locator(".dp-cancel").click();
  assert.deepEqual((await save(page)).network, original.network);
});
