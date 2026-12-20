// Optional end-to-end timing probe. Run separately on a built workbench.
// Frame intervals include software rendering, other processes and UI updates.
import test from "node:test";
import assert from "node:assert/strict";
import {open, download} from "./workbench.mjs";
import {header, line} from "./pressure-wall-models.mjs";

for (const [name,network,elements] of [
  ["inclined",line(24,8,true),320],
  ["header",header(8),180],
]) test("3D workbench under load · "+name,async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1440,height:1080});
  await p.setInputFiles("#file-upload",{name:name+".json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel=p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByLabel("Steps per leg").selectOption("32");
  await panel.getByLabel("Cycle count").selectOption("4");
  await panel.getByLabel("3D wall contact").check();
  if(name==="header") await panel.getByLabel("Wall tee model").selectOption("rigid");
  const study=panel.locator(".wall-contact");
  const run=panel.getByRole("button",{name:"Run pressure cycle"});
  const runs=[];
  for(let trial=0;trial<3;trial++) {
    await p.click('[data-preset="plant"]');
    const stats=await run.evaluate(button=>new Promise((resolve,reject)=>{
      const start=performance.now();
      let last=start, maxGapMs=0, frames=0, views=0;
      button.click();
      function tick() {
        const now=performance.now();
        maxGapMs=Math.max(maxGapMs,now-last);
        last=now;
        frames++;
        const elapsed=now-start;
        if(document.querySelector(".wall-contact")) {
          resolve({elapsed,maxGapMs,frames,views});
          return;
        }
        if(elapsed>60000) return reject(new Error("Wall history did not render"));
        if(elapsed>250*(views+1)) {
          const view=["top","iso","front","plant"][views++%4];
          document.querySelector('[data-preset="'+view+'"]').click();
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }));
    assert.ok(stats.views>0);
    assert.equal(await study.getByLabel("Wall step").getAttribute("max"),"256");
    runs.push(stats);
  }
  const data=JSON.parse(await download(p,()=>panel.getByText("Export JSON",{exact:true}).click()));
  assert.equal(data.wallContactStudy.elements,elements);
  assert.equal(data.wallContactStudy.adaptive.steps.length,257);
  for(const s of data.wallContactStudy.adaptive.steps) assert.equal(s.contacts.length,8);
  t.diagnostic(JSON.stringify({name,medianMs:runs.map(r=>r.elapsed).sort((a,b)=>a-b)[1],runs}));
});
