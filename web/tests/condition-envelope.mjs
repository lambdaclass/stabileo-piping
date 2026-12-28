// node tests/condition-envelope.mjs /path/to/control /path/to/candidate
// Alternate release engines in the same Node process. The clock spans the
// entire JSON solve, excluding fixture creation, parsing and equality checks.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { line, header } from './pressure-wall-models.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const options=JSON.stringify({maxStressRatio:.9,maxVelocityMS:3,minPressurePa:0,minClearanceM:.05,requireNpshPositive:true,hydraulicOptions:{includeLossDetails:true,useFluidProperties:false}});
const engines=[];
const paths=process.argv.slice(2);
const large=paths.at(-1)==="--large";
if(large) paths.pop();
assert.equal(paths.length,2,"Provide the control and candidate wasm-pack directories");

for(const dir of paths){
 const api=await import(pathToFileURL(resolve(dir,'piping_wasm.js')).href);
 const wasm=readFileSync(resolve(dir,'piping_wasm_bg.wasm'));
 const exports=api.initSync({module:wasm});
 console.log(JSON.stringify({node:process.version,wasm:createHash('sha256').update(wasm).digest('hex')}));
 engines.push({solve:api.evaluate_network_json,memory:exports.memory});
}
const models=[[24,3],[23,2],[120,5],[640,2]];
if(large) models.push([640,5],[1800,2]);
for(const [n,c] of models){
 const net=n===23?header(12):line(n,8);
 for(let i=net.conditions.length;i<c;i++)net.conditions.push({...net.conditions[0],id:'S'+i,name:'Step '+i,temperatureC:21+10*i,pressurePa:1e5+i*2e4});
 if(n===24)net.edges.forEach((e,i)=>e.id=100+3*(n-i));
 assert.equal(net.conditions.length,c);
 assert.equal(net.edges.length,n);
 const json=JSON.stringify(net);
 let expected, samples=[[],[]];
 for(let i=0;i<6;i++)for(const j of i%2?[1,0]:[0,1]){
  const step={n,c,engine:j?"candidate":"control",iteration:i};
  process.send?.({...step,stage:"solve"});
  const engine=engines[j], start=performance.now();
  const raw=engine.solve(json,options);
  const dt=performance.now()-start;
  process.send?.({...step,stage:"compare"});
  if(i) samples[j].push(+dt.toFixed(2));
  const result=JSON.parse(raw);
  assert.equal(result.status,"ok",result.message); assert.equal(result.data.evaluation.stress.edges.length,n);
  assert.equal(result.data.evaluation.stress.converged,true);
  assert.equal(result.data.evaluation.stress.conditionRanges.length,c*(c-1)/2);
  expected??=result;
  assert.deepEqual(result,expected,'Different response for '+n+' runs and '+c+' conditions');
 }
 console.log(JSON.stringify({n,c,feasible:expected.data.evaluation.feasible,
  digest:createHash("sha256").update(JSON.stringify(expected)).digest('hex').slice(0,16),samples,
  median:samples.map(a=>a.toSorted((a,b)=>a-b)[2]),bytes:engines.map(e=>e.memory.buffer.byteLength)}));
}
