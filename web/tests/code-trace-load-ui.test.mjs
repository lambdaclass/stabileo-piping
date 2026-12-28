import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, download } from './workbench.mjs';

test('load trace retains solver provenance and invalidates both checks on edit',async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1570,height:1090});
  await p.click('[data-workspace="analysis"]');
  await p.click('[data-invoke="btn-open-checks"]');
  const box=p.locator('#checks-results');
  const save=()=>download(p,()=>p.click('#export-load-trace')).then(JSON.parse);
  const r=await save();
  assert.match(r.networkSha256,/^[a-f0-9]{64}$/);
  const [occ,hydro]=r.traces;
  assert.match(occ.provenance.clause,/302\.3\.6/);
  assert.match(hydro.provenance.clause,/345/);
  assert.equal(hydro.inputs[0].origin,'solver (recommended §345.4.2)');
  assert.ok(occ.rows.length>0 && hydro.rows.length===occ.rows.length*2);
  if (process.env.CODE_TRACE_SHOTS) {
    const grip=await p.locator('#inspector-resize').boundingBox();
    await p.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
    await p.mouse.down();await p.mouse.move(grip.x+grip.width/2,grip.y-260,{steps:6});await p.mouse.up();
  }
  const detail=box.locator('details[data-kind=hydrotest]');
  await detail.locator(':scope > summary').click();
  assert.equal(await detail.locator("tbody tr").count(),hydro.rows.length);
  assert.match(await detail.innerText(),/0\.90·S_y/);
  if (process.env.CODE_TRACE_SHOTS) await box.locator('.load-evidence').screenshot({path:process.env.CODE_TRACE_SHOTS+'/hydro-trace.png'});
  await p.fill('#chk-hydro-p','20');
  assert.equal(await box.locator('#export-load-trace').count(),0);
  await p.click('#btn-rerun-checks');
  const revised=await save();
  assert.equal(revised.networkSha256,r.networkSha256);
  assert.equal(revised.traces[1].inputs[0].origin,'user');
  assert.equal(revised.traces[1].inputs[0].value,'20.000');
});

test("hydrotest separates a geometry hold from a hoop overload on screen and in the downloaded trace",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1570,height:1090});
  const {readFile}=await import('node:fs/promises');
  const buffer=await readFile(new URL('../../docs/examples/rotation-bend.json',import.meta.url));
  const {network}=JSON.parse(buffer);
  await p.setInputFiles('#file-upload',{name:'rotation.json',mimeType:'application/json',buffer});
  await p.waitForFunction(name=>document.querySelector('#network-title').textContent===name,network.name);
  await p.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  await p.click('[data-workspace="analysis"]');
  await p.click('[data-invoke="btn-open-checks"]');
  const box=p.locator('#checks-results'), card=box.locator('[data-check=hydrotest]');
  for (const [bar,verdict,hoop] of [[20,"INCOMPLETE",true],[250,"FAIL",false]]) {
    await p.fill('#chk-hydro-p',String(bar));
    await p.click('#btn-rerun-checks');
    await card.waitFor();
    assert.equal(await card.locator('.verdict-badge').innerText(),verdict);
    assert.match(await card.innerText(),/Ignored bend radius at N3/);
    assert.match(await card.innerText(),/entered pressure/);
    assert.deepEqual((await card.locator('td:nth-child(2)').allTextContents()).map(s=>s.split(" · ")[1]),["Review","Review"]);
    for(const value of await card.locator('td:nth-child(3)').allTextContents())
      assert.equal(value.split(" · ")[1],hoop ? "Pass" : "Fail");
    const receipt=JSON.parse(await download(p,()=>p.click('#export-load-trace'))).traces[1];
    assert.equal(receipt.inputs[0].origin,'user');
    assert.equal(receipt.inputs[0].value,bar.toFixed(3));
    assert.equal(receipt.passed,hoop ? null : false);
    assert.equal(receipt.verified,false);
    assert.deepEqual(receipt.ignoredBendNodes,[3]);
    assert.equal(receipt.rows.length,4);
    for(const row of receipt.rows)
      assert.equal(row.pass,row.check==='hydroHoop' ? hoop : null);
    if (process.env.CODE_TRACE_SHOTS) {
      await card.scrollIntoViewIfNeeded();
      await p.screenshot({path:process.env.CODE_TRACE_SHOTS+'/hydro-'+bar+'.png'});
    }
  }
});
