import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

test('valve review keeps the drawing available and follows pressure units', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1356, height: 691 });
  const before = await save(page);
  const stage = page.locator('#viewport-stage');
  const rect = await stage.boundingBox();
  await page.selectOption('#quick-select', 'edge:11');
  const card = page.locator('.viewer-selection-card');
  assert.match(await card.innerText(), /CONTROL_VALVE/);
  assert.equal(await card.locator('.tt-row').filter({ hasText: /P · Node .*bar g/s }).count(), 2);
  await page.click('#toggle-ribbon');
  assert.ok((await stage.boundingBox()).height > rect.height + 25);
  await page.click('#btn-zoom-selection');
  await page.click('#btn-units');
  assert.equal(await card.locator('.tt-row').filter({ hasText: /P · Node .*psi g/s }).count(), 2);
  await page.click('[data-workspace=model]');
  assert.ok(await page.isVisible('#ribbon'));
  assert.deepEqual((await save(page)).network, before.network);
});

test('each schematic flange stud has a washer and nut at both seats', async () => {
  const { flangeJoint, flangeDims } = await import('../src/viewer-parts.ts');
  for (const od of [0.06, 0.1683, 0.61]) {
    const dims = flangeDims(od);
    const joint = flangeJoint(od, 0, true, true);
    assert.equal(joint.bolts.length, 3 * dims.bolts);
    const washers = joint.metal.slice(6);
    assert.equal(washers.length, 2 * dims.bolts);
    for (const [i, washer] of washers.entries()) {
      const nut = joint.bolts[Math.floor(i / 2) * 3 + 1 + i % 2];
      washer.computeBoundingBox();
      nut.computeBoundingBox();
      const seat = i % 2 ? washer.boundingBox.max.x : washer.boundingBox.min.x;
      const face = i % 2 ? nut.boundingBox.min.x : nut.boundingBox.max.x;
      assert.ok(Math.abs(seat - face) < 1e-6);
    }
    for (const part of [...joint.bolts, ...joint.metal, ...joint.gasket]) part.dispose();
  }
});
