import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sampledKiB} from './plant-workbench.mjs';

test('Chromium RSS requires exactly one valid row for each browser-reported PID', () => {
  const ids = [32, 56];
  assert.equal(sampledKiB(ids, '  56  101\n  32    123\n'), 224);
  for (const rows of ['', '56 101', '32 123\n32 101', '56 101\n32 123\n75 9', '32 123\n56 -1', '32 123\n56 ?'])
    assert.equal(sampledKiB(ids,rows), null);
  assert.equal(sampledKiB([32,32], '32 123'),null);
});
