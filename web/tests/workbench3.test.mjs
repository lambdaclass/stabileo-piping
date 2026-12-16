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
