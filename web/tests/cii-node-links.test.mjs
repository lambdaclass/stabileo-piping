import { download, open, save } from "./workbench.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ciiNodeLinks } from "../src/cii-node-links.ts";
import { engine, toWasmNetwork } from "../src/engine.ts";
import { nodeWorksheet } from "../src/node-sheet.ts";
import { moveAlongAxis } from "../src/pump-position.ts";
import { initSync, execute_command_json, load_example_bundle_json } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
assert.equal((await engine.init()).mode, "wasm");
async function reopen(network) {
  const response = JSON.parse(execute_command_json(JSON.stringify({ command: "exportCii", network })));
  assert.equal(response.status, "ok", response.message);
  const { bundle, solveError } = await engine.importText(response.data.cii);
  assert.equal(solveError, undefined);
  return bundle.network;
}

// One connected line returning to the same location at N2 and N6.
// Only the X displacement is coupled. Move perpendicular to that axis.
const link = { a: 2, b: 6, dofs: [true, false, false, false, false, false] };
const fixture = JSON.parse(load_example_bundle_json("loop-network")).data.network;
fixture.nodes = [[0,0], [2,0], [2,1], [3,1], [3,0], [2,0], [2,-1.8]].map(([x, z], i) => ({
  ...fixture.nodes[0], id: i + 1, position: [x, 0, z], support: { kind: i ? "free" : "anchor" },
}));
fixture.edges = fixture.nodes.slice(1).map((_, i) => ({ ...fixture.edges[0], id: i + 1, from: i + 1, to: i + 2 }));
fixture.stressData = { nodeLinks: [link] };
const source = await reopen(fixture);
assert.deepEqual(source.stressData.nodeLinks, [link]);
const point = (net, id) => net.nodes.find(n => n.id === id);
const paste = (sheet, ids, values) => sheet.write(ids.map(id => sheet.byId.get(id)), new Map(),
  { top: 0, bottom: ids.length - 1, left: 2, right: 1 + values[0].length }, values);
const issue = /CNODE.*N[26].*N[26].*0\.1 mm.*ground/i;

test("the point sheet, single-axis editor and Move prevent separating either CNODE end", () => {
  const net = structuredClone(source), sheet = nodeWorksheet(net);
  const links = ciiNodeLinks(net, sheet.byId);
  for (const id of [2, 6]) {
    const draft = paste(sheet, [id], [["0.0005"]]);
    assert.match(sheet.review(draft).failures.get(id).get(2), issue);
    assert.throws(() => sheet.apply(draft), issue);
    assert.throws(() => moveAlongAxis(net, 1, new Map([[7, 1], [id, 0.0005]])), issue);
    assert.match(links.moveIssue(id, [2, 0.0005, 0]), issue);
    assert.throws(() => sheet.apply(paste(sheet, [id], [["0.00008", "0.00008"]])), issue);
  }
  assert.deepEqual(net, source);
});

test("check all linked peers against the final draft and retain CII links up to 0.1 mm", async () => {
  const sheet = nodeWorksheet(source);
  for (const y of [0.00005, 0.0001]) {
    const moved = sheet.apply(paste(sheet, [2], [[String(y)]]));
    assert.deepEqual((await reopen(toWasmNetwork(moved))).stressData.nodeLinks, [link]);
  }
  const both = sheet.apply(paste(sheet, [6, 2], [["0.0005"], ["0.0005"]]));
  const other = structuredClone(source);
  moveAlongAxis(other, 1, new Map([[2, 0.0005], [6, 0.0005]]), 0.0005);
  assert.deepEqual(both, other);
  assert.deepEqual((await reopen(toWasmNetwork(both))).stressData.nodeLinks, [link]);

  const chain = structuredClone(source);
  chain.nodes.push({ ...point(chain, 2), id: 8 });
  chain.stressData.nodeLinks.push({ ...link, a: 6, b: 8 });
  const linked = nodeWorksheet(chain);
  assert.throws(() => linked.apply(paste(linked, [2, 6], [["1"], ["1"]])), /CNODE.*N8/);
});

test("legacy offsets remain editable and recoverable even when CII would ground the restraint", async () => {
  const legacy = structuredClone(source);
  point(legacy, 2).position[1] = 0.0005;
  const { bundle } = await engine.evaluate(legacy);
  assert.equal(bundle.evaluation.stress.converged, true);
  const lost = await reopen(toWasmNetwork(legacy));
  assert.deepEqual(lost.stressData.nodeLinks ?? [], []);
  assert.deepEqual(lost.stressData.fixedDofs[2], link.dofs);

  const sheet = nodeWorksheet(legacy);
  const translated = sheet.apply(paste(sheet, [2, 6], [["1.0005"], ["1"]]));
  const links = ciiNodeLinks(translated, new Map(translated.nodes.map(n => [n.id, n])));
  assert.equal(links.linked(2, 6), true);
  assert.equal(links.linked(6, 2), true);
  assert.equal(links.linked(6, 5), false);
  assert.equal(links.moveIssue(2, point(translated, 6).position), undefined);
  moveAlongAxis(translated, 1, new Map([[2, 1]]));
  assert.deepEqual((await reopen(toWasmNetwork(translated))).stressData.nodeLinks, [link]);
});

