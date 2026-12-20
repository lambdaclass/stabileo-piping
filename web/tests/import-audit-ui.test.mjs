import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { open, download, save } from './workbench.mjs';

const pcf = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE TRANSFER-101
PIPE
    END-POINT 0 0 0 100
    END-POINT 1000 0 0 100
PIPE
    END-POINT 1000 0 0 100
    END-POINT 1000 2000 0 100
PIPE
    END-POINT 1000 2000 0 100
    END-POINT 1000 2000 1000 100
`;

test('import review keeps source assumptions, exports all rows through a filter and locates the chosen run', async t => {
  const page = await open(t);
  await page.setInputFiles('#file-upload',{name:'line.pcf',mimeType:'text/plain',buffer:Buffer.from(pcf)});
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='TRANSFER-101');
  const before = await save(page);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const dialog = page.locator('#import-audit');
  assert.match(await dialog.innerText(), /Assumed Schedule 40/);
  assert.equal(await dialog.locator('td[data-kind="catalogue"]').count(),3);
  assert.match(await dialog.locator('#ia-grid').innerText(), /114.3 × 6.02/);
  if (process.env.IMPORT_AUDIT_SHOTS) await dialog.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'import-review.png')});
  await dialog.getByLabel('Find imported run').fill('E2');
  assert.equal(await dialog.locator('tbody button').count(),1);
  const result = JSON.parse(await download(page,()=>dialog.getByText('Export all JSON').click()));
  assert.equal(result.importFormat,'pcf');
  assert.deepEqual(result.importWarnings,before.importWarnings);
  assert.equal(result.rows.length,3);
  assert.match(result.networkSha256,/^[0-9a-f]{64}$/);
  await dialog.locator('tbody button').click();
  assert.equal(await page.inputValue('#quick-select'),'edge:2');
  assert.deepEqual((await save(page)).network,before.network);
});

test('PCF retains pumps and CII exposes conversions, with warnings and exact file digests without editing',async t=>{
  const {createHash}=await import('node:crypto');
  const page=await open(t);
  await page.setViewportSize({width:1440,height:950});
  const before=await save(page);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const dialog=page.locator('#import-audit');
  for (const format of ['PCF','CII']) {
    await dialog.getByText(format+' round trip').click();
    await dialog.locator('#ia-ready').waitFor();
    const rows=dialog.locator('#ia-table .ia-type');
    assert.equal(await rows.count(), format==='PCF' ? 0 : 2);
    assert.match(await dialog.locator('#ia-trip p').innerText(),
      format==='PCF' ? /private Stabileo attributes/ : /CII drops pump identity/);
    if (format==='CII')
      assert.deepEqual(await rows.nth(1).locator('td').allTextContents(),['E6','E6','Component type','pump','valve']);
    if (process.env.IMPORT_AUDIT_SHOTS && format==='PCF')
      await dialog.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'pcf-roundtrip.png')});
    await dialog.getByLabel('Find a difference').fill('component type');
    if (format==='PCF') assert.match(await dialog.locator('#ia-table tbody').innerText(),/No matching changes/);
    else assert.equal(await dialog.locator('#ia-table tbody tr').count(),2);
    const file=await download(page,()=>dialog.locator('#ia-file').click());
    const result=JSON.parse(await download(page,()=>dialog.getByText('Export all JSON').click()));
    assert.equal(result.roundTrip.fileSha256,createHash('sha256').update(file).digest('hex'));
    assert.equal(result.roundTrip.format,format.toLowerCase());
    assert.ok(result.roundTrip.changes.length>2);
    if (format==='PCF') {
      assert.equal(new Map(result.roundTrip.edgePairs).get(6),9);
      assert.equal(file.match(/STABILEO-PUMP-V1/g)?.length,2);
    }
  }
  await dialog.locator('#ia-table .ia-type button').nth(1).click();
  assert.equal(await page.inputValue('#quick-select'),'edge:6');
  assert.deepEqual((await save(page)).network,before.network);
});

test('direct PCF download warns before sharing readable pump data',async t=>{
  const p=await open(t);
  await p.click('[data-workspace="deliverables"]');
  await p.click('#deliverables-toggle');
  await p.click('[data-network-command="exportPcf"]');
  await p.waitForSelector('#command-download:visible');
  assert.match(await p.locator('#command-result').innerText(),/readable pump tags, curves and flow direction/);
  const text=await download(p,()=>p.click('#command-download'));
  assert.equal(text.match(/STABILEO-PUMP-V1/g)?.length,2);
});
