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

test('PCF and CII retain pumps privately, with warnings and exact file digests without editing',async t=>{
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
    assert.equal(await rows.count(), 0);
    assert.match(await dialog.locator('#ia-trip p').innerText(),
      format==='PCF' ? /private Stabileo attributes/ : /private Stabileo titles/);
    assert.match(await dialog.locator('#ia-trip p').innerText(),/Obstacle boxes missing on return .*OBS-BAY-1/);
    if (process.env.IMPORT_AUDIT_SHOTS && format==='PCF')
      await dialog.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'pcf-roundtrip.png')});
    await dialog.getByLabel('Find a difference').fill('component type');
    assert.match(await dialog.locator('#ia-table tbody').innerText(),/No matching changes/);
    const file=await download(page,()=>dialog.locator('#ia-file').click());
    const result=JSON.parse(await download(page,()=>dialog.getByText('Export all JSON').click()));
    assert.equal(result.roundTrip.fileSha256,createHash('sha256').update(file).digest('hex'));
    assert.equal(result.roundTrip.format,format.toLowerCase());
    assert.ok(result.roundTrip.changes.length>2);
    assert.deepEqual(result.roundTrip.missingObstacleIds,["OBS-BAY-1"]);
    if (format==='PCF') {
      assert.equal(new Map(result.roundTrip.edgePairs).get(6),9);
      assert.equal(file.match(/STABILEO-PUMP-V1/g)?.length,2);
    }
  }
  await dialog.getByLabel('Find a difference').fill('minor_loss_k');
  await dialog.locator('#ia-table').getByRole('button',{name:'E1',exact:true}).first().click();
  assert.equal(await page.inputValue('#quick-select'),'edge:1');
  assert.deepEqual((await save(page)).network,before.network);
});

test('direct PCF download warns before sharing readable pump data',async t=>{
  const p=await open(t);
  await p.click('[data-workspace="deliverables"]');
  await p.click('#deliverables-toggle');
  await p.click('[data-network-command="exportPcf"]');
  await p.waitForSelector('#command-download:visible');
  assert.match(await p.locator('#command-result').innerText(),/readable pump tags, curves and flow direction/);
  assert.match(await p.locator('#command-result').innerText(),/Obstacle boxes omitted .*OBS-BAY-1/);
  const text=await download(p,()=>p.click('#command-download'));
  assert.equal(text.match(/STABILEO-PUMP-V1/g)?.length,2);
});

test('review fitting changes by physical site and locate the original tee in the model',async t=>{
  const page=await open(t);
  await page.setViewportSize({width:1440,height:950});
  const {network}=await save(page);
  network.name='P-102 · Transfer line';
  network.stressData={
    pumps:{6:{centerM:[4.25,2.5,1],shaftAxis:[1,0,0]}},
    branches:{3:'weldingTee'}, joints:{14:'threaded'}, miterBends:{7:{joints:2}},
  };
  await page.setInputFiles('#file-upload',{name:'transfer.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({network}))});
  await page.waitForFunction(name=>document.querySelector('#network-title').textContent===name,network.name);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const audit=page.locator('#import-audit');
  await audit.getByText('PCF round trip').click();
  await audit.getByRole('button',{name:'Review changes'}).click();
  assert.equal(await audit.locator('#ia-table tbody tr').count(),3);
  assert.equal(await audit.locator('#ia-table td.ia-missing').count(),3);
  assert.equal(await audit.locator('#ia-table tr').filter({hasText:'Pump centre'}).count(),0);
  assert.match(await download(page,()=>audit.locator('#ia-file').click()),/STABILEO-PUMP-V2/);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await audit.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'pcf-fittings.png')});
  await audit.getByRole('button',{name:'Show all changes'}).click();
  assert.ok(await audit.locator('#ia-table tbody tr').count()>5);
  await audit.getByLabel('Find a difference').fill('missing');
  assert.equal(await audit.locator('#ia-table td.ia-missing').count(),3);
  await audit.getByLabel('Find a difference').fill('weldingTee');
  const result=JSON.parse(await download(page,()=>audit.getByText('Export all JSON').click()));
  assert.equal(result.roundTrip.changes.filter(c=>c.group==='Fittings').length,3);
  await audit.locator('#ia-table tr').filter({hasText:'Branch type'}).getByRole('button',{name:'N3',exact:true}).click();
  assert.equal(await page.inputValue('#quick-select'),'node:3');
});

