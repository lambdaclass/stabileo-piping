import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

// Sample the rendered frame, not just the toolbar state. Wait for a complete WebGL frame.
async function frame(page) {
  return page.evaluate(async () => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const canvas = document.querySelector('#viewport-stage canvas');
    const out = document.createElement('canvas');
    out.width = 256;
    out.height = 144;
    const ctx = out.getContext('2d');
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    return ctx.getImageData(0, 0, out.width, out.height).data.reduce((h, v) => Math.imul(h ^ v, 16777619), 2166136261);
  });
}

test('volume, crease, wire, transparent and single-line views render distinct frames without editing the model', async t => {
  const page = await open(t);
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const initial = await save(page);
  const frames = new Set();
  for (const style of ['solid', 'edges', 'wireframe', 'xray', 'centerline']) {
    await page.click(`[data-render-style="${style}"]`);
    assert.equal(await page.getAttribute('[data-render-style][aria-pressed=true]', 'data-render-style'), style);
    frames.add(await frame(page));
  }
  assert.equal(frames.size, 5);
  await page.click('[data-render-style="edges"]');
  await page.click('#btn-deformed');
  await page.click('[data-render-style="xray"]');
  await frame(page);
  await page.click('#btn-deformed');
  await page.click('[data-render-style="solid"]');
  assert.deepEqual((await save(page)).network, initial.network);
  assert.equal(await page.isDisabled('#btn-undo'), true);
  assert.deepEqual(errors, []);
});

test('measure model nodes, signed elevation and included angle without changing geometry', async t => {
  const page = await open(t);
  const original = await save(page);
  await page.keyboard.press('m');
  await page.waitForSelector('#measure-panel');
  const output = () => page.innerText('#measure-output');
  await page.locator('.viewer-label.node:visible').filter({ hasText: /^1$/ }).first().click();
  assert.equal(await page.inputValue('#measure-a'), '1');
  await page.selectOption('#measure-b', '2');
  await page.selectOption('#measure-c', '3');
  assert.match(await output(), /AB 3\.000 m/);
  assert.match(await output(), /ΔZ -3\.000 m/);
  assert.match(await output(), /BC 3\.500 m/);
  assert.match(await output(), /∠ABC 90\.00°/);
  await page.click('[data-preset="top"]');
  await page.click('#btn-units');
  assert.match(await output(), /ΔZ -9\.843 ft/);
  assert.match(await output(), /∠ABC 90\.00°/);
  await page.click('#measure-clear');
  assert.equal(await page.isDisabled('#measure-b'), true);
  assert.match(await output(), /Pick two nodes/);
  await page.keyboard.press('Escape');
  assert.equal(await page.isHidden('#measure-panel'), true);
  assert.deepEqual((await save(page)).network, original.network);
  assert.ok(await page.isDisabled('#btn-undo'));
});
