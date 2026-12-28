import assert from 'node:assert/strict';
import test from 'node:test';
import { PROTOCOL, commonHorizon, compare, gridOf, nested, peaksOf, render, request } from './surge-grid.mjs';

// Minimal surge result in the shape `analyzeSurge` returns, on a grid of `steps` steps of `dtS`.
// The probe moves as `amplitude · t` along x, so its peak inside a horizon is known exactly.
function result(dtS, { durationS = 1, amplitude = 1, forceKn = 10, forceAtS = 0.5, separation = null, edit = () => {} } = {}) {
  const steps = Math.max(1, Math.ceil(durationS / dtS - 1e-9));
  const timesS = Array.from({ length: steps + 1 }, (_, i) => i * dtS);
  const data = {
    timeStepS: dtS,
    steps,
    durationS,
    maxWaveSpeedAdjustment: 0.01,
    pipes: [{ reaches: 4 }, { reaches: 9 }],
    historyTimesS: [0, 2 * dtS, 4 * dtS],
    columnSeparation: separation,
    cavities: { collapses: separation ? 3 : 0 },
    legs: [{ startNode: 1, endNode: 2, peakForceN: -2000, timeOfPeakS: 0.25 }],
    nodes: [{ nodeId: 1, maxPressurePa: 1e6, timeOfMaxS: 0.25 }],
    structuralHistory: {
      timesS,
      supportPeaks: [
        { nodeId: 5, forceKn: [forceKn, 0, 0], momentKnm: [0, 0, 0], timeS: forceAtS },
        { nodeId: 6, forceKn: [1e-15, 0, 0], momentKnm: [0, 0, 0], timeS: 0.1 },
      ],
      supportMomentPeaks: [{ nodeId: 5, forceKn: [0, 0, 0], momentKnm: [0, 3, 4], timeS: 0.5 }],
      probeMotion: [{ nodeId: 10, point: 'node', translationM: timesS.map((t) => [amplitude * t, 0, 0]) }],
      maxDisplacementM: timesS.map((t) => amplitude * t),
      governingRatio: timesS.map(() => 0.5),
    },
  };
  edit(data);
  return data;
}

const row = (out, key) => out.rows.find((r) => r.key === key);

test('reads the grid the solver reports, with the tail past the requested duration', () => {
  const g = gridOf(result(0.3));
  assert.equal(g.steps, 4);
  assert.ok(Math.abs(g.endS - 1.2) < 1e-12 && Math.abs(g.overshootS - 0.2) < 1e-12);
  assert.equal(g.minPipeReaches, 4);
  assert.equal(g.totalReaches, 13);
  assert.equal(g.separation, null);
  assert.throws(() => gridOf({ timeStepS: 0.1 }), /lacks/);
  assert.throws(() => gridOf(result(0.3, { edit: (d) => d.structuralHistory.timesS.pop() })), /every step/);
  assert.throws(() => gridOf(result(0.3, { edit: (d) => (d.steps = 2) })), /ends before|every step/);
});

test('only integer step ratios share sample instants', () => {
  assert.equal(nested(0.4, 0.2), true);
  assert.equal(nested(0.4, 0.1), true);
  assert.equal(nested(0.4262, 0.1982), false);
  assert.equal(nested(0.1, 0.2), false);
});

test('the horizon is the requested duration and each run keeps its last step inside it', () => {
  const h = commonHorizon([gridOf(result(0.3)), gridOf(result(0.125))]);
  assert.equal(h.horizonS, 1);
  assert.deepEqual(h.runs.map((r) => r.lastStep), [3, 8]);
  assert.deepEqual(h.runs.map((r) => r.tailSteps), [1, 0]);
  assert.ok(Math.abs(h.runs[0].coveredS - 0.9) < 1e-12);
  assert.equal(h.sharedInstants, 'onlyStart');
  assert.equal(commonHorizon([gridOf(result(0.25)), gridOf(result(0.125))]).sharedInstants, 'nested');
  assert.throws(() => commonHorizon([gridOf(result(0.3)), gridOf(result(0.125, { durationS: 2 }))]), /different durations/);
  assert.throws(() => commonHorizon([gridOf(result(0.3)), gridOf(result(0.3))]), /did not change/);
  assert.throws(() => commonHorizon([gridOf(result(0.3))]), /two grids/);
});

test('series peaks stop at the horizon without interpolating', () => {
  const peaks = new Map(peaksOf(result(0.3, { amplitude: 2 }), 1).map((p) => [p.key, p]));
  const probe = peaks.get('probeTranslation|N10.x');
  // Samples at 0, 0.3, 0.6, 0.9, 1.2: the last one inside 1 s is 0.9, not a value read at 1.
  assert.ok(Math.abs(probe.value - 1.8) < 1e-12 && Math.abs(probe.timeS - 0.9) < 1e-12);
  assert.equal(probe.inside, true);
  assert.equal(peaks.get('probeTranslation|N10.y').value, 0);
  assert.equal(peaks.get('supportMoment|N5').value, 5);
  assert.equal(peaks.get('legForce|N1-N2').value, 2000);
  assert.equal(peaks.get('stressRatio|model').timeS, 0);
});

