import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

const supports = (model) => model.network.nodes.filter((n) => n.support.kind !== 'free').map((n) => n.id);

test('exact supports show what changes and wait for approval', async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(60000);
  await page.click('#btn-new');
  await page.click('#nm-form button[type=submit]');
  await page.waitForFunction(() => /New line/.test(document.querySelector('#network-title').textContent));
  await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  const before = supports(await save(page));

  await page.click('#btn-exact-supports');
  await page.waitForSelector('#support-preview-dialog[open]');
  const rows = await page.$$eval('#support-preview-table tbody tr', (trs) =>
    Object.fromEntries(trs.map((tr) => [tr.cells[0].textContent.trim(), [tr.cells[1].textContent, tr.cells[2].textContent]])));
  for (const label of ['Estimated cost (USD)', 'Failed checks', 'Sustained stress S_L / S_h', 'Runs over the suggested span']) {
    assert.ok(rows[label], label);
  }
  // Nothing is applied yet, nor after keeping the current supports.
  await page.click('#support-preview-cancel');
  assert.deepEqual(supports(await save(page)), before);

  await page.click('#btn-exact-supports');
  await page.waitForSelector('#support-preview-dialog[open]');
  const moves = await page.locator('.preview-moves').innerText().catch(() => '');
  await page.click('#support-preview-form button[type=submit]');
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => /candidate rests/.test(x.textContent)));
  const after = supports(await save(page));
  const removed = before.filter((id) => !after.includes(id));
  for (const id of removed) assert.match(moves, new RegExp(`Removed from[^\\n]*\\b${id}\\b`));
  assert.equal(removed.length > 0, /Removed from/.test(moves));
});

test('an edit still waiting for its solve does not block the layout, and a double click runs once', async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(60000);
  await page.click('#btn-new');
  await page.click('#nm-form button[type=submit]');
  await page.waitForFunction(() => /New line/.test(document.querySelector('#network-title').textContent));
  await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });

  // In one task, so that the 220 ms live solve is still pending when the run starts.
  await page.evaluate(() => {
    const temp = document.querySelector('#op-temp');
    temp.value = '140';
    temp.dispatchEvent(new Event('input', { bubbles: true }));
    temp.dispatchEvent(new Event('change', { bubbles: true }));
    const button = document.querySelector('#btn-exact-supports');
    button.click();
    button.click();
  });
  await page.waitForSelector('#support-preview-dialog[open]');
  await page.waitForTimeout(600);
  await page.click('#support-preview-form button[type=submit]');
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => /candidate rests|line changed/.test(x.textContent)));
  const toasts = await page.$$eval('.toast', (xs) => xs.map((x) => x.textContent));
  assert.ok(toasts.some((x) => /candidate rests/.test(x)), toasts.join(' | '));
  assert.equal(toasts.filter((x) => /Branch and bound/.test(x)).length, 1);
  assert.equal((await save(page)).network.conditions[0].temperatureC, 140);
});
