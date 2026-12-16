import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from './workbench.mjs';
import { pumpFrame } from '../src/pump-frame.ts';
import { Vector3 } from 'three';

test('rotated pump uses signed analysis axes and preserves all face orientations',()=>{
  const a=new Vector3(3,2,1), b=new Vector3(3,4,2);
  const check={centerM:[3,4,1],shaftAxis:[0,1,0],nozzles:[
    {position:[-2,0,0],axisGlobal:[0,-1,0]}, {position:[0,0,1],axisGlobal:[0,0,1]},
  ]};
  const frame=pumpFrame(check,a,b);
  assert.ok(frame.ports[1].point.equals(b));
  assert.ok(frame.axes[1].equals(new Vector3(-1,0,0)));
  check.nozzles[1].axisGlobal=[1,0,0];
  assert.equal(pumpFrame(check,a,b).ports[1].axis.x,1);
  assert.equal(pumpFrame(check,a,b.clone().setZ(3)),undefined);
});

test('pump inspector identifies the resolved nozzles and distinguishes inferred geometry',async t=>{
  const page=await open(t);
  await page.selectOption('#quick-select','edge:4');
  const text=await page.innerText('#selection-readout');
  assert.match(text,/Suction\s+end/i);
  assert.match(text,/Discharge\s+top/i);
  assert.match(text,/Shaft\s+inferred/i);
});
