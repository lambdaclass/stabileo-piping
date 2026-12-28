import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pointReference } from "../src/stress-data.ts";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";
import { inlineSupport } from "../src/node-sheet.ts";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const node = (project, id = 3) => project.network.nodes.find(n => n.id === id);
async function rack(t) {
  const p = await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({ width: 1570, height: 990 });
  await p.setInputFiles("#file-upload", "../docs/examples/rack-restraints.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="points"]');
  await p.selectOption("#quick-select", "node:3");
  return p;
}
async function change(p, field, value) {
  await p.fill(field, value);
  await p.press(field, "Tab");
}
async function shot(p, name) {
  if (!process.env.POINT_SHOTS) return;
  await p.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
  await p.mouse.move(2, 2);
  await p.screenshot({ path: join(process.env.POINT_SHOTS, name + ".png") });
}
const x = '#points-table [data-point="3"][data-axis="0"]';

test("a tag edit cannot undo a coordinate edit or turn a stress failure into a pass", async t => {
  const p = await rack(t);
  const original = await save(p);
  assert.equal(original.evaluation.designVerdict, "pass");
  await change(p, x, "35");
  await ready(p);
  const moved = await save(p);
  assert.equal(moved.evaluation.designVerdict, "fail");
  assert.ok(moved.evaluation.stress.maxRatio > 1.5);
  assert.equal(await p.inputValue("#ed-n-x"), "35");
  await change(p, "#ed-n-name", "N3-HOT");
  await ready(p);
  const renamed = await save(p);
  const expected = structuredClone(moved.network);
  expected.nodes.find(n => n.id === 3).name = "N3-HOT";
  assert.deepEqual(renamed.network, expected);
  assert.equal(renamed.evaluation.designVerdict, "fail");
  assert.equal(renamed.evaluation.stress.maxRatio, moved.evaluation.stress.maxRatio);
  assert.deepEqual(renamed.evaluation.stress.reactions, moved.evaluation.stress.reactions);
  assert.equal(Number(await p.inputValue(x)), 35);
  await shot(p, "point-fixed");
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, moved.network);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, original.network);
  await p.click("#btn-redo");
  await ready(p);
  assert.deepEqual((await save(p)).network, moved.network);
});

test("a rejected point remains unsolved through a rename and can be repaired", async t => {
  const p = await rack(t);
  const rejected = () => p.waitForSelector('#solve-status[title="Open solve error"]');
  await change(p, x, "12.5");
  await rejected();
  assert.equal(await p.inputValue("#ed-n-x"), "12.5");
  await change(p, "#ed-n-name", "CHECK LENGTH");
  await rejected();
  assert.equal(Number(await p.inputValue(x)), 12.5);
  assert.ok(await p.isDisabled("#btn-export-md"));
  assert.ok(await p.isDisabled("#btn-report-csv-all"));
  await shot(p, "point-rejected");
  await change(p, "#ed-n-x", "15");
  await ready(p);
  assert.equal(node(await save(p)).name, "CHECK LENGTH");
  await change(p, '#points-table [data-point-name="3"]', "NEW TAG");
  await ready(p);
  assert.equal(await p.inputValue("#ed-n-name"), "NEW TAG");
});

test("spring rate, preset, imposed motion and other load axes survive unrelated edits", async t => {
  const p = await rack(t);
  await change(p, "#ed-n-sup-param", "0.25");
  await ready(p);
  await change(p, "#ed-n-sup-param", "0");
  assert.equal(await p.inputValue("#ed-n-sup-param"), "0.25");
  await change(p, "#ed-n-name", "HANGER");
  await ready(p);
  const spring = node(await save(p)).support;
  assert.equal(spring.rate_kn_m, 0.25);
  assert.equal(spring.cold_load_kn, 0.7);
  assert.match(await p.innerText('#points-table tr[data-select-node="3"]'), /0\.25 kN\/m/);
  assert.equal(await p.inputValue('#supports-table [data-sup-node="3"][data-sup="rate"]'), "0.25");
  await p.selectOption("#ed-n-sup", "rest");
  assert.equal(await p.inputValue("#ed-n-sup"), "spring");
  assert.match(await p.innerText("#toast-stack"), /Cold load/);
  await p.click("#tab-button-supports");
  const type = '#supports-table [data-sup-node="3"][data-sup="kind"]';
  await p.selectOption(type, "rest");
  assert.equal(await p.inputValue(type), "spring");
  assert.deepEqual(node(await save(p)).support, spring);
  await p.selectOption("#quick-select", "node:1");
  await p.click(".node-loads summary");
  await change(p, "#ed-n-d2", "0.0004");
  await ready(p);
  await change(p, "#ed-n-f2", "-0.1");
  await ready(p);
  await p.selectOption("#quick-select", "node:2");
  await p.selectOption("#quick-select", "node:1");
  assert.equal(Number(await p.inputValue("#ed-n-d2")), 0.0004);
  const previous = node(await save(p), 1);
  await change(p, "#ed-n-f0", "0.025");
  await ready(p);
  previous.externalLoadKn[0] = 0.025;
  assert.deepEqual(node(await save(p), 1), previous);
});

