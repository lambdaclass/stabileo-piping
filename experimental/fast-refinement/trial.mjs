#!/usr/bin/env node
// Fast-load refinement trial: reruns the existing `core10_dynamics diagnose` binary on the
// synthetic header over several output grids and Ritz bases, then compares the same pulse at
// three durations. Research only. It changes no solver, default or tolerance.
//
//   node experimental/fast-refinement/trial.mjs [--bin PATH] [--out DIR] [--reuse]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Fixed before the first run. Thresholds are the Core 11 ones, not fitted here. */
export const PROTOCOL = Object.freeze({
  case: 'header',
  divisions: 8,
  retained: 128,
  blocks: [32, 64, 128],
  substeps: 4,
  grids: [2400, 4800, 9600],
  rejectedGrids: [1200],
  durationS: 1.2,
  relative: 0.05,
  floor: 1e-6,
});

/** Same two-channel pulse, time axis scaled. From `header_case` in core10_dynamics.rs. */
export const FAMILY = Object.freeze([
  { history: 'slow', role: 'control', scale: 4, loadedS: 0.6, fastestRampS: 0.08 },
  { history: 'original', role: 'load', scale: 1, loadedS: 0.15, fastestRampS: 0.02 },
  { history: 'fast', role: 'load', scale: 0.1, loadedS: 0.015, fastestRampS: 0.002 },
]);

const COMPONENTS = [
  ['force', 'forceKn', 'kN'],
  ['moment', 'momentKnm', 'kN·m'],
];
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const fail = (message) => {
  throw new Error(message);
};
const integrationName = (i) => (i.kind === 'newmark' ? `newmark/${i.substeps}` : i.kind);

/** One row per grid, basis, integration, history, support and vector. */
export function flatten(report) {
  for (const key of ['case', 'divisions', 'retained', 'steps', 'substeps', 'configs', 'records'])
    if (report?.[key] === undefined) fail(`report lacks "${key}"`);
  if (!Number.isInteger(report.steps) || report.steps < 1) fail('steps must be a positive integer');
  const rows = [];
  for (const config of report.configs) {
    for (const h of config.histories) {
      const integration = integrationName(h.integration);
      h.truth.anchors.forEach((truth, i) => {
        const decision = h.anchors[i];
        if (decision?.nodeId !== truth.nodeId) fail(`support order differs in ${h.history}`);
        for (const [component, field, unit] of COMPONENTS) {
          const t = truth[field];
          const d = decision[component];
          if (![t.peak, t.difference, t.percent].every(finite) || t.peak < 0 || t.difference < 0)
            fail(`non-finite or negative ${component} at N${truth.nodeId}, ${h.history}`);
          if (typeof d?.review !== 'boolean' || typeof d?.estimate !== 'boolean')
            fail(`missing decision for ${component} at N${truth.nodeId}, ${h.history}`);
          rows.push({
            steps: report.steps,
            blocks: config.blocks,
            integration,
            history: h.history,
            node: truth.nodeId,
            component,
            unit,
            peak: t.peak,
            difference: t.difference,
            percent: t.percent,
            exceeds: t.sensitive === true,
            review: d.review,
            estimate: d.estimate,
            nested: d.nested === true,
            forward: d.forward === true,
          });
        }
      });
    }
  }
  if (rows.length !== report.records.length)
    fail(`${rows.length} support checks but ${report.records.length} flat records`);
  const flat = new Map(
    report.records.map((r) => [
      [r.blocks, r.integration, r.history, r.node, r.component].join('|'),
      r,
    ]),
  );
  for (const row of rows) {
    const r = flat.get([row.blocks, row.integration, row.history, row.node, row.component].join('|'));
    if (!r) fail(`no flat record for ${row.history} N${row.node} ${row.component}`);
    if (r.trueFlag !== row.exceeds || r.reviewFlag !== row.review)
      fail(`flat record disagrees for ${row.history} N${row.node} ${row.component}`);
  }
  return rows;
}

const exceeds = (difference, peak, p) => difference > Math.max(p.relative * peak, p.floor);
const outcome = (truth, flag) =>
  truth ? (flag ? 'caught' : 'missed') : flag ? 'falseAlarms' : 'quiet';
const keyOf = (r) => [r.blocks, r.integration, r.history, r.node, r.component].join('|');

function tally(rows, detector) {
  const out = { caught: 0, missed: 0, falseAlarms: 0, quiet: 0 };
  for (const r of rows) out[outcome(r.exceeds, r[detector])] += 1;
  return out;
}

