import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const field = (p, id) => p.locator(`#line-table [data-edit="x"][data-edge="${id}"]`);
const pump = net => net.stressData.pumps[18];

async function fixture(t) {
  const p = await open(t);
  await p.setViewportSize({ width: 1536, height: 980 });
  await p.setInputFiles("#file-upload", "../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="runs"]');
  const { network } = await save(p);
  assert.deepEqual(pump(network).centerM, [4.5, 0, 1.1]);
  assert.deepEqual(pump(network).shaftAxis, [0, 1, 0]);
  const edge = network.edges.find(e => e.id === 18);
  assert.deepEqual([edge.kind.kind, edge.from, edge.to], ["pump", 19, 20]);
  return { p, network };
}

async function edit(p, id, from, to) {
  const cell = field(p, id);
  assert.ok(Math.abs(Number(await cell.inputValue()) - from) < 1e-10);
  await cell.fill(String(to));
  await cell.press("Enter");
  await ready(p);
  return save(p);
}

function checkFrame(project, center) {
  const declared = pump(project.network);
  const checks = project.evaluation.stress.pumpChecks.filter(c => c.edgeId === 18);
  assert.equal(checks.length, 1);
  for (const frame of [declared, checks[0]]) {
    assert.deepEqual(frame.centerM, center);
    assert.deepEqual(frame.shaftAxis, [0, 1, 0]);
  }
}

// P-101 is between N19 and N20. Its discharge line E19 feeds N8 through N18.
function checkNodes(original, edited, movesPump) {
  assert.equal(edited.nodes.length, original.nodes.length);
  for (const node of original.nodes) {
    const moved = node.id >= 8 && (movesPump || node.id <= 18);
    const next = edited.nodes.find(n => n.id === node.id);
    const [x, y, z] = node.position;
    assert.ok(Math.abs(next.position[0] - x - (moved ? 0.6 : 0)) < 1e-10, "X at N" + node.id);
    assert.deepEqual(next.position.slice(1), [y, z]);
    assert.deepEqual({ ...next, position: node.position }, node);
  }
  assert.deepEqual(edited.edges, original.edges);
}

test("E7 ΔX translates both P-101 flanges and the declared and solved centre together", async t => {
  const { p, network } = await fixture(t);
  const after = await edit(p, 7, 1.05, 1.65);
  checkNodes(network, after.network, true);
  checkFrame(after, [5.1, 0, 1.1]);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await ready(p);
  assert.deepEqual((await save(p)).network, network);
  await p.click("#btn-redo");
  await ready(p);
  const restored = await save(p);
  assert.deepEqual(restored.network, after.network);
  checkFrame(restored, [5.1, 0, 1.1]);
});

test("E18 ΔX cannot move only the discharge flange of P-101", async t => {
  const { p, network } = await fixture(t);
  const original = await field(p, 18).inputValue();
  const undo = await p.getAttribute("#btn-undo", "title");
  const after = await edit(p, 18, 0.9, 1.5);
  assert.equal(after.network.nodes.find(n => n.id === 20).position[0], 4.95);
  assert.deepEqual(after.network, network);
  assert.equal(await field(p, 18).inputValue(), original);
  assert.match(await p.innerText("#toast-stack"), /pump|move equipment|P-101/i);
  assert.equal(await p.getAttribute("#btn-undo", "title"), undo);
  checkFrame(after, [4.5, 0, 1.1]);
});

test("E19 ΔX translates the discharge line only and leaves P-101 untouched", async t => {
  const { p, network } = await fixture(t);
  const after = await edit(p, 19, 1.65, 2.25);
  checkNodes(network, after.network, false);
  assert.deepEqual(after.network.stressData, network.stressData);
  checkFrame(after, [4.5, 0, 1.1]);
});

test("point editors protect either flange and a two-row draft previews the centre before solve",async t => {
  const {p,network} = await fixture(t);
  await p.click('[data-line-grid="points"]');
  await p.selectOption("#quick-select","node:19");
  const point = '#points-table [data-point="19"][data-axis="0"]';
  for (const selector of [point,"#ed-n-x"]) {
    await p.fill(selector,"4.65");
    await p.press(selector,"Tab");
    assert.equal(Number(await p.inputValue(selector)),4.05);
    assert.deepEqual((await save(p)).network,network);
  }
  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  const sheet = p.locator("#node-sheet");
  const cell = id => sheet.getByLabel("N"+id+" X · m",{exact:true});
  const apply = sheet.getByRole("button",{name:"Apply & solve"});
  const snap = async name => {
    if (process.env.PUMP_SHOTS) await sheet.screenshot({path:process.env.PUMP_SHOTS+"/"+name+".png"});
  };
  await sheet.getByLabel("Filter nodes").fill("P-101");
  await cell(19).fill("4.65");
  assert.ok(await apply.isDisabled());
  assert.match(await sheet.innerText(),/Translate N19 and N20/);
  await snap("09-pump-position-hold");
  await cell(20).fill("5.55");
  assert.ok(await apply.isEnabled());
  assert.match(await sheet.innerText(),/Pump E18 centre · m.*4\.5.*5\.1/);
  await snap("10-pump-position-pair");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await ready(p);
  const project = await save(p);
  checkFrame(project,[5.1,0,1.1]);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network,network);
});
