// Standalone Node simulation of the original event handler and the proposed worker.
import {Worker, parentPort} from "node:worker_threads";
import {readFileSync} from "node:fs";
import {performance} from "node:perf_hooks";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {engine} from "../src/engine.ts";
import {initSync} from "../src/wasm/piping_wasm.js";
import {line} from "./pressure-wall-models.mjs";
import {readBaseline,compare} from "../src/revision-input.ts";
import {readProjectBundle} from "../src/types.ts";

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
if(parentPort){
  globalThis.self={postMessage:data=>parentPort.postMessage(data)};
  await import("../src/revision-comparison.worker.ts");
  parentPort.once("message",data=>self.onmessage({data}));
} else {
  const n=Number(process.argv[2]||120);
  assert.ok([24,120,200,240,640].includes(n));
  await engine.init();
  const wire=line(n,8);
  const input=readProjectBundle({network:wire}).network;
  const original=(await engine.evaluate(input)).bundle;
  const current=structuredClone(input);
  current.conditions[1].temperatureC=40;
  const text=JSON.stringify({...original,network:wire},null,2);
  const request={fromHistory:false,current,view:"results",text};
  const sync=async()=>{
    const baseline=readBaseline(text);
    const changes=compare(baseline.network,current);
    const before=await engine.evaluateWireNetwork(baseline.wire,{
      hydraulicOptions:{useFluidProperties:!!baseline.network.fluid.propertyModel,includeLossDetails:true},
    });
    const after=await engine.evaluate(current);
    const readings=({network,evaluation})=>({network,evaluation});
    return {view:"results",before:readings(before.bundle),after:readings(after.bundle),changes};
  };
  const asyncWorker=()=>new Promise((resolve,reject)=>{
    const child=new Worker(new URL(import.meta.url));
    child.once("error",reject);
    child.once("message",({result,error})=>{
      child.terminate();
      if(error)reject(Error(error));else resolve(result);
    });
    child.postMessage(request);
  });
  const measure=async(fn)=>{
    await delay(10);
    const start=performance.now();
    let last=start, longest=0, ticks=0;
    const tick=()=>{const t=performance.now();longest=Math.max(longest,t-last);last=t;ticks++};
    const timer=setInterval(tick,5);
    try {
      const answer=await fn();
      tick();
      console.log(JSON.stringify({n,mode:fn.name,elapsedMs:+(last-start).toFixed(2),
        longestGapMs:+longest.toFixed(2),ticksDuringSolve:ticks-1}));
      return answer;
    } finally { clearInterval(timer); }
  };
  const a=await measure(sync);
  const b=await measure(asyncWorker);
  assert.deepEqual(b,a);
  console.log("Both normalized networks, complete evaluations and input changes match.");
}
