import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

test('case, envelope, filters and linked model views share one stress scope', async t => {
  const page = await open(t);
  const initial = await save(page);
  await page.click('[data-workspace="results"]');
  assert.match(await page.innerText('#scope-peak'), /L4 EXP · Max 109.8% at E3, E5/);
  await page.click('[data-stress-filter="fail"]');
  const ids = () => page.locator('#stress-table tbody tr[data-select-edge]').evaluateAll(rows => rows.map(r => r.dataset.selectEdge));
  assert.deepEqual(await ids(), ['3','5']);
  await page.selectOption('#case-select', 'sus:OPE1');
  for (const id of ['scope-peak','color-legend','status-max']) assert.match(await page.innerText(`#${id}`), /42.0% at E10/);
  assert.match(await page.innerText('#project-tree [data-edge="3"]'), /6.1%/);
  assert.deepEqual(await ids(), []);
  assert.match(await page.innerText('#governing-case'), /L4 EXP · 109.8%/);
  await page.click('[data-stress-scope="envelope"]');
  assert.deepEqual(await ids(), ['3','5']);
  assert.match(await page.innerText('#color-legend'), /envelope.*109.8%/);
  await page.click('#governing-case');
  assert.equal(await page.inputValue('#case-select'), 'exp:OPE1');
  assert.equal(await page.inputValue('#quick-select'), 'edge:3');
  await page.selectOption('#case-select','ope:OPE1');
  assert.match(await page.innerText('#scope-peak'), /no code check/i);
  assert.equal(await page.isHidden('#review-focus'), true);
  assert.deepEqual(await ids(), []);
  assert.deepEqual((await save(page)).network, initial.network);
});

test('switching tasks, CAD palette and camera does not modify model or history', async t => {
  const page = await open(t);
  await page.click('[data-workspace="analysis"]');
  assert.ok(await page.isVisible('#cases-table'));
  await page.click('[data-workspace="deliverables"]');
  assert.ok(await page.isVisible('#report-select'));
  await page.click('[data-workspace="model"]');
  assert.ok(await page.isVisible('#line-table'));
  await page.click('#btn-projection');
  await page.waitForSelector('#drawing-scale', {state:'hidden'});
  await page.click('#display-menu summary');
  await page.uncheck('[data-display="drafting"]');
  assert.equal(await page.locator('.model-frame.drafting').count(), 0);
  await page.click('#btn-projection');
  await page.waitForSelector('#drawing-scale');
  assert.ok(await page.isDisabled('#btn-undo'));
});

test('line findings lead to the correct pump and expansion case, independent of prior selection', async t => {
  const page = await open(t);
  await page.selectOption('#case-select','sus:OPE1');
  await page.click('.finding[data-focus-edge="5"]');
  assert.equal(await page.inputValue('#case-select'), 'exp:OPE1');
  assert.equal(await page.inputValue('#quick-select'), 'edge:5');
  await page.selectOption('#quick-select', '');
  await page.click('.finding[data-pump][data-focus-edge="6"]');
  assert.equal(await page.inputValue('#pump-result-grid select'), '6');
  assert.equal(await page.inputValue('#quick-select'), 'edge:6');
});
