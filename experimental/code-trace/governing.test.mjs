import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initSync, execute_command_json, version } from '../../web/src/wasm/piping_wasm.js';
import { buildTrace } from '../../web/src/code-trace.ts';
import { example, restrained, propped, tee, teeReference, reference, constraints } from './reference.mjs';

initSync({ module: readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm', import.meta.url)) });

function generate(network) {
  const input = { command: 'generateReport', network, constraints };
  const reply = JSON.parse(execute_command_json(JSON.stringify(input)));
  assert.equal(reply.status, 'ok', reply.message);
  const hash = createHash('sha256').update(JSON.stringify(network)).digest('hex');
  return { trace: buildTrace(network, reply.data, version(), hash, constraints), stress: reply.data.evaluation.stress };
}

function report(network) {
  return generate(network).trace;
}

function near(got, expected, key) {
  assert.ok(Number.isFinite(got) && Math.abs(got - expected) <= 1e-10 * Math.max(1e-6, Math.abs(expected)),
    key + ' expected ' + expected + ', got ' + got);
}

function verifyEnd(end, ref) {
  assert.ok(end, 'missing evidence');
  assert.equal(end.elementId, ref.element ?? 1, 'governing element');
  assert.equal(end.solverNodeId, ref.node, 'governing node');
  assert.equal(end.start, ref.start, 'governing end');
  assert.equal(end.conditionId, ref.id, 'condition');
  assert.equal(end.subtractConditionId, ref.subtract, 'subtracted condition');
  assert.equal(end.frictionlessRepeat, false);
  assert.equal(end.subtractFrictionlessRepeat, ref.subtract ? false : undefined);
  near(end.axialKn, ref.actions[0], 'N');
  assert.equal(end.momentsKnm.length, 3);
  for (const [i, name] of ['T', 'My', 'Mz'].entries()) near(end.momentsKnm[i], ref.actions[i + 1], name);
  if (ref.thrust === undefined) assert.equal(end.pressureThrustKn, undefined);
  else near(end.pressureThrustKn, ref.thrust, 'pressure thrust');
  near(end.areaM2, ref.section.A, 'area');
  near(end.sectionModulusM3, ref.section.Z, 'section modulus');
  assert.equal(end.indices.length, 4);
  for (const [i, v] of (ref.indices ?? [1, 1, 1, 1]).entries()) near(end.indices[i], v, 'index ' + i);
  if (ref.plane) {
    assert.equal(end.inPlaneYz?.length, 2, 'plane normal');
    // The negative normal describes the same physical plane.
    const [y, z] = end.inPlaneYz;
    const sign = y * ref.plane[0] + z * ref.plane[1] < 0 ? -1 : 1;
    near(y, sign * ref.plane[0], 'plane Y');
    near(z, sign * ref.plane[1], 'plane Z');
  } else assert.equal(end.inPlaneYz, undefined, 'unexpected plane');
  assert.equal(end.stressScale, 1);
}

function verify(net, trace, { sl, se, tiedEnds } = reference(net)) {
  assert.deepEqual(trace.edges.map(e => e.edgeId), [7]);
  const [{ result, checks, cases }] = trace.edges;
  assert.deepEqual(cases.map(({ id, temperatureC, pressurePa, cycles }) =>
    ({ id, temperatureC, pressurePa, cycles })), net.conditions.map(({ name, ...c }) => c), 'cases');
  const selected = tiedEnds.find(r => r.node === result.slEnd?.solverNodeId);
  assert.ok(selected, 'governing node');
  verifyEnd(result.slEnd, selected);
  verifyEnd(result.seEnd, se);
  if (se.subtract) assert.deepEqual(result.seRange, { fromCondition: se.id, toCondition: se.subtract });
  assert.equal(result.seEquivalentCycles, se.equivalent);
  assert.equal(result.saSustained.conditionId, se.credit.id);
  near(result.saSustained.slMpa, se.credit.stress, 'local sustained credit');
  near(result.governingRatio, Math.max(sl.ratio, se.ratio), 'governing ratio');
  for (const [kind, ref, stress, allowable, ratio] of [
    ['sustained', sl, result.slMpa, result.shMpa, result.slRatio],
    ['expansion', se, result.seMpa, result.saMpa, result.seRatio],
  ]) {
    const rows = checks.filter(c => c.check === kind);
    assert.equal(rows.length, 1, kind + ' row');
    const [row] = rows;
    assert.equal(row.unit, 'MPa');
    assert.equal(row.edgeId, 7);
    const label = 'condition ' + ref.id + (ref.subtract ? ' → condition ' + ref.subtract : '');
    assert.ok(row.loadCase.split(';')[0].includes(label), 'load case');
    near(stress, ref.stress, kind);
    near(allowable, ref.allowable, 'allowable');
    near(ratio, ref.ratio, 'ratio');
    near(row.computed, ref.stress, 'computed');
    near(row.allowable, ref.allowable, 'row allowable');
    near(row.ratio, ref.ratio, 'row ratio');
    // Unequal pressures leave the paired displacement range unverified.
    assert.equal(row.pass, ref.subtract ? null : ref.ratio <= 1, 'verdict');
  }
}

for (const reverse of [false, true]) {
  const orientation = reverse ? '22→11' : '11→22';
  for (const order of [['PUSH'], ['PULL'], ['PUSH', 'PULL'], ['PULL', 'PUSH']]) {
    test('cantilever ' + orientation + ' ' + order.join(' minus '), () => {
      const net = example(reverse);
      net.conditions = order.map(id => net.conditions.find(c => c.id === id));
      net.stressData.cases = Object.fromEntries(order.map(id => [id, net.stressData.cases[id]]));
      verify(net, report(net));
    });
  }
  for (const scale of [1, 2]) {
    test('thermal restraint ' + orientation + ' rotation ×' + scale, () => {
      const net = restrained(reverse, scale);
      verify(net, report(net));
    });
  }
}

const base = example();
const trace = report(base);
function reject(name, change, message) {
  test('independent check rejects ' + name, () => {
    const changed = structuredClone(trace);
    change(changed.edges[0]);
    assert.throws(() => verify(base, changed), message);
  });
}
for (const key of ['slEnd', 'seEnd']) {
  reject(key + ' axial reversal', e => { e.result[key].axialKn *= -1; }, /N expected/);
  for (const [i, name] of ['T', 'My', 'Mz'].entries()) {
    reject(key + ' ' + name + ' reversal', e => { e.result[key].momentsKnm[i] *= -1; },
      new RegExp(name + ' expected'));
  }
}
reject('wrong node', e => { e.result.seEnd.solverNodeId = 11; }, /governing node/);
reject('wrong end', e => { e.result.slEnd.start = false; }, /governing end/);
reject('missing case', e => e.cases.pop(), /cases/);
reject('missing action', e => delete e.result.seEnd, /missing evidence/);
reject('missing pair member', e => delete e.result.seEnd.subtractConditionId, /subtracted condition/);
reject('missing row', e => { e.checks = e.checks.filter(c => c.check !== 'sustained'); }, /sustained row/);
reject('double thrust', e => { e.result.slEnd.pressureThrustKn *= 2; }, /pressure thrust/);
reject('global SL credit', e => { e.result.saSustained.slMpa = e.result.slMpa; }, /local sustained credit/);
reject('incorrect case label', e => { e.checks.find(c => c.check === 'sustained').loadCase = 'condition PUSH'; }, /load case/);
reject('incorrect ratio', e => { e.checks.find(c => c.check === 'expansion').ratio += 0.01; }, /row ratio/);
reject('unsupported approval', e => { e.checks.find(c => c.check === 'expansion').pass = true; }, /verdict/);

function restReport(network) {
  const { trace, stress } = generate(network);
  const reply = JSON.parse(execute_command_json(JSON.stringify({
    command: 'supportLoadSheet', network, conditionIndex: 0, options: constraints.stressOptions,
  })));
  assert.equal(reply.status, 'ok', reply.message);
  return { trace, stress, sheet: reply.data };
}

function verifyRest(net, { trace, stress, sheet }) {
  const expected = reference(net);
  verify(net, trace, expected);
  const { sl, se, contact: { sus, ope, held, split, L, installedPeak } } = expected;
  const [{ result, checks }] = trace.edges;
  assert.ok(stress.usedNonlinearContact && sheet.converged && !sheet.initialStiffnessOnly);
  assert.equal(sheet.conditionId, net.conditions[0].id);
  assert.equal(result.slSupportState, sl.base, 'sustained base');
  assert.equal(result.seSupportState, se.base, 'expansion base');
  assert.equal(result.saSustained.supportState, se.credit.base, 'allowable base');
  if (split) near(result.slInstalledMpa, installedPeak, 'installed peak');
  else assert.equal(result.slInstalledMpa, undefined);
  for (const [kind, ref] of [['sustained', sl], ['expansion', se]]) {
    const label = ref.base === 'operating' ? 'operating (held)' : 'installed';
    const prefix = kind === 'expansion' ? 'SUS ' : '';
    assert.equal(checks.find(c => c.check === kind).supportState, split ? prefix + label : undefined, 'row base');
  }

  const rest = sheet.supports.find(s => s.nodeId === 22);
  const root = sheet.supports.find(s => s.nodeId === 11);
  const tipMotion = stress.displacements.find(d => d.nodeId === 22);
  const tipReaction = stress.reactions.find(r => r.nodeId === 22);
  const rootReaction = stress.reactions.find(r => r.nodeId === 11);
  assert.equal(rest.gaps.length, 1);
  assert.equal(rest.verticalSeat.gapId, rest.gaps[0].gapId);
  for (const [state, id, key] of [[sus, 'sus', 'sustained'], [ope, 'ope', 'operating'], [held, 'susHeld']]) {
    if (!key && !split) continue;
    near(tipMotion[id].translationM[2], state.z, id + ' tip displacement');
    near(tipReaction[id + 'ForceKn'][2], state.reaction, id + ' reaction');
    near(rootReaction[id + 'ForceKn'][2], state.rootForce, id + ' root force');
    near(rootReaction[id + 'MomentKnm'][1], state.cut(L), id + ' root moment');
    if (!key) continue; // The held calculation is not an installed or operating seat.
    const status = state.closed ? 'closed' : 'open';
    assert.equal(rest.verticalSeat[key], status, key + ' seat');
    near(rest.verticalSeat[key + 'OpeningM'], Math.max(0, state.z), key + ' opening');
    const gap = rest.gaps[0][key];
    assert.equal(gap.status, status);
    assert.equal(gap.unsettled, false);
    near(gap.normalKn, state.reaction, key + ' normal');
    // The sheet gives the opposite action, on the supporting structure.
    const col = sheet.cases.findIndex(c => c.id === id.toUpperCase() && c.reference);
    assert.ok(col >= 0);
    near(rest.loads[col][2], -state.reaction, key + ' sheet force');
    near(root.loads[col][2], -state.rootForce, key + ' sheet root force');
    near(root.loads[col][4], -state.cut(L), key + ' sheet root moment');
  }
}

for (const reverse of [false, true]) {
  for (const id of ['LIFT', 'SEAT', 'CLOSED', 'OPEN', 'BELOW', 'ABOVE']) {
    test('unilateral rest ' + (reverse ? '22→11 ' : '11→22 ') + id, () => {
      const net = propped(reverse, id);
      verifyRest(net, restReport(net));
    });
  }
}

const lift = propped(false, 'LIFT');
const evidence = restReport(lift);
for (const [name, mutate, message] of [
  ['hidden lift', e => { e.sheet.supports.find(s => s.nodeId === 22).verticalSeat.operating = 'closed'; }, /operating seat/],
  ['zero lift', e => { e.sheet.supports.find(s => s.nodeId === 22).verticalSeat.operatingOpeningM = 0; }, /operating opening/],
  ['wrong sheet sign', e => {
    const col = e.sheet.cases.findIndex(c => c.id === 'SUS');
    e.sheet.supports.find(s => s.nodeId === 22).loads[col][2] *= -1;
  }, /sustained sheet force/],
  ['held force in installed case', e => {
    const tip = e.stress.reactions.find(r => r.nodeId === 22);
    tip.susForceKn = tip.susHeldForceKn;
  }, /sus reaction/],
  ['wrong expansion basis', e => { e.trace.edges[0].result.seSupportState = 'installed'; }, /expansion base/],
  ['wrong credit basis', e => { e.trace.edges[0].result.saSustained.supportState = 'installed'; }, /allowable base/],
  ['wrong row basis', e => {
    e.trace.edges[0].checks.find(c => c.check === 'sustained').supportState = 'installed';
  }, /row base/],
]) {
  test('independent rest check rejects ' + name, () => {
    const changed = structuredClone(evidence);
    mutate(changed);
    assert.throws(() => verifyRest(lift, changed), message);
  });
}

function verifyTee(net, trace) {
  const expected = teeReference(net);
  const { branch, factors: [ii, io] } = expected;
  const edges = trace.edges.filter(e => e.edgeId === 7);
  verify(net, { edges }, expected);
  const [{ result, checks }] = edges;
  assert.deepEqual(result.sifSource, { kind: 'tee', nodeId: 11, branchType: 'weldingTee', branch }, 'tee leg');
  near(result.sifInPlane, ii, 'edge in-plane SIF');
  near(result.sifOutPlane, io, 'edge out-of-plane SIF');
  for (const row of checks.filter(r => r.check === 'sustained' || r.check === 'expansion')) {
    assert.match(row.sifSource, branch ? /node 11 branch$/ : /node 11 run$/, 'row tee leg');
    near(row.sif[0], ii, 'row in-plane SIF');
    near(row.sif[1], io, 'row out-of-plane SIF');
  }
}

for (const branch of [false, true]) for (const reverse of [false, true]) {
  for (const plane of ['flat', 'vertical', 'up', 'down', 'tip']) {
    const net = tee({ branch, reverse, plane: plane === 'tip' ? 'up' : plane, tip: plane === 'tip' });
    test(net.name + (reverse ? ' 22→11' : ' 11→22'), () => {
      verifyTee(net, report(net));
    });
  }
}

const fitting = tee({ branch: true, reverse: true, plane: 'down' });
const fittingTrace = report(fitting);
for (const [name, change, message] of [
  ['interchanged moments', r => {
    const m = r.seEnd.momentsKnm;
    [m[1], m[2]] = [m[2], m[1]];
  }, /My expected/],
  ['mirrored plane', r => { r.seEnd.inPlaneYz[0] *= -1; }, /plane [YZ]/],
  ['missing plane', r => delete r.seEnd.inPlaneYz, /plane normal/],
  ['interchanged bending indices', r => {
    const i = r.seEnd.indices;
    [i[1], i[2]] = [i[2], i[1]];
  }, /index 1/],
  ['unit axial index', r => { r.seEnd.indices[0] = 1; }, /index 0/],
  ['unit torsion index', r => { r.slEnd.indices[3] = 1; }, /index 3/],
  ['wrong leg', r => { r.sifSource.branch = false; }, /tee leg/],
  ['wrong element', r => { r.slEnd.elementId = 1; }, /governing element/],
  ['wrong end', r => { r.seEnd.start = !r.seEnd.start; }, /governing end/],
]) {
  test('independent tee check rejects ' + name, () => {
    const changed = structuredClone(fittingTrace);
    change(changed.edges.find(e => e.edgeId === 7).result);
    assert.throws(() => verifyTee(fitting, changed), message);
  });
}

test('independent tee check rejects consistent rows computed in a different plane', () => {
  const other = report(tee({ branch: true, reverse: true, plane: 'up' }));
  const wrong = other.edges.find(e => e.edgeId === 7);
  // Preserve the expected end evidence. Stresses, ratios and verdict agree
  // with each other but used the mirror plane in the bending calculation.
  wrong.result.seEnd = fittingTrace.edges.find(e => e.edgeId === 7).result.seEnd;
  assert.throws(() => verifyTee(fitting, other), /governing ratio expected/);
});