/** Compares reports that differ only in the output grid. */
export function analyze(reports, protocol = PROTOCOL) {
  if (!Array.isArray(reports) || reports.length < 2) fail('need at least two output grids');
  const first = reports[0];
  for (const r of reports)
    for (const key of ['case', 'divisions', 'retained', 'substeps'])
      if (r[key] !== first[key]) fail(`reports differ in "${key}"`);
  const steps = reports.map((r) => r.steps);
  if (new Set(steps).size !== steps.length) fail('duplicate output grid');
  const sorted = [...reports].sort((a, b) => a.steps - b.steps);
  const grids = sorted.map((r) => ({
    steps: r.steps,
    sampleMs: (1000 * protocol.durationS) / r.steps,
    newmarkStepMs: (1000 * protocol.durationS) / r.steps / r.substeps,
  }));
  const perGrid = sorted.map(flatten);
  const fine = new Map(perGrid.at(-1).map((r) => [keyOf(r), r]));
  for (const rows of perGrid) {
    if (rows.length !== fine.size) fail('grids hold different support checks');
    for (const r of rows) if (!fine.has(keyOf(r))) fail(`check ${keyOf(r)} missing on the finest grid`);
  }
  const histories = [...new Set(perGrid[0].map((r) => r.history))];
  for (const f of FAMILY)
    if (first.case === 'header' && !histories.includes(f.history)) fail(`history "${f.history}" missing`);

  const detection = [];
  const escapes = [];
  const sampling = [];
  const unstable = [];
  perGrid.forEach((rows, g) => {
    const isFinest = g === perGrid.length - 1;
    for (const history of histories) {
      const subset = rows.filter((r) => r.history === history);
      const worst = (component) =>
        subset
          .filter((r) => r.component === component)
          .reduce((a, r) => (r.difference > a.difference ? r : a));
      const peakOf = ({ blocks, integration, node, component, unit, difference, percent, peak }) => ({
        blocks, integration, node, component, unit, difference, percent, peak,
      });
      detection.push({
        steps: grids[g].steps,
        history,
        checks: subset.length,
        review: tally(subset, 'review'),
        estimate: tally(subset, 'estimate'),
        worstForce: peakOf(worst('force')),
        worstMoment: peakOf(worst('moment')),
      });
      // Reference peaks do not depend on basis or integration: take one analytical basis.
      const reference = subset.filter(
        (r) => r.blocks === subset[0].blocks && r.integration === 'analytical',
      );
      for (const r of reference) {
        const finest = fine.get(keyOf(r));
        const shortfall = finest.peak - r.peak;
        sampling.push({
          steps: r.steps,
          history,
          node: r.node,
          component: r.component,
          unit: r.unit,
          peak: r.peak,
          finestPeak: finest.peak,
          shortfall,
          percent: finest.peak > 0 ? (100 * shortfall) / finest.peak : 0,
          flagged: !isFinest && exceeds(Math.abs(shortfall), finest.peak, protocol),
        });
      }
    }
    for (const r of rows) {
      if (r.exceeds && !r.review) escapes.push({ kind: 'missedByReview', ...r });
      const finest = fine.get(keyOf(r));
      if (!isFinest && finest.exceeds !== r.exceeds)
        unstable.push({
          kind: finest.exceeds ? 'exceedsOnlyWhenRefined' : 'exceedsOnlyWhenCoarse',
          steps: r.steps,
          blocks: r.blocks,
          integration: r.integration,
          history: r.history,
          node: r.node,
          component: r.component,
          unit: r.unit,
          percent: r.percent,
          finestPercent: finest.percent,
          difference: r.difference,
          finestDifference: finest.difference,
          reviewedHere: r.review,
        });
    }
  });
  const samplingSummary = [];
  for (const g of grids.slice(0, -1))
    for (const history of histories) {
      const subset = sampling.filter((s) => s.steps === g.steps && s.history === history);
      const worst = subset.reduce((a, s) => (Math.abs(s.percent) > Math.abs(a.percent) ? s : a));
      samplingSummary.push({
        steps: g.steps,
        history,
        checks: subset.length,
        flagged: subset.filter((s) => s.flagged).length,
        worst,
      });
    }
  return {
    protocol: { ...protocol, case: first.case, divisions: first.divisions, retained: first.retained, substeps: first.substeps },
    family: FAMILY,
    grids,
    histories,
    detection,
    samplingSummary,
    sampling,
    unstable,
    escapes,
  };
}

const fmt = (x, d = 3) => x.toFixed(d);
const triple = (t) => `${t.caught}/${t.missed}/${t.falseAlarms}`;

