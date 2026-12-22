import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { initSync, execute_command_json, pipe_metal_area_m2 } from '../src/wasm/piping_wasm.js';
import { station } from './mass-station.mjs';

initSync({ module: readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url)) });
const run = (request) => JSON.parse(execute_command_json(JSON.stringify(request)));
function command(request) {
  const r = run(request);
  assert.equal(r.status, 'ok', r.message);
  return r.data;
}
function solve(network) {
  const sheet = command({ command: 'supportLoadSheet', network });
  assert.ok(sheet.converged);
  return sheet;
}
function bare(network) {
  const copy = structuredClone(network);
  delete copy.stressData.inlineComponents;
  return copy;
}

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mul = (a, s) => a.map((v) => v * s);
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
const zero = () => [0, 0, 0, 0, 0, 0];
const norm = (a) => Math.max(...a.map(Math.abs));
const point = (n, id) => n.nodes.find((p) => p.id === id).position;
const load = (sheet, id, c) =>
  sheet.supports.find((s) => s.nodeId === id).loads[sheet.cases.findIndex((k) => k.id === c)];

// Two checks. Sum forces and moments without a structural solver, then
// replace distributed gravity with consistent end loads on the same mesh.
function reference(network, area) {
  const equivalent = bare(network);
  const origin = network.nodes[0].position;
  let gravity = zero();
  for (const [id, span] of Object.entries(network.stressData.inlineComponents)) {
    const e = network.edges.find((edge) => edge.id === Number(id));
    const a = point(network, e.from),
      b = point(network, e.to);
    const delta = sub(b, a);
    const steel =
      area(e.kind.dn, e.kind.schedule) * Math.hypot(...delta) * network.materials[e.material].densityKgM3;
    const f = [0, 0, (-(span.massKg - steel) * 9.80665) / 1000];
    gravity = add(gravity, [...f, ...cross(sub(mul(add(a, b), 0.5), origin), f)]);
    for (const [node, sign] of [
      [e.from, 1],
      [e.to, -1],
    ]) {
      const p = equivalent.nodes.find((n) => n.id === node);
      const end = [...mul(f, 0.5), ...mul(cross(delta, f), sign / 12)];
      p.externalLoadKn = add(p.externalLoadKn ?? zero(), end);
    }
  }
  return { equivalent, gravity, origin };
}

function checkLoads(network, sheet, area) {
  const base = solve(bare(network));
  const { equivalent, gravity, origin } = reference(network, area);
  const totals = solve(equivalent);
  assert.ok(sheet.converged && !sheet.initialStiffnessOnly);
  for (const s of sheet.supports) {
    const seat = totals.supports.find((t) => t.nodeId === s.nodeId).verticalSeat;
    if (!s.verticalSeat && !seat) continue;
    for (const c of ['sustained', 'operating']) {
      assert.equal(s.verticalSeat[c], seat[c]);
      const key = c + 'OpeningM';
      if (s.verticalSeat[key] != null || seat[key] != null) {
        assert.ok(Number.isFinite(s.verticalSeat[key]) && Number.isFinite(seat[key]));
        assert.ok(Math.abs(s.verticalSeat[key] - seat[key]) < 1e-9);
      }
    }
  }
  const refs = { SUS: totals, OPE: totals };
  // The dead-only columns omit applied nodal loads. Use installed SUS
  // with matching contents and the friction convention of each column.
  const free = structuredClone(equivalent);
  for (const n of free.nodes) if (n.support.friction) n.support.friction = 0;
  refs.Do = solve(free);
  for (const [id, densityKgM3] of [
    ['De', 0],
    ['Dt', sheet.testDensityKgM3],
  ]) {
    refs[id] = solve({ ...equivalent, fluid: { ...equivalent.fluid, densityKgM3 } });
  }
  const ids = network.nodes.filter((n) => n.support.kind !== 'free').map((n) => n.id);
  assert.deepEqual(
    sheet.supports.map((s) => s.nodeId).sort((a, b) => a - b),
    ids.sort((a, b) => a - b),
  );
  let maxForce = 0,
    maxMoment = 0,
    maxLocal = 0;
  for (const c of ['Do', 'De', 'Dt', 'SUS', 'OPE']) {
    let total = zero();
    for (const id of ids) {
      const v = load(sheet, id, c);
      const d = sub(v, load(base, id, c));
      total = add(total, [...d.slice(0, 3), ...add(d.slice(3), cross(sub(point(network, id), origin), d))]);
      if (refs[c]) {
        const err = norm(sub(v, load(refs[c], id, c === 'OPE' ? 'OPE' : 'SUS')));
        assert.ok(err < 1e-7, c + ' N' + id + ' equivalent end loads differ by ' + err);
        maxLocal = Math.max(maxLocal, err);
      }
    }
    const error = sub(total, gravity);
    maxForce = Math.max(maxForce, norm(error.slice(0, 3)));
    maxMoment = Math.max(maxMoment, norm(error.slice(3)));
    assert.ok(maxForce < 1e-7 && maxMoment < 1e-6, c + ' imbalance ' + error);
  }
  return { maxForce, maxMoment, maxLocal };
}

