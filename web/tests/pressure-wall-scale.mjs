// Optional scale probe. Run after build:wasm. See docs/CORE_11_SCALE.md.
// One Node process per case isolates the linear memory high-water mark.
import {line, header} from "./pressure-wall-models.mjs";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {cpus} from "node:os";
import {fileURLToPath} from "node:url";
import {initSync, execute_command_json} from "../src/wasm/piping_wasm.js";

const read = path => readFileSync(new URL(path, import.meta.url));
const model = name => JSON.parse(read("../../docs/examples/pressure-"+name+".json")).network;
const sha = raw => createHash("sha256").update(raw).digest("hex");

const cases=[];
const add = (id,network,options={})=>cases.push({id,network,...options});
for(let n=1;n<=8;n++) add("rests-"+n,line(24,n),{elements:144+6*n});
add("inclined",line(24,8,true),{elements:320});
for(const inclined of [false,true]) {
  add(inclined ? "full-inclined" : "full-level",line(24,8,inclined),
      {elements:inclined ? 320 : 192,stepsPerLeg:32,cycles:4});
}
add("solid-lift",model("tee-lift"),{elements:5208,stepsPerLeg:16,solid:true});
add("solid-header",header(8),{solid:true,elements:18144});
add("lift",model("tee-lift"),{stepsPerLeg:16});
add("six-tees",header(7),{elements:156});
add("seven-tees-free-slip",header(8,0),{elements:180});
add("seven-tees",header(8),{elements:180});
add("seven-tees-full",header(8),{elements:180,stepsPerLeg:32,cycles:4});
for(const runs of [24,80,320,640]) add("beam-"+runs,line(runs,8),{beam:true});
add("over-edges",line(25,8),{error:/24 pipe runs/});
add("over-seats",line(24,9),{error:/one to eight/});
add("over-level",line(24,8,false,1),{error:/exceeds 192 elements/});
add("over-inclined",line(24,8,true,1),{error:/exceeds 320 elements/});

const request = ({network,beam,solid,stepsPerLeg=8,cycles=2})=>({
  command:"reviewPressureCycle", network, fromCondition:"LOW", toCondition:"HIGH",
  stepsPerLeg, cycles, wallContact:!beam, ...(!beam && !solid && {wallTeeModel:"rigid"}),
});

function check(spec, reply) {
  const {network,stepsPerLeg,cycles,wallContact}=request(spec);
  const rests=network.nodes.filter(n=>n.support.kind==="rest");
  const summary={id:spec.id,runs:network.edges.length,rests:rests.length,wall:wallContact,
    samples:2*stepsPerLeg*cycles+1};
  if(spec.error) {
    assert.equal(reply.status,"error");
    assert.equal(reply.data,undefined);
    assert.match(reply.message,spec.error);
    return {...summary,status:"rejected",message:reply.message};
  }
  assert.equal(reply.status,"ok",reply.message);
  const {steps,stressRanges,wallContactStudy:w}=reply.data;
  assert.equal(steps.length,summary.samples);
  assert.equal(stressRanges.length,network.edges.length);
  const seats=new Map(rests.map(n=>[n.id,n.support.friction]));
  for(const step of steps) {
    assert.equal(new Set(step.motions.map(m=>m.nodeId)).size,network.nodes.length);
    assert.equal(new Set(step.stresses.map(s=>s.edgeId)).size,network.edges.length);
    assert.deepEqual(new Set(step.contacts.map(c=>c.nodeId)),new Set(seats.keys()));
  }
  assert.equal(!!w,wallContact);
  if(!w) return {...summary,status:"ok"};
  if(spec.solid) {
    assert.equal(w.flexibleTeeNodes.length,spec.id==="solid-header"?7:1);
    assert.ok(w.solidMesh && w.rigidTeeNodes.length===0);
  }
  if(spec.elements) assert.equal(w.elements,spec.elements);
  if(spec.id.startsWith("seven-tees")) assert.equal(w.rigidTeeNodes.length,7);
  const a=w.adaptive;
  assert.ok(a.solves<=50000 && a.maxDepth<=14);
  assert.equal(a.solvesPerStep.length,steps.length);
  assert.equal(a.solvesPerStep.reduce((x,y)=>x+y),a.solves);
  assert.equal(a.solves,1+3*(steps.length-1)+5*a.subdivisions);
  const states={};
  for(const history of [w,a]) {
    assert.equal(history.steps.length,steps.length);
    for(const [i,s] of history.steps.entries()) {
      assert.equal(s.pressurePa,steps[i].pressurePa);
      assert.equal(s.contacts.length,seats.size);
      for(const [j,c] of s.contacts.entries()) {
        const beam=steps[i].contacts[j];
        assert.equal(c.nodeId,beam.nodeId);
        assert.equal(c.gapId,beam.gapId);
        assert.ok([c.normalKn,c.openingM,c.limitKn,...c.frictionKn,...c.relativeM].every(Number.isFinite));
        assert.ok(c.normalKn>=0 && c.openingM>=0 && c.normalKn*c.openingM===0);
        assert.ok(Math.abs(c.limitKn-c.normalKn*seats.get(c.nodeId))<1e-10);
        assert.ok(Math.hypot(...c.frictionKn)<=c.limitKn+1e-8);
        if(history===a) states[c.state]=(states[c.state] ?? 0)+1;
      }
    }
  }
  return {...summary,status:"ok",elements:w.elements,tees:w.rigidTeeNodes.length+w.flexibleTeeNodes.length,
    solves:a.solves,subdivisions:a.subdivisions,maxDepth:a.maxDepth,states,
    uniformRefinementN:1000*w.refinement.maxNormalDifferenceKn,
    uniformRefinementChanges:w.refinement.stateDifferences};
}