test('compare a supplied file against the open model and discard stale reports on rejection or mode switch',async t=>{
  const {createHash}=await import('node:crypto');
  const page=await open(t);
  await page.setViewportSize({width:1440,height:970});
  const file=(name,content)=>({name,mimeType:'text/plain',buffer:Buffer.from(content)});
  await page.setInputFiles('#file-upload',file('source.pcf',pcf));
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='TRANSFER-101');
  const before=await save(page);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const audit=page.locator('#import-audit');
  const load=audit.getByLabel('Return model file');
  const exportAll=audit.getByText('Export all JSON');
  const result=async()=>JSON.parse(await download(page,()=>exportAll.click()));
  await audit.getByText('PCF round trip').click();
  await audit.locator('#ia-ready').waitFor();
  const modified=pcf.replace('1000 0 0 100\n    END-POINT 1000 2000 0 100','1000 0 0 150\n    END-POINT 1000 2000 0 150')
    .replace('1000 2000 1000 100','1000 2000 1200 100');
  const received=file('TRANSFER-101-Rev-B.pcf','\uFEFF'+modified.replaceAll('\n','\r\n'));
  const chooser=page.waitForEvent('filechooser');
  await audit.getByRole('button',{name:"Compare file…"}).click();
  await (await chooser).setFiles(received);
  await audit.locator('#ia-origin').waitFor();
  assert.ok(await audit.locator('#ia-file').isHidden());
  assert.match(await audit.locator('#ia-origin').innerText(),/TRANSFER-101-Rev-B/);
  assert.match(await audit.locator('#ia-trip p').innerText(),/no unique match/);
  const row=audit.locator('#ia-table tbody tr').filter({has:audit.page().getByText('dn',{exact:true})});
  assert.deepEqual(await row.locator('td').allTextContents(),['E2','E2','dn','100','150']);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await audit.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'received-pcf.png')});
  await audit.getByLabel('Find a difference').fill('dn');
  const report=await result();
  assert.equal(report.roundTrip,undefined);
  assert.equal(report.receivedFile.fileSha256,createHash('sha256').update(received.buffer).digest('hex'));
  assert.equal(report.receivedFile.fileName,received.name);
  assert.equal(report.receivedFile.command,'importPcf');
  assert.ok(report.receivedFile.engine);
  assert.equal(report.receivedFile.edgePairs.length,2);
  assert.ok(report.receivedFile.changes.some(c=>c.field==='Unpaired run'));
  assert.ok(report.receivedFile.importWarnings.length);
  assert.equal(report.receivedFile.changes.length,5);
  assert.ok(!report.receivedFile.changes.some(c=>c.field==="Fluid"));
  await load.setInputFiles(file('same.pcf',pcf));
  await audit.locator('#ia-origin').filter({hasText:'same.pcf'}).waitFor();
  assert.deepEqual((await result()).receivedFile.changes,[]);
  await load.setInputFiles(file('output.xml','<CAESARII XML_TYPE="Output"/>'));
  await audit.locator('#ia-trip p').filter({hasText:/importCaesarXml/}).waitFor();
  assert.ok(await exportAll.isDisabled());
  assert.ok(await audit.locator('#ia-ready').isHidden());
  await load.setInputFiles(received);
  await audit.getByText('CII round trip').click();
  await audit.locator('#ia-file').waitFor();
  const internal=await result();
  assert.equal(internal.receivedFile,undefined);
  assert.equal(internal.roundTrip.format,'cii');
  await load.setInputFiles(received);
  await audit.locator('#ia-origin').waitFor();
  await row.getByRole('button',{name:'E2'}).click();
  assert.equal(await page.inputValue('#quick-select'),'edge:2');
  assert.deepEqual((await save(page)).network,before.network);
});

