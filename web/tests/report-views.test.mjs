import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

const invoke = (page, selector) => page.locator(selector).evaluate(button => button.click());
const print = page => invoke(page, '#btn-report-print');
const prints = page => page.evaluate(() => window.printCalls);
async function setup(t) {
  const page = await open(t);
  page.setDefaultTimeout(25000);
  await page.evaluate(() => {
    window.printCalls = 0;
    window.print = () => { window.printCalls++; };
  });
  await invoke(page, '[data-mode=model]');
  await page.click('#view-tools summary');
  return page;
}

async function nameView(page, name) {
  await page.fill('#view-name', name);
  await page.click('#view-save');
  assert.equal(await page.inputValue('#saved-views'), name);
}

async function attach(page) {
  await page.click('#view-attach');
  await page.waitForFunction(() => !document.querySelector('#view-attachment').textContent.startsWith('Capturing'));
  assert.match(await page.textContent('#view-attachment'), /attached ·/);
}

async function pdf(page) {
  await print(page);
  const bytes = (await page.pdf({printBackground:true, preferCSSPageSize:true})).toString('latin1');
  return (bytes.match(/\/Type\s*\/Page\b/g) ?? []).length;
}

test('Print / PDF appends two named model drawings without changing tables, camera or project', async t => {
  const page = await setup(t);
  const before = (await save(page)).network;
  const base = await pdf(page);
  const tables = () => page.locator('#print-root table').allTextContents();
  const original = await tables();
  assert.ok(original.length);
  const name = 'Plant <b>north</b> & west';
  await nameView(page, name);
  await attach(page);
  await page.click('#view-tools-close');
  await page.selectOption('#quick-select', 'edge:4');
  await page.click('[data-preset=top]');
  await page.waitForFunction(() => document.querySelector('#drawing-view').textContent.includes('TOP'));
  await page.click('#view-tools summary');
  await page.click('[data-vis=only]');
  await page.click('#cut-selection');
  await nameView(page, 'Pump bay');
  await page.click('#view-open');
  await attach(page);
  await page.click('#view-tools-close');
  await invoke(page, '[data-mode=stress]');
  const state = () => page.evaluate(() => ['drawing-view', 'visibility-flag', 'saved-views'].map(id => document.getElementById(id).textContent));
  const camera = await state();
  assert.equal(await pdf(page), base + 2);
  assert.deepEqual(await tables(), original);
  assert.deepEqual(await state(), camera);
  assert.deepEqual((await save(page)).network, before);
  const views = page.locator('#print-root .print-view');
  assert.deepEqual(await views.locator('h2').allTextContents(), ['Model view 1 · ' + name, 'Model view 2 · Pump bay']);
  assert.equal(await views.locator('h2 b').count(), 0);
  assert.match(await views.nth(1).textContent(), /TOP.*Section cut.*16 hidden/);
  const samples = await views.locator('img').evaluateAll(images => images.map(img => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return [img.naturalWidth, new Set(new Uint32Array(ctx.getImageData(0, 0, 300, 120).data.buffer)).size, canvas.toDataURL()];
  }));
  assert.ok(samples.every(([width, colors]) => width > 100 && colors > 32));
  assert.notEqual(samples[0][2], samples[1][2]);
  await page.locator('#report-views button').first().evaluate(button => button.click());
  await print(page);
  assert.equal(await views.count(), 1);
  await invoke(page, '#view-delete');
  await print(page);
  assert.equal(await views.count(), 0);
});

test('refuses mismatched framing, result colours and changed catalogs', async t => {
  const page = await setup(t);
  await nameView(page, 'Station');
  const reason = () => page.textContent('#view-attachment');
  await invoke(page, '[data-mode=stress]');
  await invoke(page, '#view-attach');
  assert.match(await reason(), /Model view/);
  await invoke(page, '[data-mode=model]');
  await invoke(page, '#btn-projection');
  await invoke(page, '#view-attach');
  assert.match(await reason(), /Open the selected view/);
  await invoke(page, '#view-open');
  await attach(page);
  const catalog = {spec:'A', source:'fixture', revision:'1', accessories:[{node:4,tag:'PG',family:'gauge',diameterM:.1,heightM:.25}]};
  await page.setInputFiles('#catalog-file',{name:'study.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(catalog))});
  await page.waitForFunction(() => document.querySelector('#catalog-status').textContent.includes('1 accessories'));
  await print(page);
  assert.equal(await prints(page), 0);
  assert.equal(await page.locator('#report-views img').count(), 0);
  await invoke(page, '#view-attach');
  assert.match(await reason(), /catalog changed/);
  await invoke(page, '#report-views button');
  await print(page);
  assert.equal(await prints(page), 1);
  assert.equal(await page.locator('#print-root img').count(), 0);
});

test('a late PNG cannot be printed or reattach after an invalid edit and Escape', async t => {
  const page = await setup(t);
  await nameView(page, 'Before edit');
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      HTMLCanvasElement.prototype.toBlob = original;
      original.call(this, blob => { window.finishCapture = () => callback(blob); }, ...args);
    };
  });
  await page.click('#view-attach');
  await page.waitForFunction(() => !!window.finishCapture);
  await print(page);
  assert.equal(await prints(page), 0);
  await page.locator('#op-temp').evaluate(field => {
    field.value = '';
    field.dispatchEvent(new Event('input', {bubbles:true}));
    field.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  });
  await page.waitForSelector('#btn-report-print:enabled', {state:'attached'});
  await page.evaluate(() => window.finishCapture());
  await print(page);
  assert.equal(await prints(page), 0);
  assert.match(await page.textContent('#report-views'), /Attach the views again/);
  await attach(page);
  await print(page);
  assert.equal(await prints(page), 1);
  assert.equal(await page.locator('#print-root .print-view').count(), 1);
});

