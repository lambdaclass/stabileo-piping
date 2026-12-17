import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { download, open, save } from "./workbench.mjs";

const example = "../docs/examples/tee-comparison.json";

test("Tutorial A compares both tee bases without creating coupled results", async t => {
  const p = await open(t);
  const request = JSON.parse(await readFile(example, "utf8"));
  await p.setInputFiles("#file-upload", example);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, request.network.name);
  assert.equal(await p.locator("#tab-button-issues").getAttribute("aria-selected"), "true");
  const before = await save(p);
  assert.equal(before.importFormat, "stress");
  assert.equal(before.evaluation, undefined);
  const panel = p.locator("#structural-review");
  const mode = panel.getByLabel("Structural analysis mode");
  assert.equal(await mode.inputValue(), "tees");
  assert.equal(await panel.getByLabel("Frictionless").isVisible(), false);
  await panel.getByRole("button", {name:"Compare tees"}).click();
  await p.waitForFunction(() => document.querySelector("#structural-review .review-controls button").textContent !== "Cancel");
  assert.match(await panel.innerText(), /Diagnostic only/);
  const rows = panel.locator("tbody tr");
  assert.equal(await rows.count(), 6);
  const basis = panel.getByLabel("Stress range basis");
  assert.equal(await basis.inputValue(), "standard");
  await panel.getByLabel("Stress range units").selectOption("psi");
  assert.match(await rows.first().innerText(), /11514\.9/);
  await basis.selectOption("historical");
  assert.match(await rows.first().innerText(), /16206\.9/);
  assert.match(await rows.last().innerText(), /1\.5671\s+1\.9849\s+1\.9956\s+2\.3275\s+—\s+—/);
  await basis.selectOption("flexible");
  assert.match(await rows.first().innerText(), /16250\.2/);
  const json = JSON.parse(await download(p, () => panel.getByText("Export tee JSON").click()));
  const csv = await download(p, () => panel.getByText("Export tee CSV").click());
  assert.equal(json.passed, undefined);
  assert.equal(json.legs[2].historicalRun, null);
  assert.equal(csv.trim().split("\n").length, 7);
  assert.ok(csv.includes(json.networkFingerprint) && csv.includes(json.historicalBasis));
  assert.equal(await p.isDisabled("#btn-export-md"), true);
  assert.deepEqual((await save(p)).network, before.network);
  await mode.selectOption("initial");
  assert.equal(await rows.count(), 0);
  assert.equal(await panel.getByText("Export tee JSON").count(), 0);
  assert.match(await p.innerText("#solve-status"), /Geometry only/);
  // A saved stress model carries no coupled evaluation. It must reopen just
  // like the original request even though the command wrapper is gone.
  await p.setInputFiles("#file-upload", {
    name:"saved.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(before)),
  });
  await panel.getByRole("button", {name:"Compare tees"}).waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await p.isDisabled("#btn-export-md"), true);
});
