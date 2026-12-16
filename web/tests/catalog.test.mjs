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

test('visual editor validates assignments, exports native lookups and leaves the network alone',async t=>{
  const p=await open(t), net=(await save(p)).network;
  const e=net.edges.find(e=>e.kind.kind==='valve');
  const d=p.locator('#catalog-editor');
  const input=name=>d.locator('[name="'+name+'"]');
  const submit=async()=>{await d.locator('[type=submit]').click();await d.waitFor({state:'detached',timeout:3500});};
  await p.selectOption('#quick-select','edge:'+e.id);
  await p.click('#project-catalog');
  for (const [key,value] of Object.entries({spec:'DEMO',revision:'A',source:'Fixture',pressureClass:'150',face:'999999'}))
    await input(key).fill(value);
  await d.locator('[type=submit]').click();
  await d.locator('output').filter({hasText:'face length'}).waitFor({timeout:3000});
  await input('mode').selectOption('built-in');
  await submit();
  assert.match(await p.innerText('#selection-readout'),/built-in/);
  await p.click('#project-catalog');
  await d.getByRole('button',{name:'Line',exact:true}).click();
  await input('system').fill('Cooling');
  await input('line').fill('CW-01');
  await submit();
  const branch=p.locator('#project-tree [data-system="Cooling"]');
  assert.match(await branch.innerText(),/CW-01/);
  assert.equal(await branch.locator('[data-edge]').count(),1);
  await p.fill('#project-filter','Cooling');
  assert.equal(await p.locator('#project-tree [data-edge]').count(),1);
  await p.fill('#project-filter','');
  await p.click('#project-catalog');
  await d.getByRole('button',{name:'Accessory',exact:true}).click();
  await input('target').selectOption(String(e.from));
  for(const [key,value] of Object.entries({tag:'TI-42',diameter:'120',height:'380'})) await input(key).fill(value);
  await submit();
  assert.match(await p.innerText('#selection-readout'),/TI-42/);
  await p.click('#project-catalog');
  const [dl]=await Promise.all([p.waitForEvent('download'),d.locator('[data-export]').click()]);
  const file=JSON.parse(await (await import('node:fs/promises')).readFile(await dl.path(),'utf8'));
  assert.equal(file.valves[0].faceM,'native');
  assert.equal(file.lines[0].edge,e.id);
  assert.equal(file.accessories[0].diameterM,.12);
  await d.locator('[data-remove]').click();
  await d.waitFor({state:'detached'});
  assert.doesNotMatch(await p.innerText('#selection-readout'),/TI-42/);
  assert.deepEqual((await save(p)).network,net);
});