test("type changes preserve compatible properties and never use a rate as friction", () => {
  const n = { id: 1, position: [0, 1, 2], support: { kind: "spring", rateKnM: 80 } };
  const net = { nodes: [n] };
  assert.deepEqual(inlineSupport(net, n, "rest"), { kind: "rest", friction: 0.3 });
  n.support = { kind: "guide", clearanceM: 0.00012345678901234567, friction: 0 };
  assert.deepEqual(inlineSupport(net, n, "lineStop"), { ...n.support, kind: "lineStop" });
  assert.deepEqual(inlineSupport(net, n, "spring"), { kind: "spring", rateKnM: 100 });
  n.imposedDisplacementM = [0, 0, 0.0001];
  assert.throws(() => inlineSupport(net, n, "free"), /Imposed movement/);
  n.support = { kind: "lineStop", clearanceM: 0, friction: 0 };
  net.stressData = { lineStopStiffnessKnM: { 1: 42 } };
  assert.throws(() => inlineSupport(net, n, "free"), /Imposed movement/);
});

test("blank, malformed and underflowed offsets never replace a failing geometry", async t => {
  const p = await rack(t);
  await p.click('[data-line-grid="runs"]');
  const field = '#line-table [data-edit="y"][data-edge="3"]';
  await change(p, field, "30,0");
  await ready(p);
  const before = await save(p);
  assert.equal(before.evaluation.designVerdict, "fail");
  for (const text of ["", "0x02", "1e-999", "30 m"]) {
    await change(p, field, text);
    assert.equal(Number(await p.inputValue(field)), 30);
    assert.ok(await p.isEnabled("#btn-export-md"));
  }
  assert.deepEqual((await save(p)).network, before.network);
});

test("merging a loaded point, deleting a loaded terminal and reusing a condition ID", async t => {
  const p = await open(t);
  await p.setViewportSize({ width: 1570, height: 990 });
  const { network } = JSON.parse(readFileSync("../docs/examples/rack-restraints.json"));
  network.stressData.cases.HOT.loads[2] = [0, 0, -50, 0, 0, 0];
  network.conditions.push({ ...network.conditions[0], id:"OPE2", name:"Trial" });
  network.stressData.cases.OPE2 = { loads: { 2: [0, 0, -51, 0, 0, 0] } };
  await p.setInputFiles("#file-upload", { name:"loaded.json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({ network })) });
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  await p.selectOption("#quick-select", "node:2");
  await p.selectOption("#ed-n-sup", "free");
  await ready(p);
  const before = await save(p);
  assert.equal(before.evaluation.designVerdict, "fail");
  assert.equal(node(before, 2).support.kind, "free");
  await p.click("#btn-ed-merge");
  assert.match(await p.innerText("#toast-stack"), /N2 carries a load in case HOT/);
  assert.deepEqual((await save(p)).network, before.network);
  await p.selectOption("#quick-select", "edge:3");
  await p.click("#btn-ed-del-edge");
  assert.match(await p.innerText("#toast-stack"), /N4 carries a load in case HOT/);
  assert.deepEqual((await save(p)).network, before.network);
  await p.click("#tab-button-cases");
  await p.click('[data-remove-cond="1"]');
  await ready(p);
  const changed = await save(p);
  assert.equal(changed.network.stressData.cases.OPE2, undefined);
  assert.deepEqual(changed.network.stressData.cases.HOT, before.network.stressData.cases.HOT);
  await p.click("#btn-add-condition");
  await ready(p);
  const fresh = await save(p);
  assert.equal(fresh.network.conditions[1].id, "OPE2");
  assert.equal(fresh.network.stressData.cases.OPE2, undefined);
  for (let i=0; i<2; i++) {
    await p.click("#btn-undo");
    await ready(p);
  }
  assert.deepEqual((await save(p)).network, before.network);
});

test("the point removal guard covers structural, equipment and drawing references", () => {
  const cases = { HOT: { movements: { 2: [0,0,0] } } };
  for (const stressData of [{ cases }, { nodeLinks: [{ a: 2, b: 8 }] }, { nodeLinks: [{ a: 8, b: 2 }] },
    { ciiReducerMidpoints: [2] }, ...["branches", "pendingBranchSifs", "joints", "snubbers", "guideStops",
      "lineStopStiffnessKnM", "bilinearStops", "fixedDofs", "oneWayDofs"].map(k => ({ [k]: { 2: 0 } }))]) {
    assert.ok(pointReference({ stressData }, 2));
    assert.equal(pointReference({ stressData }, 3), undefined);
  }
  assert.ok(pointReference({ plantEquipment: [{ nodeId: 2 }] }, 2));
  assert.ok(pointReference({ linePlans: [{ breaks: [], welds: [{ node: 2 }] }] }, 2));
  assert.ok(pointReference({ linePlans: [{ breaks: [2] }] }, 2));
});
