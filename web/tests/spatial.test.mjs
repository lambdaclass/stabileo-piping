import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 as V } from 'three';
import { between, clearance, status, segments } from '../src/spatial.ts';
import { StructuralLayer } from '../src/structure.ts';
import { open, save, download } from './workbench.mjs';

test('finite paths separate axes, bare steel and insulation including degenerate and skew segments',()=>{
  const a={points:[new V(),new V(2,0,0)],radius:0.1,insulation:0.04};
  const b={points:[new V(1,-2,.3),new V(1,2,.3)],radius:.15,insulation:.01};
  const hit=between(a,b);
  assert.equal(hit.distance,.3);
  assert.equal(hit.a.x,1);
  const gaps=clearance(a,hit.distance,b);
  assert.equal(status(gaps.bare),'Clear');
  assert.equal(status(gaps.insulated),'Contact');
  b.insulation=.02;
  assert.equal(status(clearance(a,hit.distance,b).insulated),'Overlap');
  assert.equal(segments(new V(),new V(),new V(1,1,0),new V(1,-1,0)).distance,1);
  assert.equal(segments(...a.points,new V(4,0,0),new V(5,0,0)).distance,2);
});

test('profile faces use rack placement and do not treat the axis as steel',()=>{
 const rack=new StructuralLayer({members:[{id:5,start:[4,5,0],end:[4,9,0],attrs:{sectionId:1,materialId:4}}],
  sections:{1:{shape:'rect',b:.2,h:.4}},materials:{4:{name:'Example'}},skipped:0});
 rack.place({translationM:[4,5,0],rotationZDeg:90});
 assert.equal(rack.inspect(5).material,'Example');
 const run={points:[new V(2,-1,.3),new V(2,1,.3)],radius:.1,insulation:.02};
 const hit=rack.approach(run,5);
 assert.ok(Math.abs(hit.distance-.1)<1e-6);
 assert.equal(status(clearance(run,hit.distance).bare),'Contact');
 assert.equal(status(clearance(run,hit.distance).insulated),'Overlap');
 assert.equal(rack.approach(run,6),undefined);
 rack.dispose();
});

test('rack inspection, pin and reference removal preserve piping',async t=>{
 const page=await open(t), before=await save(page);
 await page.click('#structure-panel summary');
 await page.click('#structure-demo');
 await page.selectOption('#rack-member','7');
 assert.match(await page.innerText('#rack-detail'),/Material missing.*2.000 m/);
 await page.click('#rack-focus');
 await page.click('#view-tools summary');
 await page.selectOption('#path-b','rack');
 await page.click('#path-measure');
 assert.match(await page.innerText('#path-note'),/Developed.*\nM7.*\nSteel.*Insulated/);
 await page.click('#structure-clear');
 assert.ok(await page.isHidden('#path-note'));
 assert.deepEqual((await save(page)).network,before.network);
});

test('relative motion transforms rack vectors without point translation',async()=>{
  const {relativeMotion}=await import('../src/spatial.ts');
  const result=relativeMotion([.005,.001,-.002],[1,4,-2],90);
  assert.ok(result.every((x,i)=>Math.abs(x-[.001,.002,0][i])<1e-10));
});

test('load destination, matching condition and rack node gate manual comparison',async t=>{
  const p=await open(t), {network}=await save(p);
  const node=network.nodes.find(n=>n.support.kind==='guide');
  await p.setInputFiles('#stabileo-model-file',{name:'dest.txt',mimeType:'text/plain',
    buffer:Buffer.from('stabileo-model 1\nmode 3d\nnode 91 '+node.position.join(' ')+'\nnode 92 100 101 102\nmember 1 frame 91 92')});
  await p.click('#btn-support-legend');
  await p.selectOption('#case-select','ope:OPE1');
  await p.selectOption('#quick-select','node:'+node.id);
  await p.waitForSelector('.transfer',{timeout:6000});
  assert.match(await p.innerText('.transfer'),/dest.txt · N91/);
  await p.click('.rack-motion summary');
  for(const axis of 'XYZ') await p.fill('[aria-label="Rack '+axis+' mm"]','2');
  assert.match(await p.innerText('.rack-motion output'),/pipe XYZ \(mm\)/);
  const source=JSON.parse(await download(p,()=>p.click('.rack-motion [data-template]')));
  assert.equal(source.caseKey,'ope:OPE1');
  const data={...source,rows:[{node:91,xyz:[2,2,2]}]};
  const manual=await p.innerText('.rack-motion output');
  const load=async value=>p.setInputFiles('.rack-motion input[type=file]',{name:'motion.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(value))});
  await load(data);
  await p.locator('.rack-motion small').filter({hasText:'motion.json'}).waitFor();
  assert.equal(await p.innerText('.rack-motion output'),manual);
  assert.equal(await p.isEditable('[aria-label="Rack X mm"]'),false);
  await load({...data,caseKey:'sus:OPE1'});
  await p.locator('.rack-motion [role=alert]').filter({hasText:'Mismatched caseKey'}).waitFor();
  assert.equal(await p.innerText('.rack-motion output'),manual);
  await p.click('.rack-motion [data-clear]');
  assert.equal(await p.innerText('.rack-motion output'),'');
  assert.equal(await p.isEditable('[aria-label="Rack X mm"]'),true);
  await p.selectOption('#case-select','exp:OPE1');
  assert.equal(await p.locator('.rack-motion').count(),0);
});

test('rack displacement file is specific to case, node, units, placement and export revision',async()=>{
  const {motionTemplate,parseMotion}=await import('../src/rack-motion.ts');
  const model={name:'test',text:'frame'};
  const out={supports:[{target:{kind:'node',modelNodeId:1}},{target:{kind:'member',memberId:2}}],
    placement:{rotationZDeg:0},toleranceM:.005,fragment:'loads'};
  const template=motionTemplate(model,out,'ope:hot');
  assert.equal(template.rows.length,1);
  const row={node:1,xyz:[1,2,3]};
  const data={...template,rows:[row]};
  assert.deepEqual(parseMotion(JSON.stringify(data),template).get(1),row.xyz);
  for (const change of [{rows:[]},{rows:[row,row]},{rows:[{...row,node:2}]},{rows:template.rows},{unit:'m'},
    {axes:'pipe XYZ'},{caseKey:'sus:hot'},{model:'new'}])
    assert.throws(()=>parseMotion(JSON.stringify({...data,...change}),template));
  for(const change of [{fragment:'other'},{placement:{rotationZDeg:90}}])
    assert.throws(()=>parseMotion(JSON.stringify(data),motionTemplate(model,{...out,...change},'ope:hot')));
  assert.throws(()=>parseMotion(JSON.stringify(data),motionTemplate({...model,text:'other'},out,'ope:hot')));
});
