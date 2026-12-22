import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initSync, version, execute_command_json, load_example_bundle_json } from '../src/wasm/piping_wasm.js';
import { buildTrace, traceState, matchesActive } from '../src/code-trace.ts';

initSync({module: readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url))});
const pump = JSON.parse(load_example_bundle_json('pump-to-vessel')).data;
const riser = JSON.parse(readFileSync(new URL('../../docs/examples/pressure-bend.json', import.meta.url)));
const constraints = {stressOptions:{recordEndActions:true},maxStressRatio:.9, maxVelocityMS:3, minPressurePa:0, minClearanceM:.05, requireNpshPositive:true,
  hydraulicOptions: {useFluidProperties:false,includeLossDetails:true}};
function report({network}) {
  const reply = JSON.parse(execute_command_json(JSON.stringify({command:'generateReport',network,constraints})));
  assert.equal(reply.status,'ok',reply.message);
  const hash = createHash('sha256').update(JSON.stringify(network)).digest('hex');
  return {data:reply.data, trace:()=>buildTrace(network,reply.data,version(),hash,constraints)};
}

test('WASM report keeps each citation, load case, value and SIF at the correct run',()=>{
  const {data,trace} = report(pump);
  const result = trace();
  assert.equal(result.edges.length, pump.network.edges.length);
  assert.deepEqual(result.solverDiagnostics, data.evaluation.stress.solverDiagnostics);
  for (const edge of result.edges) {
    assert.deepEqual(edge.checks,data.elementChecks.filter(r=>r.edgeId===edge.edgeId));
    assert.deepEqual(edge.missing,[]);
  }
  const highest = result.edges[0];
  assert.equal(highest.result.governingRatio,pump.evaluation.stress.maxRatio);
  const row = highest.checks.find(r=>r.check==='expansion');
  assert.equal(traceState(row),'Fail');
  assert.match(row.code.citation,/ASME B31.3-2022/);
  assert.match(row.loadCase,/OPE1/);
  assert.equal(row.computed,highest.result.seMpa);
  assert.equal(row.allowable,highest.result.saMpa);
  assert.equal(row.ratio,highest.result.seRatio);
  assert.ok(matchesActive(result,pump.evaluation.stress.edges));
  const changed = structuredClone(pump.evaluation.stress.edges);
  changed[0].saMpa += 1;
  assert.equal(matchesActive(result,changed),false);
  assert.equal(matchesActive(result,changed.slice(1)),false);
});

test('the report and end trace name the same sustained condition on exact ties',()=>{
  const {network}=JSON.parse(readFileSync(new URL('../../docs/examples/rack-coupling.json', import.meta.url)));
  delete network.stressData;
  const [base]=network.conditions;
  const hot={...base,id:'HOTA',temperatureC:150};
  const cold={...base,id:'COLDB',temperatureC:60};
  // With a free end the overall maximum also ties. Anchoring it makes
  // thermal expansion govern in HOTA, even when that condition is last.
  for (const [order,anchored] of [[[hot,cold],false],[[cold,hot],false],[[cold,hot],true]]) {
    if (anchored) network.nodes[2].support={kind:'anchor'};
    network.conditions=order;
    const {data}=report({network});
    const plain=JSON.parse(execute_command_json(JSON.stringify({
      command:'generateReport',network,constraints:{...constraints,stressOptions:{}}
    })));
    assert.equal(plain.status,'ok',plain.message);
    const stress=data.evaluation.stress;
    const ratios=stress.conditionStresses.map(c=>c.edges.find(e=>e.edgeId===1).slRatio);
    assert.equal(ratios.length,2);
    assert.equal(ratios[0],ratios[1]);
    const sustained=d=>d.elementChecks.filter(r=>r.check==='sustained');
    const row=sustained(data).find(r=>r.edgeId===1);
    const winner=anchored ? hot.id : order[0].id;
    assert.equal(stress.governingConditionId,winner);
    assert.equal(row.loadCase,`SUS (W + P), condition ${winner}`);
    assert.deepEqual(sustained(plain.data),sustained(data));
  }
});

test('unverified pressure ranges keep null verdict even well below the allowable',()=>{
  const {trace} = report(riser);
  for(const edge of trace().edges) {
    const row = edge.checks.find(r=>r.check==='expansion');
    assert.equal(row.pass,null);
    assert.equal(row.incompleteReason,"range");
    assert.ok(row.ratio < 1);
    assert.equal(traceState(row),'Incomplete');
    assert.deepEqual(edge.cases.map(c=>c.pressurePa),[100000,8000000]);
  }
});

test('missing results stay explicit and mismatched runs, duplicates and nonconvergence stop the trace',()=>{
  const {data,trace} = report(pump);
  const row = data.elementChecks.find(r=>r.check==='sustained');
  data.elementChecks.splice(data.elementChecks.indexOf(row),1);
  assert.deepEqual(trace().edges.find(e=>e.edgeId===row.edgeId).missing,['sustained']);
  assert.equal(traceState({...row,pass:true,ratio:null}),'Incomplete');
  data.elementChecks.push(row,row);
  assert.throws(trace,/Ambiguous/);
  data.elementChecks.pop();
  row.edgeId=1000000;
  assert.throws(trace,/without a matching/);
  data.evaluation.stress.converged=false;
  assert.throws(trace,/did not converge/);
});

