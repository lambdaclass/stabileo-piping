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
