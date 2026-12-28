import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";

async function replacement(t, input, name) {
  const dir = await mkdtemp(join(tmpdir(), "review-file-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, name);
  return async data => {
    await writeFile(path, JSON.stringify(data));
    await input.setInputFiles(path);
  };
}

test("a replaced rack study withdraws the old connections and download", async t => {
  const p = await open(t);
  const example = "../docs/examples/rack-coupling.json";
  const request = JSON.parse(await readFile(example, "utf8"));
  await p.setInputFiles("#file-upload", example);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, request.network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("rack");
  const input = panel.getByLabel("Rack study JSON");
  const choose = await replacement(t, input, "frame.json");
  const run = panel.getByRole("button", { name: "Solve rack" });
  const download = panel.getByRole("button", { name: "Export rack results" });
  await choose(request.study);
  await run.click();
  await download.waitFor();
  await input.dispatchEvent("cancel", { bubbles: true });
  assert.equal(await panel.locator("tbody tr").count(), 6);
  assert.ok(await download.isVisible());
  await choose({ ...request.study, attachments: request.study.attachments.slice(0, 2) });
  assert.equal(await download.count(), 0);
  assert.equal(await panel.locator("tbody tr").count(), 0);
  await run.click();
  await panel.getByText(/Missing rack attachment/).waitFor();
  assert.equal(await download.count(), 0);
});

test("a replaced baseline reloads the comparison and revokes incompatible reports", async t => {
  const p = await open(t);
  const original = await save(p);
  await p.click('[data-workspace="model"]');
  await p.click("#btn-compare-revisions");
  await p.getByLabel("Revision view").selectOption("results");
  const input = p.getByLabel("Baseline file");
  const choose = await replacement(t, input, "baseline.json");
  const panel = p.locator(".revision-results");
  const csv = p.getByRole("button", { name: "Report CSV" });
  await choose(original);
  await panel.locator("tbody tr").first().waitFor();
  await input.dispatchEvent("cancel", { bubbles: true });
  assert.ok(await csv.isVisible());
  const different = structuredClone(original);
  different.network.conditions[0].id = "Different";
  await choose(different);
  assert.equal(await csv.count(), 0);
  assert.equal(await panel.count(), 0);
  await p.getByText(/No common operating condition ID/).waitFor();
  await choose(original);
  await panel.locator("tbody tr").first().waitFor();
  assert.ok(await csv.isVisible());
  assert.deepEqual((await save(p)).network, original.network);
});
