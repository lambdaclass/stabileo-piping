#!/usr/bin/env node
// Compare subsets of actual support rows, then check the original sampling
// against nested midpoints of the same complete analytical modal solution.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { PROTOCOL } from './trial.mjs';

export const binary = process.env.CORE10_DYNAMICS_BIN ??
  fileURLToPath(new URL('../../target/release/examples/core10_dynamics', import.meta.url));
const cases = ['ring', 'ladder', 'fork'];
const strides = [2, 3, 4, 8];
const nodes = [7, 8, 9];
const steps = 2400;
const dt = 1.2 / steps;
const quantities = [
  { key: 'forceKn', unit: 'kN', offset: 0 },
  { key: 'momentKnm', unit: 'kN·m', offset: 3 },
];

function check(condition, message) {
  if (!condition) throw Error(message);
}

// This tolerance compares two implementations of the norm, never the review flag.
const samePeak = (x, y) => Number.isFinite(x) && Number.isFinite(y) &&
  Math.abs(x - y) <= 1e-12 * Math.max(x, y);

export function loss(peak, retained) {
  check(Number.isFinite(peak) && peak >= 0 && Number.isFinite(retained) && retained >= 0 &&
    (peak >= retained || samePeak(peak, retained)), 'invalid or decreasing nested peak');
  const difference = Math.max(0, peak - retained);
  return {
    difference, percent: peak ? 100 * (difference / peak) : 0,
    flagged: difference > Math.max(PROTOCOL.relative * peak, PROTOCOL.floor),
  };
}

// Each row holds all six simultaneous components at one support. Never take
// a component from another instant. The first tied sample wins throughout.
export function sample(rows, stride) {
  check(Array.isArray(rows) && Number.isSafeInteger(stride) && stride > 0 &&
    rows.length > 0 && rows.length % stride === 0, 'need complete strides');
  for (const v of rows)
    check(Array.isArray(v) && v.length === 6 && v.every(Number.isFinite), 'invalid reaction row');
  const blockRows = new Set();
  const results = quantities.map(({ key, offset, unit }) => {
    const norms = rows.map(v => {
      const value = Math.hypot(v[offset], v[offset + 1], v[offset + 2]);
      check(Number.isFinite(value), 'non-finite norm');
      return value;
    });
    const peak = indices => {
      const index = indices.reduce((a, b) => norms[b] > norms[a] ? b : a);
      return { index, timeS: (index + 0.5) * dt, value: norms[index], row: rows[index] };
    };
    const indices = rows.map((_, i) => i);
    const full = peak(indices);
    const phases = Array.from({ length: stride }, (_, phase) => {
      const kept = peak(indices.filter(i => i % stride === phase));
      return { phase, kept, ...loss(full.value, kept.value) };
    });
    for (let i = 0; i < rows.length; i += stride)
      blockRows.add(peak(indices.slice(i, i + stride)).index);
    return { key, unit, full, phases };
  });
  // Retain both vector maxima per block, deleting duplicates and preserving time order.
  const selected = [...blockRows].sort((a, b) => a - b);
  for (const result of results)
    check(blockRows.has(result.full.index), 'block selection lost a sampled peak');
  return { results, selected };
}

// In study output "peak" is the COMPLETE reference norm, independent of the
// candidate. "timeS" locates the largest candidate error, never the peak.
function reference(report, name, count) {
  check(report.case === name && report.divisions === 6 && report.retained === 24 &&
    report.steps === count && report.blocks === 8 && report.substeps === 4, 'wrong study configuration');
  const rows = report.rows.filter(r => r.basis === 'retained' && r.integration.kind === 'analytical');
  check(rows.length === 12 && new Set(rows.map(r => r.history)).size === 12, 'missing or repeated study history');
  for (const r of rows)
    check(isDeepStrictEqual(r.anchors.map(a => a.nodeId), nodes), 'wrong study anchors');
  return new Map(rows.map(r => [r.history, r.anchors]));
}

