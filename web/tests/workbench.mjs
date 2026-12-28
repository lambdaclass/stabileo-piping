// Run after npm run build and npx playwright install chromium.
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const origin = 'http://workbench.test/';
let browser;
before(async () => { browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }); });
after(async () => browser?.close());

export async function open(t, {deviceScaleFactor = 1} = {}) {
  const page = await browser.newPage({deviceScaleFactor});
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

export async function download(page, action) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  return readFile(await file.path(), 'utf8');
}

export const save = page => download(page, () => page.click('#btn-save')).then(JSON.parse);
