import test from 'node:test';
import assert from 'node:assert/strict';
import { open, download } from './workbench.mjs';

test('vertical pairs stay separate from network checks and invalidate stale results', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const panel = page.locator('#pump-result-grid');
  const original = await panel.innerText();
  await panel.getByRole('button', { name: 'Vertical in-line…' }).click();
  const dlg = page.locator('.vertical-review');
  const save = dlg.locator('.vp-export');
  const calculate = () => dlg.locator('button[type=submit]').click();
  const snapshot = async name => {
    if (process.env.PUMP_SHOTS) await dlg.screenshot({path: process.env.PUMP_SHOTS+'/'+name+'.png'});
  };
  assert.ok(await save.isHidden());
  await dlg.locator('.vp-example').click();
  await snapshot('01-vertical');
  assert.ok(await save.isVisible(), await dlg.locator('.vp-results').innerText());
  const { input, review, exampleDerived } = JSON.parse(await download(page, () => save.click()));
  assert.ok(exampleDerived);
  assert.equal(input.mounting, 'pipingOnly');
  assert.equal(review.route, 'abovePrincipalLimit');
  assert.equal(review.suction.axialTensionKn, -4.2);
  assert.equal(review.discharge.axialTensionKn, 2.1);
  assert.equal(review.suction.stress.belowLimit, true);
  assert.equal(review.discharge.stress.belowLimit, false);
  assert.equal(review.passed, undefined);
  assert.equal(review.verified, undefined);
  await dlg.getByLabel('Discharge Mx').fill('0.6');
  assert.ok(await save.isHidden());
  assert.equal(await dlg.locator('.vp-cards').count(), 0);
  await calculate();
  await snapshot('02-vertical');
  assert.match(await dlg.locator('.vp-outcome').innerText(), /Purchaser approval required/);
  await dlg.locator('[name=mounting]').selectOption('anchored');
  assert.ok(await save.isHidden());
  await calculate();
  assert.match(await dlg.locator('.vp-outcome').innerText(), /Component limit exceeded/);
  assert.doesNotMatch(await dlg.locator('.vp-cards').innerText(), /MPa/);
  await dlg.getByLabel('Suction DN').fill('77');
  await calculate();
  assert.match(await dlg.locator('.vp-results').innerText(), /not a catalog nozzle size/);
  assert.ok(await save.isHidden());
  await dlg.locator('[name=mounting]').selectOption('pipingOnly');
  await dlg.getByLabel('Suction DN').fill('65');
  for (const port of ['Suction', 'Discharge']) {
    for (const label of ['Fx', 'Fy', 'Fz', 'Mx', 'My', 'Mz']) {
      await dlg.getByLabel(port+' '+label).fill('0');
    }
  }
  await calculate();
  assert.match(await dlg.locator('.vp-outcome').innerText(), /Within Table 5 components/);
  assert.match(await dlg.locator('.vp-cards').innerText(), /T5 \(DN 50\)/);
  assert.doesNotMatch(await dlg.locator('.vp-cards').innerText(), /MPa/);
  await page.keyboard.press('Escape');
  await dlg.waitFor({state:'detached'});
  assert.equal(await panel.innerText(), original);
});

test('manual OH6 pair works without a pump in the current network', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1366, height: 850 });
  const path = '../docs/examples/pressure-bend.json';
  const { readFile } = await import('node:fs/promises');
  const { network } = JSON.parse(await readFile(path, 'utf8'));
  await page.setInputFiles('#file-upload', {
    name: 'riser.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ network })),
  });
  await page.waitForFunction(name => document.querySelector('#network-title').textContent === name, network.name);
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const panel = page.locator('#pump-result-grid');
  await panel.getByText('No API 610 pump checks in these results.').waitFor();
  await panel.getByRole('button', { name: 'Vertical in-line…' }).click();
  const dlg = page.locator('.vertical-review');
  await dlg.locator('[name=family]').selectOption('OH6');
  await dlg.locator('[name=mounting]').selectOption('unanchored');
  await dlg.locator('[name=azimuth]').fill('0');
  await dlg.locator('[name=steel]').check();
  for (const port of ['Suction', 'Discharge']) {
    await dlg.getByLabel(port+' DN').fill('100');
    for (const label of ['Fx', 'Fy', 'Fz', 'Mx', 'My', 'Mz']) {
      await dlg.getByLabel(port+' '+label).fill(label === 'Fx' ? '2.7' : '0');
    }
  }
  await dlg.locator('button[type=submit]').click();
  assert.match(await dlg.locator('.vp-outcome').innerText(), /Within 2×/);
  const data = JSON.parse(await download(page, () => dlg.locator('.vp-export').click()));
  assert.equal(data.exampleDerived, false);
  assert.equal(data.input.family, 'OH6');
  assert.equal(data.review.route, 'doubleTable5');
  assert.equal(data.review.suction.axialTensionKn, 2.7);
  assert.equal(data.review.discharge.axialTensionKn, -2.7);
  assert.equal(data.review.provenance.standard, 'API 610');
  if (process.env.PUMP_SHOTS) await page.screenshot({path: process.env.PUMP_SHOTS+'/03-vertical.png'});
  await dlg.getByRole('button', {name: 'Close vertical review'}).click();
  await dlg.waitFor({ state: 'detached' });
});
