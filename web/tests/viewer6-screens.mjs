// Review the documented rack example against the compiled app.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {open} from './workbench.mjs';

test('review a dimensioned rim in the two-pump model',async t=>{
  const p=await open(t);
  const dir='../thoughts/industrial-viewer-6';
  await mkdir(dir,{recursive:true});
  await p.setViewportSize({width:1356,height:691});
  const shot=async name=>{
    await p.mouse.move(1,1);
    await p.locator('#toast-stack .toast').first().waitFor({state:'hidden'});
    await p.waitForTimeout(750);
    await p.screenshot({path:dir+'/'+name+'.png'});
  };
  await p.setInputFiles('#catalog-file','../docs/examples/valve-rim.json');
  await p.locator('#catalog-status').filter({hasText:'Synthetic'}).waitFor({state:'attached'});
  await p.click('#structure-panel summary');
  await p.setInputFiles('#structure-file','../docs/examples/valve-rack.txt');
  await p.locator('#structure-status').filter({hasText:'valve-rack.txt'}).waitFor();
  await p.click('#rack-check');
  await p.selectOption('#rack-scope','rims');
  await p.click('#rack-run');
  const rim=p.locator('#rack-pairs [data-part=rim]');
  await rim.click();
  assert.match(await rim.innerText(),/-5.00 mm/);
  await shot('rim-review');
  await p.click('#project-catalog');
  assert.equal(await p.inputValue('#catalog-editor [name=wheelOD]'),'400');
  assert.ok(await p.locator('#catalog-editor').evaluate(d=>d.scrollHeight<=d.clientHeight+1));
  await shot('rim-editor');
  await p.keyboard.press('Escape');
  await p.click('#toggle-theme');
  await shot('rim-review-dark');
  await p.click('#rack-close');
  await p.click('#project-fit');
  for(const edge of [1,2]) {
    await p.locator('#project-tree [data-edge="'+edge+'"]').first().click({button:'right'});
    await p.locator('#model-actions').getByText('Add to pipe group').click();
  }
  await shot('pipe-group-dark');
});
