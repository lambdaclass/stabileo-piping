import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildLoadCases} from '../src/load-cases.ts';
import {buildReport, tablesToCsv} from '../src/reports.ts';
import {open, save} from './workbench.mjs';

async function load(page, name, edit) {
  const {network} = await save(page);
  network.name = name;
  edit(network);
  await page.setInputFiles('#file-upload', {
    name: 'verification.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({network})),
  });
  await page.locator('#network-title').filter({hasText: name}).waitFor({state: 'attached'});
}

async function openHistory(page) {
  await page.locator('#btn-open-surge').evaluate(button => button.click());
  await page.selectOption('#surge-event', 'valve:11');
  await page.check('#surge-history');
  await page.fill('#surge-duration', '0.2');
  await page.fill('#surge-tc', '0.05');
  await page.fill('#surge-dlf', '0');
}

async function solveHistory(page, modes, reaches) {
  await page.fill('#surge-modes', String(modes));
  await page.fill('#surge-reaches', String(reaches));
  await page.click('.surge-form button[type=submit]');
  const results = page.locator('.surge-results');
  await results.getByText('Peak combined stress by edge', {exact:true}).waitFor({state:'attached'});
  return results;
}

test('bilinear stop history reports the initial stiffness limit independently of pressure', async t => {
  const page = await open(t);
  await load(page, 'Surge with a bilinear stop', network => {
    network.nodes[0].support = {kind:'flexible',k_trans_kn_m:[0,0,0],k_rot_knm_rad:[1e5,0,0]};
    network.stressData = {...network.stressData,
      fixedDofs:{1:[true,true,true,false,true,true]},
      bilinearStops:{1:[{dof:3,yieldLoad:100,secondStiffness:10}]}};
  });
  await openHistory(page);
  const result = await solveHistory(page, 20, 16);
  const badges = result.locator('.audit-summary strong');
  assert.match(await badges.first().innerText(), /^Hydraulics/);
  assert.equal(await badges.nth(1).innerText(), 'Unverified');
  assert.match(await result.innerText(), /Bilinear stops use initial stiffness only/);
  assert.equal(await result.getByRole('cell', {name:'Within limit',exact:true}).count(), 0);
  assert.ok(await result.getByRole('cell', {name:'Unverified',exact:true}).count());
});

test('transient review separates pressure and stress, retains overloads and clears on refinement', async t => {
  const page = await open(t);
  await openHistory(page);
  const result = await solveHistory(page, 20, 1);
  const badges = result.locator('.audit-summary strong');
  assert.match(await badges.first().innerText(), /^Hydraulics/);
  assert.equal(await badges.nth(1).innerText(), 'Unverified');
  assert.match(await result.innerText(), /time step is too large/);
  assert.ok(await result.getByRole('cell', {name:'Over limit',exact:true}).count());
  assert.ok(await result.getByRole('cell', {name:'Unverified',exact:true}).count());
  assert.equal(await result.getByRole('cell', {name:'Within limit',exact:true}).count(), 0);
  await solveHistory(page, 20, 16);
  assert.doesNotMatch(await result.innerText(), /Unverified|time step is too large/);
  assert.ok(await result.getByRole('cell', {name:'Within limit',exact:true}).count());
});

test('the mesh cap is visible at the top of the history and in the computed DLF review', async t => {
  const page = await open(t);
  await load(page, 'Long span', net => { net.nodes.find(n => n.id === 17).position[0] = 420; });
  await openHistory(page);
  await page.check('#surge-dlf-modal');
  const result = await solveHistory(page, 2, 4);
  assert.match(await result.locator('.audit-summary').nth(1).innerText(), /mesh reached its refinement limit/);
  assert.match(await result.innerText(), /64 divisions on edge.*17/);
  assert.match(await result.innerText(), /Verify the frequencies before accepting/);
  assert.doesNotMatch(await result.innerText(), /Within limit/);
});

test('vertical shafts keep the loads in plant axes without a horizontal pump verdict', async t => {
  const page = await open(t);
  await load(page, 'Vertical shaft', net => {
    net.stressData = {...net.stressData, pumps: {4: {shaftAxis:[0,0,1]}}};
  });
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const panel = page.locator('#pump-result-grid');
  await panel.locator('select').selectOption('4');
  const body = await panel.innerText();
  assert.match(body, /NOT EVALUATED/);
  assert.match(body, /shaft axis is vertical/);
  assert.match(body, /Plant axes/);
  assert.doesNotMatch(body, /X shaft|T5 pass|Annex F only/);
  const suction = panel.locator('table tbody').first();
  const applied = await suction.locator('tr').first().locator('td').allTextContents();
  assert.ok(Number(applied[3]) > 0, 'applied force resultant is retained');
  assert.ok((await suction.locator('tr').nth(1).locator('td').allTextContents()).every(v => v === '—'));
  await panel.locator('select').selectOption('6');
  assert.match(await panel.innerText(), /X shaft/);
});

