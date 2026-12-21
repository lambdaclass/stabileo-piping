import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initSync, execute_command_json, version } from '../../web/src/wasm/piping_wasm.js';
import { buildTrace } from '../../web/src/code-trace.ts';
import { constraints } from './reference.mjs';
import { restrainedTee, restrainedReference } from './restrained-tee-reference.mjs';

const wasm = readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm', import.meta.url));
initSync({ module: wasm });
const hash = data => createHash('sha256').update(data).digest('hex');
const diff = (a, b) => a.map((v, i) => v - b[i]);
const tolerance = {
  forceKn: 1e-6, momentKnm: 1e-6, translationM: 1e-9, angleRad: 1e-9, stressMpa: 1e-5, ratio: 1e-7,
};

function report(network) {
  const reply = JSON.parse(execute_command_json(JSON.stringify({ command: 'generateReport', network, constraints })));
  assert.equal(reply.status, 'ok', reply.message);
  const trace = buildTrace(network, reply.data, version(), hash(JSON.stringify(network)), constraints);
  const { reactions, displacements, warnings, directionalTeeNodes } = reply.data.evaluation.stress;
  const reaction = (id, state) => {
    const row = reactions.find(r => r.nodeId === id);
    return [...row[state + 'ForceKn'], ...row[state + 'MomentKnm']];
  };
  const tip = displacements.find(d => d.nodeId === 44);
  const motion = state => [...tip[state].translationM, ...tip[state].rotationRad];
  return {
    tip: { sus: reaction(44, 'sus'), ope: reaction(44, 'ope') },
    root: { sus: reaction(33, 'sus'), ope: reaction(33, 'ope') },
    motion: { sus: motion('sus'), exp: motion('exp') },
    directionalTeeNodes,
    warning: warnings.some(w => w.includes('branch flexibility uses k_ib about every axis')),
    edges: trace.edges,
  };
}

// Rigidly rotate the pipe and both applied wrenches about the run axis.
// Gravity stays vertical in the engine. Compare only OPE minus SUS,
// which eliminates gravity for this linear, constant-modulus fixture.
function roll(net) {
  const copy = structuredClone(net);
  const b = net.nodes[3].position;
  const [, c, s] = b.map(x => x / Math.hypot(...b));
  const triple = ([x, y, z]) => [x, c * y + s * z, -s * y + c * z];
  const rotate = v => [...triple(v), ...triple(v.slice(3))];
  for (const n of copy.nodes) {
    n.position = triple(n.position);
    if (n.externalLoadKn) n.externalLoadKn = rotate(n.externalLoadKn);
  }
  copy.nodes[3].position = [0, Math.hypot(...b), 0];
  const loads = copy.stressData.cases.PUSH.loads;
  for (const [id, v] of Object.entries(loads)) loads[id] = rotate(v);
  return { copy, rotate };
}

