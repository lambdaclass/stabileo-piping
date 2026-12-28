import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const fields = p => Promise.all(["from-node", "dn", "schedule"].map(key => p.inputValue("#add-" + key)));

async function append(t) {
  const p = await open(t);
  await p.setViewportSize({ width: 1480, height: 950 });
  await p.setInputFiles("#file-upload", "../docs/examples/pressure-tee.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Pressure tee"));
  await ready(p);
  const before = (await save(p)).network;
  await p.click("#pipe-stress");
  await p.click("[data-invoke=btn-add-pipe]");
  await p.selectOption("#add-from-node", "4");
  assert.deepEqual(await fields(p), ["4", "150", "40"]);
  await p.fill("#add-dx", "0");
  await p.fill("#add-dy", "2");
  await p.selectOption("#add-dn", "100");
  await p.selectOption("#add-schedule", "80");
  await p.click("#add-pipe-form [type=submit]");
  await ready(p);
  assert.deepEqual(await fields(p), ["5", "100", "80"]);
  return { p, before };
}

test("Undo of Add pipe resumes at the original outlet and Enter retries the same leg", async t => {
  const { p } = await append(t);
  // No intervening clicks. The next ΔX has focus with no edit yet.
  await p.keyboard.press("Control+z");
  await p.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await ready(p);
  const restored = await fields(p);
  if (process.env.APPEND_SHOTS) {
    await p.mouse.move(0,0);
    await p.locator("#add-pipe-tool").screenshot({path:process.env.APPEND_SHOTS+"/origin.png"});
  }
  await p.keyboard.press("Enter");
  await ready(p);
  const { network } = await save(p);
  const edge = network.edges.find(e => e.id === 4);
  const outlet = network.nodes.find(n => n.id === 5);
  const branch = network.nodes.find(n => n.id === 4);
  assert.deepEqual({
    restored, leg: [edge.from, edge.to, edge.kind.dn, edge.kind.schedule],
    position: outlet.position, demands: [branch.hydraulic.demand_m3_s, outlet.hydraulic.demand_m3_s],
  }, {
    restored: ["4", "100", "80"], leg: [4, 5, 100, "80"],
    position: [1, 3, 0], demands: [0, 0.001],
  });
});

test("Undo of Add pipe keeps a manually chosen starting node that still exists", async t => {
  const { p, before } = await append(t);
  await p.selectOption("#add-from-node", "3");
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await ready(p);
  assert.deepEqual(await fields(p), ["3", "150", "40"]);
  assert.deepEqual((await save(p)).network, before);
});

test("Two extensions restore their own starting points on undo and redo", async t => {
  const {p,before} = await append(t);
  const first = (await save(p)).network;
  await p.fill("#add-dy", "1");
  await p.click("#add-pipe-form [type=submit]");
  await ready(p);
  const second = (await save(p)).network;
  assert.equal(second.edges.at(-1).from, 5);
  for (const [action, node, expected] of [
    ["undo", "5", first], ["undo", "4", before], ["redo", "5", first], ["redo", "6", second],
  ]) {
    await p.click("#btn-" + action);
    await ready(p);
    assert.deepEqual(await fields(p), [node, "100", "80"]);
    assert.deepEqual((await save(p)).network,expected);
  }
});

test("Reloaded inputs do not invent a new origin from the first node", async t => {
  const {p,before} = await append(t);
  await p.reload();
  await p.waitForSelector("#btn-undo:enabled");
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  await p.click("#pipe-stress");
  await p.click("[data-invoke=btn-add-pipe]");
  assert.equal(await p.inputValue("#add-from-node"), "");
  await p.click("#add-pipe-form [type=submit]");
  assert.ok(await p.locator("#add-from-node").evaluate(e=>e.validity.valueMissing));
  assert.deepEqual((await save(p)).network,before);
  assert.ok(await p.isEnabled("#btn-redo"));
});

test("Switching to a new project clears even an existing node number", async t => {
  const {p} = await append(t);
  await p.selectOption("#add-from-node","3");
  await p.setInputFiles("#file-upload", "../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(()=>document.querySelector('#network-title').textContent.startsWith("Cooling water"));
  assert.equal(await p.inputValue("#add-from-node"),"");
  assert.ok(await p.locator('#add-from-node option[value="3"]').count());
});
