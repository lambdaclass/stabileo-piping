import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";

async function setTemperature(page, value) {
  await page.evaluate(temp => {
    const input = document.querySelector("#op-temp");
    input.value = String(temp);
    input.dispatchEvent(new Event("input"));
  }, value);
  await page.waitForSelector("#btn-undo:enabled");
}

test("cooling below installation reverses reactions on screen, in the HTML report and in the CSV", async t => {
  const page = await open(t);
  const original = await save(page);
  const install = original.network.installTemperatureC;
  await setTemperature(page, install - 60);
  await page.click('[data-workspace="model"]');
  await page.click("#btn-compare-revisions");
  await page.getByLabel("Revision view").selectOption("results");
  const panel = page.locator(".revision-results");
  await panel.locator("tbody tr").first().waitFor();
  await page.getByLabel("Revision metric").selectOption("force");
  await page.getByLabel("Revision direction").selectOption("reversed");
  const flipped = panel.locator("tbody tr[data-reversed]");
  await flipped.first().waitFor();
  const screen = await flipped.count();
  assert.equal(await panel.locator("tbody tr:not([data-reversed])").count(), 0);
  assert.match(await panel.getByRole("status").innerText(), new RegExp(screen + " with sign reversal"));
  const firstItem = (await flipped.first().locator("button").innerText()).trim();

  const html = await download(page, () => page.getByRole("button", { name: "Change report" }).click());
  assert.match(html, /Diagnostic comparison, not an approval/);
  assert.match(html, /signed components? reverses? direction/);
  const section = html.split("<h2>Sign reversals</h2>")[1].split("<h2>")[0];
  assert.ok(section.includes("<td>" + firstItem), firstItem);
  const forceItems = new Set([...section.matchAll(/<td>OPE reaction force<\/td><td>(N\d+)/g)].map(m => m[1]));
  assert.equal(forceItems.size, screen);

  const csv = await download(page, () => page.getByRole("button", { name: "Report CSV" }).click());
  const rows = csv.trim().split("\n").map(l => l.split(","));
  assert.equal(rows[0][12], "Sign reversal");
  const flaggedForce = new Set(rows.filter(r => r[2] === "OPE reaction force" && r[4] === "magnitude" && r[12]).map(r => r[5]));
  assert.deepEqual([...flaggedForce].sort(), [...forceItems].sort());
  assert.ok(rows.slice(1).every(r => r.length === 13));
});
