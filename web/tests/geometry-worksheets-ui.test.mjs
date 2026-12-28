import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { download, open, save } from './workbench.mjs';

async function geometry(t, format) {
  const p = await open(t);
  await p.setViewportSize({ width: 1500, height: 940 });
  let input = format === 'stress' ? '../docs/examples/tee-comparison.json' : '../docs/examples/transfer-header.pcf';
  if (format === 'cii') {
    // Both anchors become single-direction restraints. Leave the rest of the public XML intact.
    const xml = await readFile('../docs/examples/commercial-review/DEMO_INPUT.XML', 'utf8');
    input = { name: 'DEMO_INPUT.XML', mimeType: 'text/xml', buffer: Buffer.from(xml.replaceAll('TYPE="0"', 'TYPE="2"')) };
  }
  await p.setInputFiles('#file-upload', input);
  await p.waitForFunction(() => document.querySelector('#solve-status-text').textContent.includes('Geometry only'));
  const original = await save(p);
  assert.equal(original.importFormat, format);
  assert.equal(original.evaluation, undefined);
  assert.ok(await p.isDisabled('#btn-undo'));
  assert.ok(await p.isDisabled('#btn-redo'));
  await p.click('#pipe-stress');
  return { p, original };
}

async function worksheet(p, nodes) {
  await p.click(nodes ? '#stress-restraints' : '#stress-elements');
  await p.click(nodes ? '#btn-node-sheet' : '#btn-sheet');
  const sheet = p.locator(nodes ? '#node-sheet' : '#pipe-sheet');
  assert.ok(await sheet.isVisible(), 'Open the worksheet on validated geometry');
  assert.match(await sheet.locator('.worksheet-geometry').innerText(), /Geometry only · No results/);
  return sheet;
}

async function apply(p, sheet) {
  await sheet.getByRole('button', { name: 'Check & apply', exact: true }).click();
  await sheet.waitFor({ state: 'hidden' });
  await p.click('[data-workspace="model"]');
  await p.waitForSelector('#btn-undo:enabled');
}

async function checkRevision(p, original, network, solved) {
  const saved = await save(p);
  assert.deepEqual(saved.network, network);
  for (const key of ['importFormat', 'importWarnings', 'importWarningRecords', 'teeConditionId'])
    assert.deepEqual(saved[key], original[key], key);
  assert.equal(await p.isEnabled('#btn-export-md'), solved);
  assert.equal((await p.locator('#case-select option').count()) > 0, solved);
  if (solved) assert.ok(saved.evaluation);
  else {
    assert.equal(saved.evaluation, undefined);
    assert.match(await p.innerText('#solve-status-text'), /Geometry only/);
  }
}

async function roundTrip(p, original, expected, solved = false) {
  await checkRevision(p, original, expected, solved);
  await p.click('#btn-undo');
  await p.waitForSelector('#btn-redo:enabled');
  assert.ok(await p.isDisabled('#btn-undo'), 'One apply should add exactly one revision');
  await checkRevision(p, original, original.network, false);
  await p.click('#btn-redo');
  await p.waitForSelector('#btn-undo:enabled');
  assert.ok(await p.isDisabled('#btn-redo'));
  await checkRevision(p, original, expected, solved);
}

test('A node worksheet can resolve a PCF mechanism and undo to the original input-only import', async t => {
  const { p, original } = await geometry(t, 'pcf');
  const sheet = await worksheet(p, true);
  await sheet.getByLabel('N10 Support', { exact: true }).fill('Anchor');
  await sheet.getByLabel('N20 Tag', { exact: true }).fill('Header');
  await apply(p, sheet);
  const expected = structuredClone(original.network);
  expected.nodes.find(n => n.id === 10).support = { kind: 'anchor' };
  expected.nodes.find(n => n.id === 20).name = 'Header';
  await roundTrip(p, original, expected, true);
});

test('An unsolved PCF pipe worksheet retains both geometry revisions across reload', async t => {
  const { p, original } = await geometry(t, 'pcf');
  const sheet = await worksheet(p, false);
  await sheet.getByLabel('E1 Tag', { exact: true }).fill('Header inlet');
  await sheet.getByLabel('E1 Loss K', { exact: true }).fill('0.25');
  await apply(p, sheet);
  const expected = structuredClone(original.network);
  const pipe = expected.edges.find(e => e.id === 1);
  pipe.name = 'Header inlet';
  pipe.kind.minor_loss_k = 0.25;
  await checkRevision(p, original, expected, false);
  await p.reload();
  await p.waitForSelector('#btn-undo:enabled');
  await roundTrip(p, original, expected);
});

for (const format of ['cii', 'stress']) test(`${format} node worksheet preserves imported data without coupled results`, async t => {
  const { p, original } = await geometry(t, format);
  const sheet = await worksheet(p, true);
  await sheet.getByLabel('N10 Tag', { exact: true }).fill('Check N10');
  await apply(p, sheet);
  const expected = structuredClone(original.network);
  expected.nodes.find(n => n.id === 10).name = 'Check N10';
  await roundTrip(p, original, expected);
});

