import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initSync, execute_command_json, version } from '../../web/src/wasm/piping_wasm.js';
import { buildTrace } from '../../web/src/code-trace.ts';
import { constraints } from './reference.mjs';
import { reference, reducingTee } from './reducing-tee-reference.mjs';

const wasm = readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm', import.meta.url));
initSync({ module: wasm });
const hash = data => createHash('sha256').update(data).digest('hex');
function report(network) {
  const reply = JSON.parse(execute_command_json(JSON.stringify({ command: 'generateReport', network, constraints })));
  assert.equal(reply.status, 'ok', reply.message);
  const trace = buildTrace(network, reply.data, version(), hash(JSON.stringify(network)), constraints);
  const { reactions, displacements, warnings, directionalTeeNodes } = reply.data.evaluation.stress;
  return { trace, reactions, displacements, warnings, directionalTeeNodes };
}

const tolerance = { forceKn: 1e-6, momentKnm: 1e-6, stressMpa: 1e-5, ratio: 1e-7, angleRad: 1e-9 };
function verify(actual, ref, maxima = {}) {
  function near(a, b, key) {
    const error = Math.abs(a - b);
    assert.ok(Number.isFinite(a) && error <= (tolerance[key] ?? 1e-12), key + ': ' + a + ' vs ' + b);
    if (key in tolerance) maxima[key] = Math.max(maxima[key] ?? 0, error);
  }
  function vector(a, b, key) {
    assert.equal(a?.length, b.length, key);
    b.forEach((v, i) => near(a[i], v, key));
  }
  const reaction = actual.reactions.find(r => r.nodeId === 33);
  for (const key of ['sus', 'ope']) {
    vector(reaction[key + 'ForceKn'], ref[key].slice(0, 3), 'forceKn');
    vector(reaction[key + 'MomentKnm'], ref[key].slice(3), 'momentKnm');
  }
  for (const key of ['sus', 'exp']) {
    const theta = node => actual.displacements.find(d => d.nodeId === node)[key].rotationRad;
    const base = theta(11);
    vector(theta(44).map((v, i) => v - base[i]), ref.rotation[key], 'angleRad');
  }
  assert.equal(actual.warnings.some(w => w.includes('branch flexibility uses k_ib about every axis')), false, 'stale approximation warning');
  assert.deepEqual(actual.directionalTeeNodes, ref.aligned ? undefined : [11], 'directional tee nodes');
  assert.deepEqual(actual.trace.edges.map(e => e.edgeId).sort(), [7, 8, 9]);
  for (const edge of ref.edges) {
    const { result, checks } = actual.trace.edges.find(e => e.edgeId === edge.id);
    assert.deepEqual(result.sifSource, { kind: 'tee', nodeId: 11, branchType: 'weldingTee', branch: edge.id === 9 }, 'leg');
    vector([result.sifInPlane, result.sifOutPlane], edge.sif.slice(0, 2), 'SIF');
    near(result.governingRatio, Math.max(edge.sl.ratio, edge.se.ratio), 'ratio');
    near(result.saSustained.slMpa, edge.se.credit, 'stressMpa');
    assert.equal(result.saSustained.conditionId, 'PUSH');
    for (const [key, check, allow] of [['sl', 'sustained', 'shMpa'], ['se', 'expansion', 'saMpa']]) {
      const end = result[key + 'End'], expected = edge[key];
      assert.equal(end.elementId, expected.element, 'element');
      assert.equal(end.solverNodeId, expected.node, 'station');
      assert.equal(end.start, expected.start, 'end');
      assert.equal(end.conditionId, 'PUSH');
      assert.equal(end.subtractConditionId, undefined);
      assert.equal(end.frictionlessRepeat, false);
      assert.equal(end.stressScale, 1);
      near(end.axialKn, expected.actions[0], 'forceKn');
      vector(end.momentsKnm, expected.actions.slice(1), 'momentKnm');
      vector(end.indices, expected.indices, 'indices');
      near(end.areaM2, expected.sec.A, 'area');
      near(end.sectionModulusM3, expected.sec.Z, 'modulus');
      if (key === 'sl') near(end.pressureThrustKn, expected.thrust, 'thrust');
      else assert.equal(end.pressureThrustKn, undefined);
      if (expected.plane) {
        const [y, z] = expected.plane, [a, b] = end.inPlaneYz;
        const sign = y * a + z * b < 0 ? -1 : 1;
        vector(end.inPlaneYz, [y * sign, z * sign], 'normal');
      } else assert.equal(end.inPlaneYz, undefined);
      near(result[key + 'Mpa'], expected.stress, 'stressMpa');
      near(result[allow], expected.allowable, 'stressMpa');
      near(result[key + 'Ratio'], expected.ratio, 'ratio');
      const rows = checks.filter(row => row.check === check);
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.equal(row.unit, 'MPa');
      assert.equal(row.edgeId, edge.id);
      assert.match(row.loadCase, /condition PUSH/);
      assert.match(row.sifSource, edge.id === 9 ? /node 11 branch$/ : /node 11 run$/);
      vector(row.sif, edge.sif.slice(0, 2), 'row SIF');
      near(row.computed, expected.stress, 'stressMpa');
      near(row.allowable, expected.allowable, 'stressMpa');
      near(row.ratio, expected.ratio, 'ratio');
      assert.equal(row.pass, expected.ratio <= 1, 'verdict');
    }
  }
}

