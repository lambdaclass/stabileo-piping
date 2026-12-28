import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { open, download, save } from './workbench.mjs';
import { sourceWarnings, warningText, warningGroup } from '../src/import-warnings.ts';

test('source codes require matched messages and locations, old text remains unclassified', () => {
  const warning = {code:'ciiFrictionLoss', line:18, message:'Friction omitted'};
  const text = warningText(warning);
  const legacy = {message:text, code:''};
  assert.deepEqual(sourceWarnings([text],undefined),[legacy]);
  assert.deepEqual(sourceWarnings([text],[null,{}, {...warning,line:19}]),[legacy]);
  assert.deepEqual(sourceWarnings([text,text],[warning]),[warning,legacy]);
  assert.equal(warningGroup(warning.code),'Supports');
  assert.equal(warningGroup('ciiStiffnessLoss'),'Supports');
  assert.equal(warningGroup('ciiFreeRotation'),'Supports');
  assert.equal(warningGroup('ciiInvalidDimensions'),'Dimensions');
  assert.equal(warningGroup('pcfMissingBore'),'Omissions');
  for (const code of ['assumedSchedule','pcfScheduleRead','pcfScheduleUnresolved','pcfAssumedUnits','ciiPipeNotExact'])
    assert.equal(warningGroup(code),'Dimensions');
  assert.equal(warningGroup('__proto__'),'Other');
});

const pcf = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE CW-204
PIPE
    END-POINT 0 0 0 100
    END-POINT 4000 0 0 100
SUPPORT
    CO-ORDS 1000 0 0
    SKEY HGR
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
SUPPORT
    CO-ORDS 3000 0 0
    NAME GUIDE
PIPE
    END-POINT 4000 0 0 100
SUPPORT
    NAME STOP
`;

test('PCF review separates omissions from assumed supports and exports all source records', async t => {
  const page = await open(t);
  await page.setViewportSize({width:1440,height:990});
  await page.setInputFiles('#file-upload',{name:'cw.pcf', mimeType:'text/plain', buffer:Buffer.from(pcf)});
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='CW-204');
  const model = await save(page);
  const records = model.importWarningRecords;
  assert.deepEqual(records.map(warningText),model.importWarnings);
  assert.deepEqual(records.filter(r=>r.code==='pcfComponentOmitted').map(r=>r.line).sort(),[17,19]);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const dialog = page.locator('#import-audit');
  const notes = dialog.locator('#ia-notes');
  const search = notes.getByLabel('Find warning');
  const shot = async file => {
    if (process.env.IMPORT_AUDIT_SHOTS) await dialog.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,file)});
  };
  await shot('source-assumptions.png');
  await notes.getByRole('button',{name:/Omissions/}).click();
  assert.equal(await notes.locator('li').count(),2);
  await search.fill('line 17');
  assert.equal(await notes.locator('li').count(),1);
  assert.match(await notes.locator('li').innerText(),/PIPE omitted/);
  await search.fill('');
  await notes.getByRole('button',{name:/Supports/}).click();
  assert.match(await notes.innerText(),/Hanger has no usable spring rate/);
  assert.doesNotMatch(await notes.innerText(),/PIPE omitted/);
  await shot('source-supports.png');
  await search.fill('pcfAssumedFriction');
  assert.ok(await notes.locator('li').count() >= 1);
  const report = JSON.parse(await download(page,()=>dialog.getByText('Export all JSON').click()));
  assert.deepEqual(report.importWarningRecords,records);
  assert.deepEqual(report.importWarnings,model.importWarnings);
  await dialog.getByLabel('Close import review').click();
  await page.click('#tab-button-line');
  await page.click('#btn-sheet');
  const sheet = page.locator('#pipe-sheet');
  await sheet.getByRole('button',{name:'Line schedule'}).click();
  await sheet.locator('.ls-source summary').click();
  await sheet.locator('.ls-source li').first().waitFor();
  assert.deepEqual(await sheet.locator('.ls-source li').allTextContents(),model.importWarnings);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await sheet.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'schedule-import.png')});
  const csv = await download(page,()=>sheet.getByRole('button',{name:'Export CSV',exact:true}).click());
  const [, ...runs] = csv.trimEnd().split('\r\n');
  assert.equal(runs.length,model.network.edges.length);
  for (const line of runs) assert.ok(line.endsWith(','+report.networkSha256+','+records.length));
});

test('PCF wall declarations reach the worksheet and CSV with unresolved cases flagged', async t => {
  const page = await open(t);
  await page.setViewportSize({width:1440,height:990});
  const source = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE CW-205
PIPE
    END-POINT 0 0 0 100
    END-POINT 2000 0 0 100
    ITEM-DESCRIPTION PIPE, SCH 160
PIPE
    END-POINT 2000 0 0 100
    END-POINT 4000 0 0 100
    WALL-THICKNESS 8.56
PIPE
    END-POINT 4000 0 0 101.6
    END-POINT 6000 0 0 101.6
    SCHEDULE 80
    WALL-THICKNESS 6.02
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
`;
  await page.setInputFiles('#file-upload',{name:'cw-205.pcf',mimeType:'text/plain',buffer:Buffer.from(source)});
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='CW-205');
  const model = await save(page);
  assert.deepEqual(model.network.edges.map(e=>e.kind.dn),[100,100,100]);
  assert.deepEqual(model.network.edges.map(e=>e.kind.schedule),['160','80','40']);
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const audit = page.locator('#import-audit');
  assert.match(await audit.locator('#ia-metrics').innerText(), /No recorded sections compared/);
  const notes = audit.locator('#ia-notes');
  await notes.getByRole('button',{name:/Dimensions/}).click();
  const text = await notes.innerText();
  assert.match(text,/pcfScheduleRead/);
  assert.match(text,/101\.6 mm read as DN 100.*outside diameter of DN 90/);
  assert.match(text,/Declared wall not used.*Sch 40 is in the model/);
  assert.match(text,/Line 13/);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await audit.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'pcf-walls.png')});
  await audit.getByLabel('Close import review').click();
  await page.click('#tab-button-line');
  await page.click('#btn-sheet');
  const sheet = page.locator('#pipe-sheet');
  await sheet.getByRole('button',{name:'Line schedule'}).click();
  const csv = await download(page,()=>sheet.getByRole('button',{name:'Export CSV',exact:true}).click());
  for (const [schedule, wall] of [['160','13.49'],['80','8.56'],['40','6.02']])
    assert.ok(csv.includes(',100,'+schedule+',114.3,'+wall+',catalogue,'));
});