function verify(actual, ref, maxima, rolled) {
  function near(a, b, key) {
    const error = Math.abs(a - b);
    assert.ok(Number.isFinite(a) && error <= tolerance[key], key + ': ' + a + ' vs ' + b);
    maxima[key] = Math.max(maxima[key] ?? 0, error);
  }
  function vector(a, b, motion = false) {
    assert.equal(a.length, 6);
    const units = motion ? ['translationM', 'angleRad'] : ['forceKn', 'momentKnm'];
    b.forEach((x, i) => near(a[i], x, units[Number(i >= 3)]));
  }
  assert.equal(actual.warning, false, 'stale approximation warning');
  assert.deepEqual(actual.directionalTeeNodes, ref.aligned ? undefined : [11], 'directional tee nodes');
  if (rolled) {
    const { rotate, directional } = rolled;
    vector(diff(actual.tip.ope, actual.tip.sus), rotate(directional.exp.reaction));
    vector(diff(actual.root.ope, actual.root.sus), rotate(diff(directional.root.ope, directional.root.sus)));
    vector(actual.motion.exp, rotate(directional.exp.motion), true);
  }
  vector(actual.tip.sus, ref.sus.reaction);
  vector(actual.tip.ope, ref.ope);
  for (const k of ['sus', 'ope']) vector(actual.root[k], ref.root[k]);
  for (const k of ['sus', 'exp']) vector(actual.motion[k], ref[k].motion, true);
  assert.deepEqual(actual.edges.map(e => e.edgeId).sort(), [7, 8, 9]);
  for (const edge of ref.edges) {
    const { result, checks } = actual.edges.find(e => e.edgeId === edge.id);
    // A different sustained credit can move the governing cut. Use
    // gravity in the rolled frame when selecting its governing cut.
    if (rolled) {
      const original = rolled.directional.edges.find(e => e.id === edge.id);
      if (original.se.node === edge.se.node) near(result.seMpa, original.se.stress, 'stressMpa');
    }
    near(result.seMpa, edge.se.stress, 'stressMpa');
    near(result.slMpa, edge.sl.stress, 'stressMpa');
    for (const [key, check] of [['sl', 'sustained'], ['se', 'expansion']]) {
      const end = result[key + 'End'];
      assert.equal(end.solverNodeId, edge[key].node, 'cut');
      assert.equal(end.start, edge[key].start, 'element end');
      near(end.axialKn, edge[key].actions[0], 'forceKn');
      edge[key].actions.slice(1).forEach((v, i) => near(end.momentsKnm[i], v, 'momentKnm'));
      const rows = checks.filter(r => r.check === check);
      assert.equal(rows.length, 1);
      const [row] = rows;
      near(row.computed, edge[key].stress, 'stressMpa');
      near(row.allowable, edge[key].allowable, 'stressMpa');
      near(result[key + 'Ratio'], edge[key].ratio, 'ratio');
      near(row.ratio, edge[key].ratio, 'ratio');
      assert.equal(row.pass, edge[key].ratio <= 1, 'trace decision');
    }
  }
}

function checkCompatibility(ref) {
  for (const [i, column] of ref.columns.entries()) {
    column.forEach((v, j) => assert.ok(Math.abs(v - ref.columns[j][i]) < 1e-14, 'reciprocity'));
    for (const { motion, reaction } of [ref.sus, ref.exp]) {
      if (ref.spring[i] === null) assert.equal(reaction[i], 0);
      else assert.ok(Math.abs(motion[i] + ref.spring[i] * reaction[i]) < 1e-12, 'compatibility');
    }
  }
}

function record(actual, base, rolled) {
  const gap = diff(actual.tip.ope, base.ope);
  const edges = base.edges.map(({ id, se }) => {
    const edge = model => model.edges.find(e => e.edgeId === id).result;
    return {
      edgeId: id, seMpa: edge(actual).seMpa, ratio: edge(actual).seRatio, node: edge(actual).seEnd.solverNodeId,
      baseSeMpa: se.stress, baseRatio: se.ratio, baseNode: se.node,
      rolledNode: edge(rolled).seEnd.solverNodeId, rolledSeMpa: edge(rolled).seMpa,
    };
  });
  const ratio = Math.max(...edges.map(e => e.ratio));
  const baseRatio = Math.max(...edges.map(e => e.baseRatio));
  return {
    tipOpe: actual.tip.ope, baseTipOpe: base.ope,
    forceGapKn: Math.hypot(...gap.slice(0, 3)), momentGapKnm: Math.hypot(...gap.slice(3)),
    stressGapMpa: Math.max(...edges.map(e => Math.abs(e.seMpa - e.baseSeMpa))),
    ratio, baseRatio, crossing: (ratio > 1) !== (baseRatio > 1), edges,
  };
}