test('reducing tee · all three legs, attachment directions, branch cuts and flexibility', () => {
  const records = [], maxima = {};
  for (const dn of [65, 80, 100]) for (const plane of ['flat', 'vertical', 'up', 'down']) {
    for (const load of ['normal', 'overload', 'counter']) for (let reverse = 0; reverse < 8; ++reverse) {
      const net = reducingTee(dn, plane, reverse, load);
      const expected = reference(net), actual = report(net);
      try { verify(actual, expected, maxima); }
      catch (error) { throw new Error(net.name + ' · ' + error.message, { cause: error }); }
      const directionalGapRad = Math.hypot(...expected.base.map((v, i) => v - expected.rotation.exp[i]));
      for (const { edgeId, result, checks } of actual.trace.edges) {
        const ref = expected.edges.find(e => e.id === edgeId);
        records.push({ dn, plane, load, reverse, edgeId,
          ...(edgeId === 9 ? { directionalGapRad } : {}),
          referenceSlMpa: ref.sl.stress, referenceSeMpa: ref.se.stress,
          slNode: result.slEnd.solverNodeId, seNode: result.seEnd.solverNodeId,
          slMpa: result.slMpa, seMpa: result.seMpa, saMpa: result.saMpa,
          slRatio: result.slRatio, seRatio: result.seRatio,
          pass: checks.find(row => row.check === 'expansion').pass });
      }
    }
  }
  const cuts = { 11: 0, 44: 0, 46: 0 };
  for (const r of records.filter(r => r.edgeId === 9)) cuts[r.seNode]++;
  assert.deepEqual(cuts, { 11: 128, 44: 96, 46: 64 });
  const failures = records.filter(r => !r.pass).length;
  assert.equal(failures, 56);
  const summary = { wasmSha256: hash(wasm), legs: records.length, expansionFailures: failures,
    branchExpansionStations: cuts, maxima, maxDirectionalGapRad: Math.max(...records.map(r => r.directionalGapRad ?? 0)) };
  console.log(JSON.stringify(summary));
  if (process.env.REDUCING_TEE_REPORT) writeFileSync(process.env.REDUCING_TEE_REPORT,
    JSON.stringify({ summary, tolerance, records }, null, 2) + '\n');
});

const specimen = reducingTee(65, 'up', 5, 'normal');
const expected = reference(specimen), actual = report(specimen);
for (const [label, mutate, reason] of [
  ['move to intersection', e => { e.seEnd.solverNodeId = 11; }, /station/],
  ['reverse face', e => { e.seEnd.start = !e.seEnd.start; }, /end/],
  ['flip torsion', e => { e.seEnd.momentsKnm[0] *= -1; }, /momentKnm/],
  ['flip axial', e => { e.slEnd.axialKn *= -1; }, /forceKn/],
  ['rotate branch plane', e => { e.seEnd.inPlaneYz = [1, 0]; }, /normal/],
  ['swap indices', e => { e.seEnd.indices.reverse(); }, /indices/],
  ['wrong leg', e => { e.sifSource.branch = false; }, /leg/],
  ['nominal SUS area', e => { e.slEnd.areaM2 = e.seEnd.areaM2; }, /area/],
  ['drop thrust', e => { delete e.slEnd.pressureThrustKn; }, /thrust/],
  ['credit from another cut', e => { e.saSustained.slMpa = 0; }, /stressMpa/],
  ['wrong allowable', e => { e.saMpa += 1; }, /stressMpa/],
  ['wrong verdict', (_, a) => { a.trace.edges.find(e => e.edgeId === 9).checks.find(r => r.check === 'expansion').pass = false; }, /verdict/],
  ['omit directional tee', (_, a) => { delete a.directionalTeeNodes; }, /directional tee nodes/],
  ['stale approximation', (_, a) => { a.warnings.push('branch flexibility uses k_ib about every axis'); }, /stale approximation warning/],
  ['distort reaction', (_, a) => { a.reactions[0].opeMomentKnm[2] *= -1; }, /momentKnm/],
  ['distort slope', (_, a) => { a.displacements[0].sus.rotationRad[0] += 0.001; }, /angleRad/],
]) {
  test('reducing tee · reject ' + label, () => {
    const copy = structuredClone(actual);
    mutate(copy.trace.edges.find(e => e.edgeId === 9).result, copy);
    assert.throws(() => verify(copy, expected), reason);
  });
}
