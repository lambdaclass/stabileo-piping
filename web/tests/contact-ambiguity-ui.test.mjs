import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { open, download } from './workbench.mjs';

async function runCycle(t, file) {
  const page = await open(t);
  await page.setViewportSize({width:1450,height:980});
  const request = await readFile('../docs/examples/' + file,'utf8');
  const {network} = JSON.parse(request);
  await page.setInputFiles('#file-upload',{name:file,mimeType:'application/json',buffer:Buffer.from(request)});
  await page.waitForFunction(name=>document.querySelector('#network-title').textContent===name, network.name);
  await page.click('#tab-button-issues');
  await page.click('#toggle-structural-review');
  const panel = page.locator('#structural-review');
  await panel.getByLabel('Structural analysis mode').selectOption('pressure');
  await panel.getByLabel('Steps per leg').selectOption('8');
  await panel.getByLabel('Cycle count').selectOption('1');
  await panel.getByRole('button',{name:'Run pressure cycle'}).click();
  return {page, panel};
}

test('a second equilibrium withholds the pressure history and shows both possible guide forces', async t => {
  const {page, panel} = await runCycle(t, 'guide-friction-ambiguity.json');
  await panel.getByText(/More than one support equilibrium/).first().waitFor();
  const text = await panel.innerText();
  assert.match(text,/Pressure step 0 at 100000 Pa/);
  assert.match(text,/At N4/);
  assert.match(text,/History withheld/);
  assert.equal(await panel.locator('.pressure-ambiguity b').count(),2);
  const possible = ['(0.8066, 0.0000, 0.4033)','(0.8061, 0.0000, 0.4030)','(0.0000, 0.0000, 0.0000)'];
  assert.equal(possible.filter(f=>text.includes(f)).length,2);
  assert.equal(await panel.locator('.pressure-review').count(),0);
  assert.equal(await panel.getByRole('button',{name:/Export/}).count(),0);
  if (process.env.CONTACT_SHOTS) {
    for (const toast of await page.locator('#toast-stack .toast').all()) {
      await toast.click({timeout:500}).catch(()=>{});
    }
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({path:join(process.env.CONTACT_SHOTS,'competing-equilibria.png')});
    await panel.screenshot({path:join(process.env.CONTACT_SHOTS,'competing-equilibria-detail.png')});
  }
  await panel.getByLabel('Structural analysis mode').selectOption('initial');
  assert.equal(await panel.locator('.pressure-ambiguity').count(),0);
  assert.doesNotMatch(await panel.innerText(),/History withheld/);
});

test('a unique guide history recovered by retry reaches the pressure chart and JSON export', async t => {
  const {page, panel} = await runCycle(t, 'guide-friction-retry.json');
  const slider = panel.getByLabel('Pressure cycle step');
  await slider.waitFor();
  const data = JSON.parse(await download(page, () => panel.getByText('Export JSON', {exact:true}).click()));
  assert.equal(data.steps.length, 17);
  assert.equal(data.passed, undefined);
  assert.ok(data.warnings.some(w=>w.includes('same load and slip history')));
  const first = data.steps[0].contacts.find(c=>c.nodeId===4 && c.state==='stick');
  // Seed 1470, planar reference at step zero. Tangential force is along Z.
  assert.ok(Math.abs(first.normalKn - 4.8799479511) < 1e-8);
  assert.ok(Math.abs(first.frictionKn[2] - 1.7121083455) < 1e-8);
  await panel.getByLabel('Pressure contact').selectOption({label:'N4 · Gap '+first.gapId});
  await panel.getByLabel('Friction component').selectOption('2');
  await slider.press('Home');
  assert.equal(await slider.inputValue(), '0');
  if (process.env.CONTACT_SHOTS) {
    await panel.locator('.pressure-review').scrollIntoViewIfNeeded();
    await panel.locator('.pressure-review').screenshot({path:join(process.env.CONTACT_SHOTS,'recovered-history.png')});
  }
});