test('a PCF flange replaces pipe steel while missing valve mass stays visible', async t => {
  const page = await open(t);
  await page.setViewportSize({width:1440,height:990});
  const source = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
UNITS-WEIGHT LBS
PIPELINE-REFERENCE CW-206
PIPE
    END-POINT 0 0 0 100
    END-POINT 2000 0 0 100
    SCHEDULE 80
FLANGE
    END-POINT 2000 0 0 100
    END-POINT 2100 0 0 100
    SKEY FLWN
    WEIGHT 20
VALVE
    END-POINT 2100 0 0 100
    END-POINT 2400 0 0 100
    SKEY VGFL
    WEIGHT 100
PIPE
    END-POINT 2400 0 0 100
    END-POINT 4800 0 0 100
    SCHEDULE 80
VALVE
    END-POINT 4800 0 0 100
    END-POINT 5100 0 0 100
    SKEY VCFL
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
`;
  await page.setInputFiles('#file-upload',{name:'cw-206.pcf',mimeType:'text/plain',buffer:Buffer.from(source)});
  await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='CW-206');
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  const audit = page.locator('#import-audit');
  const notes = audit.locator('#ia-notes');
  await notes.getByRole('button',{name:'Mass 2'}).click();
  assert.match(await audit.innerText(), /Weighted span/);
  assert.match(await notes.innerText(), /9\.0718 kg dry mass replaces pipe steel/);
  assert.match(await notes.innerText(), /VCFL has no positive WEIGHT/);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await audit.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'pcf-mass.png')});
  await audit.getByLabel('Close import review').click();
  await page.click('#tab-button-line');
  await page.click('#btn-sheet');
  const sheet = page.locator('#pipe-sheet');
  await sheet.getByRole('button',{name:'Line schedule'}).click();
  assert.match(await sheet.innerText(), /45\.359 kg/);
  assert.equal(await sheet.locator('tr[data-run="2"] button').count(),0);
  assert.match(await sheet.innerText(), /valve mass missing or zero/);
  const csv = await download(page,()=>sheet.getByRole('button',{name:'Export CSV',exact:true}).click());
  assert.match(csv, /,45\.359237,valve,/);
  assert.match(csv, /,9\.071847,dry replacement,/);
  assert.match(await sheet.innerText(), /9\.072 kg/);
  assert.match(await sheet.locator(".ls-revision").innerText(), /Network [a-f0-9]{12}/);
  if (process.env.IMPORT_AUDIT_SHOTS)
    await sheet.screenshot({path:join(process.env.IMPORT_AUDIT_SHOTS,'schedule-mass.png')});
  await sheet.getByLabel("Close worksheet").click();
  await page.selectOption("#quick-select","edge:2");
  await page.getByText(/kg dry mass replaces pipe steel. Size/).waitFor();
  for (const id of ["ed-e-dn", "btn-ed-split", "btn-ed-valve", "btn-ed-apply-line"])
    assert.ok(await page.locator("#"+id).isDisabled());
  const project = await save(page);
  assert.equal(project.network.stressData.inlineComponents[2].kind, "flange");
  assert.ok(Math.abs(project.network.stressData.inlineComponents[2].massKg-9.0718474)<1e-10);
  project.network.name="CW-206 reopened";
  await page.setInputFiles("#file-upload",{name:"cw.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(project))});
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent==="CW-206 reopened");
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.deepEqual((await save(page)).network.stressData.inlineComponents, project.network.stressData.inlineComponents);
});

test('CAESAR diagnostics identify the source endpoints without solving an invalid model', async t => {
  const p = await open(t);
  const before = await save(p);
  const xml = readFileSync('../docs/examples/commercial-review/DEMO_INPUT.XML', 'utf8');
  const upload = text => p.setInputFiles('#file-upload', {name:'input.xml', mimeType:'text/xml', buffer:Buffer.from(text)});
  await upload(xml.replace('FROM_NODE="70"', 'FROM_NODE="71"').replace('NODE="80" TYPE="0"', 'NODE="80" TYPE="2"'));
  await p.locator('#toast-stack').getByText(/N71, N80.*rotation about the pipe axis/).first().waitFor();
  assert.deepEqual((await save(p)).network, before.network);
  await upload(xml.replace('DIAMETER="168.3"', 'DIAMETER="0"'));
  await p.waitForFunction(() => document.querySelector('#solve-status-text').textContent.includes('Geometry only'));
  assert.match(await p.textContent('#issues-list'), /N10 to N20 has OD 0 mm.*line 4/);
  assert.equal((await save(p)).evaluation, undefined);
});