test('member evidence reproduces the sustained and expansion stresses on every run, including generated ends',()=>{
  const {data,trace}=report(pump);
  const rows=trace().edges;
  assert.ok(rows.some(({result})=>result.slEnd.elementId!==result.seEnd.elementId));
  assert.ok(rows.some(({result})=>!pump.network.nodes.some(n=>n.id===result.seEnd.solverNodeId)));
  for (const {result} of rows) {
    for (const [end, expected] of [[result.slEnd,result.slMpa],[result.seEnd,result.seMpa]]) {
      const [t,y,z]=end.momentsKnm;
      const [a,i,o,j]=end.indices;
      const [ny,nz]=end.inPlaneYz??[1,0];
      const angle=Math.atan2(nz,ny);
      const inPlane=Math.cos(angle)*y + Math.sin(angle)*z;
      const outPlane=Math.cos(angle)*z - Math.sin(angle)*y;
      const axial=a*Math.abs(end.axialKn+(end.pressureThrustKn??0))/end.areaM2;
      const bending=Math.hypot(i*inPlane,o*outPlane)/end.sectionModulusM3;
      const calculated=end.stressScale*Math.hypot(axial+bending,j*t/end.sectionModulusM3)/1000;
      assert.ok(Math.abs(calculated-expected)<1e-8);
    }
  }
  const end=data.evaluation.stress.edges[0].seEnd;
  end.conditionId="OTHER";
  assert.throws(trace,/member-end evidence/);
  end.conditionId="OPE1";
  end.momentsKnm[2]=null;
  assert.throws(trace,/member-end evidence/);
  delete data.evaluation.stress.edges[0].seEnd;
  assert.equal(trace().edges.find(e=>e.edgeId===1).result.seEnd,undefined);
});

test('fixed straight pipe reports compressive thermal action in either orientation',()=>{
  const {network}=JSON.parse(readFileSync(new URL('../../docs/examples/blocked-corridor.json',import.meta.url)));
  network.conditions[0].temperatureC=85;
  const hot=report({network}).trace().edges[0].result.seEnd;
  assert.ok(hot.axialKn<0);
  const pipe=network.edges[0];
  [pipe.from,pipe.to]=[pipe.to,pipe.from];
  const reverse=report({network}).trace().edges[0].result.seEnd;
  assert.ok(Math.abs(hot.axialKn-reverse.axialKn)<1e-6);
});

test('empty operating list identifies the actual ambient fallback throughout the report',()=>{
  const {network}=structuredClone(pump);
  network.conditions=[];
  const {data,trace}=report({network});
  const plain=JSON.parse(execute_command_json(JSON.stringify({
    command:'generateReport',network,constraints:{...constraints,stressOptions:{}}
  })));
  assert.equal(plain.status,'ok',plain.message);
  assert.deepEqual(plain.data.elementChecks,data.elementChecks);
  assert.doesNotMatch(plain.data.markdown,/condition OPE\b/);
  assert.match(plain.data.markdown,/condition DEFAULT/);
  for (const edge of trace().edges) {
    assert.equal(edge.result.slEnd.conditionId,"DEFAULT");
    assert.equal(edge.result.seEnd.conditionId,"DEFAULT");
    for (const row of edge.checks.filter(r=>r.check!=="wallThickness"))
      assert.match(row.loadCase,/condition DEFAULT/);
  }
});

test('a sustained tie away from the governing case follows solve order, with and without actions',()=>{
  const {network}=JSON.parse(readFileSync(new URL('../../docs/examples/rack-coupling.json',import.meta.url)));
  delete network.stressData;
  network.nodes[2].support={kind:'anchor'};
  const [base]=network.conditions;
  const hot={...base,id:'HOT',temperatureC:150,pressurePa:1e6};
  const cold={...base,id:'COLD1',temperatureC:50,pressurePa:2e6};
  const other={...cold,id:'COLD2'};
  for (const order of [[hot,cold,other],[other,hot,cold]]) {
    network.conditions=order;
    const first=order.find(c=>c!==hot).id;
    const solve=recordEndActions=>{
      // The shared hydraulic pressure would mask the pressure difference.
      const request={command:'generateReport',network,constraints:{
        ...constraints,coupleEdgePressures:false,stressOptions:{recordEndActions}
      }};
      const reply=JSON.parse(execute_command_json(JSON.stringify(request)));
      assert.equal(reply.status,'ok',reply.message);
      return reply.data;
    };
    const data=solve(true),plain=solve(false);
    const stress=data.evaluation.stress;
    assert.equal(stress.governingConditionId,'HOT');
    const ratios=Object.fromEntries(stress.conditionStresses.map(c=>[c.conditionId,c.edges.find(e=>e.edgeId===1).slRatio]));
    assert.equal(ratios.COLD1,ratios.COLD2);
    assert.ok(ratios.COLD1>ratios.HOT);
    assert.equal(stress.edges.find(e=>e.edgeId===1).slEnd.conditionId,first);
    assert.equal(data.elementChecks.find(e=>e.edgeId===1 && e.check==='sustained').loadCase,
      'SUS (W + P), condition '+first);
    assert.deepEqual(plain.elementChecks,data.elementChecks);
  }
});
