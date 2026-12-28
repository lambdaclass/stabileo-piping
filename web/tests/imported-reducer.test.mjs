import { download, open, save } from "./workbench.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { engine, toWasmNetwork } from "../src/engine.ts";
import { importedReducers } from "../src/imported-reducer.ts";
import { inlineSupport, nodeWorksheet } from "../src/node-sheet.ts";
import { moveAlongAxis } from "../src/pump-position.ts";
import { joinStressData, pruneStressData, sameStressData, splitStressData } from "../src/stress-data.ts";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";

const read = name => readFileSync(new URL(name, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
assert.equal((await engine.init()).mode, "wasm");

async function reopen(net, count) {
  const result = JSON.parse(execute_command_json(JSON.stringify({ command: "exportCii", network: toWasmNetwork(net) })));
  assert.equal(result.status, "ok", result.message);
  assert.equal(result.data.warnings.some(w => /reducer/i.test(w)), count === 0);
  const { bundle } = await engine.importText(result.data.cii);
  assert.equal(bundle.network.stressData.ciiReducerMidpoints?.length ?? 0, count);
  return bundle.network;
}

// The two halves are 200 mm each so the normal split and join controls
// accept them. Export once and always test the actual CII import.
async function fixture() {
  const { network } = JSON.parse(read("../../docs/examples/pressure-tee.json"));
  network.conditions.length = 1;
  network.nodes = [[10, 0], [20, 2], [30, 2.4], [40, 3.4], [50, 2.2]].map(([id, x]) => ({
    ...network.nodes[id === 10 ? 0 : 1], id, name: "N" + id, position: [x, 0, 0],
  }));
  const sections = {};
  network.edges = [[10, 20], [20, 50], [50, 30], [30, 40]].map(([from, to], i) => {
    const id = i + 1, edge = structuredClone(network.edges[0]);
    edge.kind.dn = i < 2 ? 250 : 200;
    sections[id] = { odM: i < 2 ? 0.27305 : 0.21908, wallM: i < 2 ? 0.00927 : 0.00818, fluidDensityKgM3: 998.2 };
    return { ...edge, id, name: "E" + id, from, to };
  });
  network.stressData = { sections, ciiReducerMidpoints: [50] };
  const { bundle } = await engine.importText(JSON.stringify({ network }));
  return reopen(bundle.network, 1);
}
const original = await fixture();
const point = (net, id) => net.nodes.find(n => n.id === id);
const paste = (net, ids, left, data) => nodeWorksheet(net).write(ids.map(id => point(net, id)), new Map(),
  { top: 0, bottom: ids.length - 1, left, right: left + data[0].length - 1 }, data);
const reducer = /imported reducer.*N50/i;

test("the complete worksheet, axis edit and Move preserve the imported reducer midpoint", async () => {
  const net = structuredClone(original), sheet = nodeWorksheet(net);
  for (const id of [20, 50, 30]) {
    const draft = paste(net, [id], 2, [["0.0005"]]);
    assert.match(sheet.review(draft).failures.get(id).get(2), reducer);
    assert.throws(() => sheet.apply(draft), reducer);
    assert.throws(() => moveAlongAxis(net, 1, new Map([[id, 0.0005]])), reducer);
    assert.match(importedReducers(net).moveIssue(id, [point(net, id).position[0], 0, 0.0005]), reducer);
  }
  const two = paste(net, [50, 30], 2, [["0.0005"], ["0.0005"]]);
  assert.equal(sheet.review(two).failures.size, 2);
  assert.throws(() => sheet.apply(two), reducer);
  assert.throws(() => moveAlongAxis(net, 1, new Map([[40, 1], [30, 1], [50, 1]]), 1), reducer);
  assert.deepEqual(net, original);

  const translated = sheet.apply(paste(net, [30, 50, 20], 2, [["1"], ["1"], ["1"]]));
  moveAlongAxis(net, 1, new Map([[20, 1], [50, 1], [30, 1]]), 1);
  assert.deepEqual(net, translated);
  const reopened = await reopen(net, 1);
  assert.deepEqual(point(reopened, 50).position, [2.2, 1, 0]);
  const offset = nodeWorksheet(original).apply(paste(original, [30, 50], 3, [["0.04"], ["0.02"]]));
  assert.equal(point(await reopen(offset, 1), 50).position[2], 0.02);
});

test("CII midpoint tolerance is a spatial distance and only marked reducers are protected", async () => {
  const net = structuredClone(original), sheet = nodeWorksheet(net);
  await reopen(sheet.apply(paste(net, [50], 2, [["0.000002"]])), 1);
  const diagonal = paste(net, [50], 2, [["0.0000015", "0.0000015"]]);
  assert.throws(() => sheet.apply(diagonal), reducer);
  delete net.stressData.ciiReducerMidpoints;
  assert.equal(nodeWorksheet(net).apply(diagonal).nodes.at(-1).position[1], 0.0000015);
  assert.equal(inlineSupport(net, point(net, 50), "rest").kind, "rest");
});

test("keep the synthetic midpoint free while allowing a tag and an end support", async () => {
  const net = structuredClone(original), sheet = nodeWorksheet(net);
  const spring = paste(net, [50], 4, [["Spring", "", "", "150"]]);
  assert.throws(() => sheet.apply(spring), reducer);
  assert.throws(() => inlineSupport(net, point(net, 50), "rest"), reducer);
  const edited = sheet.apply(paste(net, [50], 0, [["MID"]]));
  point(edited, 20).support = inlineSupport(edited, point(edited, 20), "spring");
  assert.equal(point(await reopen(edited, 1), 20).support.kind, "spring");
  assert.deepEqual(net, original);
});

test("bypassing midpoint attachment and adjacent split or join guards loses the CII reducer", async () => {
  const { midpoints, halves, ends } = importedReducers(original);
  assert.deepEqual([...midpoints.keys()], [50]);
  assert.deepEqual([...ends.keys()], [20, 30]);
  assert.deepEqual([...halves.keys()], [2, 3]);
  for (const mutate of [
    n => { point(n, 50).position[1] += 0.0005; },
    n => { point(n, 50).support = { kind: "spring", rateKnM: 150 }; },
    n => { point(n, 50).externalLoadKn = [0, 0, -1, 0, 0, 0]; },
    n => { n.stressData.snubbers = { 50: [{ direction: [1, 0, 0] }] }; },
    n => {
      n.nodes.push({ ...point(n, 50), id: 60, position: [2.2, 1, 0] });
      n.edges.push({ ...n.edges[0], id: 5, from: 50, to: 60 });
    },
    n => {
      const left = n.edges[1];
      n.nodes.push({ ...point(n, 50), id: 60, position: [2.1, 0, 0] });
      splitStressData(n, 2, [[2, 0.5], [5, 0.5]]);
      n.edges.splice(2, 0, { ...left, id: 5, from: 60 });
      left.to = 60;
    },
    n => {
      assert.ok(sameStressData(n, 1, 2));
      joinStressData(n, 1, 2);
      n.edges[0].to = 50;
      n.edges.splice(1, 1);
      n.nodes = n.nodes.filter(p => p.id !== 20);
      pruneStressData(n);
    },
  ]) {
    const net = structuredClone(original);
    mutate(net);
    await reopen(net, 0);
  }
});

test("CII reducer survives the inspector, a corrected worksheet, download and undo", async t => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1530, height: 950 });
  const file = JSON.parse(execute_command_json(JSON.stringify({ command: "exportCii", network: toWasmNetwork(original) })));
  assert.equal(file.status, "ok", file.message);
  await p.setInputFiles("#file-upload", {
    name: "Two-diameter.cii", mimeType: "text/plain", buffer: Buffer.from(file.data.cii),
  });
  await p.locator("#network-title").filter({ hasText: "Two-diameter" }).waitFor({ state: "attached" });
  const ready = () => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await ready();
  const initial = (await save(p)).network;
  assert.deepEqual(initial.stressData.ciiReducerMidpoints, [50]);
  await p.selectOption("#quick-select", "node:50");
  await p.selectOption("#ed-n-sup", "rest");
  assert.equal(await p.inputValue("#ed-n-sup"), "free");
  await p.click(".node-loads summary");
  await p.fill("#ed-n-f0", "1.2");
  await p.press("#ed-n-f0", "Tab");
  assert.equal(await p.inputValue("#ed-n-f0"), "0");
  await p.click("#ed-n-snb-1");
  assert.equal(await p.isChecked("#ed-n-snb-1"), false);
  assert.deepEqual((await save(p)).network, initial);
  assert.ok(await p.isDisabled("#btn-undo"));

  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  const sheet = p.locator("#node-sheet");
  const cell = name => sheet.getByLabel(name, { exact: true });
  const apply = sheet.getByRole("button", { name: "Apply & solve" });
  assert.ok(await cell("N50 Support").evaluate(el => el.readOnly));
  assert.match(await cell("N50 Support").getAttribute("title"), reducer);
  const y = id => cell("N" + id + " Y · m");
  await y(20).fill("0.0005");
  await sheet.locator("strong").filter({ hasText: reducer }).waitFor();
  assert.ok(await apply.isDisabled());
  if (process.env.NODE_SHEET_SHOTS) await sheet.screenshot({ path: process.env.NODE_SHEET_SHOTS + "/reducer.png" });
  await y(30).fill("0.0005");
  assert.ok(await apply.isDisabled());
  await y(50).fill("0.0005");
  await cell("N20 Support").fill("Rest");
  await apply.click();
  await sheet.waitFor({ state: "detached" });
  await ready();
  const edited = (await save(p)).network;
  for (const id of [20, 30, 50]) assert.equal(point(edited, id).position[1], 0.0005);
  await p.click('[data-workspace="deliverables"]');
  await p.click("#deliverables-toggle");
  await p.click('[data-network-command="exportCii"]');
  const content = await download(p, () => p.click("#command-download"));
  const reopened = JSON.parse(execute_command_json(JSON.stringify({ command: "importCii", content })));
  assert.equal(reopened.status, "ok", reopened.message);
  const net = reopened.data.network;
  assert.deepEqual(net.stressData.ciiReducerMidpoints, [50]);
  assert.deepEqual(net.edges.filter(e => e.from === 50 || e.to === 50).map(e => e.kind.dn), [250, 200]);
  for (const id of [2, 3]) {
    const before = initial.stressData.sections[id], after = net.stressData.sections[id];
    assert.deepEqual([after.odM, after.wallM], [before.odM, before.wallM]);
  }
  assert.equal(point(net, 20).support.kind, "rest");
  assert.equal(point(net, 50).support.kind, "free");
  for (const id of [20, 30, 50]) assert.ok(Math.abs(point(net, id).position[1] - 0.0005) < 1e-6);
  await p.click("#btn-undo");
  await ready();
  assert.deepEqual((await save(p)).network, initial);
});
