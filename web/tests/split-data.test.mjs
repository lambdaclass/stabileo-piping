import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

// A run with an entered wall and allowance, its own design condition and a miter bend.
const section = { odM: 0.1683, wallM: 0.0095, corrosionAllowanceM: 0.003, fluidDensityKgM3: 998, rigidMassKg: 90 };
const values = { temperatureC: 70, pressurePa: 1.2e6 };

/** The example with the stress data above on its longest bent run, saved back from the page. */
async function openWithData(t) {
  const page = await open(t);
  const { network } = await save(page);
  const at = id => network.nodes.find(n => n.id === id).position;
  const length = e => Math.hypot(...at(e.from).map((v, k) => v - at(e.to)[k]));
  const run = network.edges.filter(e => e.kind.kind === 'pipe' && e.kind.bend_radius_m)
    .sort((a, b) => length(b) - length(a))[0].id;
  const condition = network.conditions[0].id;
  // The data of a run that is gone, as files saved by earlier builds can carry.
  const gone = Math.max(...network.edges.map(e => e.id)) + 1;
  network.stressData = {
    sections: { [run]: section, [gone]: { ...section, wallM: 0.002 } },
    miterBends: { [run]: { joints: 3 } },
    cases: { [condition]: { edges: { [run]: values } } },
  };
  await page.setInputFiles('#file-upload', {
    name: 'split.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ network })),
  });
  await page.waitForFunction(() => document.querySelector('#toast-host, .toast')?.textContent?.length);
  const before = (await save(page)).network;
  assert.deepEqual(Object.keys(before.stressData.sections), [String(run)]);
  const next = Math.max(...before.edges.map(e => e.id)) + 1;
  const select = async id => {
    await page.click('#tab-button-line');
    await page.selectOption('#quick-select', `edge:${id}`);
  };
  return { page, run, condition, before, next, select };
}

function assertSplit(net, run, after, condition) {
  const { sections, miterBends, cases } = net.stressData;
  for (const id of [run, after]) {
    assert.equal(sections[id].wallM, section.wallM);
    assert.equal(sections[id].corrosionAllowanceM, section.corrosionAllowanceM);
    assert.equal(cases[condition].edges[id].temperatureC, values.temperatureC);
  }
  assert.ok(Math.abs(sections[run].rigidMassKg + sections[after].rigidMassKg - section.rigidMassKg) < 1e-9);
  assert.deepEqual(miterBends, { [after]: { joints: 3 } });
  assert.ok(net.edges.find(e => e.id === after).kind.bend_radius_m > 0);
}

test('a split run keeps its stress data on both pieces, and joining them restores it', async t => {
  const { page, run, condition, before, next, select } = await openWithData(t);
  await select(run);
  await page.click('#btn-ed-split');
  await page.waitForFunction(id => document.querySelector(`#quick-select option[value="edge:${id}"]`), next);
  const split = (await save(page)).network;
  assertSplit(split, run, next, condition);

  await page.click('#btn-ed-merge');
  await page.waitForFunction(id => !document.querySelector(`#quick-select option[value="edge:${id}"]`), next);
  assert.deepEqual((await save(page)).network.stressData, before.stressData);
});

test('a valve inserted in a run leaves its stress data on the pipe at both sides', async t => {
  const { page, run, condition, next, select } = await openWithData(t);
  await select(run);
  await page.click('#btn-ed-valve');
  await page.click('#valve-form button[type="submit"]');
  await page.waitForFunction(id => document.querySelector(`#quick-select option[value="edge:${id}"]`), next + 1);
  const net = (await save(page)).network;
  assertSplit(net, run, next + 1, condition);
  assert.equal(net.stressData.sections[next], undefined);
  assert.equal(net.stressData.cases[condition].edges[next].temperatureC, values.temperatureC);
});
