import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initSync, execute_command_json } from '../src/wasm/piping_wasm.js';
import { open, save, download } from './workbench.mjs';
import { station } from './mass-station.mjs';

initSync({ module: readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url)) });

test('The complete twin station retains all four masses on save and in the exported support loads', async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1540, height: 960 });
  const network = station();
  const shots = process.env.STATION_SHOTS;

  const capture = async (name) => {
    if (!shots) return;
    for (const toast of await page.locator('#toast-stack .toast').all())
      await toast.click({ timeout: 500 }).catch(() => {});
    await page.mouse.move(2, 2);
    await page.waitForTimeout(650);
    await page.screenshot({ path: join(shots, name + '.png') });
  };
  await page.setInputFiles('#file-upload', {
    name: 'station.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ network })),
  });
  await page.waitForFunction((name) => document.querySelector('#network-title').textContent === name, network.name);
  await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  const saved = await save(page);
  assert.deepEqual(saved.network.stressData.inlineComponents, network.stressData.inlineComponents);
  if (shots)
    writeFileSync(join(shots, 'weighted-station.json'), JSON.stringify({ network: saved.network }, null, 2) + '\n');
  if (shots) {
    await page.setInputFiles('#catalog-file', '../docs/examples/twin-pump-station.catalog.json');
    await page.click('#structure-panel summary');
    await page.setInputFiles('#structure-file', '../docs/examples/twin-pump-station.frame.txt');
    await page.click('#structure-fit');
    await page.click('#display-menu summary');
    for (const key of ['nodeNumbers', 'obstacles', 'posts', 'equipmentTags'])
      await page.uncheck('[data-display=' + key + ']');
    await page.click('[data-finish=cad]');
    await page.click('#display-menu summary');
    await capture('01-station');
    await page.click('#btn-vectors');
    await page.locator('#review-side .reaction-grid').first().waitFor();
    await capture('02-reactions');
    await page.click('#btn-vectors');
    await page.click('[data-workspace="results"]');
    await page.click('[data-result-grid="pumps"]');
    await page.locator('#pump-result-grid').getByRole('combobox', { name: 'Review pump' }).waitFor();
    await page.click('button[data-layout="table"]');
    await capture('05-pumps');
  }
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption('#report-select', 'supportLoads');
  await page.waitForSelector('#btn-report-sheet-json:enabled');
  const seats = page.locator('#report-body .report-block').first();
  await page.click('button[data-layout="table"]');
  const seat = (id) => seats.locator('[data-support-node="' + id + '"]').locator('xpath=ancestor::tr');
  assert.match(await seat(10).innerText(), /Open both/);
  assert.match(await seat(30).innerText(), /Lift-off/);
  await seat(30).scrollIntoViewIfNeeded();
  await capture('03-loads');
  if (shots) await seats.screenshot({ path: join(shots, '04-seats.png') });
  const sheet = JSON.parse(await download(page, () => page.click('#btn-report-sheet-json')));
  const result = JSON.parse(execute_command_json(JSON.stringify({ command: 'supportLoadSheet', network })));
  assert.equal(result.status, 'ok', result.message);
  if (shots) writeFileSync(join(shots, 'weighted-loads.json'), JSON.stringify(sheet, null, 2) + '\n');
  assert.ok(sheet.converged && result.data.converged);
  assert.deepEqual(
    sheet.cases.map((c) => c.id),
    result.data.cases.map((c) => c.id),
  );
  assert.deepEqual(
    sheet.supports.map((s) => s.nodeId),
    result.data.supports.map((s) => s.nodeId),
  );
  for (const [j, s] of sheet.supports.entries()) {
    assert.deepEqual(s.verticalSeat, result.data.supports[j].verticalSeat);
    s.loads.forEach((v, k) =>
      v.forEach((x, i) => assert.ok(Math.abs(x - result.data.supports[j].loads[k][i]) < 1e-8)),
    );
  }
});
