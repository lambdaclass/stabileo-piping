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

test("an underflow converting demand from m³/h cannot erase a velocity failure", async t => {
  const p = await rack(t);
  await p.selectOption("#quick-select", "node:4");
  await change(p, "#ed-n-hyd-val", "216");
  await ready(p);
  const before = await save(p);
  assert.equal(before.evaluation.designVerdict, "fail");
  for (const value of ["1e-322", "-1e-322"]) {
    await change(p, "#ed-n-hyd-val", value);
    assert.match(await p.innerText("#toast-stack"), /Demand is too small to represent in m³\/s/);
    assert.equal(await p.inputValue("#ed-n-hyd-val"), "216");
    const kept = await save(p);
    assert.deepEqual(kept.network, before.network);
    assert.equal(kept.evaluation.designVerdict, "fail");
  }
  await change(p, "#ed-n-hyd-val", "0");
  await ready(p);
  assert.equal(node(await save(p), 4).hydraulic.demand_m3_s, 0);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, before.network);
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

test("Delete run keeps the preset terminal support and reaction without a separate stress map", async t => {
  const p = await open(t);
  await p.setViewportSize({width: 1570, height: 990});
  const {network} = JSON.parse(readFileSync("../docs/examples/rack-restraints.json"));
  delete network.stressData;
  Object.assign(network.nodes.find(n => n.id === 4), {
    name: "Terminal", hydraulic: {kind: "junction", demand_m3_s: 0},
    support: {kind: "spring", rate_kn_m: 67, cold_load_kn: 0.88},
  });
  await p.setInputFiles("#file-upload", {name: "spring.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  const before = await save(p);
  assert.ok(before.evaluation.stress.reactions.some(row => row.nodeId === 4));
  await p.selectOption("#quick-select", "edge:3");
  await p.click("#btn-ed-del-edge");
  assert.match(await p.innerText("#toast-stack"), /N4.*support.*spring.*E3/);
  if (process.env.TERMINAL_SHOTS) await p.screenshot({path:join(process.env.TERMINAL_SHOTS,"spring.png")});
  const after = await save(p);
  assert.deepEqual(after.network, before.network);
  assert.deepEqual(after.evaluation.stress.reactions, before.evaluation.stress.reactions);
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  const restored = await save(p);
  assert.deepEqual(restored.network, before.network);
  assert.deepEqual(restored.evaluation.stress.reactions, before.evaluation.stress.reactions);
});

test("a deliberate terminal release permits deletion and undo restores its reaction", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1570, height:990});
  const {network} = JSON.parse(readFileSync("../docs/examples/rack-restraints.json"));
  delete network.stressData;
  network.nodes.find(n => n.id === 4).hydraulic.demand_m3_s = 0;
  await p.setInputFiles("#file-upload", {name:"guide.json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  const before = await save(p);
  await p.selectOption("#quick-select", "edge:3");
  await p.click("#btn-ed-del-edge");
  assert.match(await p.innerText("#toast-stack"), /N4.*guide.*E3/);
  await p.selectOption("#quick-select", "node:4");
  await p.selectOption("#ed-n-sup", "free");
  await ready(p);
  const released = await save(p);
  assert.equal(node(released, 4).support.kind, "free");
  await p.selectOption("#quick-select", "edge:3");
  await p.click("#btn-ed-del-edge");
  await ready(p);
  const deleted = await save(p);
  assert.equal(node(deleted, 4), undefined);
  assert.equal(deleted.network.edges.some(e => e.id === 3), false);
  for (const expected of [released,before]) {
    await p.click("#btn-undo");
    await ready(p);
    const current = await save(p);
    assert.deepEqual(current.network, expected.network);
    assert.deepEqual(current.evaluation.stress.reactions, expected.evaluation.stress.reactions);
  }
});

test("Delete run cannot erase a moved demand and clear its velocity failure", async t => {
  const p = await rack(t);
  await p.selectOption("#quick-select", "node:4");
  await change(p, "#ed-n-hyd-val", "216");
  await ready(p);
  const before = await save(p);
  assert.equal(before.evaluation.designVerdict, "fail");
  assert.equal(node(before, 4).hydraulic.demand_m3_s, 0.06);
  await p.click("#btn-ed-continue");
  assert.equal(await p.inputValue("#add-from-node"), "4");
  await p.fill("#add-dx", "3");
  await p.selectOption("#add-support", "free");
  await p.click('#add-pipe-form [type="submit"]');
  await ready(p);
  await p.click("#add-pipe-tool [data-close-tool]");
  const extended = await save(p);
  assert.equal(node(extended, 4).hydraulic.demand_m3_s, 0);
  assert.equal(node(extended, 5).hydraulic.demand_m3_s, 0.06);
  assert.equal(extended.evaluation.designVerdict, "fail");
  assert.ok(extended.evaluation.hydraulics.edges.some(e => e.velocityMS > 3));
  await p.selectOption("#quick-select", "edge:4");
  await p.click("#btn-ed-del-edge");
  assert.match(await p.innerText("#toast-stack"), /N5.*demand.*216 m³\/h.*E4/);
  if (process.env.HYD_SHOTS) await p.screenshot({path: join(process.env.HYD_SHOTS,"demand.png")});
  const kept = await save(p);
  assert.deepEqual(kept.network, extended.network);
  assert.deepEqual(kept.evaluation.hydraulics, extended.evaluation.hydraulics);
  assert.equal(kept.evaluation.designVerdict, "fail");
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, before.network);
  await p.click("#btn-redo");
  await ready(p);
  await p.selectOption("#quick-select", "node:5");
  await change(p, "#ed-n-hyd-val", "0");
  await ready(p);
  const released = await save(p);
  assert.equal(node(released,5).hydraulic.demand_m3_s, 0);
  assert.equal(released.evaluation.designVerdict, "pass");
  await p.selectOption("#quick-select", "edge:4");
  await p.click("#btn-ed-del-edge");
  await ready(p);
  const deleted = await save(p);
  assert.equal(node(deleted,5), undefined);
  assert.ok(!deleted.network.edges.some(e => e.id === 4));
  for (const expected of [released,extended]) {
    await p.click("#btn-undo");
    await ready(p);
    const restored = await save(p);
    assert.deepEqual(restored.network, expected.network);
    assert.equal(restored.evaluation.designVerdict, expected.evaluation.designVerdict);
  }
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  const recovered = await save(p);
  assert.deepEqual(recovered.network, extended.network);
  assert.equal(recovered.evaluation.designVerdict, "fail");
  assert.equal(node(recovered,5).hydraulic.demand_m3_s, 0.06);
});

const boundary = "#boundary-dialog input";
async function switchBoundary(p, next, value) {
  await p.selectOption("#ed-n-hyd",next);
  const field = p.locator(boundary);
  await field.waitFor();
  assert.equal(await field.inputValue(),"");
  assert.ok(await field.evaluate(el => el === document.activeElement));
  if (value !== undefined) {
    await field.fill(value);
    await field.press("Enter");
    await field.waitFor({state:"detached"});
    await ready(p);
  }
}

test("changing boundary type requires a new physical quantity, and cancellation keeps the previous one", async t => {
  const p = await rack(t);
  await p.selectOption("#quick-select","node:4");
  await change(p,"#ed-n-hyd-val","216");
  await ready(p);
  const original = await save(p);
  assert.equal(original.evaluation.designVerdict,"fail");
  await switchBoundary(p,"reservoir");
  assert.match(await p.innerText("#boundary-dialog"),/216[\s\S]*Head \(m\)/);
  assert.equal(await p.inputValue("#ed-n-hyd"),"junction");
  await p.press(boundary,"Enter");
  assert.equal(await p.locator(boundary).evaluate(el => el.validity.valueMissing),true);
  for (const bad of ["12 m","1e400","-1e-400"]) {
    await p.fill(boundary,bad);
    await p.press(boundary,"Enter");
    assert.match(await p.innerText("#boundary-error"),/finite number/);
  }
  await p.press(boundary,"Escape");
  await p.waitForSelector("#boundary-dialog",{state:"detached"});
  assert.equal(await p.inputValue("#ed-n-hyd-val"),"216");
  assert.equal(await p.innerText("#ed-n-hyd-lbl"),"Demand (m³/h)");
  assert.deepEqual((await save(p)).network,original.network);
  await switchBoundary(p,"reservoir");
  await p.fill(boundary,"79,5");
  if (process.env.HYD_SHOTS) await p.screenshot({path:join(process.env.HYD_SHOTS,"head.png")});
  await p.press(boundary,"Enter");
  await ready(p);
  const reservoir = await save(p);
  assert.deepEqual(node(reservoir,4).hydraulic,{kind:"reservoir",total_head_m:79.5});
  assert.equal(await p.inputValue("#ed-n-hyd-val"),"79.5");
  assert.equal(await p.innerText("#ed-n-hyd-lbl"),"Head (m)");
  await switchBoundary(p,"junction");
  await p.fill(boundary,"-1e-322");
  await p.press(boundary,"Enter");
  assert.match(await p.innerText("#boundary-error"),/m³\/s/);
  await p.click("#boundary-dialog button[type=button]");
  await p.waitForSelector("#boundary-dialog",{state:"detached"});
  assert.deepEqual((await save(p)).network,reservoir.network);
  await switchBoundary(p,"junction","-3.6");
  assert.deepEqual(node(await save(p),4).hydraulic,{kind:"junction",demand_m3_s:-0.001});
  for (const expected of [reservoir,original]) {
    await p.click("#btn-undo");
    await ready(p);
    assert.deepEqual((await save(p)).network,expected.network);
  }
});

test("a detached inspector cannot write the boundary to another point", async t => {
  const p = await rack(t);
  await p.selectOption("#quick-select","node:4");
  const original = await save(p);
  await switchBoundary(p,"reservoir");
  await p.locator("#quick-select").evaluate(select => {
    select.value = "node:2";
    select.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await p.fill(boundary,"10");
  await p.press(boundary,"Enter");
  assert.match(await p.innerText("#toast-stack"),/point changed/i);
  assert.deepEqual((await save(p)).network,original.network);
});

test("the tank diameter is visible before replacement and restored exactly on undo", async t => {
  const p = await open(t);
  const {network} = JSON.parse(readFileSync("../docs/examples/rack-restraints.json"));
  const tank = {kind:"tank",level_m:77,diameter_m:3.25};
  network.nodes.find(n => n.id === 4).hydraulic = tank;
  await p.setInputFiles("#file-upload",{name:"tank.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await ready(p);
  await p.selectOption("#quick-select","node:4");
  await switchBoundary(p,"junction");
  assert.match(await p.innerText("#boundary-dialog"),/3.25 m diameter/);
  await p.fill(boundary,"0");
  await p.press(boundary,"Enter");
  await ready(p);
  assert.deepEqual(node(await save(p),4).hydraulic,{kind:"junction",demand_m3_s:0});
  await switchBoundary(p,"tank","76.5");
  assert.deepEqual(node(await save(p),4).hydraulic,{...tank,level_m:76.5});
  for (const expected of [{kind:"junction",demand_m3_s:0},tank]) {
    await p.click("#btn-undo");
    await ready(p);
    assert.deepEqual(node(await save(p),4).hydraulic,expected);
  }
});
