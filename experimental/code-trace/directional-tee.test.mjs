import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { initSync, execute_command_json } from '../../web/src/wasm/piping_wasm.js';
import { restrainedTee, restrainedReference } from './restrained-tee-reference.mjs';

initSync({ module: readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm', import.meta.url)) });
const request = (network, extra) => JSON.parse(execute_command_json(JSON.stringify({
  command: 'reviewTeeDirection', network, options: { corrosionAllowanceM: .001 }, ...extra,
})));

function match(study, variant, ref, maxima) {
  function near(a, b, quantity, tolerance) {
    const error = Math.abs(a - b);
    assert.ok(Number.isFinite(a) && error <= tolerance, variant + ' ' + quantity + ' ' + a + ' vs ' + b);
    maxima[quantity] = Math.max(maxima[quantity] ?? 0, error);
  }
  assert.deepEqual(study.edges.map(r => r.edgeId).sort(), [7, 8, 9]);
  for (const e of ref.edges) {
    const row = study.edges.find(r => r.edgeId === e.id)[variant];
    near(row.slMpa, e.sl.stress, 'stressMpa', 1e-5);
    near(row.seMpa, e.se.stress, 'stressMpa', 1e-5);
    near(row.saMpa, e.se.allowable, 'stressMpa', 1e-5);
    near(row.seRatio, e.se.ratio, 'ratio', 1e-7);
  }
  assert.deepEqual(study.reactions.map(r => r.nodeId).sort(), [33, 44]);
  for (const row of study.reactions) {
    const result = row[variant];
    assert.equal(result.nodeId, row.nodeId);
    for (const state of ['sus', 'ope']) {
      const wanted = row.nodeId === 33 ? ref.root[state] : state === 'sus' ? ref.sus.reaction : ref.ope;
      const got = [...result[state + 'ForceKn'], ...result[state + 'MomentKnm']];
      wanted.forEach((v, i) => near(got[i], v, i < 3 ? 'forceKn' : 'momentKnm', 1e-6));
    }
  }
  return Math.max(...study.edges.map(r => r[variant].seRatio));
}

test('inclined tee assembly matches independent virtual work in the original gravity field', () => {
  const maxima = {}, crossings = [];
  let count = 0, crossingCount = 0;
  for (const dn of [65, 80, 100]) for (const plane of ['up', 'down']) {
    for (const load of ['normal', 'combined', 'vertical']) for (const restraint of ['anchor', 'spring', 'pin']) {
      for (let flip = 0; flip < 8; ++flip) {
        const net = restrainedTee(dn, plane, flip, load, restraint);
        const reply = request(net);
        assert.equal(reply.status, 'ok', net.name + ' ' + reply.message);
        const study = reply.data;
        assert.equal(study.conditionId, 'PUSH');
        assert.equal(study.options.corrosionAllowanceM, .001);
        assert.deepEqual(study.joints.map(j => [j.nodeId, j.branchEdgeId]), [[11, 9]]);
        assert.ok(!('passed' in study || 'verified' in study || 'evaluation' in study));
        const residual = Math.max(study.susResidualKnm, study.opeResidualKnm);
        assert.ok(residual <= 1e-6);
        maxima.residualKnm = Math.max(maxima.residualKnm ?? 0, residual);
        const base = match(study, 'base', restrainedReference(net, false), maxima);
        const directional = match(study, 'directional', restrainedReference(net), maxima);
        if ((base > 1) !== (directional > 1)) {
          crossingCount++;
          if (flip === 0) crossings.push([dn, plane, load, restraint, base, directional]);
          else assert.equal(crossings.at(-1)[5] > 1, directional > 1);
        }
        count++;
      }
    }
  }
  assert.equal(count, 432);
  assert.equal(crossingCount, 24);
  assert.deepEqual(crossings.map(([dn, plane, load, restraint, , ratio]) => [dn, plane, load, restraint, ratio > 1]), [
    [65, 'up', 'vertical', 'spring', true],
    [80, 'up', 'vertical', 'pin', true],
    [80, 'down', 'combined', 'anchor', false],
  ]);
  console.log({ count, maxima, crossings });
});

test('the study requires a unique condition, inclined connector and linear supports', () => {
  const model = plane => restrainedTee(80, plane, 0, 'vertical', 'pin');
  for (const orientation of ['flat', 'vertical']) assert.equal(request(model(orientation)).status, 'error');
  const net = model('up');
  assert.equal(request(net, { options: { corrosionAllowanceM: -1 } }).status, 'error');
  assert.equal(request(net, { options: { frictionEnvelope: true } }).status, 'error');
  net.conditions.push({ ...net.conditions[0], id: 'OTHER' });
  assert.equal(request(net).status, 'error');
  const selected = { conditionId: 'PUSH' };
  assert.equal(request(net, selected).status, 'ok');
  net.conditions[1].id = 'PUSH';
  assert.equal(request(net, selected).status, 'error');
  net.conditions.pop();
  net.nodes[3].support = { kind: 'rest', friction: 0 };
  assert.match(request(net).message, /linear supports/);
});

test('production matches the directional column and respects the free-branch equilibrium limit', () => {
  const network = restrainedTee(80, 'up', 0, 'combined', 'pin');
  const stress = () => request(network, { command: 'solveStress' }).data;
  const before = stress();
  const { data: restrained } = request(network);
  assert.deepEqual(stress(), before);
  assert.deepEqual(before.directionalTeeNodes, [11]);
  assert.deepEqual(restrained.reactions.map(row => row.directional), before.reactions);
  for (const e of restrained.edges) {
    const result = before.edges.find(r => r.edgeId === e.edgeId);
    for (const field of ['slMpa', 'seMpa', 'saMpa', 'seRatio']) assert.equal(e.directional[field], result[field]);
  }
  assert.ok(restrained.edges.some(e => Math.abs(e.base.seRatio - e.directional.seRatio) > 1e-3));
  network.nodes.find(n => n.id === 44).support = { kind: 'free' };
  const { data: released } = request(network);
  assert.deepEqual(released.reactions.map(r => r.nodeId), [33]);
  for (const row of released.reactions) {
    for (const key of ['susForceKn', 'opeForceKn', 'susMomentKnm', 'opeMomentKnm']) {
      assert.ok(row.base[key].every((v, i) => Math.abs(v - row.directional[key][i]) < 1e-6));
    }
  }
  for (const e of released.edges) {
    assert.ok(Math.abs(e.base.slMpa - e.directional.slMpa) < 1e-5);
    assert.ok(Math.abs(e.base.seMpa - e.directional.seMpa) < 1e-5);
  }
});
