import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";
import { join } from "node:path";

test("compare two pump routes, inspect approval, export, invalidate, apply and undo once", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({ width: 1520, height: 950 });
  const before = (await save(page)).network;
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-pump-routes");
  const dialog = page.locator("#pump-routes");
  await dialog.getByLabel(/E6/).check();
  const run = async () => {
    await dialog.getByText("Compare routes").click();
    await dialog.locator("tbody tr[data-current=true]").waitFor();
  };
  await run();
  await dialog.locator("[name=rank]").selectOption("nozzle");
  if (process.env.STUDY_SHOTS) {
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, "routes.png") });
  }
  const result = JSON.parse(await download(page, () => dialog.locator("#pr-save").click()));
  assert.deepEqual(result.search.pumps, [4, 6]);
  assert.equal(result.total, result.rows.length + result.rejected.reduce((n, [, count]) => n + count, 0));
  assert.ok(result.rows.length > 1);
  assert.match(await dialog.locator(".pr-info").innerText(), /Purchaser approval required/);
  assert.ok(result.base.expansion > 1);
  assert.ok(result.rows.every((r) => r.inlet >= 6 && Number.isFinite(r.metrics.loss)));
  await dialog.locator(".pr-confirm input").check();
  await dialog.locator("[name=spool]").fill("155");
  assert.ok(await dialog.locator("#pr-save").isHidden());
  assert.ok(await dialog.locator("#pr-apply").isDisabled());
  await run();
  await dialog.locator(".pr-confirm input").check();
  await dialog.locator("#pr-apply").click();
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = (await save(page)).network;
  assert.equal(after.nodes.length, before.nodes.length + 8);
  assert.equal(after.edges.flatMap((e) => e.hydraulicData?.fittings ?? []).length, 8);
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const grid = page.locator("#pump-result-grid");
  await grid.getByText(/All load cases/).click();
  assert.match(await grid.innerText(), /APPROVAL REQUIRED/);
  assert.match(await grid.innerText(), /SUS/);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(page)).network, before);
});

test("README station screens both pumps against placed steel and retains the Annex F warning", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setInputFiles("#file-upload", "../docs/examples/twin-pump-station.json");
  await page.locator('#project-tree [data-edge="28"]').waitFor({ state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await page.setInputFiles("#catalog-file", "../docs/examples/twin-pump-station.catalog.json");
  await page.click("#structure-panel summary");
  await page.setInputFiles("#structure-file", "../docs/examples/twin-pump-station.frame.txt");
  await page.click("#structure-fit");
  await page.click("#display-menu summary");
  for (const key of ["nodeNumbers", "obstacles", "posts", "equipmentTags"])
    await page.uncheck("[data-display=" + key + "]");
  await page.check("[data-display=flow]");
  await page.click("[data-finish=cad]");
  await page.click("#display-menu summary");
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-pump-routes");
  const dialog = page.locator("#pump-routes");
  await dialog.getByLabel(/E6/).check();
  await dialog.getByText("Compare routes").click();
  await dialog.locator("tbody tr[data-current=true]").waitFor();
  if (process.env.STUDY_SHOTS) {
    await page.waitForTimeout(1000);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, "realroutes.png") });
  }
  const result = JSON.parse(await download(page, () => dialog.locator("#pr-save").click()));
  assert.equal(result.rows.length, 6);
  assert.deepEqual(result.selected.offset, [2, 0, 0]);
  assert.equal(result.selected.outletFraction, 0.5);
  assert.ok(result.rejected.some(([reason, count]) => /Rack M78.*Rack M82/.test(reason) && count === 3));
  assert.deepEqual(
    result.rows[0].removal.map((r) => r.directions.length),
    [5, 5],
  );
  assert.match(await dialog.locator(".pr-info").innerText(), /Purchaser approval required/);
  await dialog.locator(".pr-confirm input").check();
  await dialog.locator("#pr-apply").click();
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const applied = await save(page);
  assert.ok(Math.abs(applied.evaluation.stress.maxSeRatio - 0.233934) < 1e-5);
  assert.equal(applied.evaluation.stress.pumpChecks[0].requiresPurchaserApproval, true);
});

test("manual equipment move uses standard paired elbows when selected", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-ed-relocate");
  const move = page.locator("#relocate");
  await move.getByLabel("ΔX").fill("1000");
  await move.getByLabel("Reconnect").selectOption("45");
  assert.match(await move.locator(".move-result").innerText(), /2 × 45.0°/);
  await move.locator("input[type=checkbox]").check();
  await move.getByLabel("Reconnect").selectOption("90");
  assert.ok(await move.locator("[type=submit]").isDisabled());
  assert.match(await move.locator(".move-result").innerText(), /2 × 90.0°/);
  await move.locator("input[type=checkbox]").check();
  await move.locator("[type=submit]").click();
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const net = (await save(page)).network;
  assert.deepEqual(
    net.edges.flatMap((e) => e.hydraulicData?.fittings ?? []).map((f) => f.kind),
    Array(4).fill("elbow90"),
  );
});
