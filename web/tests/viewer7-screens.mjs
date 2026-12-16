import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {open,download} from './workbench.mjs';

test('piping review without a structural reference',async t=>{
  const p=await open(t);
  const dir='../thoughts/industrial-viewer-7';
  await mkdir(dir,{recursive:true});
  await p.setViewportSize({width:1356,height:691});
  const shot=async name=>{
    await p.mouse.move(1,1);
    await p.locator('#toast-stack .toast').first().waitFor({state:'hidden'});
    await p.waitForTimeout(760);
    await p.screenshot({path:dir+'/'+name+'.png'});
  };
  await p.setInputFiles('#catalog-file','../docs/examples/piping-check.json');
  await p.locator('#catalog-status').filter({hasText:'3 envelopes'}).waitFor({state:'attached'});
  await p.click('#view-tools summary');
  await p.click('#piping-check');
  const row=p.locator('#rack-pairs [data-part=actuator]').first();
  await row.click();
  assert.equal(await row.getAttribute('data-state'),'Overlap');
  await shot('actuator');
  const report=await download(p,()=>p.click('#rack-report'));
  await writeFile(dir+'/piping-review.json',report);
  await p.click('#rack-compact');
  await shot('compact');
  await p.click('#rack-next');
  await shot('next');
});