test('restrained reducing tee · independent compatibility and directional sensitivity', () => {
  const records = [], maxima = {}, rotatedMaxima = {};
  let reports = 0, rotatedReports = 0;
  for (const dn of [65, 80, 100]) for (const plane of ['flat', 'vertical', 'up', 'down']) {
    for (const load of ['normal', 'combined', 'vertical']) for (const restraint of ['anchor', 'spring', 'pin']) {
      for (let reverse = 0; reverse < 8; ++reverse) {
        const net = restrainedTee(dn, plane, reverse, load, restraint);
        try {
          const current = restrainedReference(net), base = restrainedReference(net, false);
          checkCompatibility(current);
          checkCompatibility(base);
          const actual = report(net);
          verify(actual, current, maxima);
          reports++;
          let rolled = actual;
          if (current.aligned) assert.deepEqual(base, current);
          else {
            const { copy, rotate } = roll(net);
            rolled = report(copy);
            verify(rolled, restrainedReference(copy), rotatedMaxima, { rotate, directional: current });
            rotatedReports++;
          }
          if (!reverse) records.push({ dn, plane, load, restraint, ...record(actual, base, rolled) });
        } catch (error) {
          throw new Error(net.name + ' · ' + error.message, { cause: error });
        }
      }
    }
  }
  const crossings = records.filter(r => r.crossing);
  assert.deepEqual(crossings.map(r => [r.dn, r.plane, r.load, r.restraint, r.ratio > 1]), [
    [65, 'up', 'vertical', 'spring', true],
    [80, 'up', 'vertical', 'pin', true],
    [80, 'down', 'combined', 'anchor', false],
  ]);
  const summary = {
    wasmSha256: hash(wasm), reports, rotatedReports, maxima, rotatedMaxima,
    configurations: records.length, crossings: crossings.length,
    peakForceGapKn: Math.max(...records.map(r => r.forceGapKn)),
    peakMomentGapKnm: Math.max(...records.map(r => r.momentGapKnm)),
    peakStressGapMpa: Math.max(...records.map(r => r.stressGapMpa)),
  };
  console.log(summary);
  if (process.env.RESTRAINED_TEE_REPORT) {
    writeFileSync(process.env.RESTRAINED_TEE_REPORT, JSON.stringify({ summary, records }, null, 2) + '\n');
  }
});

test('restrained reducing tee · flanking loads bracket a change in the expansion decision', () => {
  // The branch is inclined, with an elastic translation restraint, free
  // rotations and no temperature range. Vary only the incremental N22 Fz.
  for (const [magnitude, basePass, currentPass] of [
    [19.70, true, true], [19.82, true, false], [19.95, false, false],
  ]) {
    const net = restrainedTee(80, 'up', 0, 'vertical', 'pin');
    net.stressData.cases.PUSH.loads[22][2] = -magnitude;
    const actual = report(net), current = restrainedReference(net);
    verify(actual, current, {});
    const { copy, rotate } = roll(net);
    verify(report(copy), restrainedReference(copy), {}, { rotate, directional: current });
    assert.equal(actual.edges.every(e => e.checks.find(c => c.check === 'expansion').pass), currentPass);
    assert.equal(restrainedReference(net, false).edges.every(e => e.se.ratio <= 1), basePass);
  }
});

test('restrained reducing tee · reject incompatible actions, kinematics and trace evidence', () => {
  const net = restrainedTee(80, 'down', 5, 'combined', 'spring');
  const actual = report(net), ref = restrainedReference(net);
  verify(actual, ref, {});
  const branch = sample => sample.edges.find(e => e.edgeId === 9);
  for (const [change, message] of [
    [act => { act.tip.ope[2] *= -1; }, /forceKn/],
    [act => { act.root.sus[4] *= -1; }, /momentKnm/],
    [act => { act.motion.exp[1] += 1e-5; }, /translationM/],
    [act => { act.motion.sus[3] *= -1; }, /angleRad/],
    [act => { act.warning = true; }, /stale approximation warning/],
    [act => { act.directionalTeeNodes = []; }, /directional tee nodes/],
    [act => { branch(act).result.seEnd.solverNodeId = 999; }, /cut/],
    [act => { branch(act).result.slEnd.momentsKnm[0] += 0.05; }, /momentKnm/],
    [act => { branch(act).checks.find(c => c.check === 'expansion').allowable += 1; }, /stressMpa/],
    [act => { const row = branch(act).checks.find(c => c.check === 'expansion'); row.pass = !row.pass; }, /trace decision/],
  ]) {
    const changed = structuredClone(actual);
    change(changed);
    assert.throws(() => verify(changed, ref, {}), message);
  }
  // Both hypotheses balance externally. Only one matches the tip
  // compatibility and both support reactions in each orientation.
  const base = restrainedReference(net, false);
  assert.throws(() => verify(actual, base, {}), /forceKn/);
  const { copy, rotate } = roll(net);
  const rolled = report(copy), aligned = restrainedReference(copy);
  assert.throws(() => verify(rolled, aligned, {}, { rotate, directional: base }), /forceKn/);
  const wrongSpring = structuredClone(ref);
  wrongSpring.spring[0] *= 2;
  assert.throws(() => checkCompatibility(wrongSpring), /compatibility/);
});
