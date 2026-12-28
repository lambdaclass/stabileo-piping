// Compare immutable control and candidate sources under Node's native TypeScript loader.
// Run in a single low-priority process. No browser, WASM, files written, or solver.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { line } from "./pressure-wall-models.mjs";
import { previewGroupTransform as candidate } from "../src/group-transform.ts";

assert.ok(process.argv[2], "Provide the path to the baseline web/src/group-transform.ts");
const { previewGroupTransform: base } = await import(pathToFileURL(resolve(process.argv[2])));
assert.notEqual(base, candidate, "Use distinct modules");
const translate = {kind: "translate", offset:[0,.25,0]};
const args = (net, count, op = translate) => [net, new Set(net.edges.slice(0,count).map(e => e.id)),op];

function outcome(fn, fixture) {
  try { return fn(...fixture); }
  catch (error) { return [error.name,error.message]; }
}
function parity(fixture) {
  const original = structuredClone(fixture);
  const expected = outcome(base, fixture);
  assert.deepEqual(fixture, original);
  assert.deepEqual(outcome(candidate, fixture), expected);
  assert.deepEqual(fixture, original);
  return Array.isArray(expected) ? "error" : "ok";
}

function rack() {
  const net = line(640, 8);
  net.nodes.forEach((n,i) => {
    const r = Math.floor(i/40);
    n.position = [r%2 ? 39-(i%40) : i%40, r*2, 1];
  });
  return net;
}
function adversarial() {
  let seed = 49;
  const rand = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0)/2**32);
  const counts = {ok:0,error:0};
  for (let i=0; i<72; i++) {
    const net = line(200,8);
    const op = {kind:"translate", offset:[.125,-.125,1]};
    let selected = 76;
    if(i<60){
      const target = net.nodes[Math.floor(rand()*77)].position.map((v,k)=>v+op.offset[k]);
      const v=[rand()-.5,rand()-.5,rand()-.5], length=Math.hypot(...v);
      const shift = [0, .95, 1, 1.01, 2][i%5] * 1e-6;
      net.nodes[90].position = target.map((x,j)=>x+v[j]/length*shift);
      if(i%3===0) net.nodes[96].position = target;
    } else {
      selected=200;
      op.offset=[1e30,0,0];
    }
    counts[parity(args(net, selected, op))]++;
  }
  for(const op of [
    {kind:"copy",source:1,destination:201}, {kind:"copy",source:1,destination:61},
    {kind:"mirror",axis:1,plane:4}, {kind:"rotate",axis:2,pivot:2,degrees:-30},
  ]) counts[parity(args(line(200,8),40,op))]++;
  assert.ok(counts.ok && counts.error);
  return counts;
}

// Count all geometric distance evaluations in a separate untimed invocation.
function hypotCalls(fn, fixture) {
  const original=Math.hypot;
  let count=0;
  try {
    Math.hypot=(...v)=>{ ++count; return original(...v); };
    fn(...fixture);
  } finally {Math.hypot=original;}
  return count;
}
function timed(fn, fixture) {
  const t=performance.now();
  const out=fn(...fixture);
  return [performance.now()-t,out];
}
const median = ns => +ns.toSorted((a,b)=>a-b)[Math.floor(ns.length/2)].toFixed(3);
const result = {node: process.version, rounds: 7, warmupPairs:2, adversarial:adversarial(), rows:[]};
for (const [kind, fixture] of [
  ["line 120", args(line(120,8),120)],
  ["line 640, 1 early run", args(line(640,8),1)],
  ["line 640", args(line(640,8),640)],
  ["rack 640", args(rack(),640)],
  ["line 1800", args(line(1800,8),1800)],
]){
  const [network,ids] = fixture, original = structuredClone(fixture);
  const samples=[[],[]];
  for (let i=0; i<result.warmupPairs+result.rounds; i++) {
    const answers=[];
    for (const j of i%2?[1,0]:[0,1]) {
      const [ms,out] = timed(j ? candidate:base,fixture);
      if(i>=result.warmupPairs) samples[j].push(ms);
      answers[j]=out;
    }
    assert.deepEqual(answers[0],answers[1]);
    assert.deepEqual(fixture,original);
    await wait(70);
  }
  result.rows.push({kind, total:network.edges.length, selected:ids.size, medianMs:samples.map(median),
    hypotCalls:[base,candidate].map(fn=>hypotCalls(fn, fixture)), samplesMs:samples.map(row=>row.map(t=>+t.toFixed(3)))});
}
console.log(JSON.stringify(result,null,2));
