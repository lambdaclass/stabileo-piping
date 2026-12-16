import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

test('drawing focus gives the canvas room and restores the selected case and split layout', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1356, height: 691 });
  const initial = await save(page);
  await page.click('[data-workspace="results"]');
  await page.selectOption('#case-select', 'sus:OPE1');
  await page.click('#toggle-ribbon');
  const stage = page.locator('#viewport-stage');
  const before = await stage.boundingBox();
  await page.click('#toggle-focus');
  const focused = await stage.boundingBox();
  assert.ok(focused.width * focused.height >= 0.7 * 1356 * 691);
  assert.ok(await page.isHidden('#inspector'));
  assert.ok(await page.isVisible('#case-select'));
  assert.ok(await page.isVisible('#btn-measure'));
  await page.keyboard.press('z');
  assert.deepEqual(await stage.boundingBox(), before);
  assert.equal(await page.inputValue('#case-select'), 'sus:OPE1');
  assert.ok(await page.isHidden('#ribbon'));
  assert.ok(await page.isVisible('#stress-table'));
  await page.click('#toggle-ribbon');
  assert.deepEqual((await save(page)).network, initial.network);
});

test('focus respects hidden panels and search restores the explorer', async t => {
  const page = await open(t);
  await page.click('#toggle-properties');
  await page.keyboard.press('z');
  await page.click('#btn-support-legend');
  assert.ok(await page.isVisible('.model-frame #support-legend'));
  await page.click('#toggle-focus');
  assert.equal(await page.getAttribute('#btn-support-legend', 'aria-pressed'), 'false');
  assert.ok(await page.isHidden('#properties'));
  await page.keyboard.press('z');
  await page.keyboard.press('Control+f');
  assert.ok(await page.isVisible('#project-filter'));
  await page.keyboard.type('z');
  assert.equal(await page.inputValue('#project-filter'), 'z');
  assert.equal(await page.getAttribute('#toggle-focus', 'aria-pressed'), 'false');
});