test('Review the CII node draft after reload and stop an apply without releasing the source locks', async t => {
  const {p,original}=await geometry(t,'cii');
  const pipes = await worksheet(p,false);
  assert.ok(await pipes.locator('[data-view="edit"]').isDisabled());
  assert.ok(await pipes.locator('[data-view="schedule"]').isVisible());
  assert.match(await pipes.locator('.ls-revision').innerText(), /Geometry only/);
  const csv = await download(p, () => pipes.getByRole('button', {name:'Export CSV',exact:true}).click());
  const entries = csv.trimEnd().split(/\r?\n/).slice(1);
  assert.equal(entries.length, original.network.edges.length);
  for (const row of entries) assert.match(row, /Geometry only/);
  await p.keyboard.press('Escape');
  const sheet = await worksheet(p,true);
  const field = sheet.getByLabel('N10 Tag',{exact:true});
  await field.fill('Anchor review');
  await p.reload();
  await p.getByRole('button',{name:'Open worksheet',exact:true}).click();
  assert.match(await sheet.innerText(), /Geometry only/);
  const commit = sheet.getByRole('button',{name:'Check & apply'});
  assert.ok(await commit.isDisabled());
  await sheet.getByRole('button',{name:'Review draft'}).click();
  assert.equal(await field.inputValue(),'Anchor review');
  const support=sheet.getByLabel('N10 Support',{exact:true});
  assert.ok(!await support.isEditable());
  assert.match(await support.getAttribute('title'), /Directional stiffness. Support type is locked/);
  assert.ok(await commit.isEnabled());
  if(process.env.GEOMETRY_SHOTS) {
    await p.mouse.move(0,0);
    const at = await sheet.boundingBox();
    for (const [name,dy,h] of [['input',0,345],['delta',at.height-165,165]]) {
      await p.screenshot({path:process.env.GEOMETRY_SHOTS+'/'+name+'.png',
        clip:{x:at.x,y:at.y+dy,width:452,height:h}});
    }
    await sheet.screenshot({path:process.env.GEOMETRY_SHOTS+'/review.png'});
    await p.screenshot({path:process.env.GEOMETRY_SHOTS+'/worksheet.png'});
  }
  await p.route('**/worksheet-solve.worker-*.js',route=>route.fulfill({
    contentType:'application/javascript',body:'self.onmessage=()=>self.postMessage({stage:"solving"})',
  }),{times:1});
  await commit.click();
  await p.waitForSelector('#worksheet-solve[open]');
  await p.keyboard.press('Escape');
  await p.waitForSelector('#worksheet-solve',{state:'detached'});
  assert.equal(await field.inputValue(),'Anchor review');
  await p.keyboard.press('Escape');
  await sheet.waitFor({state:'detached'});
  await checkRevision(p,original,original.network,false);
  assert.ok(await p.isDisabled('#btn-undo'));
});

test('a rejected coordinate does not become a worksheet baseline', async t => {
  const p=await open(t);
  await p.setViewportSize({width:1500,height:940});
  await p.setInputFiles('#file-upload','../docs/examples/rack-restraints.json');
  await p.waitForFunction(()=>document.querySelector('#network-title').textContent.startsWith('Thermal movement'));
  await p.click('#pipe-stress');
  await p.click('#stress-nodes');
  await p.fill('#points-table [data-point="3"][data-axis="0"]','12.5');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#solve-status[title="Open solve error"]');
  for (const button of ['#btn-sheet','#btn-node-sheet']) {
    if (button === '#btn-node-sheet') await p.click('#stress-restraints');
    await p.click(button);
    assert.equal(await p.locator('#node-sheet, #pipe-sheet').count(),0);
    assert.match(await p.innerText('#toast-stack'),/Correct the rejected edit/);
    assert.ok(await p.isDisabled('#btn-export-md'));
  }
});
test('A rejected inspector edit on an imported PCF cannot become a worksheet baseline', async t => {
  const { p, original } = await geometry(t, 'pcf');
  await p.click('[data-workspace="model"]');
  await p.selectOption('#quick-select', 'node:10');
  await p.fill('#ed-n-name', 'Unsolved edit');
  await p.press('#ed-n-name', 'Tab');
  await p.locator('#toast-stack .toast').filter({ hasText: 'Solve Failed' }).waitFor();
  assert.ok(await p.isEnabled('#btn-undo'));
  await p.click('#pipe-stress');
  for (const [grid, button, sheet] of [['#stress-restraints', '#btn-node-sheet', '#node-sheet'],
                                      ['#stress-elements', '#btn-sheet', '#pipe-sheet']]) {
    await p.click(grid);
    await p.click(button);
    assert.ok(await p.isHidden(sheet));
    assert.match(await p.innerText('#toast-stack'), /correct the rejected edit or undo/i);
  }
  await p.click('[data-workspace="model"]');
  await p.click('#btn-undo');
  await p.waitForSelector('#btn-undo:disabled');
  assert.ok(await p.isDisabled('#btn-redo'));
  await checkRevision(p, original, original.network, false);
  await p.click('#pipe-stress');
  await worksheet(p, true);
});
