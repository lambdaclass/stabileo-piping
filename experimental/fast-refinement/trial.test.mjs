import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PROTOCOL, analyze, diagnoseArgs, flatten, render } from './trial.mjs';

const HISTORIES = ['slow', 'original', 'fast'];
const NODES = [1, 2];

// Minimal report in the shape written by `core10_dynamics diagnose --json`.
function report(steps, edit = () => {}) {
  const cell = { peak: 1, difference: 0.01, percent: 1, sensitive: false };
  const histories = HISTORIES.map((history) => ({
    history,
    integration: { kind: 'analytical' },
    truth: {
      anchors: NODES.map((nodeId) => ({ nodeId, forceKn: { ...cell }, momentKnm: { ...cell } })),
    },
    anchors: NODES.map((nodeId) => ({
      nodeId,
      force: { estimate: false, nested: false, forward: false, review: false },
      moment: { estimate: false, nested: false, forward: false, review: false },
    })),
  }));
  const out = { case: 'header', divisions: 8, retained: 128, steps, substeps: 4, configs: [{ blocks: 32, histories }] };
  edit(out);
  out.records ??= histories.flatMap((h) =>
    h.truth.anchors.flatMap((a, i) =>
      [['force', 'forceKn'], ['moment', 'momentKnm']].map(([component, field]) => ({
        blocks: 32,
        integration: 'analytical',
        history: h.history,
        node: a.nodeId,
        component,
        trueFlag: a[field].sensitive,
        reviewFlag: h.anchors[i][component].review,
      })),
    ),
  );
  return out;
}
const fast = (r) => r.configs[0].histories[2];

test('quiet control: equal grids give no finding', () => {
  const result = analyze([report(2400), report(4800)]);
  assert.equal(result.escapes.length, 0);
  assert.equal(result.unstable.length, 0);
  assert.ok(result.samplingSummary.every((s) => s.flagged === 0));
  assert.deepEqual(result.grids.map((g) => g.sampleMs), [0.5, 0.25]);
  assert.equal(result.grids[0].newmarkStepMs, 0.125);
  assert.match(render(result), /Exceedances not flagged by review: 0/);
});

test('a peak lost by coarse sampling is reported in physical units', () => {
  const coarse = report(2400, (r) => (fast(r).truth.anchors[1].forceKn.peak = 0.9));
  const result = analyze([report(4800), coarse]);
  const flagged = result.sampling.filter((s) => s.flagged);
  assert.equal(flagged.length, 1);
  assert.deepEqual(
    [flagged[0].steps, flagged[0].history, flagged[0].node, flagged[0].component, flagged[0].unit],
    [2400, 'fast', 2, 'force', 'kN'],
  );
  assert.ok(Math.abs(flagged[0].shortfall - 0.1) < 1e-12);
  // Every detector shares the grid, so nothing else notices.
  assert.equal(result.escapes.length, 0);
  assert.equal(result.detection.find((d) => d.history === 'fast' && d.steps === 2400).review.caught, 0);
});

test('a 4% shortfall stays quiet and a 6% one does not: the inherited 5% rule', () => {
  const at = (peak) => report(2400, (r) => (fast(r).truth.anchors[0].momentKnm.peak = peak));
  assert.equal(analyze([at(0.96), report(4800)]).sampling.filter((s) => s.flagged).length, 0);
  assert.equal(analyze([at(0.94), report(4800)]).sampling.filter((s) => s.flagged).length, 1);
  // A peak that grows on the coarse grid counts too: the midpoints are not nested.
  assert.equal(analyze([at(1.06), report(4800)]).sampling.filter((s) => s.flagged).length, 1);
  assert.equal(PROTOCOL.relative, 0.05);
  assert.equal(PROTOCOL.floor, 1e-6);
});

test('an exceedance that review leaves quiet is listed as an escape', () => {
  const edit = (r) => Object.assign(fast(r).truth.anchors[0].forceKn, { difference: 0.08, percent: 8, sensitive: true });
  const result = analyze([report(2400, edit), report(4800, edit)]);
  assert.equal(result.escapes.length, 2);
  assert.equal(result.escapes[0].kind, 'missedByReview');
  const row = result.detection.find((d) => d.history === 'fast' && d.steps === 4800);
  assert.deepEqual(row.review, { caught: 0, missed: 1, falseAlarms: 0, quiet: 3 });
  assert.equal(row.worstForce.difference, 0.08);
  assert.deepEqual(result.detection.find((d) => d.history === 'slow' && d.steps === 4800).review, {
    caught: 0, missed: 0, falseAlarms: 0, quiet: 4,
  });
});

