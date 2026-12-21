import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initSync, execute_command_json, version } from '../../web/src/wasm/piping_wasm.js';
import { buildTrace } from '../../web/src/code-trace.ts';
import { constraints } from './reference.mjs';
import { frictionSpan, frictionReference, scenarios } from './friction-reference.mjs';

initSync({ module: readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm', import.meta.url)) });

function generate(network, envelope) {
  const options = { ...constraints.stressOptions, frictionEnvelope: envelope };
  const settings = { ...constraints, stressOptions: options };
  function solve(command, extra) {
    const reply = JSON.parse(execute_command_json(JSON.stringify({ command, network, ...extra })));
    assert.equal(reply.status, 'ok', reply.message);
    return reply.data;
  }
  const data = solve('generateReport', { constraints: settings });
  const hash = createHash('sha256').update(JSON.stringify(network)).digest('hex');
  const trace = buildTrace(network, data, version(), hash, settings);
  const sheet = envelope ? null : solve('supportLoadSheet', { conditionIndex: 0, options });
  return { trace, stress: data.evaluation.stress, sheet };
}

const errors = {};
after(() => console.log('Maximum absolute differences', errors));
function near(actual, expected, label, unit) {
  const error = Math.abs(actual - expected);
  assert.ok(Number.isFinite(error) && error <= (unit === 'm' ? 1e-12 : 1e-9),
    label + ' expected ' + expected + ', got ' + actual);
  if (unit) errors[unit] = Math.max(errors[unit] ?? 0, error);
}

function vector(actual, expected, label, unit) {
  assert.equal(actual.length, expected.length, label);
  expected.forEach((v, i) => near(actual[i], v, label + '[' + i + ']', unit ?? (i < 3 ? 'kN' : 'kNm')));
}

function verifySupports(stress, sheet, ref, zero) {
  assert.equal(sheet.converged, true);
  assert.equal(sheet.initialStiffnessOnly, false);
  const seat = sheet.supports.find(s => s.nodeId === 22);
  assert.equal(seat.gaps.length, 1);
  const [gap] = seat.gaps;
  assert.deepEqual(gap.frictionAxes, [[1, 0, 0], [0, 1, 0]]);
  assert.deepEqual(gap.normal, [0, 0, 1]);
  assert.equal(gap.frictionCoefficient, 0.35);
  for (const [kind, name] of [['sus', 'sustained'], ['ope', 'operating']]) {
    const state = ref[kind], record = gap[name];
    assert.equal(seat.verticalSeat[name], 'closed');
    assert.equal(record.status, 'closed');
    assert.equal(record.unsettled, false);
    near(record.normalKn, state.normal, 'seat normal', 'kN');
    vector(record.frictionKn, state.drag, 'drag', 'kN');
    const utilization = Math.hypot(...record.frictionKn) / (0.35 * record.normalKn);
    if (state.regime === 'stick') assert.ok(utilization < 1);
    else near(utilization, 1, 'sliding limit');
    const tip = stress.displacements.find(d => d.nodeId === 22);
    vector(tip[kind].translationM, state.translation, 'tip motion', 'm');
  }
  for (const [node, end] of [[11, 'root'], [22, 'seat']]) {
    const reaction = stress.reactions.find(r => r.nodeId === node);
    const support = sheet.supports.find(s => s.nodeId === node);
    const loads = id => support.loads[sheet.cases.findIndex(c => c.id === id)];
    for (const kind of ['sus', 'ope']) {
      vector([...reaction[kind + 'ForceKn'], ...reaction[kind + 'MomentKnm']], ref[kind][end], 'reaction');
      vector(loads(kind.toUpperCase()), ref[kind][end].map(v => -v), 'support load');
    }
    vector(loads('Ff'), zero.ope[end].map((v, i) => v - ref.ope[end][i]), 'friction increment');
  }
}

function verify(net, { trace, stress, sheet }, envelope) {
  const [condition] = net.conditions;
  assert.equal(stress.converged, true);
  assert.equal(stress.usedNonlinearContact, true);
  assert.equal(stress.frictionEnveloped, envelope);
  const ref = frictionReference(net), zero = frictionReference(net, true);
  // Separate maxima for SL and SE. The expansion credit belongs to its own run and cut.
  const winner = key => envelope && zero[key].ratio > ref[key].ratio ? zero[key] : ref[key];
  const sl = winner('sl'), se = winner('se');
  assert.deepEqual(trace.edges.map(e => e.edgeId), [7]);
  const [{ result, checks }] = trace.edges;
  for (const [key, name, expected, allowable] of [
    ['sl', 'sustained', sl, result.shMpa], ['se', 'expansion', se, result.saMpa],
  ]) {
    const end = result[key + 'End'];
    assert.equal(end.elementId, 1);
    assert.equal(end.solverNodeId, expected.node, 'governing node');
    assert.equal(end.start, expected.start, 'governing end');
    assert.equal(end.conditionId, condition.id);
    assert.equal(end.frictionlessRepeat, expected.frictionless, 'friction variant');
    if (key === 'sl') near(end.pressureThrustKn, expected.thrust, 'pressure thrust', 'kN');
    else assert.equal(end.pressureThrustKn, undefined);
    assert.deepEqual(end.indices, [1, 1, 1, 1]);
    assert.equal(end.stressScale, 1);
    near(end.areaM2, expected.section.A, 'area');
    near(end.sectionModulusM3, expected.section.Z, 'modulus');
    near(end.axialKn, expected.actions[0], 'signed axial', 'kN');
    vector(end.momentsKnm, expected.actions.slice(1), 'signed moment', 'kNm');
    near(result[key + 'Mpa'], expected.mpa, name, 'MPa');
    near(allowable, expected.allowable, 'allowable', 'MPa');
    near(result[key + 'Ratio'], expected.ratio, 'ratio', 'ratio');
    const rows = checks.filter(c => c.check === name);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.unit, 'MPa');
    assert.equal(row.edgeId, 7);
    assert.ok(row.loadCase.includes('condition ' + condition.id));
    near(row.computed, expected.mpa, 'reported stress', 'MPa');
    near(row.allowable, expected.allowable, 'reported allowable', 'MPa');
    near(row.ratio, expected.ratio, 'reported ratio', 'ratio');
    assert.equal(row.pass, expected.ratio <= 1, 'verdict');
  }
  assert.equal(result.saSustained.conditionId, condition.id);
  near(result.saSustained.slMpa, se.credit, 'local credit', 'MPa');
  near(result.governingRatio, Math.max(sl.ratio, se.ratio), 'peak ratio', 'ratio');
  if (!envelope) verifySupports(stress, sheet, ref, zero);
}

for (const reverse of [false, true]) for (const id of scenarios) for (const envelope of [false, true]) {
  test([id, reverse ? 'reversed' : 'forward', envelope ? 'envelope' : 'friction'].join(' · '), () => {
    const net = frictionSpan(id, reverse);
    verify(net, generate(net, envelope), envelope);
  });
}

test('fixture straddles slip, reverses drag and exercises every envelope pairing', () => {
  const pairs = new Set();
  const trial = { STICK: 0.4, BELOW: 0.99, ABOVE: 1.01 };
  for (const id of scenarios) {
    const net = frictionSpan(id);
    const ref = frictionReference(net), zero = frictionReference(net, true);
    if (id in trial) near(ref.ope.trial, trial[id], 'trial demand');
    if (id === 'REVERSE') assert.ok(ref.sus.drag[1] * ref.ope.drag[1] < 0);
    if (id === 'OVERLOAD') assert.ok(ref.se.ratio > 1);
    pairs.add(['sl', 'se'].map(k => ref[k].ratio > zero[k].ratio ? 'μ' : '0').join(''));
  }
  assert.deepEqual(pairs, new Set(['μμ', 'μ0', '0μ', '00']));
});

for (const [label, envelope, corrupt] of [
  ['signed axial', false, x => x.trace.edges[0].result.slEnd.axialKn *= -1],
  ['signed moment', true, x => x.trace.edges[0].result.seEnd.momentsKnm[2] *= -1],
  ['governing end', true, x => x.trace.edges[0].result.seEnd.start = !x.trace.edges[0].result.seEnd.start],
  ['friction variant', true, x => x.trace.edges[0].result.slEnd.frictionlessRepeat = false],
  ['local credit', true, x => x.trace.edges[0].result.saSustained.slMpa = x.trace.edges[0].result.slMpa],
  ['drag', false, x => x.sheet.supports.find(s => s.nodeId === 22).gaps[0].operating.frictionKn.reverse()],
  ['tip motion', false, x => x.stress.displacements.find(d => d.nodeId === 22).ope.translationM[0] *= -1],
  ['reaction', false, x => x.stress.reactions.find(r => r.nodeId === 11).susMomentKnm[1] *= -1],
  ['support load', false, x => x.sheet.supports[1].loads[x.sheet.cases.findIndex(c => c.id === 'OPE')][2] *= -1],
  ['friction increment', false, x => x.sheet.supports[0].loads[x.sheet.cases.findIndex(c => c.id === 'Ff')][0] *= -1],
]) test('negative control · ' + label, () => {
  const net = frictionSpan('DRAG', true);
  const data = generate(net, envelope);
  verify(net, data, envelope);
  corrupt(data);
  assert.throws(() => verify(net, data, envelope), new RegExp(label));
});

test('static reporting rejects prescribed pipe travel on a nonlinear rest instead of silently dropping it', () => {
  const network = frictionSpan('HEAT');
  network.stressData.cases.HEAT.movements = {22: [0.003, 0.001, 0.002, null, null, null]};
  for (const request of [
    { command: 'solveStress', options: constraints.stressOptions },
    { command: 'generateReport', constraints },
    { command: 'supportLoadSheet', conditionIndex: 0, options: constraints.stressOptions },
  ]) {
    const result = JSON.parse(execute_command_json(JSON.stringify({ ...request, network })));
    assert.equal(result.status, 'error', request.command);
    assert.match(result.message, /HEAT N22 X.*prescribed movements/, request.command);
  }
});

test('unsupported node translations and stale case movements fail across WASM reporting paths', () => {
  for (const legacy of [true, false]) {
    const network = frictionSpan('HEAT');
    if (legacy) {
      network.nodes[1].support = {kind: 'free'};
      network.nodes[1].imposedDisplacementM = [0, 0, -0.02];
    } else {
      // N23 is not in the pipe network, even if the rest creates an internal node there.
      network.stressData.cases.HEAT.movements = {23: [null, null, 0, null, null, null]};
    }
    for (const request of [
      { command: 'solveStress', options: constraints.stressOptions },
      { command: 'generateReport', constraints },
      { command: 'supportLoadSheet', conditionIndex: 0, options: constraints.stressOptions },
      { command: 'designSpringHangers', hangerNodes: [22], options: constraints.stressOptions },
    ]) {
      const result = JSON.parse(execute_command_json(JSON.stringify({ ...request, network })));
      assert.equal(result.status, 'error', request.command);
      assert.match(result.message, legacy ? /HEAT N22 Z.*prescribed movements/ : /HEAT N23 Z.*prescribed movements/, request.command + ' · ' + result.message);
    }
  }
});
