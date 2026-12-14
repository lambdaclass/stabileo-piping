// Run after npm run build and npx playwright install chromium.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const key = 'stabileo-piping.autosave.v1';
const origin = 'http://workbench.test/';
let browser;
before(async () => { browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }); });
after(async () => browser?.close());

async function open(t) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(10000);
  await page.route(`${origin}**`, route => {
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    return route.fulfill({ path: resolve('dist', file) });
  });
  await page.goto(origin);
  await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  return page;
}

async function download(page, action) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  return readFile(await file.path(), 'utf8');
}

const stored = page => page.evaluate(k => localStorage.getItem(k), key);
const save = page => download(page, () => page.click('#btn-save')).then(JSON.parse);

test('a save during debounce is inputs only and reopens with fresh results', async t => {
  const page = await open(t);
  const before = await save(page);
  const text = await download(page, () => page.evaluate(() => {
    const input = document.querySelector('#op-temp');
    input.value = '94';
    input.dispatchEvent(new Event('input'));
    for (const id of ['btn-export-md', 'btn-export-html', 'btn-dl-md-2', 'btn-dl-html-2', 'btn-copy-md']) {
      if (!document.getElementById(id).disabled) throw new Error(`${id} enabled before solve`);
    }
    document.querySelector('#btn-save').click();
  }));
  const draft = JSON.parse(text);
  assert.equal(draft.network.conditions[0].temperatureC, 94);
  assert.ok(!('report' in draft) && !('evaluation' in draft));
  await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  const solved = await save(page);
  assert.ok(solved.report && solved.evaluation);
  assert.notEqual(solved.report, before.report);
  await page.click('#btn-undo');
  await page.waitForFunction(temp => +document.querySelector('#op-temp').value === temp, before.network.conditions[0].temperatureC);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForFunction(() => document.querySelector('#op-temp').value === '94');
  // The import solver omits optional hydraulic loss details. Compare the temperature-sensitive results.
  const reopened = await save(page);
  assert.ok(reopened.report);
  const stress = solved.evaluation.stress;
  assert.notEqual(stress.maxSeRatio, before.evaluation.stress.maxSeRatio);
  for (const field of ['maxSeRatio', 'maxSlRatio', 'maxDisplacementM']) {
    assert.ok(Math.abs(reopened.evaluation.stress[field] - stress[field]) < 1e-9, field);
  }
});

test('failed solve cannot export old results or replace the last solved autosave', async t => {
  const page = await open(t);
  const original = await stored(page);
  await page.evaluate(() => {
    const input = document.querySelector('#op-corrosion');
    input.value = '1000';
    input.dispatchEvent(new Event('change'));
  });
  await page.waitForSelector('#btn-undo[title*="unsolved"]');
  assert.ok(await page.isDisabled('#btn-export-html'));
  const draft = await save(page);
  assert.equal(draft.network.stressData.corrosionAllowanceM, 1);
  assert.ok(!draft.report && !draft.evaluation);
  assert.equal(await stored(page), original);
});

test('unreadable and unsolvable originals survive reload and can be downloaded', async t => {
  const page = await open(t);
  const saved = JSON.parse(await stored(page));
  saved.network.stressData = { corrosionAllowanceM: -1 };
  for (const raw of [JSON.stringify(saved), '{truncated']) {
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, raw]);
    for (let i = 0; i < 2; i++) {
      await page.reload();
      await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
      assert.equal(await stored(page), raw);
      assert.ok(await page.isVisible('#autosave-warning'));
    }
    assert.equal(await download(page, () => page.click('#download-recovery')), raw);
    page.once('dialog', d => d.dismiss());
    await page.click('#resume-autosave');
    assert.equal(await stored(page), raw);
    page.once('dialog', d => d.accept());
    await page.click('#resume-autosave');
    assert.ok(await page.isHidden('#autosave-warning'));
    assert.notEqual(await stored(page), raw);
  }
});

test('storage failure is visible and manual saving still works', async t => {
  const page = await open(t);
  await page.addInitScript(k => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === k) throw new DOMException('Full', 'QuotaExceededError');
      return write.call(this, name, value);
    };
  }, key);
  await page.reload();
  await page.waitForSelector('#autosave-warning');
  assert.ok(await page.isHidden('#resume-autosave'));
  assert.ok((await save(page)).evaluation);
});

test('static preview rejects input-only files instead of inventing results', async t => {
  const page = await open(t);
  const { network } = await save(page);
  await page.route('**/*.wasm', route => route.abort());
  await page.reload();
  await page.getByText('Static preview', { exact: true }).first().waitFor({ state: 'attached' });
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ network })),
  });
  await page.getByText(/This file has no saved results/).waitFor();
});