test('occasional reports preserve verification through the case list, summary and CSV', () => {
  const bundle = {
    network: {nodes: [], edges: [], conditions: []},
    evaluation: {stress: {elements: [], reactions: [], displacements: [], unverifiedSifNodes: []}},
  };
  const units = {head: name => name, fmt: String};
  for (const [verified, ratio, verdict] of [[false, 0.8, 'INCOMPLETE'], [false, 1.2, 'FAIL'], [true, 0.8, 'PASS']]) {
    const result = {verified, kFactor: 1.33, edges: [{edgeId: 4, totalStressMpa: ratio*100, allowableMpa: 100, ratio}]};
    const set = buildLoadCases(bundle, [{source: 'wind', kind: 'WIN', title: 'Wind', result}]);
    const key = 'occ:wind';
    const row = set.cases.find(lc => lc.key === key);
    assert.equal(row.codeCheck.includes('Unverified'), !verified);
    const tables = buildReport('summary', bundle, set, units, [key]);
    assert.equal(tables[0].rows.at(-1).at(-1).text, verdict);
    assert.ok(tablesToCsv(tables).includes(verdict));
    assert.equal(buildReport('elements', bundle, set, units, [key])[0].caption, row.codeCheck);
  }
});

test('pressure cycle remains unverified through save, stress report and CSV', async t => {
  const page = await open(t);
  await load(page, 'Pressure cycle', network => {
    const first = {...network.conditions[0],id:'LOW',temperatureC:network.installTemperatureC,pressurePa:500000};
    network.conditions = [first,{...first,id:'HIGH',pressurePa:1000000}];
  });
  const bundle = await save(page);
  assert.equal(bundle.evaluation.overallPass,false);
  assert.equal(bundle.evaluation.stress.conditionRanges[0].verified,false);
  assert.match(bundle.report,/INCOMPLETE \(range\)/);
  assert.match(bundle.report,/Pressure differs on E/);
  const set = buildLoadCases(bundle, []);
  const key = 'range:LOW:HIGH';
  const row = set.cases.find(lc => lc.key === key);
  assert.equal(row.verified,false);
  const tables = buildReport('summary',bundle,set,{head:name=>name,fmt:String},[key]);
  assert.match(tablesToCsv(tables),/INCOMPLETE/);
});

test('an unverified pressure cycle alone is incomplete, while a real overload still fails', async t => {
  const page = await open(t);
  for (const [temperatureC, verdict] of [[60, 'incomplete'], [350, 'fail']]) {
    await load(page, 'Pressure review ' + temperatureC, network => {
      network.obstacles = [];
      network.stressData = {};
      network.nodes = [0, 2, 4].map((x, i) => ({
        id: i+1, position: [x, 0, 0], support: {kind: 'anchor'},
        hydraulic: i ? {kind: 'junction', demand_m3_s: i === 2 ? 0.001 : 0} : {kind: 'reservoir', total_head_m: 80},
      }));
      network.edges = [1, 2].map(id => ({
        id, from: id, to: id+1, material: network.edges[0].material,
        kind: {...network.edges[0].kind, bend_radius_m: undefined},
      }));
      const first = {...network.conditions[0], id: 'A', pressurePa: 1000000, temperatureC};
      network.conditions = [first, {...first, id: 'B', temperatureC: 40, pressurePa: 500000}];
    });
    const {evaluation, report} = await save(page);
    assert.equal(evaluation.feasible, false);
    assert.equal(evaluation.overallPass, false);
    assert.equal(evaluation.stress.conditionRanges[0].verified, false);
    assert.equal(evaluation.designVerdict, verdict, JSON.stringify(evaluation.violations));
    const review = page.locator('#issues-list [data-severity="range"]');
    assert.match(await review.textContent(), /Incomplete.*Review.*Operating range/s);
    assert.match(report, new RegExp('Design Check:[*][*] ' + verdict.toUpperCase()));
  }
});
