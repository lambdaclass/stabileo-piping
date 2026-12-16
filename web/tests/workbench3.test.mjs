import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open, save} from './workbench.mjs';

test('notebook commands fit, tag families isolate and inspector tabs retain selection',async t=>{
  const page = await open(t);
  await page.setViewportSize({width:1356,height:691});
  const before = await save(page);
  for (const task of ['results','model']) {
    await page.click('[data-workspace='+task+']');
    const overflow = await page.locator('#ribbon').evaluate(e=>e.scrollWidth-e.clientWidth);
    assert.equal(overflow, 0, task);
  }
  await page.selectOption('#project-line','RACK');
  const matches = page.locator('#project-tree [data-edge]');
  assert.ok(await matches.count()>0);
  await matches.first().click();
  const id = await page.inputValue('#quick-select');
  await page.click('#line-isolate');
  assert.equal(await page.getAttribute('#btn-isolate','aria-pressed'),'true');
  await page.click('#line-isolate');
  await page.click('[data-inspect=geometry]');
  assert.ok(await page.isVisible('#selection-readout [data-info=geometry]'));
  assert.ok(await page.isHidden('#editor-body'));
  await page.click('[data-inspect=edit]');
  assert.ok(await page.isVisible('#editor-body'));
  await page.click('[data-inspect=results]');
  assert.ok(await page.isVisible('#selection-readout [data-info=results]'));
  assert.equal(await page.inputValue('#quick-select'), id);
  assert.deepEqual((await save(page)).network,before.network);
});

test('section box clips tags and restores a named perspective across reload',async t=>{
  const page = await open(t);
  await page.selectOption('#quick-select','edge:4');
  await page.click('#btn-projection');
  await page.click('#view-tools summary');
  await page.click('#cut-selection');
  assert.ok(await page.isVisible('#cut-fields'));
  await page.fill('#cut-degreesZ','32');
  await page.click('#cut-apply');
  await page.fill('#view-name','Pump bay');
  await page.click('#view-save');
  await page.fill('#cut-centerX','900');
  await page.click('#cut-apply');
  await page.waitForFunction(()=>![...document.querySelectorAll('.viewer-label')].some(e=>getComputedStyle(e).visibility==='visible' && e.offsetWidth));
  await page.click('#cut-clear');
  assert.ok(await page.isHidden('#cut-flag'));
  await page.reload();
  await page.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  await page.click('#view-tools summary');
  await page.click('#view-open');
  assert.equal(await page.inputValue('#cut-degreesZ'),'32');
  assert.equal(await page.getAttribute('#btn-projection','aria-pressed'),'false');
  await page.click('#view-delete');
  assert.ok(await page.isDisabled('#view-open'));
});

test('section planes contain rotated corners and reject points beyond either end', async ()=>{
  const {SectionVolume}=await import('../src/section-box.ts');
  const {Vector3}=await import('three');
  const volume=new SectionVolume({center:[8,0,2],size:[6,2,3],degrees:[0,0,90]});
  for (const p of volume.corners) assert.ok(volume.contains(p));
  assert.ok(volume.contains(new Vector3(8,2.9,2)));
  assert.ok(!volume.contains(new Vector3(9.1,0,2)));
  assert.ok(!volume.contains(new Vector3(8,-3.1,2)));
});