// This fixture has one known section. Keep the area independent of the catalog.
function section(dn, schedule) {
  assert.equal(dn, 150);
  assert.equal(schedule, '40');
  return Math.PI * (0.1683 - 0.00711) * 0.00711;
}
function components(n) {
  return Object.entries(n.stressData.inlineComponents)
    .map(([id, span]) => {
      const e = n.edges.find((e) => e.id === Number(id));
      return { ...span, ends: [point(n, e.from), point(n, e.to)].map((p) => p.map((v) => v.toFixed(6))).sort() };
    })
    .sort((a, b) => a.massKg - b.massKg);
}

test('Twin pump installation balances all five sheet cases at 17 supports, also after PCF exchange', (t) => {
  const original = station();
  const netWeight = reference(original, section).gravity[2];
  assert.ok(Math.abs(netWeight + 1.414669014) < 1e-8);
  const { pcf } = command({ command: 'exportPcf', network: original });
  const returned = command({ command: 'importPcf', content: pcf }).network;
  assert.deepEqual(components(returned), components(original));
  for (const network of [original, returned]) {
    const sheet = solve(network);
    assert.equal(network.edges.length, 45);
    assert.equal(sheet.supports.length, 17);
    assert.equal(components(network).length, 4);
    t.diagnostic(JSON.stringify(checkLoads(network, sheet, section)));
    if (network === original) {
      const lifted = sheet.supports.filter((s) => s.verticalSeat?.operating === 'open');
      assert.deepEqual(
        lifted.map((s) => s.nodeId),
        [10, 30],
      );
      assert.deepEqual(
        lifted.map((s) => s.verticalSeat.sustained),
        ['open', 'closed'],
      );
      for (const seat of lifted) {
        assert.ok(norm(load(sheet, seat.nodeId, 'OPE')) < 1e-8);
        assert.ok(seat.verticalSeat.operatingOpeningM > 0);
      }
      assert.ok(norm(load(sheet, 10, 'SUS')) < 1e-8);
      assert.ok(load(sheet, 30, 'SUS')[2] < -1);
      const gap = (s) => s.supports.find((p) => p.nodeId === 30).verticalSeat.operatingOpeningM;
      assert.ok(gap(sheet) - gap(solve(bare(network))) > 0.00025);
    }
  }
});

test('Consistent nodal loads recover both pump checks and discriminate double counting', () => {
  const n = station();
  const coupled = (network) => command({ command: 'solveCoupled', network }).stress;
  const actual = coupled(n);
  const ref = coupled(reference(n, section).equivalent);
  const doubled = coupled(reference(n, () => 0).equivalent);
  assert.ok([actual, ref, doubled].every((s) => s.converged && s.pumpChecks.length === 2));
  for (const p of actual.pumpChecks) {
    const ratio = (s) => s.pumpChecks.find((q) => q.edgeId === p.edgeId).table5;
    assert.equal(p.basis, 'table5');
    assert.ok(Math.abs(p.table5 - ratio(ref)) < 1e-7);
    assert.ok(Math.abs(p.table5 - ratio(doubled)) > 1e-4);
  }
});

// Retain original PCF supports. Report unstable systems separately without
// inventing an anchor or exposing source filenames and coordinates.
if (process.env.PCF_AUDIT_DIR)
  test('Full weighted PCF networks with restraints as imported, including defaults', (t) => {
    const root = process.env.PCF_AUDIT_DIR;
    const stats = { weighted: 0, unstable: 0, solved: 0, spans: 0, maxForce: 0, maxMoment: 0, maxLocal: 0 };
    const sensitivity = { solved: 0, spans: 0, maxForce: 0, maxMoment: 0, maxLocal: 0 };
    for (const name of readdirSync(root, { recursive: true }).filter((f) => /\.pcf$/i.test(f))) {
      const network = run({ command: 'importPcf', content: readFileSync(join(root, name), 'utf8') }).data?.network;
      const spans = Object.keys(network?.stressData?.inlineComponents ?? {}).length;
      if (!spans) continue;
      stats.weighted++;
      const r = run({ command: 'supportLoadSheet', network });
      if (
        r.status === 'error' &&
        /structure is a mechanism/.test(r.message) &&
        !network.nodes.some((n) => n.support.kind === 'anchor')
      ) {
        stats.unstable++;
        // Explicit sensitivity study only. Never treat these as received data.
        if (process.env.PCF_FIXED_ENDS === '1') {
          const fixed = structuredClone(network);
          for (const node of fixed.nodes) {
            const incident = fixed.edges.filter((e) => e.from === node.id || e.to === node.id);
            if (incident.length === 1 && node.support.kind === 'free') node.support = { kind: 'anchor' };
          }
          const result = checkLoads(fixed, solve(fixed), pipe_metal_area_m2);
          for (const key of Object.keys(result)) sensitivity[key] = Math.max(sensitivity[key], result[key]);
          sensitivity.solved++;
          sensitivity.spans += spans;
        }
        continue;
      }
      assert.ok(r.data?.converged);
      const result = checkLoads(network, r.data, pipe_metal_area_m2);
      for (const key of Object.keys(result)) stats[key] = Math.max(stats[key], result[key]);
      stats.solved++;
      stats.spans += spans;
    }
    t.diagnostic(JSON.stringify(stats));
    if (process.env.PCF_FIXED_ENDS === '1')
      t.diagnostic('Synthetic terminal anchors ' + JSON.stringify(sensitivity));
    assert.ok(stats.solved > 0);
  });
