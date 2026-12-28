import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open, save} from './workbench.mjs';

async function shot(p, name) {
  if (!process.env.STRESS_SHOTS) return;
  await p.mouse.move(0,0);
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
  await p.screenshot({path:process.env.STRESS_SHOTS+"/"+name+".png"});
}

test("pipe stress keeps the element, node, restraint and output commands in reach", async t => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1440, height:900});
  const before = await save(p);
  await p.selectOption('#quick-select', 'node:3');
  await p.keyboard.press('Control+k');
  await p.fill('#command-query', 'caesar');
  await p.keyboard.press('Enter');
  const active = async id => {
    assert.equal(await p.getAttribute('#pipe-stress','aria-pressed'), 'true');
    assert.ok(await p.isVisible('#'+id), id);
  };
  await active('line-table');
  assert.equal(await p.inputValue('#quick-select'), 'node:3');
  for (const [width,height] of [[1024,768],[1152,920],[1200,978],[1280,800],[1340,900],[1366,768],[1410,900],[1500,900],[1500,960],[1600,980],[1440,900]]) {
    await p.setViewportSize({width,height});
    assert.ok(await p.locator('#ribbon').evaluate(e=>e.scrollWidth===e.clientWidth),String(width));
  }
  await p.click('#btn-sheet');
  await active('pipe-sheet');
  await p.keyboard.press('Escape');
  await p.click('#stress-nodes');
  await active('points-table');
  assert.ok(await p.isVisible('.stress-grid-hint span:last-child'));
  assert.ok(await p.isHidden('.stress-grid-hint span:first-child'));
  await p.click('#stress-restraints');
  await active('supports-table');
  await p.click('#btn-node-sheet');
  await active('node-sheet');
  await p.keyboard.press('Escape');
  await p.click('[data-invoke=btn-import-audit]');
  await active('import-audit');
  await p.keyboard.press('Escape');
  await p.click('#stress-cases');
  await active('load-cases-table');
  assert.ok(await p.locator("#load-cases-card").evaluate(el=>el.getBoundingClientRect().top<innerHeight-80));
  await p.click('#stress-conditions');
  assert.ok(await p.locator("#cases-table").evaluate(el=>el.getBoundingClientRect().top<innerHeight-80));
  await p.selectOption('#case-select',{ index:0 });
  await p.click('[data-invoke=btn-reactions]');
  await active('report-body');
  assert.equal(await p.inputValue('#report-select'), 'restraints');
  assert.match(await p.innerText('#report-body'), /L1 \(OPE\)[\s\S]*support on the pipe/);
  await p.click('[data-invoke=btn-motion]');
  assert.match(await p.innerText('#report-body'), /Displacements.*L1/);
  await p.selectOption('#case-select',{ index:1 });
  await p.click('[data-invoke=btn-case-stress]');
  await active('stress-table');
  assert.equal(await p.getAttribute('[data-stress-scope=case]', 'aria-pressed'), 'true');
  await p.click('#stress-elements');
  await active('line-table');
  await p.click('[data-invoke=btn-add-pipe]');
  await active('add-pipe-tool');
  await p.click('#stress-elements');
  await p.click('[data-workspace=analysis]');
  assert.equal(await p.getAttribute('#pipe-stress','aria-pressed'), 'false');
  assert.ok(await p.isHidden('#stress-elements'));
  const after = await save(p);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
});

test("first session opens on signed element input and keeps the selected case",async t=>{
  const p = await open(t);
  await p.setViewportSize({width:1440,height:900});
  await p.selectOption('#case-select',{index:1});
  const selected = await p.inputValue('#case-select');
  await p.click('#pipe-stress');
  assert.equal(await p.inputValue('#case-select'),selected);
  const row = p.locator('#line-table tbody tr').first();
  assert.equal(await row.locator('td').nth(1).innerText(),'N1');
  assert.equal(await row.locator('td').nth(2).innerText(),'N2');
  assert.equal(Number(await row.locator('[data-edit=z]').inputValue()),-3);
  assert.ok(await p.isVisible('.stress-grid-hint span:first-child'));
  assert.ok(await p.isHidden('.stress-grid-hint span:last-child'));
  await shot(p,'element-input');
  await p.click('#stress-cases');
  await shot(p,'case-list');
  await p.click('[data-invoke=btn-reactions]');
  await shot(p,'restraints');
});
