import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, save } from './workbench.mjs';

const pcf = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE REVIEW-TEST
PIPE
    END-POINT 0 0 0 100
    END-POINT 1000 0 0 100
SUPPORT
    CO-ORDS 500 0 0
    SKEY HGR
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
`;

test('original PCF assumptions survive edits and copies but never follow another project', async t => {
  const page = await open(t);
  const example = await save(page);
  const load = async (name, text, title) => {
    await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await page.waitForFunction(title => document.querySelector('#network-title').textContent === title, title);
  };
  await load('line.pcf', pcf, 'REVIEW-TEST');
  const original = await save(page);
  assert.equal(original.importFormat, 'pcf');
  assert.ok(original.importWarnings.some(w => w.includes('Assumed Schedule 40')));
  assert.ok(original.importWarnings.some(w => /Hanger.*rest.*\(line 8\)/.test(w)));
  assert.ok(original.importWarnings.some(w => /Assumed friction coefficient 0\.3.*\(line 8\)/.test(w)));
  await page.evaluate(() => {
    const input = document.querySelector('#op-temp');
    input.value = '44';
    input.dispatchEvent(new Event('input'));
  });
  await page.waitForSelector('#btn-export-md:enabled', { state: 'attached' });
  const edited = await save(page);
  assert.equal(edited.network.conditions[0].temperatureC, 44);
  assert.deepEqual(edited.importWarnings, original.importWarnings);
  await page.click('#btn-undo');
  assert.deepEqual((await save(page)).importWarnings, original.importWarnings);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#network-title').textContent === 'REVIEW-TEST');
  assert.deepEqual((await save(page)).importWarnings, original.importWarnings);
  await load('other.json', JSON.stringify(example), example.network.name);
  assert.doesNotMatch(await page.textContent('#issues-list'), /Assumed Schedule 40/);
  await load('edited.json', JSON.stringify(edited), 'REVIEW-TEST');
  const copy = await save(page);
  assert.equal(copy.importFormat, 'pcf');
  assert.deepEqual(copy.importWarnings, original.importWarnings);
  assert.match(await page.textContent('#issues-list'), /Original PCF/);
});
