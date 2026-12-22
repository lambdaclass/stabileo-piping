import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { initSync, import_text_and_solve_json, execute_command_json } from '../src/wasm/piping_wasm.js';
import { boundaryInventory, checkSupportSheets } from '../src/import-boundaries.ts';
import { normalizeBundle } from '../src/types.ts';
import { compareRestraints, trialNetwork, referenceLoads } from '../src/restraint-trials.ts';
import { toWasmNetwork } from '../src/engine.ts';

initSync({ module: readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url)) });
const example = readFileSync(new URL('../../docs/examples/transfer-header.pcf', import.meta.url), 'utf8');
const load = (text) => JSON.parse(import_text_and_solve_json(text));

test('Each circuit has its own terminals, support types and hydraulic boundaries', () => {
  const nodes = [1, 2, 3, 4, 5, 6].map((id) => ({
    id,
    position: [id, 0, 0],
    support: { kind: id === 2 ? 'anchor' : 'free' },
    hydraulic: { kind: id === 4 ? 'reservoir' : 'junction' },
  }));
  const edges = [
    [1, 2],
    [2, 3],
    [4, 5],
  ].map(([from, to], i) => ({ id: i, from, to }));
  const result = boundaryInventory({ nodes, edges }, []);
  assert.deepEqual(
    result.circuits.map((c) => c.points),
    [3, 2, 1],
  );
  assert.equal(result.circuits[0].rows[1].support, 'anchor');
  assert.equal(result.circuits[1].rows[0].head, 'reservoir');
  assert.equal(result.circuits[1].rows[0].support, 'free');
  assert.equal(result.circuits[2].rows[0].degree, 0);
  assert.throws(() => boundaryInventory({ nodes, edges: [{ from: 1, to: 0 }] }, []), /Missing endpoint/);
  assert.throws(() => boundaryInventory({ nodes: [...nodes, nodes[0]], edges }, []), /Duplicate/);
});

test('Explicit and fallback anchors remain distinguishable, even after a successful solve', () => {
  const text = example.split('\nSUPPORT')[0];
  for (const [input, assumed] of [
    [text, true],
    [text + '\nSUPPORT\n    CO-ORDS 0 0 1200\n    NAME ANCHOR\n', false],
  ]) {
    const r = load(input);
    assert.equal(r.status, 'ok');
    const result = boundaryInventory(r.data.network, r.data.warnings);
    assert.equal(
      result.assumptions.some((w) => w.code === 'assumedSupport'),
      assumed,
    );
    assert.ok(result.assumptions.some((w) => w.code === 'assumedHydraulicBoundary'));
    assert.ok(result.circuits[0].rows.some((p) => p.support === 'anchor'));
  }
});

test('A sheet issue stays local to its condition and ambiguous condition IDs are rejected', () => {
  const conditions = [{ id: 'HOT' }, { id: 'COLD' }];
  const seen = [];
  const checks = checkSupportSheets({ conditions }, (text) => {
    const { conditionIndex, sheetOptions } = JSON.parse(text);
    seen.push(conditionIndex);
    assert.deepEqual(sheetOptions, { occasional: [] });
    return JSON.stringify(
      conditionIndex
        ? {
            status: 'ok',
            data: {
              conditionId: 'COLD',
              supports: [{}],
              converged: true,
              initialStiffnessOnly: true,
              warnings: [],
            },
          }
        : { status: 'error', message: 'first failed' },
    );
  });
  assert.deepEqual(seen, [0, 1]);
  assert.deepEqual(
    checks.map((c) => c.issue),
    ['first failed', 'Initial stiffness only.'],
  );
  assert.throws(
    () => checkSupportSheets({ conditions: [conditions[0], conditions[0]] }, () => assert.fail()),
    /duplicate condition/,
  );
});

test('Unstable geometry and rejected input are distinct, and no anchor is inserted by review', () => {
  const r = load(example);
  assert.equal(r.details.validatedGeometry, true);
  const { network } = normalizeBundle(r.details);
  const before = structuredClone(network);
  const [check] = checkSupportSheets(toWasmNetwork(network), execute_command_json);
  assert.match(check.issue, /mechanism/);
  assert.equal(check.failedCase, 'SUS (installed)');
  assert.deepEqual(network, before);
  assert.ok(!load(example.replace('UNITS-BORE MM', 'UNITS-BORE INVALID')).details?.validatedGeometry);
});

