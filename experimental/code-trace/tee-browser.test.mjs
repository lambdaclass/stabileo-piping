// Run from web/ so the workbench harness can serve its built dist/ files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, download } from '../../web/tests/workbench.mjs';
import { tee, teeReference } from './reference.mjs';

test('rotating a welding tee changes the E7 expansion verdict at identical moments', async t => {
  const p = await open(t);
  await p.setViewportSize({ width: 1550, height: 1080 });
  for (const plane of ['flat', 'vertical']) {
    const network = tee({ plane });
    const { se } = teeReference(network);
    await p.setInputFiles('#file-upload', { name: 'tee.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ network })) });
    await p.waitForFunction(name => document.querySelector('#network-title').textContent === name, network.name);
    await p.click('[data-workspace="results"]');
    await p.click('#btn-code-trace');
    const panel = p.locator('.code-trace');
    await panel.locator('.ct-picked').waitFor();
    await panel.getByLabel('Trace run').selectOption('7');
    await panel.getByRole('button', { name: /Expansion/ }).click();
    const json = JSON.parse(await download(p, () => panel.getByText('Trace JSON').click()));
    assert.equal(json.selectedEdge, 7);
    const edge = json.edges.find(e => e.edgeId === 7);
    // The workbench has different pressure coupling and corrosion settings.
    // Neither changes the free E7 expansion forces or nominal section.
    assert.ok(Math.abs(edge.result.seMpa - se.stress) < 1e-8);
    assert.equal(edge.checks.find(c => c.check === 'expansion').pass, plane === 'flat');
    assert.match(await panel.locator('.ct-picked').innerText(), plane === 'flat' ? /Pass/ : /Fail/);
    const card = panel.locator('.ct-end');
    assert.deepEqual((await card.locator('.ct-actions strong').allTextContents()).map(Number), [10, -5.2, 13.8, -3.4]);
    const flat = plane === 'flat';
    assert.deepEqual(edge.result.seEnd.inPlaneYz, flat ? [0, 1] : [-1, 0]);
    assert.equal(await card.locator('.ct-projection').innerText(), flat
      ? 'In-plane axis [Y, Z] = [0, +1] · ΔMi -3.4 · ΔMo -13.8 kN·m'
      : 'In-plane axis [Y, Z] = [-1, 0] · ΔMi -13.8 · ΔMo +3.4 kN·m');
    if (process.env.CODE_TRACE_SHOTS) {
      const grip = await p.locator('#inspector-resize').boundingBox();
      if (grip.y > 550) {
        await p.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await p.mouse.down();
        await p.mouse.move(grip.x + grip.width / 2, 500, { steps: 6 });
        await p.mouse.up();
      }
      await panel.getByRole('button', { name: 'Locate' }).click();
      await p.waitForTimeout(1200);
      await p.screenshot({ path: process.env.CODE_TRACE_SHOTS + '/tee-' + plane + '.png' });
    }
  }
});
