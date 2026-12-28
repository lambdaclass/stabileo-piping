import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { binary, compare, loss, readCase, sample, summarize } from './peak-sampling.mjs';

test('force and moment peaks retain original signed companions and first ties', () => {
  const rows = [[-3, 4, 0, 0, 1, 2], [1, 0, 0, 6, 0, -8], [0, 0, 5, 0, 1, 1], [0, 1, 0, 0, 0, 1]];
  const { results: [f, m], selected } = sample(rows, 2);
  assert.deepEqual(selected, [0, 1, 2]);
  assert.equal(f.full.row, rows[0]);
  assert.equal(m.full.row, rows[1]);
  assert.equal(f.full.timeS, 0.00025);
  assert.equal(m.full.timeS, 0.00075);
  assert.deepEqual(f.phases.map(p => p.percent), [0, 80]);
  assert.equal(m.phases[0].kept.row, rows[0]);
  assert.equal(m.phases[1].flagged, false);
  assert.deepEqual(sample(rows, 1).selected, [0, 1, 2, 3]);
});

test('strict comparison, absolute floor and nested ordering', () => {
  assert.equal(loss(100, 95).flagged, false);
  assert.equal(loss(100, 94.99).flagged, true);
  assert.equal(loss(1e-6, 0).flagged, false);
  assert.equal(loss(0, 0).percent, 0);
  assert.equal(loss(1, 1 + Number.EPSILON).difference, 0);
  for (const pair of [[1, 1.01], [Infinity, 0], [1, NaN], [1, -1]])
    assert.throws(() => loss(...pair), /invalid/);
});

test('reject truncated, nonfinite or incomplete samples and partial strides', () => {
  const row = [1, 2, 3, 4, 5, 6];
  for (const invalid of [row.slice(1), [...row, 7], [1, 2, 3, 4, 5, NaN], null])
    assert.throws(() => sample([row, invalid], 2), /reaction/);
  for (const stride of [0, 1.5, 3])
    assert.throws(() => sample([row, row], stride), /strides/);
  assert.throws(() => sample([], 2), /strides/);
});

test('analytical control: a harmonic hidden at all original midpoints survives every thinning check', () => {
  // One period in the units of an original interval. No interpolation.
  const f = t => 1 + 0.5 * Math.cos(2 * Math.PI * t);
  const rows = Array.from({ length: 24 }, (_, i) => [f(i + 0.5), 0, 0, 0, 0, 0]);
  for (const stride of [2, 3, 4, 8]) {
    const [force] = sample(rows, stride).results;
    assert.equal(force.full.value, 0.5);
    assert.ok(force.phases.every(p => p.percent === 0));
  }
  assert.equal(f(1 / 6), 1.25);
  assert.equal(loss(f(1 / 6), f(0.5)).percent, 60);
  assert.ok(f(0) > f(1 / 6));
});

test('real fork: verify report identity and expose two missed moments on the nested grid',
  { skip: !existsSync(binary) && 'core10_dynamics binary unavailable' }, () => {
    const [raw, coarse, fine] = readCase('fork');
    const { rows } = compare(raw, coarse, fine);
    const { decimation, nestedLosses } = summarize(rows);
    assert.equal(rows.length, 72);
    assert.deepEqual(nestedLosses.map(r => [r.history, r.node, r.key]), [
      ['h09', 7, 'momentKnm'], ['h09', 8, 'momentKnm'],
    ]);
    assert.equal(decimation[0].both, 0);
    assert.equal(decimation[0].nestedOnly, 2);
    const { worst } = decimation.find(r => r.stride === 4);
    assert.equal(worst.node, 9);
    assert.ok(worst.percent > 60 && worst.percent < 61);
    const slow = rows.filter(r => r.history === 'h07');
    assert.ok(slow.every(r => !r.nested.flagged && !r.sampling[0].phases.some(p => p.flagged)));

    assert.throws(() => compare(raw, coarse, { ...fine, steps: 4800 }), /configuration/);
    assert.throws(() => compare(raw, coarse, { ...fine, retained: 48 }), /configuration/);
    assert.throws(() => compare(raw, coarse, { ...fine, complete: {} }), /modal/);
    assert.throws(() => compare(raw, coarse, { ...fine, rows: [] }), /study history/);
    const history = raw.histories[0];
    history.nodes.reverse();
    assert.throws(() => compare(raw, coarse, fine), /support order/);
    history.nodes.reverse();
    history.values[0][0] = 1e6;
    assert.throws(() => compare(raw, coarse, fine), /disagrees/);
    history.values.pop();
    assert.throws(() => compare(raw, coarse, fine), /incomplete/);
  });
