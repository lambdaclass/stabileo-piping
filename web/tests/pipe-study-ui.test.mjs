import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save, download } from './workbench.mjs';

const solved = page => page.waitForSelector('#btn-export-md:enabled', {state:'attached'});
const study = async page => {
  await page.waitForFunction(() => !document.querySelector('#ps-export')?.disabled ||
    /Error|failed|locked|changed/.test(document.querySelector('#ps-status')?.innerText ?? ''));
  assert.ok(await page.isEnabled('#ps-export'), await page.innerText('#ps-status'));
  return JSON.parse(await download(page, () => page.click('#ps-export')));
};
const shot = async (page, name) => {
  if (process.env.STUDY_SHOTS) await page.locator('#pipe-study').screenshot({path: process.env.STUDY_SHOTS + '/' + name + '.png'});
};
test('size study recalculates a group, previews its connections and applies one undoable edit', async t => {
  const page = await open(t);
  const before = (await save(page)).network;
  await page.locator('#project-tree button[data-edge="1"]').click({ modifiers: ['ControlOrMeta'] });
  await page.click('#run-extend');
  await page.click('#run-study');
  const initial = await study(page);
  assert.deepEqual(initial.ids, [1,2]);
  assert.ok(initial.rows[0].cost > 0);
  assert.ok(await page.isDisabled('#ps-apply'));
  await page.click('#ps-cancel');
  assert.deepEqual((await save(page)).network, before);
  await page.click('#run-study');
  await page.selectOption('#ps-dn','150');
  await page.selectOption('#ps-dn','200');
  const result = await study(page);
  assert.equal(result.requestedDn, 200);
  assert.equal(result.rows[0].networkSha256, initial.rows[0].networkSha256);
  const sch = result.rows.find(row => row.size?.schedule === '80');
  await page.getByRole('button',{name:'Sch 80',exact:true}).click();
  await shot(page,'01-size-study');
  assert.deepEqual(sch.changed,[1,2]);
  assert.notEqual(sch.networkSha256,initial.rows[0].networkSha256);
  assert.ok(sch.force.change > 0 && sch.moment.change > 0);
  assert.ok(await page.isDisabled('#ps-apply'));
  await page.check('#ps-confirm input');
  await page.click('#ps-apply');
  await solved(page);
  const after = await save(page);
  assert.deepEqual(after.network.edges,before.edges.map(e => ![1,2].includes(e.id) ? e :
    {...e,kind:{...e.kind,dn:200,schedule:'80'}}));
  assert.equal(after.evaluation.estimatedCostUsd,sch.cost);
  assert.equal(after.evaluation.stress.maxRatio,sch.ratio);
  assert.equal(after.evaluation.designVerdict,sch.status);
  await page.locator('#project-tree button[data-edge="1"]').click({modifiers:['ControlOrMeta']});
  await page.click('#run-study');
  const again = await study(page);
  assert.equal(again.rows[0].networkSha256, sch.networkSha256);
  await page.click('#ps-cancel');
  await page.click('#run-clear');
  await page.click('#btn-undo');
  await solved(page);
  assert.deepEqual((await save(page)).network,before);
});

test('PCF assumptions follow the study and an interrupted comparison never commits a change', async t => {
  const page = await open(t);
  const pcf = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE STUDY-PCF
PIPE
    END-POINT 0 0 0 100
    END-POINT 1000 0 0 100
`;
  await page.setInputFiles('#file-upload', { name:'study.pcf', mimeType:'text/plain', buffer:Buffer.from(pcf) });
  await page.waitForFunction(() => document.querySelector('#network-title').textContent === 'STUDY-PCF');
  const original = await save(page);
  await page.locator('#project-tree button[data-edge]').first().click();
  await page.click('#btn-ed-sizes');
  const report = await study(page);
  assert.equal(report.importFormat,'pcf');
  assert.match(await page.innerText('#ps-status'), /Review import assumptions/);
  const cheapest = report.rows.slice(1).filter(r => r.status === 'pass').sort((a,b)=>a.cost-b.cost)[0];
  assert.ok((await page.innerText('#ps-status')).includes('Sch ' + cheapest.size.schedule));
  assert.deepEqual(report.importWarnings,original.importWarnings);
  assert.match(await page.innerText('#ps-detail'),/Assumed Schedule 40/);
  await shot(page,'02-pcf');
  await page.selectOption('#ps-dn','125');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#pipe-study',{state:'detached'});
  assert.deepEqual((await save(page)).network,original.network);
});
