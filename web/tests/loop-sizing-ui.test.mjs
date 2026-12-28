import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {open,save} from "./workbench.mjs";

const shots = process.env.LOOP_SHOTS;
const {network: original} = JSON.parse(await readFile(new URL("../../docs/examples/rotation-bend.json",import.meta.url)));
async function runLoop(page,network) {
  await page.setInputFiles("#file-upload",{name:"line.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const before = await save(page);
  const undo = await page.isDisabled("#btn-undo");
  await page.locator('#project-tree [data-edge="1"]').click();
  await page.selectOption("#ed-loop-side","0,0,1");
  await page.click("#btn-ed-add-loop");
  return {before,undo};
}

for (const held of [true,false]) test("U-loop leaves the current line and history intact when "+(held ? "a radius is ignored" : "no loop is needed"),async t=>{
  const page = await open(t);
  await page.setViewportSize({width:1536,height:1000});
  const network = structuredClone(original);
  if (!held) delete network.edges[1].kind.bend_radius_m;
  const {before,undo} = await runLoop(page,network);
  const toast = page.locator(".toast").filter({hasText:"Line unchanged"});
  await toast.waitFor();
  assert.match(await toast.innerText(),held ? /ignored bend radii at N3/ : /no expansion loop needed/);
  assert.equal(await page.locator(".toast").filter({hasText:"U-Loop Added"}).count(),0);
  assert.equal(await page.inputValue("#ed-loop-side"),"0,0,1");
  assert.equal(await page.isDisabled("#btn-undo"),undo);
  if (shots && held) await page.screenshot({path:join(shots,"unchanged.png")});
  if (held) {
    await page.evaluate(() => document.querySelector("#btn-optimize-dn").click());
    await page.locator(".toast").filter({hasText:"Diameters unchanged"}).filter({hasText:"N3"}).waitFor();
    assert.equal(await page.inputValue("#ed-loop-side"),"0,0,1");
    assert.equal(await page.isDisabled("#btn-undo"),undo);
  }
  const after = await save(page);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
});

test("adding a real loop replaces one run with five and undo restores the original network",async t=>{
  const page = await open(t);
  const network = structuredClone(original);
  network.name = "Hot anchored line";
  network.nodes.pop();
  network.edges.pop();
  network.nodes[0].position = [0,0,5];
  network.nodes[1].position = [12,0,5];
  network.nodes[1].support = {kind:"anchor"};
  network.nodes[0].hydraulic.total_head_m = 120;
  network.nodes[1].hydraulic.demand_m3_s = 0.01;
  network.stressData = {};
  Object.assign(network.conditions[0],{temperatureC:250,pressurePa:1e6,cycles:7000});
  delete network.edges[0].kind.bend_radius_m;
  const {before} = await runLoop(page,network);
  await page.locator(".toast").filter({hasText:"U-Loop Added"}).waitFor();
  const after = await save(page);
  assert.equal(after.network.edges.length,5);
  assert.equal(after.network.nodes.length,6);
  assert.ok(!after.evaluation.stress.ignoredBendNodes?.length);
  assert.ok(after.evaluation.stress.maxRatio < before.evaluation.stress.maxRatio);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.deepEqual((await save(page)).network,before.network);
});