test('waits for decode, rejects an earlier revision and releases the old URL', async t => {
  const page = await setup(t);
  await nameView(page, 'Plan');
  await page.evaluate(() => {
    const original = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      HTMLImageElement.prototype.decode = original;
      await original.call(this);
      window.pngUrl = this.src;
      await new Promise(resolve => { window.releaseImage = resolve; });
    };
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = url => {
      if (url === window.pngUrl) window.released = true;
      revoke.call(URL, url);
    };
  });
  await page.click('#view-attach');
  await page.waitForFunction(() => !!window.releaseImage);
  await print(page);
  assert.equal(await prints(page), 0);
  await invoke(page, '#btn-title-block');
  await page.fill('[data-ri=revision]', 'C');
  await page.fill('[data-ri=documentNo]', '<i>P-101</i>');
  await page.click('#ri-form [type=submit]');
  await page.waitForFunction(() => window.released);
  await page.evaluate(() => window.releaseImage());
  await print(page);
  assert.equal(await prints(page), 0);
  await attach(page);
  await print(page);
  assert.equal(await prints(page), 1);
  assert.match(await page.textContent('.print-view figcaption'), /<i>P-101<\/i> · Rev C/);
  assert.equal(await page.locator('.print-view i, .print-meta i').count(), 0);
  const meta = await page.textContent('.print-meta');
  assert.match(meta, /<i>P-101<\/i> · Rev C/);
  assert.ok(meta.includes((await page.textContent('.print-view figcaption')).match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)[0]));
  await invoke(page, '#btn-units');
  await print(page);
  assert.equal(await prints(page), 1);
  assert.equal(await page.locator('.print-view').count(), 0);
});

test('failed encoding blocks incomplete output until the user removes the failed view', async t => {
  const page = await setup(t);
  await nameView(page, 'Details');
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = original;
      callback(null);
    };
  });
  await page.click('#view-attach');
  assert.match(await page.textContent('#report-views'), /Capture failed/);
  await print(page);
  assert.equal(await prints(page), 0);
  await invoke(page, '#report-views button');
  await attach(page);
  await print(page);
  assert.equal(await prints(page), 1);
});

test('the report drawer prints a solved model, then drops the attachment on edit and undo', async t => {
  const page = await setup(t);
  await page.setViewportSize({width: 1536, height: 940});
  await page.click('#view-tools-close');
  await invoke(page, '[data-finish=paper]');
  await page.click('#view-tools summary');
  await nameView(page, 'Pump station');
  await attach(page);
  await page.click('#view-tools-close');
  await page.click('[data-preset=top]');
  await page.waitForFunction(() => document.querySelector('#drawing-view').textContent.includes('TOP'));
  await page.click('#view-tools summary');
  await nameView(page, 'Plan');
  await attach(page);
  await page.click('#view-tools-close');
  await page.click('[data-workspace=deliverables]');
  assert.equal(await page.locator('#report-views img:visible').count(), 2);
  if (process.env.MODEL_REPORT_SHOTS) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
    await page.screenshot({path: process.env.MODEL_REPORT_SHOTS + '/attachments.png'});
  }
  await page.click('#btn-report-print');
  assert.equal(await prints(page), 1);
  assert.equal(await page.locator('#print-root .print-view').count(), 2);
  assert.ok(await page.locator('#print-root table').count());
  await page.pdf({path: process.env.MODEL_REPORT_PDF, preferCSSPageSize: true, printBackground: true});
  assert.equal(await page.locator('body.printing-report').count(), 0);
  await page.click('[data-workspace=model]');
  await page.selectOption('#quick-select', 'edge:2');
  await page.selectOption('#ed-e-dn', '100');
  await page.waitForSelector('#btn-undo:enabled');
  await page.click('#btn-undo');
  await page.waitForSelector('#btn-report-print:enabled', {state:'attached'});
  await page.click('[data-workspace=deliverables]');
  assert.equal(await page.locator('#report-views img, #print-root .print-view').count(), 0);
  await page.click('#btn-report-print');
  assert.equal(await prints(page), 1);
  await page.getByRole('button', {name: 'Tables only'}).click();
  await page.click('#btn-report-print');
  assert.equal(await prints(page), 2);
  assert.equal(await page.locator('#print-root img').count(), 0);
});
