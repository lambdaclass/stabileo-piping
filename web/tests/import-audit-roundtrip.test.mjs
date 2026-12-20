import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {initSync,execute_command_json as execute,load_example_bundle_json} from '../src/wasm/piping_wasm.js';
import {compareWire,roundTrip} from '../src/import-audit-roundtrip.ts';

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
const pump=JSON.parse(load_example_bundle_json('pump-to-vessel')).data.network;

test('WASM PCF and CII neutral round trips expose changes behind equal node and edge counts',()=>{
  const snapshot=structuredClone(pump);
  for (const [format,id] of [['pcf',9],['cii',6]]) {
    const {audit:a}=roundTrip(pump,format,execute);
    assert.equal(a.nodePairs.length,17);
    assert.equal(a.edgePairs.length,17);
    assert.equal(new Map(a.edgePairs).get(6),id);
    assert.deepEqual(a.changes.filter(c=>c.field==='Component type').map(c=>[c.source,c.before,c.after]),
      format==='pcf' ? [] : [['E4','pump','valve'],['E6','pump','valve']]);
    if (format==='pcf') {
      assert.ok(a.importWarnings.some(w=>w.code==='pcfPumpExtension'));
      assert.deepEqual(a.changes.filter(c=>['E4','E6'].includes(c.source)),[]);
    } else {
      assert.ok(a.importWarnings.some(w=>w.code==='ciiRigidHydraulics'));
      for (const pumpId of [4,6])
        assert.ok(a.exportWarnings.some(w=>w.includes('Pump E'+pumpId+' uses a RIGID element')));
    }
    assert.ok(a.changes.some(c=>c.field==='minor_loss_k' && c.source==='E1' && c.before===0.5 && c.after===0));
    assert.ok(a.importWarnings.length>0);
  }
  assert.deepEqual(pump,snapshot);
});

test('matching uses geometry and reports orientation, changed supports, lost wall sections and loads',()=>{
  const a=structuredClone(pump);
  a.stressData={sections:{1:{odM:0.11,wallM:0.002}}};
  a.nodes[0].externalLoadKn=[1,0,0,0,0,0];
  const b=structuredClone(pump);
  b.nodes[0].support={kind:'free'};
  b.nodes[0].position[0]+=0.000001;
  [b.edges[0].from,b.edges[0].to]=[2,1];
  b.edges[0].kind.schedule='80';
  assert.deepEqual(compareWire(a,b).changes.map(c=>c.field).sort(),
    ['Direction','External load · kN, kN·m','Recorded section','Restraint','schedule']);
  b.nodes[0].position[0]+=0.00001;
  const r=compareWire(a,b);
  assert.equal(r.edgePairs.length,16);
  assert.ok(!r.changes.some(c=>c.field==='schedule'));
});

test('ambiguous endpoint and parallel edge pairings never compare attributes',()=>{
  for(const side of [0,1]) for (const kind of ['nodes','edges']) {
    const pair=[structuredClone(pump),structuredClone(pump)];
    const items=pair[side][kind];
    items.push({...items[0],id:70});
    const r=compareWire(...pair);
    assert.equal(r.edgePairs.length,16);
    assert.ok(r.changes.every(c=>c.group==='Topology'));
    items.at(-1).id=1;
    assert.throws(()=>compareWire(...pair),/Ambiguous/);
  }
});
test('an exchange error is explicit and does not produce an empty comparison',()=>{
  assert.throws(()=>roundTrip({...pump,edges:[]},'pcf',execute),/exportPcf/);
});

if (process.env.PCF_AUDIT_DIR) test('local PCF corpus keeps one-to-one run accounting through real WASM exchange',t=>{
  const root=process.env.PCF_AUDIT_DIR;
  const files=readdirSync(root,{recursive:true}).filter(name=>/\.pcf$/i.test(name)).sort();
  const stats={files:files.length,sourceRejected:0,exchangeRejected:0,compared:0,runs:0,paired:0,returned:0};
  for(const name of files) {
    const content=readFileSync(join(root,name),'utf8');
    const source=JSON.parse(execute(JSON.stringify({command:'importPcf',content})));
    if(source.status!=='ok') { stats.sourceRejected++; continue; }
    let result;
    try { result=roundTrip(source.data.network,'pcf',execute).audit; }
    catch(e) { if (!/exportPcf|importPcf/.test(e.message)) throw e; stats.exchangeRejected++; continue; }
    const {edgePairs,counts,changes}=result;
    for(const i of [0,1]) assert.equal(new Set(edgePairs.map(x=>x[i])).size,edgePairs.length);
    assert.equal(edgePairs.length+changes.filter(c=>c.source?.startsWith('E')&&!c.returned).length,counts.sourceEdges);
    assert.equal(edgePairs.length+changes.filter(c=>!c.source&&c.returned?.startsWith('E')).length,counts.returnedEdges);
    stats.compared++;
    stats.runs+=counts.sourceEdges;
    stats.paired+=edgePairs.length;
    stats.returned+=counts.returnedEdges;
  }
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.compared>0);
});
