import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open,save} from './workbench.mjs';
import {pumpFrame} from '../src/pump-frame.ts';
import {buildPump} from '../src/viewer-components.ts';
import {Vector3} from 'three';

test('pump casting leaves the analysis frame and both flange centres intact',()=>{
  const a=new Vector3(3.5,-2.5,1),b=new Vector3(5,-2.5,1);
  const f=pumpFrame({centerInferred:true,centerM:a.toArray(),shaftAxis:[0,1,0],nozzles:[
    {position:[0,0,0],axisGlobal:[0,1,0]},{position:[0,-1.5,0],axisGlobal:[0,0,1]},
  ]},a,b);
  const original=f.body.clone();
  const built=buildPump({add:(_,geo)=>{assert.ok(geo.attributes.position.array.every(Number.isFinite));geo.dispose();}},
    f.body,4,1.5,.1683,.1683,.1683,24,f);
  assert.ok(f.body.equals(original));
  assert.ok(f.center.equals(a));
  assert.ok(!built.bodyBounds.containsPoint(a));
  for(const [i,points] of built.necks.entries()){
    assert.ok(points.at(-1).equals(f.ports[i].point));
    assert.ok(points.at(-1).clone().sub(points.at(-2)).normalize().dot(f.ports[i].axis)>.99999);
  }
});

test('adaptive line data and loads inspector preserve selection, model and units',async t=>{
  const p=await open(t), initial=await save(p);
  await p.setViewportSize({width:1356,height:691});
  const rect=await p.locator('#viewport-stage').boundingBox();
  assert.ok(rect.width>=1100 && rect.height>=450);
  await p.click('#line-summary');
  assert.ok(await p.isVisible('#project-overview dl'));
  await p.selectOption('#quick-select','edge:4');
  await p.click('[data-inspect=loads]');
  await p.selectOption('#case-select','ope:OPE1');
  assert.match(await p.innerText('#load-inspector'),/N4 .*\n[\s\S]*kN·m[\s\S]*N5 /);
  await p.click('#btn-units');
  assert.match(await p.innerText('#load-inspector'),/ft·lb/);
  await p.click('[data-inspect=geometry]');
  assert.ok(await p.isHidden('#load-inspector'));
  assert.deepEqual((await save(p)).network,initial.network);
});

test('clearance scan ranks all pipes, switches insulation and focuses the right pair',async t=>{
  const p=await open(t),before=await save(p);
  await p.click('#structure-panel summary');
  await p.click('#structure-demo');
  await p.click('#rack-check');
  await p.waitForSelector('#rack-pairs button');
  assert.match(await p.innerText('#rack-count'),/14 pipes × 17 profiles/);
  const button=p.locator('#rack-pairs button').first();
  assert.equal(await button.getAttribute('data-state'),'Overlap');
  const [edge,member]=(await button.locator('b').innerText()).split(' / ');
  await button.click();
  assert.equal(await p.inputValue('#quick-select'),'edge:'+edge.slice(1));
  assert.equal(await p.inputValue('#rack-member'),member.slice(1));
  assert.match(await p.innerText('#path-note'),/35.85 mm · Insulated -14.15 mm/);
  await p.uncheck('#rack-insulated');
  assert.equal(await p.locator('#rack-pairs button').count(),0);
  await p.click('#rack-run');
  await p.waitForSelector('#rack-pairs [data-state=Clear]');
  assert.equal(await p.locator('#rack-pairs [data-state=Overlap]').count(),0);
  await p.click('#structure-clear');
  assert.ok(await p.isHidden('#rack-review'));
  assert.deepEqual((await save(p)).network,before.network);
});

test('pins recompute on recall, survive reload, and require the matching rack',async t=>{
  const p=await open(t);
  const tools=()=>p.click('#view-tools summary');
  await tools();
  await p.selectOption('#path-a','12');
  await p.selectOption('#path-b','13');
  await p.click('#path-measure');
  const initial=await p.innerText('#path-note');
  await p.reload();
  await p.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  await tools();
  await p.click('#pin-open');
  assert.equal(await p.innerText('#path-note'),initial);
  await p.click('#structure-panel summary');
  await p.click('#structure-demo');
  await p.selectOption('#rack-member','7');
  await tools();
  await p.selectOption('#path-b','rack');
  await p.click('#path-measure');
  await p.click('#structure-clear');
  await tools();
  await p.click('#pin-open');
  assert.match(await p.innerText('#view-message'),/original rack/);
  await p.click('#pin-drop');
  await p.click('#pin-drop');
  assert.ok(await p.isDisabled('#pin-open'));
});

test('operating-only nodal input follows the case without leaking into sustained loads',async t=>{
  const page=await open(t);
  const {network}=await save(page);
  network.name='Operating load inspector';
  network.stressData={...network.stressData,cases:{OPE1:{loads:{4:[1,2,3,4,5,6]}}}};
  await page.setInputFiles('#file-upload',{name:'loads.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(network))});
  await page.waitForFunction(()=>document.body.innerText.includes('Operating load inspector'));
  await page.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  await page.selectOption('#quick-select','node:4');
  await page.click('[data-inspect=loads]');
  await page.selectOption('#case-select','ope:OPE1');
  const inspector=page.locator('#load-inspector');
  assert.match(await inspector.innerText(),/Applied · operating case[\s\S]*6\.00/);
  assert.doesNotMatch(await inspector.innerText(),/No direct nodal load/);
  await page.selectOption('#case-select','sus:OPE1');
  assert.doesNotMatch(await inspector.innerText(),/Applied · operating case/);
  assert.match(await inspector.innerText(),/No direct nodal load/);
});
