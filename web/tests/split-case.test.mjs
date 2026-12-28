import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";
import { normalizeBundle } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { restorePumpDeclarations } from "../src/pump-declaration.ts";
import { splitCaseIssue } from "../src/split-case.ts";

const model = (key = "cooling-water-p101") => normalizeBundle(JSON.parse(
  readFileSync("../docs/examples/"+key+".json","utf8"))).network;
const pump = n => n.edges.find(e => e.kind.kind === "pump");

test("double suction stays separate from calculation and attaches only to the same oriented pump", () => {
  const original = model(), network = structuredClone(original);
  pump(network).pumpDrawing = "doubleSuction";
  assert.deepEqual(toWasmNetwork(network), toWasmNetwork(original));
  assert.equal(pump(normalizeBundle({network}).network).pumpDrawing,"doubleSuction");
  const bad = structuredClone(network);
  bad.edges[0].pumpDrawing = "doubleSuction";
  assert.throws(() => normalizeBundle({network:bad}),/non-pump/);
  for(const change of [
    p=>p.pumpDrawing="other", p=>p.verticalPump={family:"OH3",mounting:"anchored",steelCasing:true}
  ]) {
    const invalid = structuredClone(network);
    change(pump(invalid));
    assert.throws(() => normalizeBundle({network:invalid}),/double-suction/);
    assert.throws(() => restorePumpDeclarations(invalid.edges,structuredClone(original)));
  }
  const reversed = structuredClone(original);
  const port = pump(reversed);
  [port.from,port.to]=[port.to,port.from];
  assert.throws(()=>restorePumpDeclarations(network.edges,reversed),/oriented/);
});

test("opposite connected side faces stay qualified under rigid rotation, translation and reversal", () => {
  for(const key of ["cooling-water-p101","cooling-water-straight"]) {
    const n = model(key);
    const p = pump(n);
    const frame = n.stressData.pumps[p.id];
    assert.equal(splitCaseIssue(n,p),undefined);
    const turn = ([x,y,z]) => [.8*x-.6*y+10,.6*x+.8*y-8,z+1];
    n.nodes.forEach(node => node.position = turn(node.position));
    frame.centerM = turn(frame.centerM);
    frame.shaftAxis = [-.6,.8,0];
    assert.equal(splitCaseIssue(n,p),undefined);
    [p.from,p.to] = [p.to,p.from];
    assert.equal(splitCaseIssue(n,p),undefined);
    for(const shaftAxis of [undefined,[0,0,1],[1,0,0],[0,0,0],[-.6,.8,1e-10]])
      assert.ok(splitCaseIssue(n,p,{...frame,shaftAxis}));
    assert.ok(splitCaseIssue(n,p,{...frame,centerM:[0,0,0]}));
    n.edges.push({id:198,from:p.to,to:1,kind:{kind:"pipe"}});
    assert.match(splitCaseIssue(n,p),/one outward pipe/);
  }
  const twin = model("twin-pump-station");
  assert.ok(splitCaseIssue(twin,pump(twin)));
});

const ready = p => p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
async function capture(p,name) {
  if (!process.env.CASING_SHOTS) return;
  await p.waitForSelector("#toast-stack .toast",{state:"detached"});
  await p.mouse.move(10,10);
  await p.waitForTimeout(650);
  await p.screenshot({path:process.env.CASING_SHOTS+"/"+name+".png"});
}

test("P-101 drawing changes alone, preserves the solved design and survives undo, redo and reopening", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1536,height:980});
  await p.setInputFiles("#file-upload","../docs/examples/cooling-water-p101.json");
  await p.locator("#network-title").filter({hasText:"Cooling water · P-101"}).waitFor();
  await ready(p);
  await p.selectOption("#quick-select","edge:18");
  const before = await save(p);
  await p.click("#btn-ed-installation");
  const dialog = p.locator(".pump-installation");
  const field = dialog.locator('[name="splitCase"]');
  const commit = dialog.locator("[type=submit]");
  assert.ok(await commit.isDisabled());
  await field.check();
  assert.ok(await commit.isEnabled());
  await dialog.locator('[name="axis"]').selectOption("vertical");
  assert.ok(await commit.isDisabled());
  assert.match(await dialog.innerText(),/horizontal shaft direction/);
  await dialog.locator('[name="axis"]').selectOption("horizontal");
  await capture(p,"setup");
  await commit.click();
  await ready(p);
  await p.click("#btn-inspect-casing");
  assert.ok(await p.getByText("Generic casing shown").isHidden());
  await capture(p,"drawing");
  await p.click("#toggle-focus");
  await capture(p,"detail");
  await p.click("#toggle-focus");
  const after = await save(p);
  const expected = structuredClone(before.network);
  pump(expected).pumpDrawing="doubleSuction";
  assert.deepEqual(after.network,expected);
  assert.deepEqual(after.evaluation,before.evaluation);
  assert.deepEqual(after.report,before.report);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network,before.network);
  await p.click("#btn-redo");
  await ready(p);
  assert.deepEqual((await save(p)).network,expected);
  after.network.name="Reopened P-101";
  await p.setInputFiles("#file-upload",{name:"p101.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(after))});
  await p.locator("#network-title").filter({hasText:"Reopened P-101"}).waitFor();
  await ready(p);
  await p.selectOption("#quick-select","edge:18");
  assert.equal(pump((await save(p)).network).pumpDrawing,"doubleSuction");
  await p.click("#btn-ed-installation");
  assert.ok(await field.isChecked());
  await field.uncheck();
  await commit.click();
  await ready(p);
  assert.equal(pump((await save(p)).network).pumpDrawing,undefined);
});

test("an incompatible layout keeps the generic drawing and the installation editor explains why",async t => {
  const p = await open(t);
  await p.setInputFiles("#file-upload","../docs/examples/twin-pump-station.json");
  await p.locator("#network-title").filter({hasText:"Twin pump station"}).waitFor();
  await ready(p);
  await p.selectOption("#quick-select","edge:4");
  await p.click("#btn-ed-installation");
  const dlg = p.locator(".pump-installation");
  await dlg.locator('[name="splitCase"]').check();
  assert.ok(await dlg.locator("[type=submit]").isDisabled());
  assert.match(await dlg.innerText(),/between the two flange faces/);
  await dlg.locator(".pi-cancel").click();
  assert.equal(pump((await save(p)).network).pumpDrawing,undefined);
});
