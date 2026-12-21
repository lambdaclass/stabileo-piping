import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, save, download } from "./workbench.mjs";

test("joint pump and sliding rest search re-solves both pumps and undoes in one edit", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(90000);
  await page.setViewportSize({ width: 1520, height: 970 });
  await page.setInputFiles("#file-upload", "../docs/examples/twin-pump-station.json");
  await page.locator('#project-tree [data-edge="28"]').waitFor({ state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const original = await save(page);
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const pump = page.locator("#pump-result-grid");
  await pump.getByRole("combobox", { name: "Review pump" }).waitFor();
  assert.match(await pump.innerText(), /FAIL/);
  assert.doesNotMatch(await pump.innerText(), /Annex F acceptance requires purchaser approval/);
  await page.click('[data-workspace="model"]');
  await page.setInputFiles("#catalog-file", "../docs/examples/twin-pump-station.catalog.json");
  await page.click("#structure-panel summary");
  await page.setInputFiles("#structure-file", "../docs/examples/twin-pump-station.frame.txt");
  await page.click("#structure-fit");
  await page.click("#display-menu summary");
  for (const key of ["nodeNumbers", "obstacles", "posts", "equipmentTags"])
    await page.uncheck("[data-display=" + key + "]");
  await page.click("[data-finish=cad]");
  await page.click("#display-menu summary");
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-pump-routes");
  const d = page.locator("#pump-routes");
  await d.getByLabel(/E6/).check();
  await d.locator("[name=axis]").selectOption("−X");
  await d.locator("[name=travel]").fill("3000");
  await d.getByLabel("Search suction rests").check();
  await d.locator("[name=restCost]").fill("35");
  await d.getByText("Compare routes").click();
  await d.locator("tbody tr[data-current=true]").waitFor();
  if (process.env.STUDY_SHOTS) {
    await page.waitForTimeout(1000);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, "pump-rest-search.png") });
  }
  const read = async () => JSON.parse(await download(page, () => d.locator("#pr-save").click()));
  const report = await read();
  const selected = report.rows.find((r) => JSON.stringify(r.pattern) === JSON.stringify(report.selected));
  assert.equal(report.total, 288);
  assert.equal(report.rows.length + report.rejected.reduce((count, [, n]) => count + n, 0), report.total);
  assert.deepEqual(selected.rests, report.addedRests);
  assert.equal(selected.rests.length, 2);
  assert.equal(selected.elbows, 8);
  assert.ok(report.rows.some((r) => !r.rests.length));
  for (const m of [selected.metrics, selected.frictionless]) {
    assert.equal(m.verdict, "pass");
    assert.equal(m.decision, "Table 5");
    assert.ok(m.nozzle < 1);
    assert.ok(m.flows.every((q) => Math.abs(q - 0.022) < 1e-8));
  }
  assert.match(await d.locator(".pr-info").innerText(), /μ = 0 · Table 5/);
  await d.locator(".pr-confirm input").check();
  await d.locator("#pr-apply").click();
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.equal(after.network.nodes.length, original.network.nodes.length + 10);
  for (const r of selected.rests) {
    const seat = after.network.nodes.find((n) => n.id === r.node);
    assert.equal(seat.support.kind, "rest");
    assert.equal(seat.support.friction, 0.3);
    assert.deepEqual(seat.position, r.position);
  }
  assert.ok(Math.abs(after.evaluation.estimatedCostUsd + 8 * 180 + 2 * 35 - selected.metrics.cost) < 0.01);
  assert.ok(
    Math.abs(
      Math.max(...after.evaluation.stress.pumpChecks.flatMap((p) => p.cases.map((c) => c.table5))) -
        selected.metrics.nozzle,
    ) < 1e-6,
  );
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(page)).network, original.network);
});
