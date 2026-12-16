import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

const toggle = (page, id) => page.locator(`#project-tree button[data-edge="${id}"]`).click({ modifiers: ['ControlOrMeta'] });
const selected = page => page.locator('#run-selection .run-list button').allTextContents();

test('extend follows the suction elbow, stopping at the tee and pump', async t => {
  const page = await open(t);
  await toggle(page, 1);
  await page.click('#run-extend');
  assert.deepEqual(await selected(page), ['E1 ×', 'E2 ×']);
  assert.ok(await page.isDisabled('#run-extend'));
  await toggle(page, 2);
  assert.deepEqual(await selected(page), ['E1 ×']);
  await page.click('#run-clear');
  assert.ok(await page.isHidden('#run-selection'));
  await toggle(page, 3);
  assert.deepEqual(await selected(page), ['E3 ×']);
  assert.ok(await page.isDisabled('#run-extend'));
});

test('preview, apply and undo a pipe material change as one edit', async t => {
  const page = await open(t);
  const before = (await save(page)).network;
  await toggle(page, 1);
  await toggle(page, 2);
  assert.deepEqual(await selected(page), ['E1 ×', 'E2 ×']);
  await page.selectOption('#run-material', 'a106');
  assert.ok(await page.isDisabled('#run-apply'));
  const [key] = await page.selectOption('#run-material', { label: 'ASTM A53 Gr. B' });
  assert.match(await page.textContent('#run-preview'), /2 of 2 → ASTM A53 Gr\. B/);
  assert.deepEqual((await save(page)).network, before);
  await page.click('#run-apply');
  await page.waitForSelector('#run-selection', { state: 'hidden' });
  await page.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
  const after = (await save(page)).network;
  assert.equal(after.materials[key].name, 'ASTM A53 Gr. B');
  assert.deepEqual(after.edges, before.edges.map(e => [1, 2].includes(e.id) ? { ...e, material: key } : e));
  await toggle(page, 1);
  await toggle(page, 3);
  assert.match(await page.textContent('#run-selection dl'), /Mixed \(2\)/);
  await page.click('#run-clear');
  await page.click('#btn-undo');
  await page.waitForSelector('#btn-redo:enabled');
  assert.deepEqual((await save(page)).network, before);
});

test('a vertical pipe below an anchor remains pickable in the drawing', async t => {
  const page = await open(t);
  // The first drop is straight between the end at N1 and the elbow at N2.
  // Locate its visible centreline from the rendered frame, not fixed screen pixels.
  await page.click('[data-preset="front"]');
  await page.waitForFunction(() => document.querySelector('#drawing-view').textContent.startsWith('FRONT'));
  await page.waitForTimeout(350);
  const probe = await page.evaluate(() => {
    const canvas = document.querySelector('#viewport-stage canvas');
    const rect = canvas.getBoundingClientRect();
    const copy = document.createElement('canvas');
    copy.width = canvas.width; copy.height = canvas.height;
    const ctx = copy.getContext('2d');
    ctx.drawImage(canvas,0,0);
    const { data } = ctx.getImageData(0,0,copy.width,copy.height);
    // The leftmost vertical cyan run spans several pixels. Use its middle, not its end fittings.
    let best = 0, point;
    for(let x=0; x<copy.width/4; x++) {
      let consecutive = 0;
      for(let y=0; y<copy.height; y++) {
        const k = (y * copy.width + x) * 4;
        consecutive = data[k+2] > 115 && data[k+2] - data[k] > 40 ? consecutive+1 : 0;
        if (consecutive > best) {
          best = consecutive;
          point = [rect.left + x * rect.width / copy.width, rect.top + (y - best/2) * rect.height / copy.height];
        }
      }
    }
    return point;
  });
  assert.ok(probe);
  await page.click('#btn-group');
  await page.mouse.click(...probe);
  assert.deepEqual(await selected(page), ['E1 ×']);
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#run-selection'));
});