export function render(result) {
  const lines = [];
  const label = (h) => {
    const f = result.family.find((x) => x.history === h);
    return f ? `${h} (${1000 * f.loadedS} ms)` : h;
  };
  lines.push('| History | Samples | Exceed | review | estimate | Worst force error | Worst moment error |');
  lines.push('| --- | ---: | ---: | ---: | ---: | --- | --- |');
  for (const d of result.detection) {
    const w = (x) => `${fmt(x.difference, 4)} ${x.unit} (${fmt(x.percent, 2)}%) N${x.node}, b=${x.blocks}`;
    lines.push(
      `| ${label(d.history)} | ${d.steps} | ${d.review.caught + d.review.missed}/${d.checks} | ${triple(d.review)} | ${triple(d.estimate)} | ${w(d.worstForce)} | ${w(d.worstMoment)} |`,
    );
  }
  lines.push('');
  lines.push('| History | Samples | Peaks off by more than 5% | Largest change of a reference peak |');
  lines.push('| --- | ---: | ---: | --- |');
  for (const s of result.samplingSummary) {
    const w = s.worst;
    lines.push(
      `| ${label(s.history)} | ${s.steps} | ${s.flagged}/${s.checks} | ${fmt(w.shortfall, 5)} ${w.unit} (${fmt(w.percent, 3)}%) N${w.node} ${w.component}, ${fmt(w.peak, 4)} vs ${fmt(w.finestPeak, 4)} |`,
    );
  }
  lines.push('');
  const count = (f) => result.unstable.filter(f).length;
  lines.push(
    `Checks whose 5% verdict changes with the grid: ${result.unstable.length} (` +
      `${count((u) => u.kind === 'exceedsOnlyWhenCoarse')} only when coarse, ` +
      `${count((u) => u.kind === 'exceedsOnlyWhenRefined')} only when refined, ` +
      `${count((u) => !u.reviewedHere)} not flagged by review, ` +
      `${count((u) => u.integration !== 'analytical')} Newmark)`,
  );
  const largest = [...result.unstable]
    .sort((a, b) => Math.abs(b.percent - b.finestPercent) - Math.abs(a.percent - a.finestPercent))
    .slice(0, 5);
  for (const u of largest)
    lines.push(
      `- ${u.kind}: ${u.history} N${u.node} ${u.component}, b=${u.blocks}, ${u.integration}, ${u.steps} samples ${fmt(u.difference, 4)} ${u.unit} (${fmt(u.percent, 2)}%) vs finest ${fmt(u.finestDifference, 4)} ${u.unit} (${fmt(u.finestPercent, 2)}%)`,
    );
  lines.push(`Exceedances not flagged by review: ${result.escapes.length}`);
  for (const e of result.escapes)
    lines.push(
      `- ${e.history} N${e.node} ${e.component}, b=${e.blocks}, ${e.integration}, ${e.steps} samples: ${fmt(e.difference, 5)} ${e.unit} (${fmt(e.percent, 3)}%)`,
    );
  return lines.join('\n');
}

function run(bin, args) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => resolve({ code: -1, stderr: String(e) }));
    child.on('close', (code) => resolve({ code, stderr: stderr.trim() }));
  });
}

export function diagnoseArgs(steps, json, p = PROTOCOL) {
  return [
    'diagnose', p.case, String(p.divisions), String(p.retained), String(steps),
    '--blocks', p.blocks.join(','), '--substeps', String(p.substeps), '--json', json,
  ];
}

async function main(argv) {
  const option = (name, fallback) => {
    const i = argv.indexOf(name);
    return i < 0 ? fallback : argv[i + 1];
  };
  const bin = option('--bin', 'target/release/examples/core10_dynamics');
  const out = option('--out', 'target/tmp/fast-refinement');
  const reuse = argv.includes('--reuse');
  mkdirSync(out, { recursive: true });
  const path = (steps) => join(out, `${PROTOCOL.case}-${steps}.json`);
  const rejected = [];
  if (!reuse) {
    if (!existsSync(bin)) fail(`engine binary not found at ${bin}`);
    const jobs = [...PROTOCOL.grids, ...PROTOCOL.rejectedGrids].map(async (steps) => {
      const r = await run(bin, diagnoseArgs(steps, path(steps)));
      const expectedFailure = PROTOCOL.rejectedGrids.includes(steps);
      if (expectedFailure) rejected.push({ steps, code: r.code, stderr: r.stderr });
      else if (r.code !== 0) fail(`grid ${steps} failed: ${r.stderr}`);
    });
    await Promise.all(jobs);
  }
  const reports = PROTOCOL.grids.map((steps) => JSON.parse(readFileSync(path(steps), 'utf8')));
  const result = { ...analyze(reports), rejected };
  writeFileSync(join(out, 'summary.json'), JSON.stringify(result, null, 1));
  console.log(render(result));
  for (const r of rejected)
    console.log(`Grid ${r.steps}: engine exit ${r.code}${r.stderr ? `, ${r.stderr}` : ''}`);
  console.log(`Summary written to ${join(out, 'summary.json')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