export function compare(raw, coarse, fine) {
  const name = raw.case;
  check(cases.includes(name) && raw.steps === steps && raw.durationS === 1.2 && raw.damping === 0.035 &&
    raw.histories.length === 12, 'wrong validation run');
  const base = reference(coarse, name, steps);
  const nested = reference(fine, name, 3 * steps);
  check(raw.omega.length === coarse.complete.freeDofs && raw.omega.every(w => Number.isFinite(w) && w > 0) &&
    samePeak(raw.omega.at(-1) / (2 * Math.PI), coarse.complete.highestHz) &&
    isDeepStrictEqual(coarse.complete, fine.complete), 'inconsistent modal diagnostics');
  const rows = [];
  for (const [k, h] of raw.histories.entries()) {
    const id = (name === 'ring' ? 'r' : 'h') + String(k + 1).padStart(2, '0');
    check(h.name === id && base.has(id) && nested.has(id), 'mismatched histories');
    check(isDeepStrictEqual(h.nodes, nodes) && h.values.length === steps * nodes.length,
      'wrong support order or incomplete history');
    for (const [slot, node] of nodes.entries()) {
      const values = Array.from({ length: steps }, (_, i) => h.values[i * nodes.length + slot]);
      const byStride = strides.map(stride => sample(values, stride));
      for (const [q, { key, unit, offset }] of quantities.entries()) {
        const { full } = byStride[0].results[q];
        const anchor = base.get(id)[slot][key];
        const i = Math.round(anchor.timeS / dt - 0.5);
        check(samePeak(full.value, anchor.peak) && anchor.timeS === (i + 0.5) * dt &&
          isDeepStrictEqual(values[i]?.slice(offset, offset + 3), anchor.reference),
          'validation history disagrees with reference');
        const finerPeak = nested.get(id)[slot][key].peak;
        const sampling = byStride.map(({ selected, results }, s) => ({
          stride: strides[s], blockRows: selected.length, phases: results[q].phases,
        }));
        rows.push({
          model: name, history: id, node, key, unit, full, sampling,
          nested: { finerPeak, ...loss(finerPeak, full.value) },
        });
      }
    }
  }
  return { model: name, complete: coarse.complete, warnings: coarse.warnings, rows };
}

export function summarize(rows) {
  const missed = rows.filter(r => r.nested.flagged);
  const decimation = strides.map((stride, s) => {
    const phases = rows.flatMap(r => r.sampling[s].phases);
    const flagged = rows.filter(r => r.sampling[s].phases.some(p => p.flagged));
    const worst = phases.reduce((a, b) => b.percent > a.percent ? b : a);
    const { model, history, node, key, unit, full } = rows.find(r => r.sampling[s].phases.includes(worst));
    const both = flagged.filter(r => r.nested.flagged).length;
    return {
      stride, phaseChecks: phases.length, phaseLosses: phases.filter(p => p.flagged).length,
      affectedSeries: flagged.length, both, nestedOnly: missed.length - both,
      decimationOnly: flagged.length - both, worst: { model, history, node, key, unit, full, ...worst },
    };
  });
  // F and M share the same selected block rows, so count each support just once.
  const supports = rows.filter(r => r.key === 'forceKn');
  const blockSelection = strides.map((stride, i) => {
    const counts = supports.map(r => r.sampling[i].blockRows);
    return { stride, min: Math.min(...counts), max: Math.max(...counts), total: counts.reduce((a, b) => a + b, 0) };
  });
  const trains = ['h07', 'h08', 'h09'].flatMap(history => {
    const subset = rows.filter(r => r.history === history);
    if (!subset.length) return [];
    const phases = subset.flatMap(r => r.sampling[0].phases);
    return { history, phaseChecks: phases.length, phaseLosses: phases.filter(p => p.flagged).length,
      worstPercent: Math.max(...phases.map(p => p.percent)),
      nestedWorstPercent: Math.max(...subset.map(r => r.nested.percent)) };
  });
  return { series: rows.length, decimation, blockSelection, trains,
    nestedLosses: missed.map(({ sampling, ...rest }) => rest) };
}

export function readCase(name, bin = binary) {
  check(cases.includes(name), 'unknown synthetic model');
  const dir = mkdtempSync(join(tmpdir(), 'peak-sampling-'));
  try {
    function read(count) {
      const file = join(dir, (count ?? 'validation') + '.json');
      const args = count ? [name, '6', '24', '8', String(count), '--substeps', '4', '--json', file]
        : [name + '-validation', file];
      const result = spawnSync(bin, args, { encoding: 'utf8' });
      if (result.error) throw result.error;
      check(result.status === 0, result.stderr || 'engine failed');
      return JSON.parse(readFileSync(file, 'utf8'));
    }
    return [read(), read(steps), read(3 * steps)];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({ options: { json: { type: 'boolean' }, bin: { type: 'string', default: binary } } });
  const sha256 = createHash('sha256').update(readFileSync(values.bin)).digest('hex');
  const results = cases.map(name => compare(...readCase(name, values.bin)));
  const summary = summarize(results.flatMap(r => r.rows));
  const protocol = { sha256, steps, nestedSteps: 3 * steps, dtS: dt, damping: 0.035,
    relative: PROTOCOL.relative, floor: PROTOCOL.floor, rowOrder: ['Fx', 'Fy', 'Fz', 'Mx', 'My', 'Mz'] };
  console.log(JSON.stringify({ protocol, summary, ...(values.json && { results }) }, null, 2));
}