if (process.env.PCF_AUDIT_DIR)
  test('Audit actual received boundaries and load sheets separately from coupled solves', async (t) => {
    const baseline = process.env.PCF_AUDIT_PREVIOUS_WASM;
    const prior = baseline ? await import('../src/wasm/piping_wasm.js?prior') : undefined;
    if (prior) prior.initSync({ module: readFileSync(baseline) });
    const root = process.env.PCF_AUDIT_DIR;
    const stats = {
      rejected: 0,
      opened: 0,
      geometryOnly: 0,
      originalDefault: 0,
      weighted: {},
      all: {},
      failures: {},
      directions: {},
      diagnoses: {},
      screenedOutcomes: {},
      ...(prior ? { preservedSheets: 0, recoveredSheets: 0 } : {}),
      trials: { noFreeEnd: 0, attempted: 0, both: 0, one: 0, neither: 0, singleAvailable: 0, singleUnavailable: 0 },
    };
    for (const file of readdirSync(root, { recursive: true }).filter((f) => /\.pcf$/i.test(f))) {
      const r = load(readFileSync(join(root, file), 'utf8'));
      if (r.status !== 'ok' && !r.details?.validatedGeometry) {
        stats.rejected++;
        continue;
      }
      const input = r.status === 'ok' ? r.data : r.details;
      const { network } = normalizeBundle(input);
      const inventory = boundaryInventory(network, input.warnings);
      stats.opened++;
      if (r.status !== 'ok') stats.geometryOnly++;
      const assumed = inventory.assumptions.some((w) => w.code === 'assumedSupport');
      if (assumed) stats.originalDefault++;
      const wire = toWasmNetwork(network);
      const read = prior ? (s) => s.supports : undefined;
      const results = checkSupportSheets(wire, execute_command_json, read);
      if (prior) {
        const before = checkSupportSheets(wire, prior.execute_command_json, read);
        for (const [i, row] of before.entries()) {
          const after = results[i];
          if (!row.issue) {
            assert.ok(
              !after.issue && JSON.stringify(row.totals) === JSON.stringify(after.totals),
              'An existing support sheet changed',
            );
            stats.preservedSheets++;
          } else if (!after.issue) stats.recoveredSheets++;
        }
      }
      assert.ok(results.length > 0);
      for (const { diagnosis } of results)
        if (diagnosis) stats.diagnoses[diagnosis.kind] = (stats.diagnoses[diagnosis.kind] ?? 0) + 1;
      for (const row of results)
        if (row.issue) {
          const key = (r.status === 'ok' ? 'solved · ' : 'geometry · ') + (row.failedCase ?? 'Other');
          stats.failures[key] = (stats.failures[key] ?? 0) + 1;
        }
      const screen = inventory.circuits.some((c) => c.modes.count > 0)
        ? 'free'
        : inventory.circuits.some((c) => c.modes.reason)
          ? 'unknown'
          : 'none';
      if (screen === 'none')
        for (const { diagnosis, issue } of results) {
          const k = diagnosis?.kind ?? (issue ? 'unresolved' : 'computed');
          stats.screenedOutcomes[k] = (stats.screenedOutcomes[k] ?? 0) + 1;
        }
      const hasIssue = results.some((r) => r.issue);
      const bucket = screen + (hasIssue ? 'WithoutSheet' : 'WithSheet');
      stats.directions[bucket] = (stats.directions[bucket] ?? 0) + 1;
      if (hasIssue) {
        const ends = inventory.circuits
          .flatMap((c) => c.rows)
          .filter((r) => r.degree === 1 && r.support === 'free')
          .sort((a, b) => a.id - b.id);
        if (!ends.length) stats.trials.noFreeEnd++;
        else {
          const before = JSON.stringify(network);
          const inputs = {
            A: [{ nodeId: ends[0].id, kind: 'anchor' }],
            B: ends.length > 1 ? [{ nodeId: ends.at(-1).id, kind: 'anchor' }] : [],
          };
          const [current, ...trials] = compareRestraints(network, inputs, execute_command_json).layouts;
          assert.deepEqual(
            current.checks.map((c) => c.issue),
            results.map((c) => c.issue),
          );
          assert.equal(JSON.stringify(network), before);
          const computed = trials.filter((t) => t.checks.every((c) => !c.issue && c.totals?.length === 2)).length;
          stats.trials.attempted++;
          stats.trials[
            trials.length === 1
              ? computed
                ? 'singleAvailable'
                : 'singleUnavailable'
              : ['neither', 'one', 'both'][computed]
          ]++;
        }
      }
      const key = [
        r.status === 'ok' ? 'solved' : 'geometry',
        assumed ? 'default' : 'source',
        results.some((r) => r.issue) ? 'noSheet' : 'sheet',
      ].join('-');
      for (const group of [
        stats.all,
        ...(Object.keys(network.stressData?.inlineComponents ?? {}).length ? [stats.weighted] : []),
      ])
        group[key] = (group[key] ?? 0) + 1;
    }
    t.diagnostic(JSON.stringify(stats));
    assert.ok(stats.opened > 0);
  });

