// Optional probe for the JSON boundary. No third-party packages or browser.
// node web/tests/evaluation-wire-scale.mjs CONTROL [CANDIDATE] [--reverse] [--runs 640] [--repeats 5]
import {spawnSync} from "node:child_process";
import {strict as assert} from "node:assert";
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {createHash} from "node:crypto";
import {resolve,join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath,pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {line} from "./pressure-wall-models.mjs";

const {positionals,values}=parseArgs({allowPositionals:true, options:{
  runs:{type:"string"}, repeats:{type:"string", default:"5"}, reverse:{type:"boolean"},
  child:{type:"string"}, "timeout-ms":{type:"string",default:"120000"},
}});
assert.ok([1,2].includes(positionals.length),"provide one or two wasm-pack directories");
const timeout=Number(values["timeout-ms"]);
assert.ok(Number.isSafeInteger(timeout)&&timeout>0&&timeout<=300000);
const repeats=Number(values.repeats);
assert.ok(Number.isInteger(repeats)&&repeats>=1&&repeats<=15);
const models=values.runs?[Number(values.runs)]:[640,1800];
assert.ok(models.every(n=>[24,640,1800,3200].includes(n)));
const sha=x=>createHash('sha256').update(x).digest("hex");
const opts=JSON.stringify({maxStressRatio:.9,maxVelocityMS:3,minPressurePa:0,minClearanceM:.05,
  requireNpshPositive:true,hydraulicOptions:{includeLossDetails:true,useFluidProperties:false}});
function entries(x) {
  if(x===null||typeof x!=="object") return 0;
  let count=0;
  if(Array.isArray(x)) { for(const v of x) count+=entries(v); }
  else { for(const k of Object.keys(x)) count+=1+entries(x[k]); }
  return count;
}

if(values.child) {
  const runs=models[0];
  const path=resolve(positionals[0]);
  const {initSync,evaluate_network_json}=await import(pathToFileURL(join(path,"piping_wasm.js")).href);
  const bytes=readFileSync(join(path,"piping_wasm_bg.wasm"));
  const {memory}=initSync({module:bytes});
  const input=JSON.stringify(line(runs,8));
  const warm=evaluate_network_json(input,opts);
  const warmLinearBytes=memory.buffer.byteLength;
  const warmPeakKiB=process.resourceUsage().maxRSS;
  const timesMs=[];
  for(let i=0;i<repeats;i++){
    const start=performance.now();
    const result=evaluate_network_json(input,opts);
    const dt=performance.now()-start;
    timesMs.push(+dt.toFixed(2));
    assert.ok(result===warm,"the same module returned different bytes at iteration "+i);
  }
  // Capture peak RSS and linear memory before parsing, hashing or writing any response.
  const peakKiB=process.resourceUsage().maxRSS;
  const linearBytes=memory.buffer.byteLength;
  const result=JSON.parse(warm);
  assert.equal(result.status,"ok",result.message);
  const {network,evaluation,report}=result.data;
  assert.equal(network.edges.length,runs);
  assert.equal(evaluation.hydraulics.edges.length,runs);
  assert.equal(evaluation.stress.edges.length,runs);
  assert.equal(evaluation.stress.converged,true);
  assert.equal(evaluation.stress.conditionRanges.length,1);
  assert.ok(report.length>0);
  const ordered=timesMs.toSorted((a,b)=>a-b);
  const medianMs=(ordered[Math.floor((repeats-1)/2)]+ordered[Math.floor(repeats/2)])/2;
  writeFileSync(values.child,warm);
  console.log(JSON.stringify({node:process.version,runs,medianMs,timesMs,peakKiB,warmPeakKiB,linearBytes,
    warmLinearBytes,replyBytes:Buffer.byteLength(warm),networkFields:entries(network),
    evaluationFields:entries(evaluation),reportBytes:Buffer.byteLength(report),
    feasible:evaluation.feasible,inputSha256:sha(input),wasmSha256:sha(bytes),rawSha256:sha(warm)}));
} else {
  const temp=mkdtempSync(join(tmpdir(),"wire-eval-"));
  try {
    cases: for(const runs of models) {
      let baseline, previous;
      const order=positionals.map((_,j)=>j);
      if(values.reverse) order.reverse();
      for(const j of order) {
        const file=join(temp,String(j));
        const args=[fileURLToPath(import.meta.url),positionals[j],"--child",file,"--runs",String(runs),"--repeats",String(repeats)];
        const child=spawnSync(process.execPath,args,{encoding:"utf8",timeout,killSignal:"SIGKILL"});
        if(child.error?.code==="ETIMEDOUT"){
          console.error(JSON.stringify({status:"timeout",module:j?"candidate":"control",runs,repeats,timeoutMs:timeout}));
          process.exitCode=124;
          break cases;
        }
        if(child.error)throw child.error;
        assert.equal(child.status,0,child.stderr);
        const row=JSON.parse(child.stdout);
        const raw=readFileSync(file,"utf8");
        assert.equal(sha(raw),row.rawSha256);
        if(baseline){
          assert.equal(row.inputSha256,previous.inputSha256);
          // A different object property order is allowed only inside evaluation.
          const prefix='{"status":"ok","data":{"evaluation":';
          const suffix=',"network":';
          for(const r of [raw,baseline]) assert.ok(r.startsWith(prefix)&&r.lastIndexOf(suffix)>prefix.length);
          assert.ok(raw.slice(raw.lastIndexOf(suffix))===baseline.slice(baseline.lastIndexOf(suffix)),
            "network or Markdown changed");
          assert.equal(raw.length,baseline.length,"unexpected token count or spelling");
          const a=JSON.parse(raw), b=JSON.parse(baseline);
          assert.deepStrictEqual(a,b,"different full response");
          // Project records bind the parsed data, including the exact report.
          // Reopen a record with the other module's evaluation after timing.
          const {calculatedFile,checkRecord}=await import("../src/calculation-record.ts");
          const project=JSON.parse(await calculatedFile({...a.data,solvedBy:{engine:"wire-scale",kind:"evaluate",constraints:JSON.parse(opts)}}));
          assert.equal(await checkRecord({...project,evaluation:b.data.evaluation}),true);
        }
        console.log(JSON.stringify({module:j?"candidate":"control",...row,
          comparedWithPrevious:!!baseline,...(baseline?{sameBytes:raw===baseline}:{})}));
        previous=row;
        baseline=raw;
      }
    }
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