test('a stamped peak in the tail is not judged', () => {
  const out = compare([
    { minReaches: 4, data: result(0.3, { forceKn: 13, forceAtS: 1.05 }) },
    { minReaches: 8, data: result(0.125) },
  ]);
  const force = row(out, 'supportForce|N5');
  assert.equal(force.status, 'tailPeak');
  assert.equal(force.exceeds, false);
  assert.equal(out.summary.tailPeak, 1);
  assert.equal(row(out, 'supportMoment|N5').status, 'comparable');
});

test('contrasts every coarser grid with the finest one', () => {
  const out = compare([
    { minReaches: 16, data: result(0.0625) },
    { minReaches: 4, data: result(0.25, { forceKn: 10.8, forceAtS: 0.75 }) },
    { minReaches: 8, data: result(0.125, { forceKn: 10.2 }) },
  ]);
  assert.deepEqual(out.grids.map((g) => g.minReaches), [4, 8, 16]);
  const force = row(out, 'supportForce|N5');
  assert.equal(force.status, 'comparable');
  assert.ok(Math.abs(force.worstPercent - 8) < 1e-9);
  assert.equal(force.exceeds, true);
  assert.equal(force.sameInstant, true);
  assert.equal(force.cells.at(-1).difference, 0);
  assert.equal(row(out, 'supportMoment|N5').exceeds, false);
  assert.equal(row(out, 'supportForce|N6').status, 'negligible');
  // Nested grids with the horizon on a sample: the linear probe peaks at the same value.
  assert.equal(row(out, 'probeTranslation|N10.x').worstPercent, 0);
  assert.equal(out.summary.exceed, 1);
});

test('a peak that moves to another instant is reported', () => {
  const out = compare([
    { minReaches: 4, data: result(0.25, { forceAtS: 0.5 }) },
    { minReaches: 8, data: result(0.125, { forceAtS: 0.5 }) },
    { minReaches: 16, data: result(0.0625, { forceAtS: 0.5 + 2 * 0.25 - 1e-9 }) },
  ]);
  assert.equal(row(out, 'supportForce|N5').sameInstant, true);
  const moved = compare([
    { minReaches: 4, data: result(0.25, { forceAtS: 0.1 }) },
    { minReaches: 8, data: result(0.125, { forceAtS: 0.9 }) },
  ]);
  assert.equal(row(moved, 'supportForce|N5').sameInstant, false);
  assert.equal(moved.summary.movedInstant, 1);
});

test('grids that disagree on column separation are not contrasted', () => {
  const out = compare([
    { minReaches: 4, data: result(0.25, { forceKn: 20 }) },
    { minReaches: 8, data: result(0.125, { separation: { edgeId: 12, timeS: 0.4 } }) },
  ]);
  assert.equal(out.sameRegime, false);
  assert.ok(out.rows.every((r) => r.status === 'regimeDiffers' && !r.exceeds));
  const both = compare([
    { minReaches: 4, data: result(0.25, { separation: { edgeId: 12, timeS: 0.41 } }) },
    { minReaches: 8, data: result(0.125, { separation: { edgeId: 12, timeS: 0.4 } }) },
  ]);
  assert.equal(both.sameRegime, true);
  assert.equal(both.grids[0].cavityCollapses, 3);
});

test('rejects runs that do not hold the same peaks or hold bad numbers', () => {
  const fewer = result(0.125, { edit: (d) => d.legs.pop() });
  assert.throws(() => compare([{ minReaches: 4, data: result(0.25) }, { minReaches: 8, data: fewer }]), /different peaks/);
  const other = result(0.125, { edit: (d) => (d.legs[0].endNode = 3) });
  assert.throws(() => compare([{ minReaches: 4, data: result(0.25) }, { minReaches: 8, data: other }]), /missing on the finest/);
  const bad = result(0.125, { edit: (d) => (d.nodes[0].maxPressurePa = NaN) });
  assert.throws(() => peaksOf(bad, 1), /non-finite/);
  const short = result(0.125, { edit: (d) => d.structuralHistory.maxDisplacementM.pop() });
  assert.throws(() => peaksOf(short, 1), /time axis/);
  assert.throws(() => compare([{ minReaches: 4, data: result(0.25) }]), /two runs/);
});

test('builds the form request and renders the report', () => {
  const r = request({ nodes: [] }, 0.05, 8);
  assert.equal(r.event.edgeId, PROTOCOL.valveEdge);
  assert.equal(r.options.minReaches, 8);
  assert.equal(r.options.durationS, 0.2);
  assert.deepEqual(r.options.historyNodes, [10, 11, 13]);
  assert.equal(r.stress.modes, 8);
  assert.equal(r.stress.dynamicLoadFactor, 0);
  const text = render('case', compare([
    { minReaches: 4, data: result(0.25, { forceKn: 12 }) },
    { minReaches: 8, data: result(0.125) },
  ]));
  assert.match(text, /supportForce N5 \| kN \| comparable ⚠/);
  assert.match(text, /shared sample instants: nested/);
  assert.doesNotMatch(text, /supportForce N6/);
});