test('align a received model by explicit nodes, restore file coordinates and refuse a stale match',async t=>{
  const page=await open(t);
  page.setDefaultTimeout(18000);
  const file=(name,content)=>({name,mimeType:'text/plain',buffer:Buffer.from(content)});
  await page.setInputFiles('#file-upload',file('source.pcf',pcf));
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='TRANSFER-101');
  const before=await save(page);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const audit=page.locator('#import-audit');
  const shifted=pcf.replace(/END-POINT (\d+) (\d+) (\d+) /g,(_,x,y,z)=>
    'END-POINT '+(+x+12000)+' '+(+y-5000)+' '+(+z+3000)+' ').replace('13000 -5000 3000 100\n    END-POINT 13000 -3000 3000 100','13000 -5000 3000 150\n    END-POINT 13000 -3000 3000 150');
  await audit.getByLabel('Return model file').setInputFiles(file('TRANSFER-101-shifted.pcf',shifted));
  const exportAll=audit.getByText('Export all JSON');
  const result=async()=>JSON.parse(await download(page,()=>exportAll.click())).receivedFile;
  await audit.locator('#ia-ready').waitFor();
  const original=await result();
  assert.equal(original.edgePairs.length,0);
  assert.equal(original.alignment,undefined);
  const align=audit.locator('#ia-align');
  await align.getByLabel('Current N').fill('10');
  await align.getByLabel('Received N').fill('10');
  await align.getByText('Align nodes').click();
  await align.getByText(/Applied to received/).waitFor();
  const report=await result();
  assert.equal(report.fileSha256,original.fileSha256);
  assert.equal(report.edgePairs.length,3);
  assert.deepEqual(report.alignment.translationM,[-12,5,-3]);
  assert.equal(report.alignment.originalPairedRuns,0);
  assert.ok(report.changes.some(c=>c.field==='dn'));
  if(process.env.IMPORT_AUDIT_SHOTS)
    await audit.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'aligned-pcf.png')});
  await align.getByLabel('Current N').fill('9999');
  assert.ok(await exportAll.isDisabled());
  assert.ok(await audit.locator('#ia-ready').isHidden());
  await align.getByText('Align nodes').click();
  await align.getByText(/Alignment rejected/).waitFor();
  assert.ok(await exportAll.isDisabled());
  await align.getByText('Use file coordinates').click();
  await audit.locator('#ia-ready').waitFor();
  assert.deepEqual(await result(),original);
  await page.keyboard.press('Escape');
  assert.deepEqual((await save(page)).network,before.network);
});