async function loadLinkedModel(t, offset, model = fixture) {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1530, height: 950 });
  const network = structuredClone(model);
  network.name = "Linked return";
  point(network, 2).position[1] = offset;
  await p.setInputFiles("#file-upload", {
    name: "linked.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  await p.locator("#network-title").filter({ hasText: network.name }).waitFor({ state: "attached" });
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  return p;
}

async function readDownload(p, risk, message = issue) {
  await p.click('[data-workspace="deliverables"]');
  await p.click("#deliverables-toggle");
  await p.click('[data-network-command="exportCii"]');
  await p.waitForSelector("#command-download:visible");
  const warning = p.locator("#command-result .issue-row").filter({ hasText: message });
  assert.equal(await warning.count(), Number(risk));
  if (risk && process.env.NODE_SHEET_SHOTS) {
    await p.locator("#inspector-resize").press("End");
    await p.locator("#command-tool").screenshot({ path: process.env.NODE_SHEET_SHOTS + (message === issue ? "/cnode-warning.png" : "/cnode-rounded.png") });
  }
  const content = await download(p, () => p.click("#command-download"));
  const back = JSON.parse(execute_command_json(JSON.stringify({ command: "importCii", content })));
  assert.equal(back.status, "ok", back.message);
  return back.data.network;
}

test("the worksheet checks both CNODE positions, preserves the downloaded link and undoes the edit", async t => {
  const p = await loadLinkedModel(t, 0);
  const initial = (await save(p)).network;
  assert.deepEqual(initial.stressData.nodeLinks, [link]);
  await p.selectOption("#quick-select", "node:2");
  await p.fill("#ed-n-y", "0.0005");
  await p.press("#ed-n-y", "Tab");
  await p.locator(".toast").filter({ hasText: issue }).last().waitFor();
  assert.equal(Number(await p.inputValue("#ed-n-y")), 0);
  assert.ok(await p.isDisabled("#btn-undo"));
  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  const sheet = p.locator("#node-sheet");
  const y = id => sheet.getByLabel("N" + id + " Y · m", { exact: true });
  const apply = sheet.getByRole("button", { name: "Apply & solve" });
  await y(2).fill("0.0005");
  await sheet.locator("strong").filter({ hasText: issue }).waitFor();
  assert.ok(await apply.isDisabled());
  if (process.env.NODE_SHEET_SHOTS) await sheet.screenshot({ path: process.env.NODE_SHEET_SHOTS + "/cnode.png" });
  await y(6).fill("0.0005");
  await apply.click();
  await sheet.waitFor({ state: "detached" });
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const net = await readDownload(p, false);
  assert.deepEqual(net.stressData.nodeLinks, [link]);
  for (const id of [2, 6]) assert.equal(point(net, id).position[1], 0.0005);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  assert.deepEqual((await save(p)).network, initial);
});

test("legacy offsets warn before downloading a CII that reopens as a grounded restraint", async t => {
  const p = await loadLinkedModel(t, 0.0005);
  const net = await readDownload(p, true);
  assert.deepEqual(net.stressData.nodeLinks ?? [], []);
  assert.deepEqual(net.stressData.fixedDofs[2], link.dofs);
});

test("a link inside the distance limit can be lost in the written CII geometry", async t => {
  const model = structuredClone(fixture);
  point(model, 4).position[0] = 3.23451;
  point(model, 5).position[0] = 3.334552;
  point(model, 6).position[0] += 0.000099999999;
  assert.ok(point(model, 6).position[0] - point(model, 2).position[0] < 1e-4);
  const p = await loadLinkedModel(t, 0, model);
  assert.deepEqual((await save(p)).network.stressData.nodeLinks, [link]);
  const net = await readDownload(p, true, /CNODE N2-N6.*local CII reopen/);
  assert.deepEqual(net.stressData.nodeLinks ?? [], []);
  assert.deepEqual(net.stressData.fixedDofs[2], link.dofs);
  assert.deepEqual((await save(p)).network.stressData.nodeLinks, [link]);
});

test("whole-run Move also rejects a translation that would split a linked pair", async () => {
  const { previewRunMove } = await import("../src/direct-move-run.ts");
  const net = structuredClone(source);
  for (const n of net.nodes) {
    n.hydraulic = { kind: "junction", demandM3S: 0 };
    n.support = { kind: "free" };
  }
  net.stressData = { nodeLinks: [link] };
  const before = structuredClone(net);
  for (const runs of [2, new Set([2, 3])]) {
    assert.throws(() => previewRunMove(net, runs, [0, 0.01, 0]), /Group editing is locked.*nodeLinks/);
    assert.deepEqual(net, before);
  }
});
