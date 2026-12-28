import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

async function selectPair(page) {
  await page.locator('#project-tree button[data-edge="1"]').click({modifiers:['ControlOrMeta']});
  await page.click('#run-extend');
  await page.click('#run-transform');
  await page.waitForSelector('#group-transform[open]');
}
const autosave = page => page.evaluate(() => localStorage.getItem('stabileo-piping.autosave.v1'));
const solved = page => page.waitForSelector('#btn-export-md:enabled',{state:'attached'});

test('group preview is disposable, flags neighbours and commits exactly one solved change', async t => {
  const page = await open(t);
  const before = (await save(page)).network, original = await autosave(page);
  await selectPair(page);
  assert.ok(await page.isDisabled('#gt-apply'));
  await page.fill('#gt-X','0.5');
  assert.match(await page.textContent('#gt-status'), /direction at pump E4/);
  assert.ok(await page.isDisabled('#gt-apply'));
  await page.fill('#gt-X','0');
  await page.fill('#gt-Y','0.5');
  assert.match(await page.textContent('#gt-status'), /Adjacent pipes will change: E3, E5/);
  assert.ok(await page.isDisabled('#gt-apply'));
  assert.equal(await page.locator('#gt-changes tbody tr').count(),3);
  assert.match(await page.getAttribute('#group-transform path.gt-adjacent','d'),/^M/);
  await page.check('#gt-consent input');
  assert.ok(await page.isEnabled('#gt-apply'));
  const destination = await page.locator('#gt-changes tbody tr:first-child td:last-child').elementHandle();
  assert.equal(await destination.textContent(),'0, 0.5, 4');
  await page.fill('#gt-Y','0.25');
  assert.equal(await destination.evaluate(cell => cell.isConnected && cell.textContent),'0, 0.25, 4');
  assert.ok(await page.isDisabled('#gt-apply'));
  assert.equal(await page.isChecked('#gt-consent input'),false);
  await page.fill('#gt-Y','');
  assert.ok(await page.isHidden('#gt-changes'));
  assert.equal(await page.locator('#gt-changes tbody tr').count(),0);
  assert.ok(await page.isDisabled('#gt-apply'));
  await page.fill('#gt-Y','0.25');
  assert.equal(await page.locator('#gt-changes tbody tr').count(),3);
  assert.ok(await page.isDisabled('#gt-apply'));
  assert.equal(await autosave(page),original);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#group-transform',{state:'detached'});
  assert.deepEqual((await save(page)).network,before);
  await page.click('#run-transform');
  await page.fill('#gt-Y','0.5');
  await page.check('#gt-consent input');
  await page.click('#gt-apply');
  await page.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
  await solved(page);
  const after = await save(page);
  assert.ok(after.evaluation);
  assert.deepEqual(after.network.nodes.slice(0,3).map(n=>n.position),[[0,.5,4],[0,.5,1],[3.5,.5,1]]);
  assert.deepEqual(after.network.nodes.slice(3),before.nodes.slice(3));
  // Autosave keeps the editor's field names. The download uses the WASM wire format.
  const expected = JSON.parse(original).network;
  for (const node of expected.nodes.slice(0,3)) node.position[1] += .5;
  assert.deepEqual(JSON.parse(await autosave(page)).network,expected);
  await page.click('#btn-undo');
  await page.waitForSelector('#btn-redo:enabled');
  assert.deepEqual((await save(page)).network,before);
  await page.click('#btn-redo');
  await solved(page);
  assert.deepEqual((await save(page)).network,after.network);
});

test('rotate, mirror and attach a copy without changing the original runs', async t => {
  const page = await open(t);
  const before = (await save(page)).network;
  await selectPair(page);
  await page.selectOption('#gt-kind','rotate');
  await page.selectOption('#gt-source','3');
  assert.match(await page.textContent('#gt-status'),/overlap/);
  await page.fill('#gt-angle','45');
  assert.ok(await page.isEnabled('#gt-apply'));
  await page.selectOption('#gt-kind','mirror');
  await page.selectOption('#gt-axis','0');
  await page.fill('#gt-plane','3.5');
  assert.equal(await page.textContent('#gt-changes tbody tr:first-child td:last-child'),'7, 0, 4');
  await page.selectOption('#gt-kind','copy');
  assert.ok(await page.isDisabled('#gt-apply'));
  await page.selectOption('#gt-source','1');
  await page.selectOption('#gt-target','5');
  assert.match(await page.textContent('#gt-status'), /pump E4/);
  assert.ok(await page.isDisabled('#gt-apply'));
  await page.selectOption('#gt-target','17');
  assert.match(await page.textContent('#gt-status'),/E1 → E18, E2 → E19/);
  await page.click('#gt-apply');
  await page.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
  await solved(page);
  const {network,evaluation} = await save(page);
  assert.ok(evaluation);
  assert.deepEqual(network.nodes.slice(0,17),before.nodes);
  assert.deepEqual(network.edges.slice(0,17),before.edges);
  assert.deepEqual(network.edges.slice(17).map(e=>[e.id,e.from,e.to]),[[18,17,18],[19,18,19]]);
  assert.deepEqual(network.nodes.slice(17).map(n=>n.position),[[20,5,4],[23.5,5,4]]);
  await page.reload();
  await solved(page);
  assert.deepEqual((await save(page)).network,network);
});

test('a failed group solve keeps the last autosave and Undo restores all moved points', async t => {
  const page = await open(t);
  const before = (await save(page)).network, original = await autosave(page);
  await selectPair(page);
  // E5 remains longer than the geometry minimum but its 10 µm span makes
  // the stiffness system ill-conditioned. Exercise the actual WASM failure.
  await page.fill('#gt-Y','2.49999');
  await page.check('#gt-consent input');
  await page.click('#gt-apply');
  await page.waitForSelector('#btn-undo[title*="unsolved"]');
  assert.ok(await page.isDisabled('#btn-export-md'));
  const draft = await save(page);
  assert.ok(!draft.evaluation && !draft.report);
  assert.deepEqual(draft.network.nodes.slice(0,3).map(n=>n.position[1]),[2.49999,2.49999,2.49999]);
  assert.equal(await autosave(page),original);
  await page.click('#btn-undo');
  await solved(page);
  assert.deepEqual((await save(page)).network,before);
});
