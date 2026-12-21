import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open,save,download} from './workbench.mjs';

test('second-order check runs P-Delta on the braced rack, exports it and leaves linear and coupled results alone',async t=>{
  const page=await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1440,height:930});
  await page.setInputFiles('#file-upload','../docs/examples/rack-braced.json');
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent.startsWith("Braced rack"));
  const {network}=await save(page);
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption('#report-select','supportLoads');
  await page.setInputFiles('#stabileo-model-file','../experimental/structure-exchange/braced.stabileo.txt');
  await page.locator('#stabileo-model-name').filter({hasText:'braced.stabileo'}).waitFor();
  await page.waitForSelector('#btn-report-stabileo:enabled');
  await page.click('#btn-structure-exchange');
  const box=page.locator('#structure-exchange');
  const json=async selector=>JSON.parse(await download(page,()=>box.locator(selector).click()));
  const panel=box.locator('[data-second]');
  const run=async()=>{
    await box.locator('[data-pdelta]').click();
    await box.locator('[data-second]:visible, [role=alert]:not(:empty)').first().waitFor();
    assert.equal(await box.locator('[role=alert]').textContent(),'');
  };
  await box.locator('[data-solve]').click();
  const linear=await json('[data-return]');
  assert.ok(await box.locator('[data-pdelta-export]').isHidden());
  await run();
  assert.match(await panel.locator('[data-amplification]').innerText(),/ope:HOT · Peak N\d+ .* → .* mm .*B2/);
  assert.match(await panel.locator('[data-iterations]').innerText(),/P-Delta converged · \d+ iteration/);
  assert.match(await panel.locator('[data-balance]').innerText(),/Relative residual .* Tolerance 1e-8 · Max 50 iterations/);
  assert.equal(await panel.locator('.sx-scroll').first().locator('tbody tr').count(),7);
  const detail=panel.locator('[data-wrench]');
  assert.equal(await detail.locator('tbody tr').count(),6);
  assert.match(await detail.locator('summary').innerText(),/Rack equilibrium · ope:HOT/);
  assert.equal(await panel.locator('tr[data-rack=true]').count(),4);
  if (process.env.STUDY_SHOTS) await box.screenshot({path:process.env.STUDY_SHOTS+'/rack-second-order.png'});
  const report=await json('[data-pdelta-export]');
  assert.equal(report.format,'piping-rack-second-order/1');
  assert.equal(report.settings.engine,'solve_pdelta_3d');
  assert.equal(report.selfWeight,null);
  assert.deepEqual(report.frame,linear.frame);
  assert.match(report.scope,/frozen OPE and SUS/);
  assert.deepEqual(report.cases.map(c=>c.caseKey),['ope:HOT','sus:HOT']);
  for (const [i,c] of report.cases.entries()) {
    assert.ok(c.relativeResidual<=1e-6 && c.b2Factor>=1);
    assert.deepEqual(c.loads,linear.cases[i].loads);
    for (const {node,xyz} of linear.cases[i].rows) {
      const row=c.rows.find(r=>r.node===node);
      xyz.forEach((v,j)=>assert.ok(Math.abs(row.linearMm[j]-v)<1e-9));
      assert.ok(row.ratio>1 && row.ratio<1.01);
    }
  }
  await box.locator('select').selectOption({index:1});
  assert.match(await panel.locator('[data-amplification]').innerText(),/sus:HOT/);
  await box.locator('[data-linear-view]').click();
  assert.deepEqual(await json('[data-return]'),linear);
  await box.locator('[data-pdelta-view]').click();
  await box.locator('[data-gravity]').check();
  assert.ok(await panel.isHidden());
  assert.ok(await box.locator('[data-pdelta-export]').isHidden());
  await run();
  const weighted=await json('[data-pdelta-export]');
  assert.equal(weighted.selfWeight.loads.length,8);
  assert.match(weighted.scope,/Includes selfWeight/);
  await page.keyboard.press('Escape');
  assert.deepEqual((await save(page)).network,network);
});
