import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, download, save } from './workbench.mjs';

// Keep the example's material and fluid, but replace its geometry with a three-leg junction.
function junction(base, x, temperatureC) {
  const nodes = [[-2, 0, 0], [0, 0, 0], [2, 0, 0], [x, 2, 0]].map((position, i) => ({
    id: i + 1, position, support: { kind: i === 1 ? 'free' : 'anchor' },
    hydraulic: i ? { kind: 'junction', demand_m3_s: i === 1 ? 0 : 0.01 } : { kind: 'reservoir', total_head_m: 35 },
  }));
  const edges = [[1, 2], [2, 3], [2, 4]].map(([from, to], i) => ({
    id: i + 1, from, to, material: base.edges[0].material, kind: { ...base.edges[0].kind, bend_radius_m: undefined },
  }));
  return { ...base, name: `Junction ${x} ${temperatureC}`, nodes, edges, stressData: {}, obstacles: [],
    conditions: [{ ...base.conditions[0], temperatureC }] };
}

test('SIF review follows the junction through solve, export and geometry correction', async t => {
  const page = await open(t);
  const base = (await save(page)).network;
  const load = async (x, temperatureC) => {
    const network = junction(base, x, temperatureC);
    await page.locator('input[type=file]').first().setInputFiles({ name: 'junction.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ network })) });
    await page.waitForFunction(name => document.querySelector('#network-title').textContent === name, network.name);
    return save(page);
  };
  const lateral = await load(1, 25);
  assert.equal(lateral.evaluation.feasible, true);
  assert.equal(lateral.evaluation.overallPass, false);
  assert.equal(lateral.evaluation.designVerdict, 'incomplete');
  assert.deepEqual(lateral.evaluation.stress.unverifiedSifNodes, [2]);
  assert.match(lateral.report, /Design Check:\*\* INCOMPLETE/);
  assert.match(await page.textContent('#stress-verdict'), /INCOMPLETE: Unverified SIFs at N2/);
  await page.click('#tab-button-results');
  await page.click('[data-stress-filter="sif"]');
  assert.equal(await page.locator('#stress-table .verdict-badge.incomplete').count(), 3);
  const csv = await download(page, () => page.evaluate(() => document.querySelector('#btn-report-csv-all').click()));
  assert.match(csv, /Unverified SIFs at N2/);
  assert.match(csv, /INCOMPLETE/);
  const tee = await load(0, 25);
  assert.equal(tee.evaluation.designVerdict, 'pass');
  assert.match(tee.report, /Design Check:\*\* PASS/);
  assert.ok(await page.isHidden('[data-stress-filter="sif"]'));
  assert.equal(await page.locator('#stress-table tbody tr[data-select-edge]').count(), 3);
  const hot = await load(1, 350);
  assert.equal(hot.evaluation.designVerdict, 'fail');
  assert.match(hot.report, /Design Check:\*\* FAIL/);
  assert.match(hot.report, /Unverified stress intensification factors:\*\* N2/);
});

test('two operating conditions use distinct stress and signed displacement labels', async t => {
  const page = await open(t);
  const network = junction((await save(page)).network, 0, 25);
  network.conditions.push({ ...network.conditions[0], id: 'OPE2', name: 'Warm', temperatureC: 65, pressurePa: 400000 });
  await page.locator('input[type=file]').first().setInputFiles({ name: 'range.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ network })) });
  const range = '#load-cases-table tr[data-case-key="range:OPE1:OPE2"]';
  const label = await page.textContent(range);
  assert.match(label, /S_E: \(L1−L3\)−\(L2−L4\) · Δu: L2−L1/);
  await page.locator(range).evaluate(tr => tr.click());
  assert.match(await page.textContent('#displacements-meta'), /EXP · L2−L1 · \d+ points/);
  const csv = await download(page, () => page.evaluate(() => document.querySelector('#btn-report-csv-all').click()));
  assert.match(csv, /Element stresses — L\d+ \(EXP\) \(L1−L3\)−\(L2−L4\)/);
  assert.match(csv, /Displacements — L\d+ \(EXP\) L2−L1/);
});

test('Stress Audit cannot sign off a cold cantilever even when stresses are low', async t => {
  const page = await open(t);
  const { network } = await save(page);
  network.obstacles = [];
  network.stressData = {};
  network.nodes = network.nodes.slice(0, 2);
  network.edges = network.edges.slice(0, 1);
  network.nodes[0].position = [0, 0, 0];
  network.nodes[1].position = [2, 0, 0];
  delete network.edges[0].kind.bend_radius_m;
  network.conditions[0].pressurePa = 1_000_000;
  for (const temperatureC of [60, -100]) {
    network.name = `Cantilever ${temperatureC}`;
    network.conditions[0].temperatureC = temperatureC;
    await page.locator('input[type=file]').first().setInputFiles({ name: 'temperature.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ network })) });
    await page.waitForFunction(name => document.querySelector('#network-title').textContent === name, network.name);
    await page.click('#analyze-toggle');
    await page.click('[data-network-command="auditStress"]');
    const result = page.locator('#command-result');
    await result.locator('.verdict-badge').waitFor();
    if (temperatureC === 60) {
      assert.match(await result.innerText(), /PASS \(signable\)/);
    } else {
      assert.match(await result.innerText(), /FAIL \(not signable\)/);
      assert.match(await result.locator('.audit-findings .fail').first().innerText(), /material temperature limits.*: 1/);
      const { evaluation } = await save(page);
      assert.ok(evaluation.stress.maxRatio < 0.1);
      assert.equal(evaluation.stress.elements[0].pass, false);
      assert.match(await page.locator('#stress-table .row-fail').innerText(), /Temperature outside material limits/);
    }
  }
});

test('Reducer bounds withhold a design pass at low stress through save, report and CSV', async t => {
  const page = await open(t);
  const base = (await save(page)).network;
  const load = async (name, odM, wallM) => {
    const network = junction(base, 0, 25);
    network.name = name;
    network.nodes.pop();
    network.edges.pop();
    network.stressData = { sections: {
      1: { odM, wallM, fluidDensityKgM3: 1000 },
      2: { odM: 0.1143, wallM: 0.00602, fluidDensityKgM3: 1000 },
    } };
    await page.locator('input[type=file]').first().setInputFiles({ name: 'transition.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ network })) });
    await page.waitForFunction(value => document.querySelector('#network-title').textContent === value, name);
    return save(page);
  };
  for (const [name, od, wall, reason] of [
    ['Equal walls', 0.1683, 0.00602, 'WallRatio'],
    ['Capped angle', 0.2286, 0.00818, 'ConeAngle'],
  ]) {
    const { evaluation, report } = await load(name, od, wall);
    assert.equal(evaluation.feasible, true);
    assert.deepEqual(evaluation.stress.unverifiedSifNodes, [2]);
    assert.equal(evaluation.overallPass, false);
    assert.equal(evaluation.designVerdict, 'incomplete');
    assert.match(report, /Design Check:\*\* INCOMPLETE/);
    assert.match(report, new RegExp(reason));
    const csv = await download(page, () => page.evaluate(() => document.querySelector('#btn-report-csv-all').click()));
    assert.match(csv, /Unverified SIFs at N2/);
    assert.match(csv, /INCOMPLETE/);
  }
  const { evaluation } = await load('Applicable geometry', 0.1683, 0.00818);
  assert.deepEqual(evaluation.stress.unverifiedSifNodes, []);
  assert.equal(evaluation.designVerdict, 'pass');
});
