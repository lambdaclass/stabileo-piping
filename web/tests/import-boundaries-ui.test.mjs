import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { open, save, download } from './workbench.mjs';

const shots = process.env.BOUNDARY_SHOTS;
async function shot(p, name, element = p) {
  if (!shots) return;
  for (const toast of await p.locator('#toast-stack .toast').all())
    await toast.click({ timeout: 450 }).catch(() => {});
  await p.mouse.move(4, 4);
  await p.waitForTimeout(550);
  await element.screenshot({ path: join(shots, name + '.png') });
}
async function draft(t) {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1472, height: 914 });
  await p.setInputFiles('#file-upload', '../docs/examples/transfer-header.pcf');
  await p.waitForFunction(() => document.querySelector('#network-title').textContent === 'CW-204');
  assert.match(await p.innerText('#solve-status-text'), /Geometry only/);
  assert.ok(await p.isDisabled('#btn-export-md'));
  assert.match(await p.innerText('#issues-list'), /mechanism/);
  return p;
}

test('An unstable PCF opens with editable geometry, retains its warnings and reopens without stale reports', async (t) => {
  const p = await draft(t);
  await shot(p, '01-geometry');
  const raw = await save(p);
  assert.equal(raw.importFormat, 'pcf');
  assert.equal(raw.evaluation, undefined);
  assert.ok(raw.importWarningRecords.some((w) => w.code === 'assumedHydraulicBoundary'));
  assert.equal(raw.network.nodes.filter((n) => n.support.kind === 'anchor').length, 0);
  await p.reload();
  await p.waitForFunction(() => document.querySelector('#network-title').textContent === 'CW-204');
  assert.deepEqual((await save(p)).network, raw.network);
  assert.ok(await p.isDisabled('#btn-export-md'));
  raw.network.name = 'CW-204 reloaded';
  await p.setInputFiles('#file-upload', {
    name: 'copy.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...raw, evaluation: { feasible: true } })),
  });
  await p.waitForFunction(() => document.querySelector('#network-title').textContent === 'CW-204 reloaded');
  const reopened = await save(p);
  assert.equal(reopened.evaluation, undefined);
  assert.deepEqual(reopened.importWarningRecords, raw.importWarningRecords);
});

test('Locate a tie-in, explicitly set its support and undo to the original unsolved PCF', async (t) => {
  const p = await draft(t);
  const original = await save(p);
  const modal = p.locator('#import-audit');
  assert.match(await p.innerText('#boundary-note'), /No anchor/);
  await p.click('#btn-import-boundaries');
  await modal.getByRole('button', { name: 'Check support loads' }).click();
  await modal.getByText(/Load sheet unavailable/).waitFor();
  await modal.getByText('Stopped at SUS (installed)').waitFor();
  await shot(p, '02-boundaries', modal);
  const report = JSON.parse(await download(p, () => modal.getByText('Export all JSON').click()));
  assert.match(report.boundaries.checks[0].issue, /mechanism/);
  assert.deepEqual(
    report.boundaries.circuits[0].rows.map((n) => n.id),
    [10, 20, 80],
  );
  await modal.getByRole('button', { name: 'N10', exact: true }).click();
  assert.equal(await p.inputValue('#quick-select'), 'node:10');
  assert.deepEqual((await save(p)).network, original.network);
  await p.selectOption('#ed-n-sup', 'anchor');
  await p.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  const changed = await save(p);
  assert.equal(changed.network.nodes.find((n) => n.id === 10).support.kind, 'anchor');
  assert.deepEqual(changed.importWarningRecords, original.importWarningRecords);
  await p.click('#tab-button-issues');
  await p.click('#btn-import-boundaries');
  await modal.getByRole('button', { name: 'Check support loads' }).click();
  await modal.getByText(/2 support rows computed/).waitFor();
  await shot(p, '03-trial', modal);
  await modal.getByLabel('Close import review').click();
  await p.click('#btn-undo');
  await p.waitForFunction(() => document.querySelector('#solve-status-text').textContent.includes('Geometry only'));
  assert.deepEqual((await save(p)).network, original.network);
  await p.click('#btn-redo');
  await p.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  assert.deepEqual((await save(p)).network, changed.network);
});