// Remove only redundant free nodes. Retain support IDs and physical coordinates.
function splitCheck(spec, fine) {
  const network=structuredClone(spec.network);
  network.nodes=network.nodes.filter(n=>n.support.kind!=="free");
  network.edges=network.edges.filter(e=>e.id%3===0).map(e=>({...e,from:e.from-2}));
  const result=JSON.parse(execute_command_json(JSON.stringify(request({...spec,network}))));
  assert.equal(result.status,"ok",result.message);
  const coarse=result.data.wallContactStudy;
  const {maxNormalN,maxShearComponentN}=compare(coarse.adaptive,fine.adaptive,1);
  return {runs:network.edges.length,elements:coarse.elements,maxComponentN:Math.max(maxNormalN,maxShearComponentN)};
}

function compare(coarse,fine,stride) {
  let maxNormalN=0,maxShearComponentN=0,samples=0;
  for(const [i,step] of coarse.steps.entries()) for(const c of step.contacts) {
    const row=fine.steps[stride*i];
    assert.equal(row.pressurePa,step.pressurePa);
    const other=row.contacts.find(x=>x.nodeId===c.nodeId);
    assert.equal(c.state,other.state);
    maxNormalN=Math.max(maxNormalN,1000*Math.abs(c.normalKn-other.normalKn));
    maxShearComponentN=Math.max(maxShearComponentN,
      ...c.frictionKn.map((v,j)=>1000*Math.abs(v-other.frictionKn[j])));
    samples++;
  }
  assert.ok(Math.max(maxNormalN,maxShearComponentN)<1);
  return {maxNormalN,maxShearComponentN,samples};
}

// Compare the first two cycles at shared pressures. The long run continues
// for two further cycles, which are outside the short history.
function frictionSweep() {
  const module=read("../src/wasm/piping_wasm_bg.wasm");
  initSync({module});
  const rows=[.1,.2,.25,.3].map(mu=>{
    const network=header(8,mu);
    const run=(stepsPerLeg,cycles)=>{
      const spec={id:"seven-tees",network,elements:180,stepsPerLeg,cycles};
      const reply=JSON.parse(execute_command_json(JSON.stringify(request(spec))));
      check(spec,reply);
      return reply.data.wallContactStudy.adaptive;
    };
    const short=run(8,2),long=run(32,4);
    return {mu,shortSolves:short.solves,longSolves:long.solves,shortDepth:short.maxDepth,
      longDepth:long.maxDepth,...compare(short,long,4)};
  });
  return {wasmSha256:sha(module),rows};
}

function measure(spec) {
  const module=read("../src/wasm/piping_wasm_bg.wasm");
  const wasm=initSync({module});
  const encoded=JSON.stringify(request(spec));
  const solveMs=[],parseMs=[];
  const startBytes=wasm.memory.buffer.byteLength;
  let first,summary,data;
  for(let i=0;i<=3;i++) {
    const start=performance.now();
    const raw=execute_command_json(encoded);
    const solved=performance.now();
    const reply=JSON.parse(raw);
    const parsed=performance.now();
    if(i===0) {
      first=sha(raw);
      summary={...check(spec,reply),coldMs:solved-start,outputBytes:Buffer.byteLength(raw)};
    } else {
      assert.equal(sha(raw),first,"Output changed on replay");
      solveMs.push(solved-start);
      parseMs.push(parsed-solved);
    }
    data=reply.data;
  }
  const median=times=>[...times].sort((a,b)=>a-b)[1];
  const row={...summary,medianMs:median(solveMs),solveMs,parseMs,
    startBytes,wasmBytes:wasm.memory.buffer.byteLength,wasmSha256:sha(module)};
  if(spec.id==="rests-8" || spec.id==="inclined") row.splitCheck=splitCheck(spec,data.wallContactStudy);
  return row;
}

const [mode,id]=process.argv.slice(2);
if(mode==="--friction") {
  console.log(JSON.stringify(frictionSweep(),null,2));
} else if(mode==="--worker") {
  const {measureWorker}=await import("./pressure-wall-worker-scale.mjs");
  const runCases=cases.filter(spec=>["full-inclined","seven-tees","seven-tees-full","over-edges","beam-640"].includes(spec.id));
  console.log(JSON.stringify(await measureWorker(runCases,request),null,2));
} else if(mode==="--case") {
  const spec=cases.find(c=>c.id===id);
  assert.ok(spec,"Unknown case "+id);
  console.log(JSON.stringify(measure(spec)));
} else {
  assert.equal(mode,undefined,"Use --case <id>, --friction or --worker");
  const rows=[];
  for(const spec of cases) {
    const run=spawnSync(process.execPath,[fileURLToPath(import.meta.url),"--case",spec.id],{encoding:"utf8"});
    assert.equal(run.status,0,run.stderr || String(run.error));
    const row=JSON.parse(run.stdout);
    assert.equal(row.wasmSha256,rows[0]?.wasmSha256 ?? row.wasmSha256,"WASM changed during run");
    rows.push(row);
    console.error(row.id,row.status,Math.round(row.medianMs)+" ms");
  }
  console.log(JSON.stringify({node:process.version,platform:process.platform,cpu:cpus()[0].model,rows},null,2));
}
