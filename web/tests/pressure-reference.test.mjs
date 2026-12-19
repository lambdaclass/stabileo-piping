import {test} from "node:test";
import assert from "node:assert/strict";
import {template, readings, differences} from "../src/pressure-reference.ts";

const data = {
  stepsPerLeg:2,
  steps:[100,200,300,200,100,200,300,200,100].map((pressurePa,i)=>({
    pressurePa, contacts:[{nodeId:2, gapId:1, normalKn:i, openingM:.001*i}]
  })),
};
const [head,initial,out,,back] = template(data,"digest").split("\r\n");
const line = (row,pa,f,m)=>row.slice(0,-3)+","+[pa,f,m].join(",");
const parse=(...rows)=>readings(data,"digest",[head,...rows].join("\n"));

test("a pressure template distinguishes loading, unloading, and the second excursion",()=>{
  assert.match(initial,/,0,0,initial,2,1,100,,,/);
  assert.match(out,/,1,1,outbound,2,1,200,,,/);
  assert.match(back,/,3,1,return,2,1,200,,,/);
  assert.match(template(data,"digest"),/,5,2,outbound,2,1,200,,,/);
  const ref=parse(initial,line(back,200,0,2),line(out,200,"",0));
  const force=differences(data,ref,undefined,0,"normal");
  assert.equal(force.matched.length,1);
  assert.equal(force.peaks[0].i,3);
  assert.equal(force.samples[1],undefined);
  const opening=differences(data,ref,undefined,0,"opening");
  assert.equal(opening.samples[1].delta[0],1);
  assert.equal(opening.samples[3].delta[0],1);
});

test("only the common samples contribute to both maxima under a sparse trial",()=>{
  const ref=parse(line(out,200,100,3),line(back,200,2,2));
  const trial=parse(line(back,200,1.75,""));
  const normal=differences(data,ref,trial,0,"normal");
  assert.deepEqual(normal.matched.map(row=>row.delta),[[1,-.25]]);
  assert.equal(differences(data,ref,trial,0,"opening").matched.length,0);
});

test("reject ambiguous rows, another run, invalid units and partial readings",()=>{
  const ok=line(back,200,1,2);
  for (const bad of [ok.replace("digest","other"),ok.replace("return","outbound"),
    ok.replace(",1,return",",2,return"),ok.replace(",2,1,",",2,2,"),
    ok+",",line(back,201,1,""),line(back,"",1,2),line(back,200,"",""),
    ...["Infinity","NaN","-1","0x23"," ","=1+1","1e400"].map(v=>line(out,200,v,0))]) {
    assert.throws(()=>parse(bad));
  }
  assert.throws(()=>parse(ok,ok));
  assert.throws(()=>parse(initial));
  assert.throws(()=>readings(data,"digest",head.replace("_mm","_m")+"\n"+ok));
  assert.equal(parse(ok.replace("200,200","200.0,200.0")).size,1);
});

test("the numerical riser comparison requires the exact wire model, faces and sampling",async()=>{
  const {readFile}=await import("node:fs/promises");
  const {riserPair}=await import("../src/pressure-reference.ts");
  const fixture=JSON.parse(await readFile(new URL("../src/pressure-riser.json",import.meta.url)));
  const {network}=JSON.parse(await readFile(new URL("../../docs/examples/pressure-bend.json",import.meta.url)));
  const run={stepsPerLeg:16,cycles:2,fromCondition:"LOW",toCondition:"HIGH",
    steps:fixture.steps.map(([pressurePa])=>({pressurePa,contacts:[2,5].map((nodeId,i)=>({
      nodeId,gapId:i+1,normal:[0,0,1]
    }))}))};
  assert.equal(riserPair(run,network,fixture).trial.size,130);
  for (const change of [
    (d,n)=>n.nodes[1].position[0]+=.001,
    (d,n)=>n.edges[1].kind.bend_radius_m=.3,
    (d,n)=>n.nodes[1].support.friction=.1,
    d=>d.steps[2].contacts[0].normal[2]=-1,
    d=>d.steps[2].contacts[1].nodeId=2,
    d=>d.steps[3].pressurePa++,
    d=>d.steps.pop(),
    d=>d.cycles=1,
  ]) {
    const [d,n]=structuredClone([run,network]);
    change(d,n);
    assert.equal(riserPair(d,n,fixture),undefined);
  }
});
