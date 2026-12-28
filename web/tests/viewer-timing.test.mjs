import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { NavigationWindow } from "../src/viewer-timing.ts";

test("navigation timing ignores idle spans and non-monotonic readings", () => {
  const w = new NavigationWindow();
  assert.equal(w.summary(), undefined);
  for (const [t,changed] of [[1,true],[4,true],[8,false],[3000,true],[3010,true],
    [3010,true],[3000,true],[NaN,true],[4000,true],[4012,true],[4023,true]]) w.push(t,changed);
  assert.deepEqual(w.intervals,[3,10,12,11]);
  assert.deepEqual(w.summary(), {count:4, median:10.5, p95:12});
});

test("the rolling window keeps 120 intervals and uses the nearest-rank p95", () => {
  const w = new NavigationWindow();
  let t = 0;
  w.push(t,true);
  w.push(t+=9000,true);
  for(let i=1;i<=120;i++) w.push(t+=i,true);
  assert.deepEqual(w.summary(), {count:120, median:60.5, p95:114});
});

test("measure actual zoom intervals, pause at rest, reset and close without model changes", async t => {
  const p=await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width:1540,height:980});
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station]");
  await p.waitForFunction(() => document.querySelector("[data-example=industrial-station]").ariaPressed === "true");
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  const original=await save(p);
  assert.ok(await p.isHidden("#nav-timing"));
  await p.click("#display-menu summary");
  await p.check("[data-display=ambientOcclusion]");
  await p.check("#show-nav-timing");
  await p.click("#display-menu summary");
  await p.waitForSelector("#viewport-stage[data-occlusion-state=active]");
  const box=p.locator("#nav-timing");
  const reset=box.getByRole("button",{name:"Reset navigation timing"});
  await reset.click();
  assert.equal(await box.locator("small").innerText(), "Orbit, pan or zoom");
  await p.evaluate(async () => {
    const canvas=document.querySelector("#viewport-stage canvas");
    const r=canvas.getBoundingClientRect();
    for(let i=0;i<16;i++) {
      canvas.dispatchEvent(new WheelEvent("wheel", {
        clientX:r.x+r.width*.5, clientY:r.y+r.height*.5, deltaY:-24, cancelable:true
      }));
      await new Promise(requestAnimationFrame);
    }
  });
  await p.waitForSelector("#viewport-stage[data-occlusion-state=active]");
  await p.waitForFunction(()=>document.querySelector("#nav-timing small").textContent==="15 intervals");
  const timing=await box.locator("b").allTextContents();
  assert.ok(Number(timing[0])>0 && Number(timing[1])>=Number(timing[0]));
  assert.equal(await box.locator("span").innerText(),"AO active");
  await p.evaluate(async () => {for(let i=0;i<3;i++) await new Promise(requestAnimationFrame);});
  assert.equal(await box.locator("small").innerText(),"15 intervals");
  if(process.env.NAV_SHOTS) {
    await p.mouse.move(2,2);
    await p.locator(".model-frame").screenshot({path:process.env.NAV_SHOTS+"/timing.png"});
    await box.screenshot({path:process.env.NAV_SHOTS+"/meter.png"});
  }
  await reset.click();
  assert.equal(await box.locator("small").innerText(), "Orbit, pan or zoom");
  await box.getByRole("button",{name:"Close navigation timing"}).click();
  assert.ok(await box.isHidden());
  assert.equal(await p.isChecked("#show-nav-timing"),false);
  assert.deepEqual(await save(p),original);
});
