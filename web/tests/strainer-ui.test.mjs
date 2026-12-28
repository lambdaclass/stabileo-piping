import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { open, save } from "./workbench.mjs";

const example = () => JSON.parse(readFileSync("../docs/examples/cooling-water-straight.json", "utf8"));
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state:"attached" });
const fit = doc => doc.network.edges.find(e=>e.id===1).strainer;
async function load(p,doc) {
  await p.setInputFiles("#file-upload",{name:"suction.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(doc))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,doc.network.name);
  await ready(p);
  await p.selectOption("#quick-select","edge:1");
}
async function shot(p,name) {
  if (!process.env.STRAINER_SHOTS) return;
  await p.waitForFunction(() => !document.querySelector("#toast-stack .toast"), undefined, {timeout:7000});
  await p.waitForTimeout(600);
  await p.screenshot({path:process.env.STRAINER_SHOTS+"/"+name+".png"});
}
async function page(t,doc) {
  const p=await open(t);
  await p.setViewportSize({width:1540,height:990});
  await load(p,doc);
  return p;
}
const edit = p => p.click("#btn-ed-strainer");
const commit = async p => {
  await p.click("#strainer [type=submit]");
  await ready(p);
};
test("preview Y and basket, edit roll by keyboard, persist one drawing and undo without changing hydraulic inputs", async t=>{
  const p=await page(t,example());
  const before=await save(p);
  await edit(p);
  const dialog=p.locator("#strainer");
  const ok=dialog.locator("[type=submit]");
  assert.match(await dialog.innerText(),/Matches steady flow/);
  await shot(p,"03-y");
  await dialog.locator('[name=projectionMm]').fill("150");
  assert.ok(await ok.isDisabled());
  assert.match(await dialog.innerText(),/cover|cap/i);
  await dialog.locator('[name=projectionMm]').fill("350");
  await dialog.locator('[name=flow]').selectOption("reverse");
  assert.ok(await ok.isDisabled());
  await dialog.locator('[name=review]').check();
  assert.ok(await ok.isEnabled());
  await dialog.locator('[name=rollDeg]').press("ArrowUp");
  assert.ok(await ok.isDisabled());
  await p.keyboard.press("Escape");
  assert.deepEqual((await save(p)).network,before.network);
  await edit(p);
  await commit(p);
  const installed=await save(p);
  assert.equal(fit(installed).kind,"y");
  const reference=structuredClone(installed.network);
  delete reference.edges.find(e=>e.id===1).strainer;
  assert.deepEqual(reference,before.network);
  assert.deepEqual(installed.evaluation.hydraulics,before.evaluation.hydraulics);
  assert.ok(await p.isDisabled("#btn-ed-split"));
  assert.ok(await p.isDisabled("#ed-e-dn"));
  const gridDN=p.locator('[data-edit="dn"][data-edge="1"]');
  assert.ok(await gridDN.isDisabled());
  await gridDN.evaluate(el => {
    el.value="100";
    el.dispatchEvent(new Event("change",{bubbles:true}));
  });
  assert.deepEqual((await save(p)).network,installed.network);
  await edit(p);
  await p.click('[data-family=basket]');
  await p.fill('#strainer [name=branchDiaMm]',"216");
  await p.fill('#strainer [name=projectionMm]',"285");
  await p.fill('#strainer [name=pullMm]',"420");
  await shot(p,"04-basket");
  await commit(p);
  const basket=await save(p);
  assert.equal(fit(basket).kind,"basket");
  await p.click("#btn-undo"); await ready(p);
  assert.deepEqual(fit(await save(p)),fit(installed));
  await p.click("#btn-redo"); await ready(p);
  assert.deepEqual(fit(await save(p)),fit(basket));
  basket.network.name+=" · Reopened";
  await load(p,basket);
  assert.deepEqual(fit(await save(p)),fit(basket));
  await edit(p);
  await p.click("#strainer .btn-danger");
  await ready(p);
  assert.equal(fit(await save(p)),undefined);
  assert.ok(await p.isEnabled("#btn-ed-split"));
});

test("an obstruction on the removal path is reported and rolling the cover moves that path",async t=>{
  const doc=example();
  doc.network.obstacles=[{id:"rack",name:"Service platform",min:[1,-.23,1.7],max:[1.52,.23,1.82],marginM:.02}];
  const p=await page(t,doc);
  await edit(p);
  await p.click('[data-family=basket]');
  await p.fill('#strainer [name=branchDiaMm]',"205");
  assert.match(await p.innerText(".stn-access"),/Service platform/);
  assert.ok(await p.isDisabled("#strainer [type=submit]"));
  await shot(p,"05-obstruction");
  await p.fill('#strainer [name=rollDeg]',"90");
  assert.doesNotMatch(await p.innerText(".stn-access"),/Service platform/);
  assert.ok(await p.isEnabled("#strainer [type=submit]"));
  await shot(p,"06-rolled");
  await commit(p);
  assert.equal(fit(await save(p)).rollDeg,90);
});

test("zoom to a fitted run and pick its basket above the pipe centreline", async t => {
  const doc = example();
  doc.network.edges.find(e => e.id === 1).strainer = {
    kind:"basket", flow:"forward", lengthMm:450, bodyDiaMm:250, branchDiaMm:216,
    projectionMm:400, pullMm:450, rollDeg:0,
  };
  const p = await page(t,doc);
  await p.locator('[data-preset=front]').first().evaluate(b=>b.click());
  await p.waitForTimeout(550);
  await p.locator("#btn-zoom-selection").evaluate(b=>b.click());
  await p.waitForTimeout(550);
  const rect = await p.locator("#viewport-stage canvas").first().boundingBox();
  await p.mouse.click(rect.x + rect.width*.15,rect.y + rect.height*.2);
  assert.notEqual(await p.inputValue("#quick-select"),"edge:1");
  await shot(p,"07-installed");
  await p.waitForTimeout(500);
  const expanded = await p.locator("#viewport-stage canvas").first().boundingBox();
  await p.mouse.click(expanded.x + expanded.width*.5,expanded.y + expanded.height*.33);
  await p.waitForFunction(()=>document.querySelector("#quick-select").value==="edge:1", undefined, {timeout:3000});
  assert.equal(await p.innerText("#btn-ed-strainer"),"Basket strainer…");
});
