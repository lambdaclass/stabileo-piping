// Synthetic perturbations of the public DEMO. No measured reference stresses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
const bend = (angle,dx=0) => input.replace(/<PIPINGELEMENT FROM_NODE="20"[^>]+>/,
  tag=>tag+'<BEND RADIUS="381" NODE1="91" ANGLE1="'+angle+'"/>')
  .replace('DELTA_X="0" DELTA_Y="2000"','DELTA_X="'+dx+'" DELTA_Y="2000"');
const reverse = src => src.replace(/FROM_NODE="30" TO_NODE="40" DELTA_X="([^"]+)" DELTA_Y="2000"/,
  (_,dx)=>'FROM_NODE="40" TO_NODE="30" DELTA_X="'+(-dx)+'" DELTA_Y="-2000"');
const atArc = output.replaceAll('<NODE NUMBER="50">','<NODE NUMBER="91">');
const onlyArc = atArc.replace(/<DISPLACEMENT_REPORT [^]*?<\/DISPLACEMENT_REPORT>/g,
  block=>block.replace('NUM_NODES="8"','NUM_NODES="1"')
    .replace(/<NODE NUMBER="(\d+)">[^]*?<\/NODE>/g,(row,id)=>id==="91"?row:""));
const low = atArc.replace('CODE_STRESS FROM="16" TO="16"', 'CODE_STRESS FROM="1" TO="1"');
const motion = data => data.cases.slice(0,3).map(c=>c.rows.filter(r=>r.node===91));
const stress = data => data.cases[1].rows.find(r=>r.quantity==="S_L" && r.node===20 && r.to===30).reference[0];
const rebuilt = data => data.cases[1].notes.some(n=>n.includes("near-tangent stress rebuilt by statics on 20-30"));

function tee(src,from,first) {
  return src.replace('NUMELT="7"','NUMELT="8"')
    .replace(new RegExp('<PIPINGELEMENT FROM_NODE="'+from+'"[^]*?</PIPINGELEMENT>'),row=>{
      const side = row.replace(/<BEND [^>]+>/,"").replace(/TO_NODE="\d+"/,'TO_NODE="92"')
        .replace(/DELTA_X="[^"]+" DELTA_Y="[^"]+"/,from===20
          ? 'DELTA_X="0" DELTA_Y="1500"' : 'DELTA_X="2000" DELTA_Y="0"');
      return first ? side+row : row+side;
    });
}
function branchReport(first) {
  return atArc.replace(/<(STRESS|GLOBAL_FORCE)_REPORT [^>]*LOADCASE="CASE 2 [^]*?<\/\1_REPORT>/g,
    block=>block.replace('NUM_ELEMENTS="7"','NUM_ELEMENTS="8"')
      .replace(/<ELEMENT FROM_NODE="20" TO_NODE="30"[^]*?<\/ELEMENT>/,row=>{
        const side=row.replace('TO_NODE="30"','TO_NODE="92"')
          .replace('BENDING_STRESS FROM="8"','BENDING_STRESS FROM="80"');
        return first ? side+row : row+side;
      }));
}

for (const [label,run] of [
  ["benchmark",(src,xml)=>compare_caesar_exports(src,xml,false)],
  ["trial",(src,xml)=>compare_caesar_trial(src,xml,'{"frictionless":true}')],
]) {
  const read=(src,xml=atArc)=>{
    const r=JSON.parse(run(src,xml));
    assert.equal(r.status,"ok",r.message);
    return r.data;
  };
  test(label+" · reversed continuation retains the explicit midpoint and its sign",()=>{
    for (const [dx,mid] of [[0,45],[2000,22.5],[-2000,67.5]]) {
      const at=angle=>motion(read(reverse(bend(angle,dx))));
      const expected=at(-2.0202);
      assert.deepEqual(expected.map(c=>c.length),[2,2,2]);
      assert.deepEqual(at(mid),expected);
      if(dx) assert.deepEqual(at(90-mid),[[],[],[]]);
    }
  });
  test(label+" · near station resolution and reconstruction do not depend on outlet direction",()=>{
    const reference=stress(read(bend(45),low));
    assert.ok(reference>1);
    for (const orient of [s=>s,reverse]) {
      const r=read(orient(bend(45)),low);
      assert.ok(rebuilt(r));
      assert.equal(stress(r),reference);
      for (const near of [0,.0001]) {
        const n=read(orient(bend(near)),low);
        assert.ok(!rebuilt(n));
        assert.equal(stress(n),1);
      }
    }
  });
  test(label+" · a tee or omitted bend cannot establish a virtual station by itself",()=>{
    for(const first of [true,false]) {
      const src=tee(bend(45),30,first);
      const r=read(src,low);
      assert.ok(!rebuilt(r));
      assert.deepEqual(motion(r),[[],[],[]]);
      for(const angle of [0,45,-2.0202]) {
        const err=JSON.parse(run(tee(bend(angle),30,first),onlyArc));
        assert.equal(err.status,"error");
        assert.match(err.message,/share no displacement nodes/);
      }
    }
    assert.ok(motion(read(bend(45),onlyArc))[0].length);
    const err=JSON.parse(run(bend(45).replace('RADIUS="381"','RADIUS="3000"'),onlyArc));
    assert.equal(err.status,"error");
    assert.match(err.message,/share no displacement nodes/);
  });
  test(label+" · the other branch at a bend inlet cannot supply its stress",()=>{
    const src=tee(bend(45),20,false);
    for (const first of [true,false]) {
      const r=read(src,branchReport(first));
      assert.ok(rebuilt(r));
      assert.equal(stress(r),16);
    }
  });
}