function modes(points, stressData = {}) {
  const nodes = points.map(([position, support], i) => ({
    id: i + 1,
    position,
    support: typeof support === 'string' ? { kind: support } : support,
    hydraulic: { kind: 'junction' },
  }));
  const edges = nodes.slice(1).map((n) => ({ id: n.id - 1, from: n.id - 1, to: n.id }));
  return boundaryInventory({ nodes, edges, stressData }, []).circuits[0].modes;
}

test('The friction-free screen counts rigid motions, including combinations without a free global axis', () => {
  const p = [[0, 0, 0], 'rest'],
    q = [[2, 0, 0], 'rest'],
    r = [[2, 3, 0], 'rest'];
  assert.deepEqual(modes([p, q]).free, ['X', 'Y', 'Rx', 'Rz']);
  assert.deepEqual(modes([p, q, r]).free, ['X', 'Y', 'Rz']);
  const oblique = modes([p, [[2, 2, 0], 'rest']]);
  assert.equal(oblique.coupled, 1);
  assert.equal(oblique.count, 4);
  assert.deepEqual(oblique.free, ['X', 'Y', 'Rz']);
  assert.deepEqual(
    modes([
      [[1000, 2000, 5], 'rest'],
      [[1001, 2001, 5], 'rest'],
    ]),
    oblique,
  );
  const fixed = { kind: 'flexible', kTransKnM: [1, 1, 1], kRotKnmRad: [0, 0, 0] };
  const coupled = modes([
    [[0, 0, 0], fixed],
    [[1, 2, 3], fixed],
  ]);
  assert.deepEqual(coupled.free, []);
  assert.equal(coupled.coupled, 1);
  assert.equal(modes([p, [[2, 0, 0], 'anchor']]).count, 0);
  assert.equal(modes([p, q], { nodeLinks: [{ a: 1, b: 2 }] }).count, undefined);
});

test('Guide, stop, vertical spring and fixed axes match the modelled directions, turns are withheld', () => {
  const x = [[4, 0, 0], 'free'],
    z = [[0, 0, 4], 'free'];
  const guide = [[0, 0, 0], 'guide'],
    stop = [[0, 0, 0], 'lineStop'];
  assert.deepEqual(modes([guide, x]).free, ['X', 'Rx', 'Ry', 'Rz']);
  assert.deepEqual(modes([guide, z]).free, ['Z', 'Rx', 'Ry', 'Rz']);
  assert.deepEqual(modes([stop, x]).free, ['Y', 'Rx', 'Ry', 'Rz']);
  assert.deepEqual(modes([stop, z]).free, ['X', 'Y', 'Rx', 'Ry', 'Rz']);
  assert.deepEqual(modes([guide, x], { guideStops: { 1: 0 } }).free, ['Rx', 'Ry', 'Rz']);
  assert.match(modes([x, guide, z]).reason, /local restraint axis/);
  assert.equal(modes([[[0, 0, 0], 'spring'], x]).count, 5);
  const flex = { kind: 'flexible', kTransKnM: [1, 0, 0], kRotKnmRad: [0, 2, 0] };
  assert.deepEqual(
    modes([[[0, 0, 0], flex], x], { fixedDofs: { 1: [false, true, false, false, false, true] } }).free,
    ['Z', 'Rx'],
  );
});

