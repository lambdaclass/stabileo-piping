import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {initSync,load_example_bundle_json} from "../src/wasm/piping_wasm.js";
import {normalizeBundle} from "../src/types.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
const example=()=>JSON.parse(load_example_bundle_json("pump-to-vessel")).data;
const pumps=b=>normalizeBundle(b).evaluation.hydraulics.pumps;
const point=b=>b.evaluation.hydraulics.edges.find(e=>e.edgeId===4);

test("pump lookup uses the run ID across sparse or reordered result and project rows",()=>{
  const b=example(), original=pumps(b);
  assert.equal(original.length,2);
  assert.equal(original[0].edgeId,4);
  b.network.edges.reverse();
  b.evaluation.hydraulics.edges.reverse();
  const run=b.network.edges.find(e=>e.id===4);
  const r=point(b);
  run.id=r.edgeId=800004;
  assert.deepEqual(pumps(b),[original[1],{...original[0],edgeId:800004}]);
  b.network.edges=b.network.edges.filter(e=>e.id!==800004);
  assert.equal(pumps(b)[1].name,"Pump #800004");
  delete r.npshAvailableM;
  assert.deepEqual(pumps(b),[original[1]]);
});

test("saved previews keep the first run name and the original pump source precedence",()=>{
  const b=example(), r=point(b);
  b.network.edges.unshift({...b.network.edges.find(e=>e.id===4),name:"First pump"});
  const h=b.evaluation.hydraulics;
  h.pumpChecks=[{edge_id:4,name:"Legacy",npsh_available_m:9,npsh_required_m:4.5}];
  assert.equal(pumps(b)[0].name,"First pump");
  const headM=r.parabolicPump.headM;
  delete r.parabolicPump;
  assert.equal(pumps(b)[0].name,"Legacy");
  r.pump={...r,bepFlowM3S:0.025,npshRequiredM:4.5,closed:false,headM};
  assert.equal(pumps(b).length,2);
  assert.equal(pumps(b)[0].name,"First pump");
  assert.equal(pumps(b)[0].headGainM,headM);
  assert.deepEqual(pumps({network:b.network}),[]);
});
