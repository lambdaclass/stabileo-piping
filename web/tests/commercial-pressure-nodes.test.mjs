// The public DEMO uses invented reference values. Exercise both replay paths.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});

// A 2 m tangent consumes the whole N30-N40 leg. N40 is no longer a
// distinct motion point. Only the SUS report contributes pressure evidence.
const bend = radius => input.replace('DELTA_X="1500"','DELTA_X="2500"')
  .replace(/<PIPINGELEMENT FROM_NODE="20"[^>]+>/, tag => tag + '<BEND RADIUS="'+radius+'"/>');
const reverse = src => src.replace('FROM_NODE="30" TO_NODE="40" DELTA_X="0" DELTA_Y="2000"',
  'FROM_NODE="40" TO_NODE="30" DELTA_X="0" DELTA_Y="-2000"');
function report(ids,dy) {
  return output.replace(/<DISPLACEMENT_REPORT [^>]*LOADCASE="CASE 2 [^]*?<\/DISPLACEMENT_REPORT>/, block =>
    block.replace('NUM_NODES="8"','NUM_NODES="'+ids.length+'"')
      .replace(/<NODE NUMBER="(\d+)">[^]*?<\/NODE>/g,(row,id) => ids.includes(+id) ? row : "")
      .replace('DY="0.1200"', 'DY="'+dy+'"'));
}
const noSample = {pooledRatio:null,cases:[],conflicting:false};
for (const [label,run] of [
  ["benchmark",(src,xml)=>compare_caesar_exports(src,xml,false)],
  ["trial",(src,xml)=>compare_caesar_trial(src,xml,'{"frictionless":true}')],
]) {
  const read = (src,xml) => {
    const r = JSON.parse(run(src,xml));
    assert.equal(r.status,"ok",r.message);
    return r.data;
  };
  test(label+" · unmatched SUS motions cannot configure pressure stretch", () => {
    for (const orient of [src=>src,reverse]) {
      const src = orient(bend(2000));
      const absent = read(src,report([30],0));
      for (const dy of [.12,-.09]) {
        const r = read(src,report([30,40],dy));
        assert.ok(r.cases[1].unmatched.includes("Motion N40"));
        assert.deepEqual(r.replayBasis.pressureStretch,noSample);
        assert.equal(r.replayBasis.bourdonEnabled,false);
        assert.ok(r.notes.some(n=>n.includes("Pressure stretch L2: excluded 1 span")));
        assert.deepEqual(r.cases[0].rows,absent.cases[0].rows);
      }
      // Exclude both original spans incident on N40. Retain a complete pair.
      const retained = read(src,report([10,20,30,40,50],.12));
      assert.ok(retained.notes.some(n=>n.includes("Pressure stretch L2: excluded 2 span")));
      assert.equal(retained.replayBasis.pressureStretch.cases[0].samples,1);
      assert.equal(retained.replayBasis.bourdonEnabled,true);
    }
  });
  test(label+" · surviving endpoints in either order still supply the sample", () => {
    for (const orient of [src=>src,reverse]) {
      const src = orient(bend(381));
      for (const [dy,enabled] of [[.12,true],[-.09,false]]) {
        const r=read(src,report([30,40],dy));
        assert.ok(!r.cases[1].unmatched.includes("Motion N40"));
        assert.equal(r.replayBasis.pressureStretch.cases[0].samples,1);
        assert.equal(r.replayBasis.bourdonEnabled,enabled);
      }
    }
  });
}
