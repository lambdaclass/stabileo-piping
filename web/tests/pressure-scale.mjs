// Opt in after npm run build:wasm. This probes throughput and record coverage,
// not convergence to the continuum. Extend the supply line upstream of the fixed anchor.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import init, {execute_command_json} from "../src/wasm/piping_wasm.js";
const source=JSON.parse(readFileSync(new URL("../../docs/examples/pressure-bend.json",import.meta.url))).network;
function overRefinedRiser(size) {
  const net=structuredClone(source);
  const riser=net.edges[2];
  const node=net.nodes[2];
  let from=riser.from;
  for (let i=0;i<size-source.edges.length;i++) {
    const to=6+i;
    net.nodes.push({...node,id:to,name:"Station "+to,position:[1,0,.3+.9*i/(size-5)]});
    net.edges.push({...riser,id:5+i,from,to,kind:{...riser.kind,bend_radius_m:null}});
    from=to;
  }
  riser.from=from;
  return net;
}
function riser(size) {
  const net=structuredClone(source);
  const inlet=net.nodes[0];
  if(size===4) return net;
  const reservoir=inlet.hydraulic;
  const junction={kind:"junction",demand_m3_s:0};
  inlet.hydraulic=junction;
  let to=inlet.id;
  for (let i=1;i<=size-4;i++) {
    const end=i===size-4;
    const from=5+i;
    net.nodes.push({id:from,name:"Feed "+i,position:[-i,0,0],
      support:{kind:end||i%8===0?"anchor":"free"},hydraulic:end?reservoir:junction});
    net.edges.push({...net.edges[0],id:4+i,from,to,name:"Feed "+i});
    to=from;
  }
  return net;
}
test("WASM pressure review retains every node, run and face across the refinement budget",async()=>{
  const wasm=await init({module_or_path:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
  // An intentionally ill-conditioned input must not return a partial history.
  const bad=JSON.parse(execute_command_json(JSON.stringify({command:"reviewPressureCycle",
    network:overRefinedRiser(320),fromCondition:"LOW",toCondition:"HIGH",stepsPerLeg:8,cycles:2})));
  assert.equal(bad.status,"error");
  assert.match(bad.message,/stability cannot be decided/);
  for(const size of [4,80,320,640]){
    const network=riser(size);
    const request=JSON.stringify({command:"reviewPressureCycle",network,fromCondition:"LOW",toCondition:"HIGH",stepsPerLeg:8,cycles:2});
    const start=performance.now();
    const raw=execute_command_json(request);
    const duration=performance.now()-start;
    const {status,data,error}=JSON.parse(raw);
    assert.equal(status,"ok",error ?? raw.slice(0,450));
    assert.equal(data.steps.length,33);
    assert.equal(data.stressRanges.length,size);
    for(const step of data.steps){
      assert.equal(new Set(step.motions.map(m=>m.nodeId)).size,size+1);
      assert.equal(new Set(step.stresses.map(s=>s.edgeId)).size,size);
      assert.equal(step.contacts.length,2);
    }
    assert.equal(!!data.bendSensitivity,size<640);
    if(size===640) assert.match(data.warnings.join(" "),/20000 element samples/);
    console.log({runs:size,ms:Math.round(duration),wasmHeapMiB:wasm.memory.buffer.byteLength/1048576,
      responseBytes:Buffer.byteLength(raw),refined:!!data.bendSensitivity});
  }
});