test('returned PCF keeps candidate splits and merges separate from matches and locates a missing support',async t=>{
  const page = await open(t);
  await page.setViewportSize({width:1440,height:1020});
  function line(runs) {
    return "ISOGEN-FILES ISOGEN.FLS\nUNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE FW-201\n"+
      runs.map(([x,y,dn])=>"PIPE\n    END-POINT "+x+" 0 0 "+dn+"\n    END-POINT "+y+" 0 0 "+dn+"\n").join("");
  }
  const file=(name,content)=>({name,mimeType:'text/plain',buffer:Buffer.from(content)});
  const current=line([[0,1000,100],[1000,3000,150],[3000,6000,100],[6000,7000,150]]);
  const returned=line([[0,3000,150],[3000,5000,100],[5000,6000,200],[6000,7000,150]]);
  await page.setInputFiles('#file-upload',file('FW-201.pcf',current));
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='FW-201');
  const {network}=await save(page);
  network.name='FW-201 · Feedwater';
  const support=network.nodes.find(n=>n.id===20);
  support.support={kind:'guide',clearance_m:0.003,friction:0.2};
  support.externalLoadKn=[0,0,-8,0,0,0];
  await page.setInputFiles('#file-upload',file('FW-201.json',JSON.stringify({network})));
  await page.waitForFunction(name=>document.querySelector('#network-title').textContent===name,network.name);
  const before=await save(page);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const audit=page.locator('#import-audit');
  await audit.getByLabel('Return model file').setInputFiles(file('FW-201-Rev-B.pcf',returned));
  await audit.locator('#ia-ready').waitFor();
  assert.match(await audit.locator('#ia-segments').innerText(),/2 spans.*2 unpaired support or load records/);
  await audit.getByRole('button',{name:'Review spans'}).click();
  const table=audit.locator('#ia-table');
  assert.equal(await table.locator('tr.ia-span').count(),2);
  assert.equal(await table.locator('.ia-missing').count(),2);
  assert.match(await table.innerText(),/Merge.*2 → 1 runs/);
  assert.match(await table.innerText(),/Split.*1 → 2 runs/);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await audit.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'segments.png')});
  await audit.getByLabel('Find a difference').fill('guide');
  assert.equal(await table.locator('tr.ia-span').count(),1);
  const {receivedFile:r}=JSON.parse(await download(page,()=>audit.getByText('Export all JSON').click()));
  assert.deepEqual(r.edgePairs,[[4,4]]);
  assert.deepEqual(r.segments.map(s=>s.kind),['merge','split']);
  assert.ok(r.changes.some(c=>c.field==='Unpaired run' && c.source==='E1'));
  assert.deepEqual(r.segments[0].evidence.find(c=>c.field==='Restraint').before,support.support);
  assert.deepEqual(r.segments[0].evidence.find(c=>c.field.startsWith('External')).before,support.externalLoadKn);
  await table.getByRole('row').filter({hasText:'Restraint'}).getByRole('button',{name:'N20'}).click();
  assert.equal(await page.inputValue('#quick-select'),'node:20');
  assert.deepEqual((await save(page)).network,before.network);
});

test("a CII return exposes source-only expansion joints and uniform loads without attaching them to the live network",async t=>{
  const page=await open(t);
  await page.setViewportSize({width:1460,height:1030});
  const before=(await save(page)).network;
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const dialog=page.locator('#import-audit');
  await dialog.getByText("CII round trip").click();
  await dialog.locator("#ia-file").waitFor();
  const rows=(await download(page,()=>dialog.locator("#ia-file").click())).split(/\r?\n/);
  const control=rows.indexOf("#$ CONTROL"), element=rows.indexOf("#$ ELEMENTS");
  assert.ok(control>=0 && element>control);
  for(const [i,j] of [[control+2,2],[control+3,0],[element+13,2],[element+14,0]]) {
    const start=2+j*13;
    rows[i]=rows[i].slice(0,start)+"            1"+rows[i].slice(start+13);
  }
  const block=Array(36).fill(0);
  block.splice(4,4,1.2,-.25,.3,1);
  const uniform=Array.from({length:6},(_,i)=>"  "+block.slice(i*6,i*6+6).map(x=>String(x).padStart(13)).join("")).join("\n");
  const text=rows.join("\n").replace("#$ EXPJT\n","#$ EXPJT\n  10 12 20 5 118.5\n")
    .replace("#$ UNIFORM\n","#$ UNIFORM\n"+uniform+"\n");
  await dialog.getByLabel("Return model file").setInputFiles({name:"source-only.cii",mimeType:"text/plain",buffer:Buffer.from(text)});
  const panel=dialog.locator("#ia-source-records");
  await panel.waitFor();
  assert.match(await panel.innerText(),/effective Ø 118.5/);
  assert.match(await panel.innerText(),/U2 \[1.2, -0.25, 0.3\] g/);
  const {receivedFile}=JSON.parse(await download(page,()=>dialog.getByRole("button",{name:"Export all JSON"}).click()));
  assert.equal(receivedFile.sourceRecords.expansionJoints[0].axialStiffness,10);
  assert.equal(receivedFile.sourceRecords.assignments[0].uniform,1);
  assert.ok(receivedFile.importWarnings.some(w=>w.code==="ciiPumpUnavailable"));
  if(process.env.IMPORT_AUDIT_SHOTS) await dialog.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'cii-records.png')});
  await page.keyboard.press('Escape');
  assert.deepEqual((await save(page)).network,before);
});
