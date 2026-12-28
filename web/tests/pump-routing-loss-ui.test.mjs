import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, save, download } from "./workbench.mjs";

test("a hot discharge study exports the displayed route order, local loss basis and unchanged verdicts", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({ width: 1530, height: 975 });
  const { network } = await save(page);
  network.name = "Pump routes · 32 °C inlet · 120 °C discharge";
  network.fluid.propertyModel = { kind: "water" };
  network.conditions[0].temperatureC = 32;
  for (const e of network.edges.filter((e) => [7, 9].includes(e.id))) e.hydraulicData = { temperatureC: 120 };
  await page.setInputFiles("#file-upload", {
    name: "routes.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-pump-routes");
  const dialog = page.locator("#pump-routes");
  await dialog.getByLabel(/E6/).check();
  await dialog.locator("[name=travel]").fill("1000");
  await dialog.getByText("Compare routes").click();
  await dialog.locator("tbody tr[data-current=true]").waitFor();
  await dialog.locator("[name=rank]").selectOption("loss");
  const study = JSON.parse(await download(page, () => dialog.locator("#pr-save").click()));
  assert.equal(study.objective, "loss");
  assert.match(study.lossBasis, /local liquid.*excluding elevation/);
  const find = (x, out) => study.rows.findIndex(({ pattern: p }) =>
    p.angle === 45 && p.offset[0] === x && p.inletFraction === 0.7 && p.outletFraction === out);
  const a = find(0.75, 0.35), b = find(1, 0.5);
  assert.ok(a >= 0 && b > a, JSON.stringify({ a, b, excluded: study.rejected }));
  const rows = dialog.locator("tbody tr");
  assert.equal(await rows.count(), study.rows.length + 1);
  for (const [index, expected] of [[a, 0.140437], [b, 0.142019]]) {
    const { metrics } = study.rows[index];
    assert.equal(metrics.verdict, "fail");
    assert.ok(Math.abs(metrics.loss - expected) < 1e-6, String(metrics.loss));
    const row = rows.nth(index + 1);
    assert.equal(await row.locator("td").nth(4).innerText(), metrics.loss.toFixed(3));
  }
  await rows.nth(a + 1).getByRole("button").click();
  assert.match(await dialog.locator(".pr-info").innerText(), /750 mm/);
  if (process.env.ROUTE_SHOTS) {
    await page.mouse.move(2, 2);
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(process.env.ROUTE_SHOTS, "03-routes.png") });
  }
});
