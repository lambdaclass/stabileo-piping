import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { open } from "./workbench.mjs";

async function pipeline(t, { pendingSif = false } = {}) {
  const p = await open(t);
  p.setDefaultTimeout(16000);
  await p.setViewportSize({ width: 1560, height: 1000 });
  const { network } = JSON.parse(readFileSync(new URL("../../docs/examples/rotation-bend.json", import.meta.url), "utf8"));
  network.name = "Pipeline demo";
  // Keep D/t above 20 so the B31.4 wall screen is independent of the geometry hold.
  for (const edge of network.edges) edge.kind.dn = 150;
  if (pendingSif) {
    delete network.edges[1].kind.bend_radius_m;
    network.stressData.pendingBranchSifs = { 3: "weldingTee" };
  }
  const done = p.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-"))
    .then(worker => worker.waitForEvent("close"));
  await p.setInputFiles("#file-upload", {
    name: "pipeline.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  await done;
  await p.locator("#network-title").filter({ hasText: network.name }).waitFor({ state: "attached" });
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await p.click('[data-workspace="analysis"]');
  await p.click('[data-invoke="btn-open-pipeline"]');
  const result = p.locator("#command-result .surge-results");
  const badge = result.locator(".verdict-badge");
  await badge.waitFor();
  const run = async (code, restraint, g) => {
    await p.selectOption("#pl-code", code);
    await p.selectOption("#pl-restraint", restraint);
    await p.fill("#pl-occ", String(g));
    await p.locator("#command-result form").getByRole("button", { name: "Run", exact: true }).click();
    await badge.waitFor();
  };
  const tables = result.locator("table.data-table");
  const occasional = () => tables.nth(2).locator("tbody tr");
  return { result, badge, run, tables, occasional };
}

test("Pipeline keeps pressure results, holds the ignored bend and preserves an occasional overload", async t => {
  const { result, badge, run, tables, occasional } = await pipeline(t);
  assert.equal(await badge.textContent(), "Incomplete");
  assert.match(await result.locator(".pipeline-bends").innerText(), /N3\b/);
  assert.equal(await result.locator(".pipeline-sif").count(), 0);
  const steady = await tables.first().locator("tbody tr").evaluateAll(rows =>
    Object.fromEntries(rows.map(row => [row.cells[0].innerText, row.cells[row.cells.length - 1].innerText])));
  assert.deepEqual(steady, { 1: "Incomplete", 2: "Incomplete" });
  const pressure = tables.nth(1).locator("tbody tr").filter({ hasText: "Hoop stress" });
  assert.equal(await pressure.count(), 2);
  for (const text of await pressure.locator("td:nth-child(3)").allTextContents()) assert.ok(Number(text) > 0);

  await run("B31.4", "restrained", 0.1);
  assert.equal(await badge.textContent(), "Incomplete");
  assert.equal(await tables.nth(1).locator("tbody tr").filter({ hasText: "Restrained thermal expansion stress" }).count(), 2);
  assert.deepEqual(await occasional().locator("td:last-child").allTextContents(), ["Incomplete", "Incomplete"]);

  if (process.env.PIPELINE_SHOTS) await result.page().screenshot({path:process.env.PIPELINE_SHOTS + "/pipeline.png"});
  await run("B31.8", "unrestrained", 200);
  assert.equal(await badge.textContent(), "Fail");
  assert.match(await result.locator(".pipeline-bends").innerText(), /N3\b/);
  const overloaded = occasional().filter({ hasText: "Lateral +Y" });
  assert.ok(Number(await overloaded.locator("td:nth-child(6)").textContent()) > 1);
  assert.equal(await overloaded.locator("td:last-child").textContent(), "Fail");
});

test("Pipeline shows pending SIFs and applies them only where the code uses them", async t => {
  const { result, badge, run, occasional } = await pipeline(t, { pendingSif: true });
  assert.equal(await badge.textContent(), "Incomplete");
  assert.equal(await result.locator(".pipeline-bends").count(), 0);
  const sif = result.locator(".pipeline-sif");
  assert.match(await sif.innerText(), /N3\b.*bending checks/);
  await run("B31.4", "restrained", 0.1);
  assert.equal(await badge.textContent(), "Pass");
  assert.match(await sif.innerText(), /N3\b.*unscaled bending/);
  assert.deepEqual(await occasional().locator("td:last-child").allTextContents(), ["Pass", "Pass"]);
  for (const restraint of ["restrained", "unrestrained"]) {
    await run("B31.8", restraint, 0.1);
    assert.equal(await badge.textContent(), "Incomplete");
    assert.match(await sif.innerText(), /N3\b.*bending checks/);
    assert.deepEqual(await occasional().locator("td:last-child").allTextContents(), ["Incomplete", "Incomplete"]);
  }
});
