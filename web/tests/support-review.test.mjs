import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

test('support review navigates the filtered nodes and uses the active case and units', async t => {
  const page = await open(t);
  const initial = await save(page);
  const panel = page.locator('#support-legend');
  const rest = initial.network.nodes.filter(n => n.support.kind === 'rest');
  const viewport = page.locator('#viewport-stage');
  const before = await viewport.boundingBox();
  await page.click('#btn-support-legend');
  assert.deepEqual(await viewport.boundingBox(), before);
  assert.ok(await panel.locator('[data-kind="lineStop"]').isDisabled());
  await panel.locator('[data-kind="rest"]').click();
  assert.equal(await page.inputValue('#quick-select'), 'node:' + rest[0].id);
  assert.match(await panel.innerText(), /EXP range reactions/);
  assert.equal(await panel.locator('table').count(), 0);
  await panel.getByRole('button', { name: 'Previous support' }).click();
  assert.equal(await page.inputValue('#quick-select'), 'node:' + rest.at(-1).id);
  await panel.getByRole('button', { name: 'Next support' }).click();
  assert.equal(await page.inputValue('#quick-select'), 'node:' + rest[0].id);
  await panel.locator('select').selectOption('ope:OPE1');
  assert.equal(await page.inputValue('#case-select'), 'ope:OPE1');
  await panel.locator('[data-tags]').click();
  await page.waitForSelector('.viewer-label.support:visible');
  await panel.locator('[data-kind="guide"]').click();
  await panel.locator('[data-view="line"]').click();
  await page.waitForFunction(() => {
    const tags = [...document.querySelectorAll('.viewer-label.support')].filter(e => getComputedStyle(e).visibility === 'visible');
    return tags.length === 1 && tags[0].textContent.includes('Guide');
  });
  const cells = () => panel.locator('td').allTextContents();
  const check = async () => {
    const id = (await page.inputValue('#quick-select')).split(':')[1];
    const source = page.locator(`#reactions-table tr[data-select-node="${id}"] td.num`);
    assert.equal((await cells()).length, 6);
    assert.deepEqual(await cells(), await source.allTextContents());
  };
  await check();
  await page.click('#btn-units');
  await check();
  assert.match(await panel.innerText(), /ft·lb/);
  for (const view of ['detail', 'post', 'line']) await panel.locator(`[data-view="${view}"]`).click();
  await panel.getByRole('button', { name: 'Close support review' }).click();
  assert.ok(await panel.isHidden());
  await page.locator('.viewer-label.support:visible').filter({ hasText: 'Rest' }).first().waitFor();
  assert.deepEqual((await save(page)).network, initial.network);
});

test('drawing presets and manual layer controls stay in sync', async t => {
  const page = await open(t);
  await page.click('#display-menu summary');
  await page.click('[data-layers="clean"]');
  for (const key of ['nodeNumbers', 'equipmentTags', 'supportTags']) {
    assert.ok(!await page.isChecked(`[data-display="${key}"]`));
  }
  await page.click('[data-layers="supports"]');
  await page.waitForSelector('.viewer-label.support:visible');
  await page.check('[data-display="restraintArrows"]');
  await page.click('[data-layers="nodes"]');
  assert.ok(await page.isChecked('[data-display="nodeNumbers"]'));
  assert.equal(await page.getAttribute('#btn-toggle-labels', 'aria-pressed'), 'true');
  await page.uncheck('[data-display="equipmentTags"]');
  assert.equal(await page.locator('[data-layers][aria-pressed="true"]').count(), 0);
  await page.click('#display-menu summary');
  await page.click('#btn-toggle-labels');
  assert.equal(await page.getAttribute('#btn-toggle-labels', 'aria-pressed'), 'false');
});
