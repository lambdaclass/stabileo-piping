import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';
import { StructuralLayer } from '../src/structure.ts';

test('section roll and inverse load placement preserve member length and orient the flanges', () => {
  const layer = new StructuralLayer({
    skipped: 0,
    sections: { 1: { shape: 'I', h: 0.4, b: 0.2, tw: 0.01, tf: 0.02 } },
    members: [{ start: [10,20,2], end: [10,26,2], attrs: { sectionId: 1, rollAngle: 90 } }],
  });
  layer.place({ translationM: [10,20,2], rotationZDeg: 90 });
  const bounds = [...layer.bounds.min.toArray(), ...layer.bounds.max.toArray()];
  [0,-0.2,-0.1,6,0.2,0.1].forEach((v,i) => assert.ok(Math.abs(bounds[i] - v) < 1e-5));
  layer.dispose();
});

test('structural references leave the canvas and saved piping network intact', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1356, height: 691 });
  const before = await save(page);
  assert.ok(before.network);
  const stage = page.locator('#viewport-stage');
  const rect = await stage.boundingBox();
  await page.click('#structure-panel summary');
  await page.click('#structure-demo');
  assert.match(await page.innerText('#structure-status'), /17 profiles/);
  await page.check('#structure-fade');
  await page.uncheck('#structure-visible');
  assert.ok(await page.isHidden('#structure-caption'));
  await page.check('#structure-visible');
  assert.ok(await page.isVisible('#structure-caption'));
  await page.setInputFiles('#structure-file', {
    name: 'rack.txt', mimeType: 'text/plain', buffer: Buffer.from(`stabileo-model 1
mode 3d
node 1 0 0 0
node 2 2 0 0
node 3 2 0 2
section 1 shape="H" b=0.2 h=0.2 tw=0.009 tf=0.015
member 1 frame 1 2 sectionId=1
member 2 truss 2 3
member 3 frame 1 3 offset={}`),
  });
  await page.locator('#structure-status').filter({ hasText: 'rack.txt' }).waitFor();
  assert.match(await page.innerText('#structure-status'), /1 profile · 1 axis · 1 skipped/);
  await page.click('#structure-offsets summary');
  await page.fill('#ref-rot', '90');
  await page.fill('#ref-x', '200');
  const scale = await page.innerText('#drawing-scale');
  await page.click('#structure-fit');
  await page.waitForFunction(original => document.querySelector('#drawing-scale').textContent !== original, scale);
  assert.equal(await page.innerText('#project-fit-label'), 'Fit pipes');
  await page.click('#project-fit');
  await page.waitForFunction(original => document.querySelector('#drawing-scale').textContent === original, scale);
  assert.ok(await page.isChecked('#structure-visible'));
  assert.deepEqual(await stage.boundingBox(), rect);
  assert.deepEqual((await save(page)).network, before.network);
  await page.click('#structure-clear');
  assert.ok(await page.isHidden('#structure-caption'));
  assert.ok(await page.isHidden('#structure-actions'));
  assert.equal(await page.innerText('#project-fit-label'), 'Fit model');
});
