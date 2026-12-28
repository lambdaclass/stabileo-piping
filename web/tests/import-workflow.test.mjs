import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, download, save } from "./workbench.mjs";
import { runQuery } from "../src/import-audit-navigator.ts";

test("Section queries distinguish edge, node, DN, direction and text", () => {
  const sample = [
    { edgeId: 2, from: 10, to: 20, dn: 100, name: "Coil" },
    { edgeId: 20, from: 20, to: 10, dn: 10, name: "Supply" },
    { edgeId: 21, from: 100, to: 101, dn: 20, material: "Carbon steel" },
  ];
  const ids = (term) => sample.filter(runQuery(term)).map((r) => r.edgeId);
  assert.deepEqual(ids("E2"), [2]);
  assert.deepEqual(ids(" n10 "), [2, 20]);
  assert.deepEqual(ids("N20 - N10"), [2, 20]);
  assert.deepEqual(ids("20>10"), [20]);
  assert.deepEqual(ids("n10 -> 20"), [2]);
  assert.deepEqual(ids("N20 → N10"), [20]);
  assert.deepEqual(ids("20-100"), []);
  assert.deepEqual(ids("steel"), [21]);
  assert.deepEqual(ids('"E2"'), [2, 20, 21]);
});

test("Walk exact matches without losing the section list and locate either endpoint", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1450, height: 1000 });
  await p.setInputFiles("#file-upload", "../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("P-101"));
  const before = await save(p);
  const openSections = async () => {
    await p.click("#tab-button-issues");
    await p.click("#btn-import-audit");
  };
  await openSections();
  const d = p.locator("#import-audit");
  const search = d.getByLabel("Find imported run");
  const selected = d.locator("#ia-grid tr[aria-current=true]");
  const panel = d.locator("#ia-navigator");
  await search.fill("N4");
  assert.equal(await d.locator("#ia-grid tbody tr").count(), 2);
  assert.equal(await selected.locator("button").textContent(), "E3");
  await search.press("ArrowDown");
  assert.equal(await selected.locator("button").textContent(), "E4");
  assert.match(await panel.innerText(), /ΔX 500/);
  assert.ok(await panel.locator("[data-next]").isDisabled());
  await panel.locator("[data-prev]").click();
  assert.equal(await selected.locator("button").textContent(), "E3");
  await search.fill("");
  for (let i = 0; i < 16; i++) await search.press("ArrowDown");
  assert.ok(await d.locator("#ia-grid").evaluate((grid) => grid.scrollTop > 0));
  await d.getByLabel("Section status").selectOption("equipment");
  assert.equal(await selected.locator("button").textContent(), "E18");
  assert.equal(await d.locator("#ia-grid").evaluate((grid) => grid.scrollTop), 0);
  await d.getByLabel("Section status").selectOption("");
  await search.fill("4>3");
  assert.ok(await panel.isHidden());
  await search.fill("4-3");
  assert.equal(await d.locator("#ia-grid tbody tr").count(), 1);
  assert.ok(await panel.isVisible());
  const result = JSON.parse(await download(p, () => d.getByText("Export all JSON").click()));
  assert.equal(result.rows.length, before.network.edges.length);
  await search.fill("");
  await d.locator("#ia-grid tbody tr").nth(3).locator("td").nth(1).click();
  assert.equal(await selected.locator("button").textContent(), "E4");
  if (process.env.IMPORT_WORKFLOW_SHOTS) {
    await p.mouse.move(1, 1);
    await d.screenshot({ path: join(process.env.IMPORT_WORKFLOW_SHOTS, "64-import-navigation.png") });
  }
  await panel.getByRole("button", { name: "N4 · rest" }).click();
  assert.equal(await p.inputValue("#quick-select"), "node:4");
  await openSections();
  await search.fill("E2");
  await search.press("Enter");
  assert.equal(await p.inputValue("#quick-select"), "edge:2");
  assert.deepEqual((await save(p)).network, before.network);
});
