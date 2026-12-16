import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCatalog,valveFamilies,nodeFamilies} from '../src/catalog.ts';
import {open,save} from './workbench.mjs';

const net={nodes:[{id:1,position:[0,0,0],support:{kind:'spring'},hydraulic:{kind:'junction'}},{id:2,position:[1,0,0]}],edges:[{id:3,from:1,to:2,kind:{kind:'valve',dn:100}}]};
const base={spec:'DEMO',source:'Test fixture',revision:'A'};
const valve={edge:3,dn:100,pressureClass:'Test',family:'ball',actuator:'electric',connection:'weld',faceM:.3};
test('catalog validates dimensions, family, provenance, size and assignment',()=>{
 const read=v=>parseCatalog(JSON.stringify({...base,valves:[{...valve,...v}]}),net);
 for(const family of valveFamilies) assert.equal(read({family,actuator:'none'}).valves[0].family,family);
 for(const bad of [{faceM:-1},{faceM:1.01},{dn:80},{family:'unknown'},{family:'check'},{pressureClass:''}]) assert.throws(()=>read(bad));
 for(const family of nodeFamilies) {
   const fixture=structuredClone(net);
   if(family==='blindFlange') fixture.edges[0].kind.kind='pipe';
   assert.equal(parseCatalog(JSON.stringify({...base,accessories:[{family,tag:'A',node:1,diameterM:1,heightM:2}]}),fixture).accessories.length,1);
 }
 assert.throws(()=>parseCatalog(JSON.stringify({...base,revision:'',valves:[valve]}),net));
});

test('declared valves and instruments remain separate from solver and reset with project',async t=>{
 const p=await open(t), before=await save(p), net=before.network;
 const edge=net.edges.find(e=>e.kind.kind==='valve');
 const data={...base,valves:[{...valve,edge:edge.id,dn:edge.kind.dn,faceM:.1}],
   lines:[{edge:edge.id,dn:edge.kind.dn,system:'Cooling',line:'CW-1'}],
   accessories:[{family:'gauge',tag:'PG-21',node:edge.from,diameterM:.12,heightM:.38}]};
 const load=async obj=>p.setInputFiles('#catalog-file',{name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});
 await load(data);
 await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('1 valves'),null,{timeout:5000});
 await p.selectOption('#project-line','Cooling / CW-1');
 assert.equal(await p.locator('#project-tree [data-edge]').count(),1);
 await p.selectOption('#quick-select','edge:'+edge.id);
 assert.match(await p.innerText('#selection-readout'),/0.100 m · declared/);
 await p.selectOption('#quick-select','node:'+edge.from);
 assert.match(await p.innerText('#selection-readout'),/PG-21/);
 await load({...data,valves:[{...data.valves[0],family:'gate',pressureClass:'150',faceM:'native'}]});
 await p.selectOption('#quick-select','edge:'+edge.id);
 await p.waitForFunction(()=>document.querySelector('#selection-readout').textContent.includes('built-in'),null,{timeout:4500});
 await load({...data,revision:''});
 await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('retained DEMO'));
 assert.deepEqual((await save(p)).network,net);
 await p.click('#example-summary');
 await p.click('[data-example="loop-network"]');
 await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('no catalog'));
});