test('Trial loads are signed reference totals for each condition. A failed layout leaves the other intact', () => {
  const { network } = normalizeBundle(load(example).details);
  network.conditions.push({ ...network.conditions[0], id: 'SECOND' });
  const before = structuredClone(network);
  const A = [{ nodeId: 10, kind: 'rest' }],
    B = [
      { nodeId: 80, kind: 'anchor' },
      { nodeId: 10, kind: 'guide' },
    ];
  const [baseline, a, b] = compareRestraints(network, { A, B }, execute_command_json).layouts;
  assert.deepEqual(network, before);
  assert.deepEqual(
    b.checks.map((c) => c.conditionId),
    [network.conditions[0].id, 'SECOND'],
  );
  for (const c of [...baseline.checks, ...a.checks]) {
    assert.ok(c.issue);
    assert.equal(c.totals, undefined);
  }
  const net = toWasmNetwork(trialNetwork(network, B));
  for (const [conditionIndex, check] of b.checks.entries()) {
    const sheet = JSON.parse(
      execute_command_json(
        JSON.stringify({
          command: 'supportLoadSheet',
          network: net,
          conditionIndex,
          sheetOptions: { occasional: [] },
        }),
      ),
    ).data;
    assert.equal(check.issue, null);
    assert.deepEqual(
      check.totals.map((t) => t.id),
      ['SUS', 'OPE'],
    );
    for (const t of check.totals) {
      const vectors = sheet.supports.map((s) => s.loads[sheet.cases.findIndex((c) => c.id === t.id)]);
      assert.deepEqual(
        t.rows.map((r) => r.load),
        vectors,
      );
      assert.equal(t.peakForce.kn, Math.max(...vectors.map((v) => Math.hypot(...v.slice(0, 3)))));
      assert.equal(t.peakMoment.knm, Math.max(...vectors.map((v) => Math.hypot(...v.slice(3)))));
    }
  }
  assert.throws(() => trialNetwork(network, [...A, ...A]), /repeated/);
  assert.throws(() => trialNetwork(network, [{ nodeId: 20, kind: 'anchor' }]), /already/);
  assert.throws(() => trialNetwork(network, [{ nodeId: 812, kind: 'anchor' }]), /Unknown/);
  assert.throws(() => compareRestraints(network, { A: [], B: [] }, execute_command_json), /Choose/);
});

test('Missing, ambiguous or unverified reference totals cannot yield trial peak values', () => {
  const sheet = {
    units: { force: 'kN', moment: 'kN·m' },
    cases: [{ id: 'SUS', reference: true }],
    supports: [{ nodeId: 1, loads: [[0, 0, 0, 0, 0, 0]] }],
  };
  assert.throws(() => referenceLoads(sheet), /OPE/);
  sheet.cases.push(sheet.cases[0]);
  assert.throws(() => referenceLoads(sheet), /SUS/);
  sheet.cases[1] = { id: 'OPE', reference: true };
  sheet.supports[0].loads.push([1, 2, 3, 4, 5, NaN]);
  assert.throws(() => referenceLoads(sheet), /Invalid OPE/);
  for (const flag of [{ converged: false }, { initialStiffnessOnly: true }, { transferIssue: 'cannot transfer' }]) {
    const [result] = checkSupportSheets(
      { conditions: [] },
      () => JSON.stringify({ status: 'ok', data: { ...sheet, conditionId: 'DEFAULT', converged: true, ...flag } }),
      referenceLoads,
    );
    assert.ok(result.issue);
    assert.equal(result.totals, undefined);
  }
});

