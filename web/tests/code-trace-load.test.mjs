import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, execute_command_json, load_example_bundle_json } from '../src/wasm/piping_wasm.js';
import { parseOccasional } from '../src/load-cases.ts';
import { traceOccasional, traceHydrotest, renderLoadTrace } from '../src/code-trace-load.ts';

initSync({module: readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url))});
const {network} = JSON.parse(load_example_bundle_json('pump-to-vessel')).data;
const run = cmd => { const r = JSON.parse(execute_command_json(JSON.stringify({...cmd, network}))); assert.equal(r.status,'ok',r.message); return r.data; };

test('occasional trace keeps solver stresses, k, provenance and withholds unverified decisions', () => {
  const raw = run({command:'solveOccasional',conditionIndex:0,loadCase:{name:'Seismic X',accelerationG:[0.3,0,0],kFactor:1.33}});
  const parsed = parseOccasional(raw,'Seismic X',1.33);
  const t = traceOccasional(parsed,{accelerationG:[0.3,0,0]});
  assert.equal(t.rows.length, raw.edges.length);
  for (const r of t.rows) {
    const e = raw.edges.find(x=>x.edgeId===r.edgeId);
    assert.equal(r.computed,e.totalStressMpa); assert.equal(r.allowable,e.allowableMpa); assert.equal(r.ratio,e.ratio);
    assert.equal(r.parts.slMpa,e.slMpa); assert.equal(r.parts.sOccMpa,e.sOccMpa);
    assert.equal(r.pass, raw.verified ? e.passed : null);
  }
  assert.match(t.provenance.clause,/302\.3\.6/);
  assert.ok(t.inputs.some(i=>i.origin==='caller' && i.unit==='g'));
  assert.equal(t.governingRatio, raw.governingRatio);
  const unverified = traceOccasional({...parsed, verified:false});
  assert.ok(unverified.rows.every(r=>r.pass===(r.ratio>1?false:null)));
  assert.equal(unverified.passed,parsed.governingRatio>1?false:null);
  const failed=traceOccasional({...parsed,verified:false,governingRatio:1.1,edges:[{...parsed.edges[0],ratio:1.1}]});
  assert.equal(failed.rows[0].pass,false);
  assert.equal(failed.passed,false);
  assert.ok(unverified.missing.some(m=>/Unverified/.test(m)));
});

test('missing provenance, acceleration and a user k are stated, not filled in', () => {
  const raw = run({command:'solveOccasional',conditionIndex:0,loadCase:{name:'Wind',accelerationG:[0,0.1,0],kFactor:1.2}});
  const t = traceOccasional(parseOccasional({...raw,provenance:undefined},'Wind',1.2));
  assert.equal(t.provenance,undefined);
  assert.ok(t.missing.some(m=>/provenance/.test(m)));
  assert.ok(t.missing.some(m=>/acceleration/i.test(m)));
  assert.ok(t.missing.some(m=>/user factor/.test(m)));
});

test('hydrotest trace splits longitudinal and hoop rows with origin of P_T', () => {
  const raw = run({command:'solveHydrotest'});
  const t = traceHydrotest(raw);
  assert.equal(t.rows.length, 2*raw.edges.length);
  for (const e of raw.edges) {
    const sl = t.rows.find(r=>r.edgeId===e.edgeId && r.check==='hydroLongitudinal');
    const hoop = t.rows.find(r=>r.edgeId===e.edgeId && r.check==='hydroHoop');
    assert.deepEqual([sl.computed,sl.allowable,sl.ratio,sl.pass],[e.slHydroMpa,e.slAllowableMpa,e.slRatio,e.passed]);
    assert.deepEqual([hoop.computed,hoop.allowable,hoop.ratio],[e.hoopMpa,e.hoopAllowableMpa,e.hoopRatio]);
    assert.match(sl.limit,/not a B31.3 clause/);
  }
  assert.equal(t.inputs[0].origin, raw.recommendedPressureUsed ? 'solver (recommended §345.4.2)' : 'user');
  assert.match(t.provenance.clause,/345/);
  const user = traceHydrotest(run({command:'solveHydrotest',testPressurePa:2e6}),{testPressurePa:2e6});
  assert.equal(user.inputs[0].origin,'user'); assert.equal(user.inputs[0].value,'20.000');
  const html = renderLoadTrace(t);
  assert.match(html,/Missing|Limits/); assert.match(html,/P_T·D/); assert.ok(!/undefined|NaN/.test(html));
});
