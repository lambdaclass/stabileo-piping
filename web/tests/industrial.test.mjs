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
