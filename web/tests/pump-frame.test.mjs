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

test('rotated network shows the API table components and governing case on both nozzles',async t=>{
 const {save}=await import('./workbench.mjs');
 const page=await open(t);
 const {network}=await save(page);
 network.name='Rotated pump review';
 for(const node of network.nodes){
   const [x,y,z]=node.position;
   node.position=[-y,x,z];
 }
 await page.setInputFiles('#file-upload',{name:'rotated.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(network))});
 await page.waitForFunction(()=>document.body.innerText.includes('Rotated pump review'),null,{timeout:5000});
 await page.waitForSelector('#btn-export-md:enabled',{state:'attached'});
 await page.click('[data-workspace=results]');
 await page.click('[data-result-grid=pumps]');
 const panel=page.locator('#pump-result-grid');
 for(const [i,port] of ['Suction','Discharge'].entries()){
   await page.selectOption('[aria-label="Pump nozzle"]',port);
   const row=await panel.locator('table tbody').nth(i).locator('tr').first().locator('td').allTextContents();
   for(const mode of ['force','moment']){
     await page.selectOption('[aria-label="Pump arrows"]',mode);
     const values=await page.locator('.pump-vectors span').allTextContents();
     const cols=mode==='force'?[0,1,2]:[4,5,6];
     assert.equal(values.length,3);
     for(const [j,v] of values.entries()) assert.ok(Math.abs(Number(v.slice(2))-Number(row[cols[j]]))<.006,v+' vs '+row[cols[j]]);
     assert.match(await page.innerText('.pump-vectors'),/OPE1/);
   }
 }
 assert.match(await page.innerText('#review-context'),/Governing/);
});