test('a caught exceedance and a false alarm are counted separately', () => {
  const edit = (r) => {
    Object.assign(fast(r).truth.anchors[0].forceKn, { difference: 0.08, percent: 8, sensitive: true });
    fast(r).anchors[0].force.review = true;
    fast(r).anchors[1].moment.review = true;
  };
  const result = analyze([report(2400, edit), report(4800, edit)]);
  assert.equal(result.escapes.length, 0);
  assert.deepEqual(result.detection.find((d) => d.history === 'fast' && d.steps === 2400).review, {
    caught: 1, missed: 0, falseAlarms: 1, quiet: 2,
  });
});

test('a verdict that changes with the grid is reported in both directions', () => {
  const edit = (r) => Object.assign(fast(r).truth.anchors[0].forceKn, { difference: 0.08, percent: 8, sensitive: true });
  const coarseOnly = analyze([report(2400, edit), report(4800)]);
  assert.deepEqual(coarseOnly.unstable.map((u) => [u.kind, u.steps, u.reviewedHere]), [['exceedsOnlyWhenCoarse', 2400, false]]);
  const refinedOnly = analyze([report(2400), report(4800, edit)]);
  assert.equal(refinedOnly.unstable[0].kind, 'exceedsOnlyWhenRefined');
  assert.equal(refinedOnly.unstable[0].finestDifference, 0.08);
});

test('rejects inputs that are not one refinement series', () => {
  assert.throws(() => analyze([report(2400)]), /at least two/);
  assert.throws(() => analyze([report(2400), report(2400)]), /duplicate/);
  assert.throws(() => analyze([report(2400), report(4800, (r) => (r.substeps = 8))]), /substeps/);
  assert.throws(() => analyze([report(2400), report(4800, (r) => (r.retained = 64))]), /retained/);
  assert.throws(() => analyze([report(2400), report(4800, (r) => r.configs[0].histories.pop())]), /different support checks/);
  assert.throws(
    () => analyze([report(2400, (r) => r.configs[0].histories.shift()), report(4800, (r) => r.configs[0].histories.shift())]),
    /"slow" missing/,
  );
});

test('rejects damaged reports', () => {
  assert.throws(() => flatten({ case: 'header' }), /lacks/);
  assert.throws(() => flatten(report(2400, (r) => (fast(r).truth.anchors[0].forceKn.peak = NaN))), /non-finite/);
  assert.throws(() => flatten(report(2400, (r) => (fast(r).truth.anchors[0].forceKn.difference = -1))), /negative/);
  assert.throws(() => flatten(report(2400, (r) => delete fast(r).anchors[0].moment.review)), /missing decision/);
  assert.throws(() => flatten(report(2400, (r) => fast(r).anchors.reverse())), /support order/);
  const tampered = report(2400);
  tampered.records[0].trueFlag = true;
  assert.throws(() => flatten(tampered), /disagrees/);
  const short = report(2400);
  short.records.pop();
  assert.throws(() => flatten(short), /flat records/);
});

test('the command line is the fixed protocol', () => {
  assert.deepEqual(diagnoseArgs(2400, 'x.json'), [
    'diagnose', 'header', '8', '128', '2400', '--blocks', '32,64,128', '--substeps', '4', '--json', 'x.json',
  ]);
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const bin = process.env.CORE10_DYNAMICS_BIN ?? join(root, 'target/release/examples/core10_dynamics');

test('existing engine: reduced header, fast load exceeds on more supports than the slow control', { skip: !existsSync(bin) && 'engine binary not built' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fast-refinement-'));
  try {
    const small = { ...PROTOCOL, divisions: 2, retained: 16, blocks: [4, 8] };
    const reports = [2400, 4800].map((steps) => {
      const json = join(dir, `${steps}.json`);
      const r = spawnSync(bin, diagnoseArgs(steps, json, small), { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(readFileSync(json, 'utf8'));
    });
    const result = analyze(reports, small);
    const at = (history) => result.detection.find((d) => d.history === history && d.steps === 4800);
    // 16 modes and 8 blocks under-resolve even the slow pulse, so only the ordering is asserted.
    const exceed = (history) => at(history).review.caught + at(history).review.missed;
    assert.equal(at('fast').checks, 112);
    assert.ok(exceed('fast') > exceed('slow'));
    assert.ok(at('fast').worstForce.percent > at('slow').worstForce.percent);
    // Negative control in the engine: a grid that skips a load knot is refused, not interpolated.
    const refused = spawnSync(bin, diagnoseArgs(1200, join(dir, '1200.json'), small), { encoding: 'utf8' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /slope change must lie on the output grid/);
    assert.ok(!existsSync(join(dir, '1200.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
