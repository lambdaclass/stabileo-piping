import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
async function shot(page, name) {
  if (!process.env.STUDY_SHOTS) return;
  if (!(await page.locator("dialog[open]").count())) {
    for (const notice of await page.locator("#toast-stack .toast-title").all()) {
      await notice.click({ timeout: 500 }).catch(() => {});
    }
  }
  await page.mouse.move(1310, 90);
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + ".png") });
}
async function start(page, id) {
  await page.click("#btn-draw-pipe");
  const d = page.locator("#draw-pipe");
  await d.getByText("Continuous", { exact: true }).click();
  await d.locator("[name=from]").selectOption(String(id));
  const add = async (a, v, grade = 0) => {
    await d.locator('[data-axis="' + a + '"]').click();
    if (grade) await d.locator("[name=grade]").fill(String(grade));
    await d.locator("[name=distance]").fill(String(v));
    await d.locator("[name=distance]").press("Enter");
  };
  return { d, add };
}
test("Sketch a graded branch, solve it and undo the entire change", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1520, height: 990 });
  const before = await save(page);
  const { d, add } = await start(page, 14);
  await add("X", 4);
  await add("Z", 3);
  await add("Y", -5);
  await add("X", 3, -2);
  await d.locator("[name=demand]").fill("4");
  await d.locator(".dp-fit").click();
  await shot(page, "continuous");
  await d.locator(".dp-apply:enabled").waitFor({ timeout: 5000 });
  await d.locator(".dp-apply").click();
  await d.waitFor({ state: "detached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.equal(after.network.edges.length, before.network.edges.length + 4);
  assert.deepEqual(after.network.nodes.at(-1).position, [23, -2.5, 6.14]);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  assert.deepEqual((await save(page)).network, before.network);
});

test("Sketch from an empty canvas, transfer signed legs and solve the new line", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.click("#btn-new");
  const form = page.locator("#nm-form");
  const legs = form.locator("#nm-legs tr");
  await form.locator("#nm-z0").fill("1.5");
  await form.locator("#nm-sketch").click();
  const d = page.locator("#draw-pipe");
  const add = async (a, n) => {
    await d.locator('[data-axis="' + a + '"]').click();
    await d.locator("[name=distance]").fill(String(n));
    await d.locator("[name=distance]").press("Enter");
  };
  await add("X", 6);
  await add("Y", 4);
  await add("Z", 3);
  await add("X", 5);
  await add("Y", -3);
  await add("Z", -1.5);
  await add("X", 4);
  await d.locator(".dp-back").click();
  assert.equal(await d.locator(".dp-table input").count(), 6);
  await d.locator(".dp-forward").click();
  await d.getByLabel("Run 3 length in m").fill("3.5");
  await d.getByLabel("Run 3 length in m").press("Tab");
  assert.match(await d.locator(".dp-check").innerText(), /15, 1, 3.5/);
  await d.locator("[name=stations]").check();
  assert.match(await d.locator(".dp-count").innerText(), /5 free nodes/);
  await shot(page, "sketch-new");
  await d.locator(".dp-apply").click();
  assert.equal(await legs.count(), 12);
  await form.locator("#nm-sketch").click();
  await add("Y", 2);
  await d.locator(".dp-cancel").click();
  assert.equal(await legs.count(), 12);
  await form.locator("#nm-place-supports").uncheck();
  await form.locator("button[type=submit]").click();
  await page.waitForFunction(() => /New line/.test(document.querySelector("#network-title").textContent));
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const original=await save(page);
  const model=original.network;
  assert.equal(model.edges.length, 12);
  assert.deepEqual(model.nodes.at(-1).position, [15, 1, 3.5]);
  assert.equal(model.edges.filter((e) => e.kind.bend_radius_m).length, 6);
  await shot(page, "sketch-solved");
  await page.click("#btn-exact-supports");
  await page.waitForSelector("#support-preview-dialog[open]", { timeout: 60000 });
  await shot(page, "sketch-supports");
  await page.click("#support-preview-form button[type=submit]");
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".toast")].some((x) => /candidate rests/.test(x.textContent)),
  );
  await shot(page, "sketch-optimized");
  const supported = await save(page);
  assert.ok(supported.network.nodes.some((n) => n.support.kind === "rest"));
  await page.click("#btn-place-supports");
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".toast")].some((x) => /Supports Placed/.test(x.textContent)),
  );
  await shot(page, "sketch-spaced");
  const spaced = await save(page);
  if (process.env.STUDY_SHOTS) {
    for (const [name,bundle] of [["anchors",original],["three-rests",supported],["five-rests",spaced]]) {
      await writeFile(join(process.env.STUDY_SHOTS, name+".json"),JSON.stringify(bundle,null,2));
    }
  }
  assert.deepEqual(
    [supported, spaced].map((m) => m.network.nodes.filter((n) => n.support.kind === "rest").length),
    [3, 5],
  );
  assert.deepEqual(
    [original, supported, spaced].map((m) => [
      m.evaluation.overallPass,
      Number((100 * m.evaluation.stress.maxSlRatio).toFixed(1)),
      m.evaluation.longSpanEdges.length,
    ]),
    [[false, 128.9, 12], [false, 19, 7], [true, 15.9, 0]],
  );
});

test("Pick a plan length on the grid, then tie the revised path to another run", async (t) => {
  const page = await open(t);
  const { d, add } = await start(page, 12);
  await d.getByLabel("Drawing view").selectOption("Plan");
  await d.locator("[data-axis=Y]").click();
  const p = await d.locator('.dp-nodes [data-id="12"]').boundingBox();
  await page.mouse.click(p.x + p.width / 2 + 14, p.y + p.height / 2 + 100);
  const length = Number(await d.locator(".dp-table input").inputValue());
  assert.ok(length < 0 && Number.isInteger(length * 10));
  await d.locator(".dp-back").click();
  await add("Z", 2.8);
  await add("X", 4.5);
  await add("Y", 2.5);
  await d.locator("[name=to]").selectOption("14");
  await d.locator(".dp-apply:enabled").waitFor();
  assert.match(await d.locator(".dp-geometry").innerText(), /12\.31 m/);
  await d.locator("[name=to]").selectOption("");
  assert.equal(await d.locator(".dp-table input").count(), 3);
  await d.locator(".dp-back").click();
  await add("Z", -1);
  await add("X", 4, -2);
  assert.equal(await d.locator(".dp-apply").isEnabled(), false);
  assert.match(await d.locator(".dp-check").innerText(), /loss K/);
  await d.locator("[name=customK]").fill("0.4");
  assert.doesNotMatch(await d.locator(".dp-check").innerText(), /loss K/);
  await d.locator(".dp-cancel").click();
});