test('An importer default remains visible after solving. Editing elsewhere blocks a stale review', async (t) => {
  const p = await open(t);
  const { readFileSync } = await import('node:fs');
  const text = readFileSync('../docs/examples/transfer-header.pcf', 'utf8').split('\nSUPPORT')[0];
  await p.setInputFiles('#file-upload', { name: 'assumed.pcf', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await p.waitForFunction(() => document.querySelector('#network-title').textContent === 'CW-204');
  await p.click('#tab-button-issues');
  assert.match(await p.innerText('#boundary-note'), /importer supplied an anchor/);
  await p.click('#btn-import-audit');
  const d = p.locator('#import-audit');
  await d.getByRole('button', { name: 'Restraints', exact: true }).click();
  await d
    .locator('.ib-source')
    .getByText(/assigned default Anchor/i)
    .waitFor();
  await d.getByLabel('Find boundary').fill('N10');
  assert.equal(await d.locator('.ib-points button').count(), 1);
  await d.getByRole('button', { name: 'Check support loads' }).click();
  await d.getByText(/1 support row computed/).waitFor();
  await d.getByLabel('Find boundary').fill('');
  await shot(p, '04-default', d);
  const exportAll = d.getByText('Export all JSON');
  const report = JSON.parse(await download(p, () => exportAll.click()));
  assert.equal(report.boundaries.circuits[0].rows.length, 2);
  assert.ok(report.boundaries.assumptions.some((w) => w.code === 'assumedSupport'));
  await p.evaluate(() => {
    const input = document.querySelector('#op-temp');
    input.value = '75';
    input.dispatchEvent(new Event('input'));
  });
  await exportAll.click();
  assert.ok(await exportAll.isDisabled());
  assert.match(await d.innerText(), /Model changed/);
});

test('Three rests can carry a coupled run while the installed frictionless sheet is unavailable', async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({ width: 1472, height: 914 });
  const { readFileSync } = await import('node:fs');
  const base = readFileSync('../docs/examples/transfer-header.pcf', 'utf8').split('\nSUPPORT')[0];
  const supports = ['0 0 1200', '4800 0 1200', '8600 3500 3700'];
  const content = base + supports.map((xyz) => '\nSUPPORT\n    CO-ORDS ' + xyz + '\n    NAME REST').join('') + '\n';
  await p.setInputFiles('#file-upload', {
    name: 'rests.pcf',
    mimeType: 'text/plain',
    buffer: Buffer.from(content),
  });
  await p.waitForFunction(() => document.querySelector('#network-title').textContent === 'CW-204');
  await p.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  await p.click('#tab-button-issues');
  await p.click('#btn-import-boundaries');
  const dialog = p.locator('#import-audit');
  await dialog.getByRole('button', { name: 'Check support loads' }).click();
  await dialog.getByText('Stopped at SUS (installed, without friction)').waitFor();
  await shot(p, '05-frictionless', dialog);
  const report = JSON.parse(await download(p, () => dialog.getByText('Export all JSON').click()));
  assert.equal(report.boundaries.checks[0].failedCase, 'SUS (installed, mu = 0)');
  assert.match(report.boundaries.checks[0].issue, /mechanism/);
});

test('Compare two restraint layouts on copies, inspect signs and invalidate a changed trial', async (t) => {
  const p = await draft(t);
  const original = await save(p);
  await p.click('#btn-import-boundaries');
  const d = p.locator('#import-audit');
  assert.deepEqual(await d.locator('.ib-modes span').allTextContents(), ['X', 'Y', 'Rx', 'Ry', 'Rz']);
  await d.getByText('Compare restraint layouts').click();
  const run = d.getByRole('button', { name: 'Run comparison' });
  assert.ok(await run.isDisabled());
  for (const [label, id] of [
    ['A', 10],
    ['B', 80],
  ]) {
    await d.getByLabel('Node ' + label, { exact: true }).selectOption(String(id));
    await d.getByLabel('Restraint ' + label, { exact: true }).selectOption('anchor');
    await d.getByLabel('Add to ' + label).click();
  }
  await run.click();
  const table = d.locator('.ib-report');
  await table.getByText('10.201 · N20').first().waitFor();
  assert.equal(await table.getByText('1.994 · N20').count(), 2);
  assert.match(await table.innerText(), /Unavailable · SUS/);
  await d.locator('.ib-trials').scrollIntoViewIfNeeded();
  if (shots) await p.setViewportSize({ width: 1472, height: 1510 });
  await shot(p, '06-layouts', d);
  await table.getByText(/Signed loads/).click();
  await table.getByText('-4.624').first().waitFor();
  await table.locator('table').last().scrollIntoViewIfNeeded();
  await shot(p, '07-loads', d.locator('.ib-trials'));
  const report = async () => JSON.parse(await download(p, () => d.getByText('Export all JSON').click()));
  const { boundaries, networkSha256 } = await report();
  assert.equal(networkSha256.length, 64);
  const [baseline, a, b] = boundaries.trials.layouts;
  assert.match(baseline.checks[0].issue, /mechanism/);
  assert.equal(baseline.modes[0].modes.count, 5);
  assert.deepEqual(a.additions, [{ nodeId: 10, kind: 'anchor' }]);
  assert.deepEqual(b.additions, [{ nodeId: 80, kind: 'anchor' }]);
  assert.equal(a.modes[0].modes.count, 0);
  assert.ok(a.checks[0].totals[0].rows[0].load[3] < 0);
  await d.getByLabel('Remove N10 from A').click();
  assert.equal(await table.innerText(), '');
  assert.equal((await report()).boundaries.trials, undefined);
  await d.getByLabel('Close import review').click();
  assert.deepEqual((await save(p)).network, original.network);
  assert.ok(await p.isDisabled('#btn-export-md'));
});

test('Cancel trial work and check a layout that still has unrestrained directions', async (t) => {
  const p = await draft(t);
  await p.click('#btn-import-boundaries');
  const d = p.locator('#import-audit');
  await d.getByText('Compare restraint layouts').click();
  await d.getByLabel('Node A', { exact: true }).selectOption('10');
  await d.getByLabel('Restraint A', { exact: true }).selectOption('rest');
  await d.getByLabel('Add to A').click();
  const run = d.getByRole('button', { name: 'Run comparison' });
  await run.evaluate((b) => {
    b.click();
    b.click();
  });
  assert.match(await d.locator('.ib-report').innerText(), /cancelled/);
  await run.click();
  await d.locator('.ib-motion-list').waitFor();
  assert.match(await d.locator('.ib-motion-list').innerText(), /A · X, Y, Rx, Rz/);
  assert.equal(await d.locator('.ib-report td.ib-unavailable').count(), 2);
  assert.equal(
    await d
      .locator('.ib-report')
      .getByText(/Signed loads/)
      .count(),
    0,
  );
  assert.ok(await p.isDisabled('#btn-export-md'));
});

for (const [file, title, kind, shotName] of [
  ['overhanging-guides', 'CW-205', 'seatBalance', '08-seat-equilibrium'],
  ['branch-conditioning', 'BR-101', 'relativeTee', '09-tee-recovery'],
])
  test('Imported support diagnosis and export · ' + title, async (t) => {
    const p = await open(t);
    p.setDefaultTimeout(12000);
    await p.setViewportSize({ width: 1472, height: 1000 });
    await p.setInputFiles('#file-upload', '../docs/examples/' + file + '.pcf');
    await p.waitForFunction((name) => document.querySelector('#network-title').textContent === name, title);
    await p.click('#tab-button-issues');
    await p.click('#btn-import-boundaries');
    const modal = p.locator('#import-audit');
    await modal.getByRole('button', { name: 'Check support loads' }).click();
    await modal.locator('.ib-output .ib-diagnosis').waitFor();
    await shot(p, shotName, modal);
    const report = JSON.parse(await download(p, () => modal.getByText('Export all JSON').click()));
    const check = report.boundaries.checks[0];
    assert.equal(check.diagnosis.kind, kind);
    assert.ok((await modal.innerText('.ib-output')).includes(check.diagnosis.message));
    if (kind === 'seatBalance') {
      assert.deepEqual(check.diagnosis.nodes, [30]);
      assert.match(check.issue, /no compression-only equilibrium/);
      await modal.getByRole('button', { name: 'Locate N30' }).click();
      assert.equal(await p.inputValue('#quick-select'), 'node:30');
    } else {
      assert.equal(check.issue, null);
      assert.equal(check.supports, 1);
      assert.match(check.diagnosis.message, /no accuracy certificate/);
    }
  });

test('A short spool can be located and exported without changing the imported model', async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(14000);
  await p.setViewportSize({ width: 1472, height: 1000 });
  const input = readFileSync('../docs/examples/branch-conditioning.pcf', 'utf8')
    .replace('BR-101', 'BR-102')
    .replace(
      'SUPPORT\n',
      'PIPE\n    END-POINT 4000 0 1000 25\n    END-POINT 4006 0 1000 25\n    SCHEDULE 80\nSUPPORT\n',
    );
  await p.setInputFiles('#file-upload', { name: 'spool.pcf', mimeType: 'text/plain', buffer: Buffer.from(input) });
  await p.waitForFunction(() => document.querySelector('#network-title').textContent === 'BR-102');
  const before = (await save(p)).network;
  await p.click('#tab-button-issues');
  await p.click('#btn-import-boundaries');
  const d = p.locator('#import-audit');
  await d.locator('.ib-spans summary').click();
  await d
    .locator('.ib-spans')
    .getByText(/6\.00 mm/)
    .waitFor();
  await shot(p, '10-spool', d);
  const report = JSON.parse(await download(p, () => d.getByText('Export all JSON').click()));
  const [span] = report.boundaries.spanReview.rows;
  assert.ok(Math.abs(span.lengthMm - 6) < 1e-8);
  await d
    .locator('.ib-spans')
    .getByRole('button', { name: 'N' + span.to, exact: true })
    .click();
  assert.equal(await p.inputValue('#quick-select'), 'node:' + span.to);
  assert.deepEqual((await save(p)).network, before);
});
