import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

test('compact review exposes governing rows and preserves line order on demand', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1280, height: 800 });
  const ribbon = page.locator('.ribbon').first();
  assert.ok(await ribbon.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.click('[data-workspace="results"]');
  const rows = page.locator('#stress-table tbody tr');
  const ids = () => rows.evaluateAll(rs => rs.slice(0, 2).map(r => r.dataset.selectEdge));
  assert.deepEqual(await ids(), ['3', '5']);
  const canvas = await page.locator('#viewport-stage').boundingBox();
  assert.ok(canvas.width >= 1050 && canvas.height >= 380);
  await page.click('button[data-layout="table"]');
  const count = await rows.evaluateAll(rs => {
    const bottom = Math.min(...['#inspector-body', '#stress-result-grid .card .table-wrap']
      .map(selector => document.querySelector(selector).getBoundingClientRect().bottom));
    const top = document.querySelector('#stress-table thead').getBoundingClientRect().bottom;
    return rs.filter(r => {
      const rect = r.getBoundingClientRect();
      return rect.top >= top && rect.bottom <= bottom;
    }).length;
  });
  assert.ok(count >= 5, 'Visible rows ' + count);
  await page.click('[data-stress-sort]');
  assert.deepEqual(await ids(), ['1', '2']);
});

test('review connects pump choices to the model and hydraulic modes to the corresponding tables', async t => {
  const page = await open(t);
  const before = await save(page);
  await page.click('[data-workspace="results"]');
  await page.click('#stress-table tr[data-select-edge="3"]');
  await page.click('[data-result-grid="pumps"]');
  const context = page.locator('#review-context');
  assert.match(await context.innerText(), /PUMP_A[\s\S]*OPE1[\s\S]*Suction Fx/);
  assert.equal(await page.inputValue('#quick-select'), 'edge:4');
  assert.ok(await page.isHidden('#case-hud'));
  await page.selectOption('#pump-result-grid select', '6');
  assert.equal(await page.inputValue('#quick-select'), 'edge:6');
  assert.match(await context.innerText(), /PUMP_B/);
  await page.selectOption('#quick-select', 'edge:4');
  assert.equal(await page.inputValue('#pump-result-grid select'), '4');
  await context.getByRole('button', {name: /Back to E3/}).click();
  assert.equal(await page.inputValue('#quick-select'), 'edge:3');
  assert.ok(await page.isVisible('#stress-table'));
  await page.click('[data-result-grid="hydraulics"]');
  assert.ok(await page.isVisible('#hydraulics-edges-table'));
  await page.click('#hydraulics-edges-table tr[data-select-edge="3"]');
  assert.match(await context.innerText(), /E3[\s\S]*m³\/h[\s\S]*m\/s/);
  await page.click('[data-mode="head"]');
  assert.ok(await page.isVisible('#hydraulics-nodes-table'));
  await page.click('#hydraulics-nodes-table tr[data-select-node="1"]');
  assert.match(await context.innerText(), /N1[\s\S]*bar g/);
  await page.click('#btn-units');
  assert.match(await context.innerText(), /psi g/);
  assert.match(await page.innerText('#hydraulics-nodes-table thead'), /psi g/);
  const pressure = await page.innerText('#hydraulics-nodes-table [data-select-node="1"] td:nth-child(4)');
  assert.ok((await context.innerText()).includes(pressure + ' psi g'));
  await page.click('[data-htab="edges"]');
  assert.equal(await page.getAttribute('[data-mode="velocity"]', 'aria-pressed'), 'true');
  await page.click('[data-result-grid="stress"]');
  assert.ok(await context.isHidden());
  assert.ok(await page.isVisible('#case-hud'));
  assert.deepEqual((await save(page)).network, before.network);
});

test('critical tags stay readable around the pumps and picking a hidden node reveals it', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.click('[data-workspace="results"]');
  for (const id of [3, 5]) {
    await page.locator('.viewer-label.stress.over').filter({ hasText: new RegExp('^E' + id + ' ') }).waitFor();
  }
  const tags = await page.locator('.viewer-label:visible').evaluateAll(labels =>
    labels.map(label => label.getBoundingClientRect().toJSON()));
  for (const [i, a] of tags.entries()) {
    for (const b of tags.slice(i + 1)) {
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    }
  }
  // The exact hidden node depends on the available fonts and pixel density.
  const id = await page.locator('.viewer-label.node:not(.equipment)').evaluateAll(nodes =>
    nodes.find(n => getComputedStyle(n).visibility === 'hidden')?.textContent);
  assert.ok(id, 'A secondary label should yield space in the overview');
  const node = page.locator('.viewer-label.node').filter({ hasText: new RegExp('^' + id + '$') });
  await page.selectOption('#quick-select', 'node:' + id);
  await node.waitFor({ state: 'visible' });
  assert.match(await node.getAttribute('class'), /highlighted/);
});

test('pump focus gives the drawing room and keeps table and model selections linked', async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1366, height: 768 });
  const drawing = page.locator('#viewport-stage');
  assert.ok((await drawing.boundingBox()).height >= 510);
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  await page.locator('#pump-result-grid').getByRole('button', {name:'Focus in model',exact:true}).click();
  const box = await drawing.boundingBox();
  assert.ok(box.width >= 1050 && box.height >= 510);
  assert.ok(await page.isHidden('#inspector-body'));
  assert.ok(await page.isVisible('#review-context'));
  for (const name of ['Full line', 'Pump', 'Connections']) {
    await page.locator('.pump-views').getByRole('button', {name, exact:true}).click();
    assert.equal(await page.inputValue('#quick-select'), 'edge:4');
  }
  await page.click('#tab-button-results');
  assert.ok(await page.isVisible('#pump-result-grid'));
  assert.equal(await page.inputValue('#pump-result-grid select'), '4');
  await page.click('button[data-layout="table"]');
  assert.ok((await drawing.boundingBox()).height >= 190);
  await page.click('button[data-layout="split"]');
  assert.ok((await drawing.boundingBox()).height >= 380);
  await page.click('[data-workspace="model"]');
  assert.ok(await page.isVisible('#project'));
});
