import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";
import { calculationNetwork, pumpDeclaration, restorePumpDeclarations } from "../src/pump-declaration.ts";
import { normalizeBundle } from "../src/types.ts";
import { toProjectNetwork, toWasmNetwork, PipingEngine } from "../src/engine.ts";
import { initSync } from "../src/wasm/piping_wasm.js";
import { relocate } from "../src/equipment-move.ts";

const example = () => JSON.parse(readFileSync("../docs/examples/cooling-water-p101.json", "utf8"));
const pump = n => n.edges.find(e => e.id === 18);
const declaration = {family:"OH3",mounting:"anchored",steelCasing:true};
const settled = p => p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
const shot = async (dlg, name) => {
  if (process.env.PUMP_SHOTS) await dlg.screenshot({path: process.env.PUMP_SHOTS + "/" + name + ".png"});
};

test("project metadata is excluded from calculation, restored by oriented pump identity and never carries a previous confirmation", () => {
  const n = normalizeBundle(example()).network;
  pump(n).verticalPump = declaration;
  assert.deepEqual(pump(toProjectNetwork(n)).verticalPump, declaration);
  assert.equal(pump(toWasmNetwork(n)).verticalPump, undefined);
  assert.equal(pump(calculationNetwork(toProjectNetwork(n))).verticalPump, undefined);
  assert.deepEqual(pump(normalizeBundle({network:n}).network).verticalPump, declaration);
  for (const value of [{...declaration,confirmed:true},null,{}, {...declaration,family:"OH2"},{...declaration,steelCasing:false},
      {...declaration,mounting:"pipingOnly"}]) assert.throws(()=>pumpDeclaration(value));
  for (const change of [
    t => t.edges.push(pump(t)), t => pump(t).id++, t => pump(t).kind.kind="valve",
    t => Object.assign(pump(t), {from:20,to:19}),
  ]) {
    const target = structuredClone(n);
    change(target);
    assert.throws(() => restorePumpDeclarations(n.edges,target));
  }
  assert.equal(pump(n).verticalPump,declaration);
});

test("a stored vertical declaration survives imported project, equipment relocation and a second fluid solve", async () => {
  initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
  const engine = new PipingEngine();
  await engine.init();
  const doc = example();
  doc.network.stressData.pumps[18].shaftAxis = [0,0,-2];
  pump(doc.network).verticalPump = declaration;
  const {bundle} = await engine.importText(JSON.stringify(doc));
  assert.deepEqual(pump(bundle.network).verticalPump,declaration);
  const moved = relocate(bundle.network,18,[.1,0,0],.35);
  const network = moved.network;
  const resolved = (await engine.evaluateStored(network)).bundle.network;
  assert.deepEqual(pump(resolved).verticalPump,declaration);
  assert.deepEqual(resolved.stressData.pumps[18],{shaftAxis:[0,0,-2],centerM:[4.6,0,1.1]});
  assert.equal(bundle.network.stressData.pumps[18].centerM[0],4.5);
});

test("edit shaft, nozzles and reviewed equipment as one undo and reconfirm faces after reopening", async t => {
  const p=await open(t);
  await p.setViewportSize({width:1440,height:960});
  const upload = async doc => {
    await p.setInputFiles("#file-upload",{name:"installation.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(doc))});
    await p.waitForFunction(name => document.querySelector("#network-title").textContent===name,doc.network.name);
    await settled(p);
  };
  const doc=example();
  await upload(doc);
  await p.selectOption("#quick-select","edge:18");
  const before = await save(p);
  await p.click("#btn-ed-installation");
  const dlg=p.locator(".pump-installation");
  const field = name => dlg.locator('[name="'+name+'"]');
  const commit=dlg.locator("[type=submit]");
  assert.ok(await commit.isDisabled());
  await field("ShaftY").fill("0");
  assert.ok(await commit.isDisabled());
  assert.match(await dlg.innerText(), /nonzero/);
  await field("axis").selectOption("vertical");
  await field("remember").check();
  assert.ok(await commit.isDisabled());
  await field("family").selectOption("OH3");
  await field("mounting").selectOption("unanchored");
  await field("steel").check();
  assert.ok(await commit.isDisabled());
  assert.match(await dlg.innerText(), /two flexible/);
  await field("mounting").selectOption("anchored");
  await field("discharge").selectOption("125");
  assert.match(await dlg.innerText(), /Size change/);
  await field("discharge").selectOption("150");
  await field("suction").selectOption("150");
  await shot(dlg,"07-shaft-editor");
  await commit.click();
  await settled(p);
  const after=await save(p);
  const expected=structuredClone(before.network);
  expected.stressData.pumps[18].shaftAxis=[0,0,1];
  Object.assign(pump(expected).kind,{suction_dn:150,discharge_dn:150});
  pump(expected).verticalPump=declaration;
  assert.deepEqual(after.network,expected);
  await p.click("#btn-undo"); await settled(p);
  assert.deepEqual((await save(p)).network,before.network);
  await p.click("#btn-redo"); await settled(p);
  assert.deepEqual((await save(p)).network,expected);
  after.network.name+=" · reopened";
  await upload(after);
  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  const sheet = p.locator("#node-sheet");
  await sheet.getByLabel("N1 Tag", {exact:true}).fill("Inlet after review");
  await sheet.getByText("Apply & solve").click();
  await sheet.waitFor({state:"detached"});
  await settled(p);
  const afterWorker = (await save(p)).network;
  assert.deepEqual(pump(afterWorker), pump(expected));
  assert.equal(afterWorker.nodes.find(n=>n.id===1).name,"Inlet after review");
  await p.click('[data-workspace="results"]');
  await p.click('[data-result-grid="pumps"]');
  await p.getByRole("button",{name:"Review model pairs…"}).click();
  const review=p.locator(".vm-review");
  assert.equal(await review.locator("[name=family]").inputValue(),"OH3");
  assert.equal(await review.locator("[name=mounting]").inputValue(),"anchored");
  assert.ok(await review.locator("[name=steel]").isChecked());
  assert.ok(!await review.locator("[name=confirmed]").isChecked());
  assert.ok(await review.locator(".vp-export").isHidden());
  await shot(review,"08-reopened-review");
  await review.locator("[name=confirmed]").check();
  await review.locator("[type=submit]").click();
  assert.ok(await review.locator(".vp-export").isVisible());
});
