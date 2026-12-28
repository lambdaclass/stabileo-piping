import test from "node:test";
import assert from "node:assert/strict";
import { runOffset, sameOffset } from "../src/run-offset.ts";
import { open, save } from "./workbench.mjs";

test("Only shorten subtraction noise that reproduces an endpoint and remains a no-op",()=>{
  for (const [a,b,value] of [
    [0,0,"0.000"], [0,0.24,"0.240"], [0.6,1.1,"0.500"], [1.1,0.6,"-0.500"],
    [100,100.1,"0.100"], [-100,-100.1,"-0.100"], [1.5,1.5004,String(1.5004-1.5)],
    [0,1e-17,"1e-17"], [0,-1e-17,"-1e-17"], [0,0.5000000000000001,"0.5000000000000001"],
    [0,0.0005,"0.0005"], [1e9,1e9+0.1,String((1e9+0.1)-1e9)]
  ]) {
    const d = b-a, offset = runOffset(a,b);
    assert.equal(offset.value,value);
    assert.ok(sameOffset(Number(value)-d));
    assert.equal(offset.title,Number(value)===d ? "" : "Unrounded offset " + d + " m");
  }
  assert.ok(!sameOffset(1e-9) && !sameOffset(-1e-9));
});

test("Cooling water E3 keeps its exact endpoints on re-entry, invalid input and undo", async t=>{
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1460,height:940});
  await p.setInputFiles("#file-upload","../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(()=>document.querySelector('#network-title').textContent.startsWith("Cooling water"));
  await p.click("#pipe-stress");
  const before = await save(p);
  const dx = p.locator('#line-table [data-edge="3"][data-edit=x]');
  const check = async () => {
    assert.equal(await dx.inputValue(),"0.500");
    assert.equal(await dx.getAttribute("title"),"Unrounded offset 0.5000000000000001 m");
    assert.ok(await p.isDisabled("#btn-undo"));
    assert.ok(await p.isEnabled("#btn-export-md"));
  };
  await check();
  for(const text of ["0,5","abc","0.5000000000000001"]) {
    await dx.fill(text);
    await dx.press("Enter");
    await check();
  }
  const saved = await save(p);
  assert.deepEqual(saved.network,before.network);
  assert.deepEqual(saved.evaluation,before.evaluation);
  await dx.fill("0,50025");
  await dx.press("Enter");
  await p.waitForSelector("#btn-undo:enabled",{state:"attached"});
  const changed = await save(p);
  const x = id => changed.network.nodes.find(n=>n.id===id).position[0];
  assert.equal(Number(await dx.inputValue()),x(4)-x(3));
  assert.ok(Math.abs((x(4)-x(3))-0.50025)<1e-14);
  assert.equal(await dx.getAttribute("title"),"");
  await p.click('[data-workspace="model"]');
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  await check();
  assert.deepEqual((await save(p)).network,before.network);
});
