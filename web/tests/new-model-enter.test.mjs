import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

async function draft(t) {
  const p = await open(t);
  const before = (await save(p)).network;
  await p.click('#btn-new');
  await p.fill('#nm-name', 'Uncommitted route');
  const rows = p.locator('#nm-legs tr');
  const y = i => rows.nth(i).locator('input[data-axis=y]');
  const form = p.locator('#nm-form');
  await form.evaluate(el => {
    el.dataset.submits = '0';
    el.addEventListener('submit', () => { el.dataset.submits = String(Number(el.dataset.submits) + 1); }, true);
  });
  const check = async (count, activeY) => {
    assert.equal(await form.getAttribute('data-submits'), '0', 'A leg key must not submit Create & solve');
    assert.ok(await p.isVisible('#new-model-dialog'));
    assert.equal(await rows.count(), count);
    if (activeY !== undefined) assert.ok(await y(activeY).evaluate(el => el === document.activeElement),
      'Expected focus on ΔY of leg ' + (activeY + 1));
  };
  const cancel = async () => {
    await p.click('#nm-cancel');
    await p.waitForSelector('#new-model-dialog', { state: 'hidden' });
    assert.deepEqual((await save(p)).network, before);
  };
  return { p, rows, y, check, cancel };
}

test('New line Enter from an intermediate ΔY and Shift+Enter return within the same column', async t => {
  const { p, y, check, cancel } = await draft(t);
  await y(1).press('Enter');
  await check(3, 2);
  await p.keyboard.press('Shift+Enter');
  await check(3, 1);
  await cancel();
});

test('New line Shift+Enter from the last ΔY moves back without adding a leg', async t => {
  const { y, check, cancel } = await draft(t);
  await y(2).press('Shift+Enter');
  await check(3, 1);
  await cancel();
});

test('New line held Enter on the final ΔY adds only one leg without replacing the current model', async t => {
  const { p, rows, y, check, cancel } = await draft(t);
  await y(2).focus();
  await p.keyboard.down('Enter');
  try {
    // No intervening keyup. Chromium reports the next two keydowns with repeat=true.
    await p.keyboard.down('Enter');
    await p.keyboard.down('Enter');
  } finally {
    await p.keyboard.up('Enter');
  }
  await check(4);
  assert.ok(await rows.last().locator('input[data-axis]:focus').count());
  await cancel();
});
