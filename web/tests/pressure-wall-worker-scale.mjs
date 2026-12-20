// Used by pressure-wall-scale.mjs --worker. Exercise the bundled worker from
// a blank, locally fulfilled page without rendering the model or using a server.
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";

export async function measureWorker(cases, request) {
  const dir=resolve(process.env.PRESSURE_DIST ?? fileURLToPath(new URL("../dist",import.meta.url)),"assets");
  const asset = pattern => {
    const matches=readdirSync(dir).filter(name=>pattern.test(name));
    assert.equal(matches.length,1,"Run npm run build first");
    const url="/assets/"+matches[0];
    return {url,body:readFileSync(resolve(dir,matches[0]))};
  };
  const js=asset(/^structural-review\.worker-.*\.js$/);
  const wasm=asset(/^piping_wasm_bg-.*\.wasm$/);
  assert.deepEqual(wasm.body,readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url)),
    "Rebuild dist for the current WASM");
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    const origin="http://workbench.test";
    await page.route("**/*",route=>{
      const url=route.request().url();
      if(url===origin+"/") return route.fulfill({contentType:"text/html",body:"<!doctype html>"});
      if(url===origin+js.url) return route.fulfill({contentType:"text/javascript",body:js.body});
      if(url===origin+wasm.url) return route.fulfill({contentType:"application/wasm",body:wasm.body});
      return route.abort();
    });
    await page.goto(origin);
    const rows=[];
    for(const spec of cases) {
      const input=request(spec);
      const runs=[];
      for(let trial=0;trial<3;trial++) {
        const row=await page.evaluate(({input,url})=>new Promise((resolve,reject)=>{
          const start=performance.now();
          let last=start,frames=0,maxFrameGapMs=0;
          const tick=()=>{
            const now=performance.now();
            maxFrameGapMs=Math.max(maxFrameGapMs,now-last);
            last=now;
            frames++;
            frame=requestAnimationFrame(tick);
          };
          let frame=requestAnimationFrame(tick);
          const worker=new Worker(url,{type:"module"});
          const timeout=setTimeout(()=>{stop();reject(new Error("Timeout"));},90_000);
          function stop() {
            cancelAnimationFrame(frame);
            clearTimeout(timeout);
            worker.terminate();
          }
          worker.onerror=e=>{stop();reject(new Error(e.message));};
          worker.onmessage=({data:{pressure,error}})=>{
            const end=performance.now();
            const wall=pressure?.wallContactStudy;
            stop();
            resolve({ms:end-start,frames,maxFrameGapMs:Math.max(maxFrameGapMs,end-last),
              samples:pressure?.steps.length,elements:wall?.elements,solves:wall?.adaptive.solves,error});
          };
          worker.postMessage(input);
        }),{input,url:js.url});
        if(row.error) {
          assert.ok(spec.error,row.error);
          assert.match(row.error,spec.error);
          assert.equal(row.samples,undefined);
        } else {
          assert.ok(!spec.error);
          assert.equal(row.samples,2*input.stepsPerLeg*input.cycles+1);
          assert.equal(row.elements,spec.elements);
          assert.ok(row.frames>0);
        }
        runs.push(row);
      }
      rows.push({id:spec.id,medianMs:runs.map(r=>r.ms).sort((a,b)=>a-b)[1],runs});
    }
    return {browser:browser.version(),wasmSha256:createHash("sha256").update(wasm.body).digest("hex"),rows};
  } finally { await browser.close(); }
}
