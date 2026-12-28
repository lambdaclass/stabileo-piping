import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initSync, execute_command_json, load_example_bundle_json } from '../src/wasm/piping_wasm.js';
import { prepareExchange, readReturn, exchangeTemplate, compareMotion } from '../src/structure-exchange.ts';

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
const cmd = request => {
  const result = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(result.status,'ok',result.message);
  return result.data;
};
const bundle = JSON.parse(load_example_bundle_json('pump-to-vessel')).data;
const sheet = cmd({command:'supportLoadSheet',network:bundle.network,conditionIndex:0,sheetOptions:{occasional:[]}});
const [first,second] = sheet.supports;
const point = s=>[10-s.positionM[1],5+s.positionM[0],s.positionM[2]];
const text = 'stabileo-model 1\nmode 3d\nnode 91 '+point(first).join(' ')+'\nnode 92 '+point(second).join(' ')+'\nmember 1 frame 91 92\n';
const transfer = cmd({command:'exportStabileoLoads',sheet,options:{structuralModel:text,placement:{rotationZDeg:90,translationM:[10,5,0]}}});
const source = {
  network:bundle.network,model:{name:'test.txt',text},sheets:[sheet],exports:[transfer],
  cases:['OPE','SUS'].map(type=>({type,conditionId:sheet.conditionId,key:type.toLowerCase()+':'+sheet.conditionId,
    displacements:[{nodeId:first.nodeId,disp:{translationM:[0.005,0.001,-0.002]}}]})),
};
const exchange = await prepareExchange(source);
const fill = () => {
  const data = exchangeTemplate(exchange);
  data.cases[0].resultCase = 'Synthetic OPE';
  data.cases[0].rows.find(r=>r.node===91).xyz=[1,4,-2];
  return data;
};

test('WASM placed model, template and signed comparison agree after 90° rotation',()=>{
  assert.equal(exchange.entries.length,2);
  const entry = exchange.entries[0];
  assert.equal(entry.mergedSha256,createHash('sha256').update(transfer.mergedModel).digest('hex'));
  assert.match(transfer.mergedModel,/load nodal3d \d+ nodeId=91/);
  assert.doesNotMatch(transfer.mergedModel,/case \d+ \S+ "(OPE|SUS):/);
  // At +90 degrees each global pipe vector (x,y,z) becomes (-y,x,z) in the rack.
  const line = transfer.mergedModel.split('\n').find(line=>line.includes('nodeId=91 ') && line.endsWith('caseId=1'));
  const components = Object.fromEntries(line.split(' ').map(token=>token.split('=')).filter(parts=>parts.length===2));
  const [fx,fy,fz,mx,my,mz] = first.loads[sheet.cases.findIndex(c=>c.id==='Do')];
  [-fy,fx,fz,-my,mx,mz].forEach((expected,i)=>{
    const field = ['fx','fy','fz','mx','my','mz'][i];
    assert.ok(Math.abs(Number(components[field])-expected)<1e-10,field);
  });
  const out = readReturn(exchange,JSON.stringify(fill()));
  const result = compareMotion(entry,out.get(entry.caseKey));
  assert.equal(result.compared,1);
  assert.equal(result.rows[0].pipe,first.nodeId);
  assert.ok(result.rows[0].pipeMinusRackMm.every((x,i)=>Math.abs(x-[1,2,0][i])<1e-10));
  assert.equal(result.resultCase,'Synthetic OPE');
  assert.ok(result.rows.slice(1).every(r=>r.pipeMinusRackMm===null && r.magnitudeMm===null));
  assert.equal(compareMotion(exchange.entries[1],out.get(exchange.entries[1].caseKey)).compared,0);
});

test('a stale model, placement, export, piping edit or changed displacement invalidates the previous return',async()=>{
  const text = JSON.stringify(fill());
  for (const edit of [s=>s.model.text+='\n',s=>s.exports[0].placement.rotationZDeg=45,s=>s.exports[0].fragment+='x',
      s=>s.exports[0].mergedModel+='\n',s=>s.network.name+='edited',s=>s.cases[0].displacements[0].disp.translationM[1]=0]) {
    const revised=structuredClone(source);
    edit(revised);
    const changed=await prepareExchange(revised);
    assert.throws(()=>readReturn(changed,text));
  }
});

test('rejects ambiguous or incomplete mappings and preserves measured zero', async()=>{
  for (const edit of [d=>d.unit='m',d=>d.axes='pipe XYZ',d=>d.cases.push(d.cases[0]),d=>d.cases[0].resultCase=' ',
      d=>d.cases[0].rows.push(d.cases[0].rows[0]),d=>d.cases[0].rows.push({node:999,xyz:[1,2,3]}),
      d=>d.cases[0].rows[0].xyz=[1,null,0],d=>d.cases[0].caseKey=d.cases[1].caseKey]) {
    const data=fill();
    edit(data);
    assert.throws(()=>readReturn(exchange,JSON.stringify(data)));
  }
  const zero=fill();
  zero.cases[0].rows.find(r=>r.node===91).xyz=[0,0,0];
  assert.deepEqual(readReturn(exchange,JSON.stringify(zero)).get(exchange.entries[0].caseKey).rows.get(91),[0,0,0]);
  for (const edit of [s=>s.sheets[0].converged=false,s=>s.sheets[0].initialStiffnessOnly=true,
      s=>s.sheets[0].axes.up=[0,1,0], s=>s.sheets[0].units.force="N",
      s=>s.sheets[0].signConvention="support on pipe",
      s=>s.sheets[0].cases.find(c=>c.id==="SUS").category="operatingTotal",
      s=>s.cases.push(s.cases[0]),s=>s.sheets[0].supports[0].positionM[0]++]) {
    const invalid=structuredClone(source);
    edit(invalid);
    await assert.rejects(prepareExchange(invalid));
  }
});