test('CW-204 shifts load between supports while preserving the total force and moment about the origin', () => {
  const { network } = normalizeBundle(load(example).details);
  const [, a, b] = compareRestraints(
    network,
    { A: [{ nodeId: 10, kind: 'anchor' }], B: [{ nodeId: 80, kind: 'anchor' }] },
    execute_command_json,
  ).layouts;
  function resultant(rows) {
    const sum = [0, 0, 0, 0, 0, 0];
    for (const { nodeId, load } of rows) {
      const [x, y, z] = network.nodes.find((n) => n.id === nodeId).position;
      const [fx, fy, fz, mx, my, mz] = load;
      const atOrigin = [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx];
      atOrigin.forEach((value, i) => (sum[i] += value));
    }
    return sum;
  }
  for (const first of a.checks[0].totals) {
    const other = b.checks[0].totals.find((t) => t.id === first.id);
    const f = resultant(first.rows),
      g = resultant(other.rows);
    assert.ok(f.every((v, i) => Math.abs(v - g[i]) < 1e-8));
    assert.ok(Math.abs(f[2] + 3.577353) < 1e-6);
    assert.ok(first.rows.find((r) => r.nodeId === 10).load[2] > 0);
    assert.ok(other.rows.find((r) => r.nodeId === 80).load[2] < 0);
  }
});

test('Support diagnosis distinguishes rounding, conditioning and lack of weight balance', () => {
  const refused = (message) =>
    checkSupportSheets(
      { conditions: [] },
      () => JSON.stringify({ status: 'error', message }),
      () => assert.fail(),
    )[0];
  const numerical = refused(
    'SUS (installed, mu = 0): mechanism or so close to one (scaled condition number 1.3e12, node anisotropy 5.6e1)',
  );
  assert.equal(numerical.diagnosis.kind, 'conditioning');
  assert.match(numerical.diagnosis.message, /1\.3e12/);
  assert.equal(numerical.failedCase, 'SUS (installed, mu = 0)');
  assert.equal(
    refused('SUS (installed): constraint reduction cancels stiffness contributions').diagnosis.kind,
    'constraintRounding',
  );
  assert.equal(refused('mechanism (scaled condition number inf, node anisotropy 1e0)').diagnosis, undefined);
  const lift = refused(
    'Independent frictionless SUS check: no compression-only equilibrium. A rigid motion lifts N32, N45 while the applied loads do positive work.',
  );
  assert.deepEqual(lift.diagnosis.nodes, [32, 45]);
});

test('The zero-motion screen alone cannot explain an overhang or the recovered tee', () => {
  for (const [file, expected] of [
    ['overhanging-guides', 'seatBalance'],
    ['branch-conditioning', 'relativeTee'],
  ]) {
    const source = readFileSync(new URL('../../docs/examples/' + file + '.pcf', import.meta.url), 'utf8');
    const reply = load(source);
    const { network } = normalizeBundle(reply.details ?? reply.data);
    assert.equal(boundaryInventory(network, []).circuits[0].modes.count, 0);
    const [check] = checkSupportSheets(toWasmNetwork(network), execute_command_json, referenceLoads);
    assert.equal(check.diagnosis.kind, expected);
    if (expected === 'relativeTee') {
      assert.equal(reply.status, 'ok');
      assert.equal(check.totals.length, 2);
      assert.ok(Math.abs(check.totals[0].rows[0].load[2] + 0.1494785231) < 1e-6);
    } else {
      assert.equal(check.totals, undefined);
      assert.equal(reply.details.validatedGeometry, true);
      assert.deepEqual(check.diagnosis.nodes, [30]);
    }
  }
});

test('Span review retains opposite-direction duplicates and short spools without editing the network', () => {
  const { network } = normalizeBundle(load(example).details);
  const [a, b, c, d] = network.nodes;
  b.position = [a.position[0] + 0.01, a.position[1], a.position[2]];
  const span = (id, x, y) => ({ ...network.edges[0], id, from: x.id, to: y.id });
  network.edges = [span(1, a, b), span(2, c, d), span(3, d, c), span(4, b, c)];
  const old = structuredClone(network);
  const { spanReview } = boundaryInventory(network, []);
  assert.deepEqual(
    spanReview.rows.map((r) => r.edges),
    [[2, 3], [1]],
  );
  assert.ok(Math.abs(spanReview.rows[1].lengthMm - 10) < 1e-8);
  assert.deepEqual(network, old);
});
