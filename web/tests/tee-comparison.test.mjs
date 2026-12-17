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
  // Native piping-cli --input docs/examples/tee-comparison.json
  assert.equal(json.networkFingerprint, "ff36404c695ff082");
  assert.match(await panel.innerText(), /T1P1 only. Excludes ranges between conditions/);
  assert.deepEqual(json.contacts.find(c => c.nodeId === 35), {
    nodeId:35, gapId:1, flexibleSusClosed:true, rigidSusClosed:true, flexibleOpeClosed:false, rigidOpeClosed:false,
  });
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

test("a support changing contact between tee models is visible and exported", async t => {
  const p = await open(t);
  const request = JSON.parse(await readFile(example, "utf8"));
  request.network.nodes.find(n => n.id === 40).imposedDisplacementM[2] = 0.00116756;
  await p.setInputFiles("#file-upload", {
    name:"contact.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(request)),
  });
  const panel = p.locator("#structural-review");
  await panel.getByRole("button", {name:"Compare tees"}).click();
  await panel.getByText("Export tee CSV").waitFor();
  assert.match(await panel.innerText(), /Contact differs at 1/);
  const pattern = /N35 · gap 1 · flexible closed → closed · rigid closed → open/;
  assert.match(await panel.innerText(), pattern);
  assert.match(await download(p, () => panel.getByText("Export tee CSV").click()), pattern);
});

test("a validated stress draft reopens as geometry after a hydraulic failure", async t => {
  const p = await open(t);
  const {network} = JSON.parse(await readFile(example, "utf8"));
  network.name = "Isolated stress draft";
  network.nodes[0].hydraulic = {kind:"reservoir", total_head_m:80};
  for (const edge of network.edges) if (edge.kind.kind === "valve") edge.kind.open = false;
  await p.setInputFiles("#file-upload", {
    name:"saved.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network, importFormat:"stress"})),
  });
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  assert.match(await p.innerText("#solve-status"), /Geometry only/);
  assert.equal(await p.isDisabled("#btn-export-md"), true);
  await p.locator("#structural-review").getByRole("button", {name:"Compare tees"}).waitFor();
  const saved = await save(p);
  assert.equal(saved.importFormat, "stress");
  assert.equal(saved.evaluation, undefined);
});

test("tee requests honor the selected condition after coupled failure and in the MCP template", async t => {
  const p = await open(t);
  const request = JSON.parse(await readFile(example, "utf8"));
  const net = request.network;
  net.nodes[0].hydraulic = {kind:"reservoir", total_head_m:20};
  for (const edge of net.edges) if (edge.kind.kind === "valve") edge.kind.open = false;
  net.conditions.push({...net.conditions[0], id:"T2P2", temperatureC:120});
  request.conditionId = "T2P2";
  await p.setInputFiles("#file-upload", {
    name:"two.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(request)),
  });
  const panel = p.locator("#structural-review");
  await panel.getByRole("button", {name:"Compare tees"}).click();
  await panel.getByText("Export tee JSON").waitFor();
  assert.equal(await panel.getByLabel("Review condition").inputValue(), "T2P2");
  assert.match(await panel.innerText(), /T2P2 only/);
  assert.equal(await p.isDisabled("#btn-export-md"), true);
  await p.locator("#btn-open-mcp").evaluate(b => b.click());
  await p.locator('.mcp-tool-btn[data-tool="compareWeldingTees"]').click();
  assert.equal(JSON.parse(await p.inputValue("#mcp-input")).conditionId, "T2P2");
  await p.click("#btn-mcp-run");
  await p.waitForFunction(() => document.querySelector("#mcp-run-meta").textContent.startsWith("OK"));
  assert.equal(JSON.parse(await p.textContent("#mcp-output")).data.conditionId, "T2P2");
});

test("a validated structural edit survives undo, redo and reload as inputs only", async t => {
  const p = await open(t);
  await p.setInputFiles("#file-upload", example);
  const button = p.locator("#structural-review").getByRole("button", {name:"Compare tees"});
  await button.waitFor();
  const original = (await save(p)).network.conditions[0].temperatureC;
  const stored = temp => p.waitForFunction(value => {
    const saved = JSON.parse(localStorage.getItem("stabileo-piping.autosave.v1"));
    return saved?.importFormat === "stress" && saved.network.conditions[0].temperatureC === value;
  }, temp);
  await p.locator("#op-temp").evaluate(el => {
    el.value = "254";
    el.dispatchEvent(new Event("input", {bubbles:true}));
  });
  await stored(254);
  await button.waitFor();
  await p.click("#btn-undo");
  await stored(original);
  await p.click("#btn-redo");
  await stored(254);
  await p.reload();
  await button.waitFor();
  assert.equal(await p.locator("#tab-button-issues").getAttribute("aria-selected"), "true");
  const draft = await save(p);
  assert.equal(draft.network.conditions[0].temperatureC, 254);
  assert.equal(draft.evaluation, undefined);
  assert.equal(await p.isDisabled("#btn-export-md"), true);
});

test("a missing tee condition cannot silently select a different case or replace a solved project", async t => {
  const p = await open(t);
  const before = await save(p);
  const request = JSON.parse(await readFile(example, "utf8"));
  request.conditionId = "missing";
  await p.setInputFiles("#file-upload", {
    name:"missing.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(request)),
  });
  await p.getByText(/requires a unique conditionId/).waitFor();
  const after = await save(p);
  assert.deepEqual(after.network, before.network);
  assert.deepEqual(after.evaluation, before.evaluation);
});
