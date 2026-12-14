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
