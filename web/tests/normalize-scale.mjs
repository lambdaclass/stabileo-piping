// Optional public bundle replay. Run from web/ after build:wasm. See docs/PLANT_WORKBENCH.md.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {line} from "./pressure-wall-models.mjs";
import {initSync,evaluate_network_json} from "../src/wasm/piping_wasm.js";

const sha = v => createHash("sha256").update(v).digest("hex");
const {values} = parseArgs({options:{
  before:{type:"string"}, memory:{type:"boolean"}, reverse:{type:"boolean"}, worker:{type:"string"},
  "timeout-ms":{type:"string",default:"30000"},
}});
const current = fileURLToPath(new URL("../src/types.ts",import.meta.url));
const timeout = Number(values["timeout-ms"]);
assert.ok(Number.isInteger(timeout) && timeout > 0 && timeout <= 180000);
const options = JSON.stringify({maxStressRatio:.9,maxVelocityMS:3,minPressurePa:0,minClearanceM:.05,
  requireNpshPositive:true,hydraulicOptions:{includeLossDetails:true,useFluidProperties:false}});
const size = [640,1800,3200];

if (values.worker) {
  const runs = Number(values.worker);
  assert.ok(size.includes(runs));
  const types = values.before ? resolve(values.before) : current;
  const {normalizeBundle} = await import(pathToFileURL(types).href);
  const bytes = readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url));
  const wasm = initSync({module:bytes});
  const model = JSON.stringify(line(runs,8));
  const raw = JSON.parse(evaluate_network_json(model,options));
  assert.equal(raw.status,"ok",raw.message);
  const data = raw.data;
  assert.equal(data.evaluation.hydraulics.edges.length,runs);
  assert.equal(data.evaluation.stress.edges.length,runs);
  // Keep the repeated serialization work out of the separate memory sweep.
  // Read the process high-water mark before the single final digest. Keep
  // both the input and the final result live across the last forced GC.
  const expected = values.memory ? null : sha(JSON.stringify(normalizeBundle(data)));
  if (values.memory) global.gc();
  let bundle;
  const initial=process.memoryUsage();
  const initialPeakKiB=process.resourceUsage().maxRSS;
  const timesMs = [];
  for(let i=0;i<25;i++) {
    const t=performance.now();
    bundle=normalizeBundle(data);
    const dt=performance.now()-t;
    if(i>=10) timesMs.push(dt);
    assert.equal(bundle.network.edges.length,runs);
    assert.equal(bundle.evaluation.hydraulics.pumps.length,0);
    if (expected) assert.equal(sha(JSON.stringify(bundle)),expected);
  }
  const maxRssKiB=process.resourceUsage().maxRSS;
  if (values.memory) global.gc();
  const final=process.memoryUsage();
  assert.equal(data.evaluation.hydraulics.edges.length,runs);
  console.log(JSON.stringify({runs,node:process.version,typesSha256:sha(readFileSync(types)),
    wasmSha256:sha(bytes),modelSha256:sha(model),resultSha256:expected ?? sha(JSON.stringify(bundle)),
    ...(values.memory ? {initialPeakKiB,retainedHeapBytes:final.heapUsed-initial.heapUsed}
                      : {medianMs:timesMs.toSorted((a,b)=>a-b)[7],timesMs}),
    rssBefore:initial.rss,maxRssKiB,wasmBytes:wasm.memory.buffer.byteLength}));
} else {
  const builds=values.before?["before","current"]:["current"];
  if(values.reverse) { builds.reverse(); size.reverse(); }
  for(const runs of size) {
    let previous;
    for(const build of builds) {
      const args=[fileURLToPath(import.meta.url),"--worker",String(runs)];
      if(values.memory) { args.unshift("--expose-gc"); args.push("--memory"); }
      if(build==="before") args.push("--before",values.before);
      const child=spawnSync(process.execPath,args,{timeout,encoding:"utf8"});
      if(child.error?.code==="ETIMEDOUT") throw Error(build+" "+runs+" exceeded "+timeout+" ms");
      if(child.error) throw child.error;
      assert.equal(child.status,0,child.stderr);
      const row=JSON.parse(child.stdout);
      if(previous) for(const key of ["modelSha256","wasmSha256","resultSha256"]) {
        assert.equal(row[key],previous[key],key+" differs at "+runs+" pipes");
      }
      console.log(JSON.stringify({build,...row}));
      previous=row;
    }
  }
}
