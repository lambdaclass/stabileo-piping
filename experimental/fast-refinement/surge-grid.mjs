#!/usr/bin/env node
// Surge grid control: reruns one Water Hammer case on the built WASM at several `minReaches`
// and states which peaks can be contrasted between grids without interpolating any history.
// Research only. It changes no solver, default or tolerance, and shares no code with the web UI.
//
//   node experimental/fast-refinement/surge-grid.mjs [--case NAME] [--json]
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Fixed before the first run. The 5 % threshold is the Core 11 one, not fitted here. */
export const PROTOCOL = Object.freeze({
  example: 'pump-to-vessel',
  valveEdge: 11,
  minReaches: [4, 8, 16],
  durationS: 0.2,
  modes: 8,
  damping: 0.03,
  dynamicLoadFactor: 0,
  probes: [10, 11, 13],
  samples: 100,
  relative: 0.05,
  /** Peaks below this fraction of the largest reference peak of their kind are not judged. */
  negligible: 1e-3,
});

/** Same valve and window; only the closure time differs. */
export const CASES = Object.freeze([
  { name: 'main', role: 'load', closureTimeS: 0.05 },
  { name: 'noSeparation', role: 'control', closureTimeS: 0.22 },
  { name: 'fastPulse', role: 'load', closureTimeS: 0.005 },
]);

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const fail = (message) => {
  throw new Error(message);
};
const norm = (v) => Math.hypot(...v);
/** Absorbs the roundoff of `k·dt` against the requested duration, far below any time step. */
const TIME_EPS = 1e-12;
const within = (t, horizonS) => t <= horizonS * (1 + TIME_EPS);

/** The grid a surge result was solved on, as the solver reports it. */
export function gridOf(data) {
  for (const key of ['timeStepS', 'steps', 'durationS', 'maxWaveSpeedAdjustment', 'pipes', 'historyTimesS'])
    if (data?.[key] === undefined) fail(`surge result lacks "${key}"`);
  const { timeStepS: dtS, steps, durationS: requestedS } = data;
  if (!finite(dtS) || dtS <= 0 || !Number.isInteger(steps) || steps < 1 || !finite(requestedS))
    fail('time step, steps and duration must be positive and finite');
  const endS = steps * dtS;
  if (endS < requestedS * (1 - TIME_EPS)) fail('the run ends before the requested duration');
  const reaches = data.pipes.map((p) => p.reaches);
  const times = data.structuralHistory?.timesS;
  if (times && times.length !== steps + 1) fail('structural history is not sampled at every step');
  return {
    dtS,
    steps,
    requestedS,
    endS,
    overshootS: endS - requestedS,
    waveSpeedAdjustment: data.maxWaveSpeedAdjustment,
    minPipeReaches: Math.min(...reaches),
    totalReaches: reaches.reduce((a, b) => a + b, 0),
    headSamples: data.historyTimesS.length,
    headSampleS: data.historyTimesS.length > 1 ? data.historyTimesS[1] - data.historyTimesS[0] : null,
    separation: data.columnSeparation
      ? { edgeId: data.columnSeparation.edgeId, timeS: data.columnSeparation.timeS }
      : null,
    cavityCollapses: data.cavities?.collapses ?? 0,
  };
}

/** True when every sample instant of the coarse grid is also one of the fine grid. */
export function nested(coarseDtS, fineDtS) {
  const ratio = coarseDtS / fineDtS;
  return ratio >= 1 && Math.abs(ratio - Math.round(ratio)) < 1e-9;
}

/**
 * The window every run covers: the requested duration. Each run ends up to one of its own
 * steps later (`steps = ceil(duration/dt)`), so the tails differ and are left out.
 */
export function commonHorizon(grids) {
  if (!Array.isArray(grids) || grids.length < 2) fail('need at least two grids');
  const horizonS = grids[0].requestedS;
  for (const g of grids) if (g.requestedS !== horizonS) fail('runs request different durations');
  const sorted = [...grids].sort((a, b) => b.dtS - a.dtS);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].dtS === sorted[i - 1].dtS) fail('two runs share a time step: the grid did not change');
  return {
    horizonS,
    runs: grids.map((g) => {
      const lastStep = Math.min(g.steps, Math.floor((horizonS * (1 + TIME_EPS)) / g.dtS));
      return { dtS: g.dtS, lastStep, coveredS: lastStep * g.dtS, uncoveredS: horizonS - lastStep * g.dtS, tailSteps: g.steps - lastStep };
    }),
    sharedInstants: sorted.slice(1).every((g) => nested(sorted[0].dtS, g.dtS)) ? 'nested' : 'onlyStart',
  };
}

const AXES = ['x', 'y', 'z'];

/**
 * One row per peak. Stamped peaks carry the solver's own instant and are `inside` only when
 * that instant is within the horizon. Series peaks are recomputed here over the samples
 * within the horizon, so they are always inside.
 */
export function peaksOf(data, horizonS) {
  const rows = [];
  const stamped = (kind, id, unit, value, timeS) => {
    if (!finite(value) || !finite(timeS) || value < 0) fail(`non-finite or negative ${kind} peak at ${id}`);
    rows.push({ key: `${kind}|${id}`, kind, id, unit, source: 'stamped', value, timeS, inside: within(timeS, horizonS) });
  };
  for (const leg of data.legs ?? [])
    stamped('legForce', `N${leg.startNode}-N${leg.endNode}`, 'N', Math.abs(leg.peakForceN), leg.timeOfPeakS);
  for (const node of data.nodes ?? []) stamped('nodePressure', `N${node.nodeId}`, 'Pa', node.maxPressurePa, node.timeOfMaxS);
  const s = data.structuralHistory;
  if (!s) return rows;
  for (const p of s.supportPeaks ?? []) stamped('supportForce', `N${p.nodeId}`, 'kN', norm(p.forceKn), p.timeS);
  for (const p of s.supportMomentPeaks ?? []) stamped('supportMoment', `N${p.nodeId}`, 'kN·m', norm(p.momentKnm), p.timeS);
  const times = s.timesS;
  const series = (kind, id, unit, at, length) => {
    if (length !== times.length) fail(`${kind} series at ${id} does not match the time axis`);
    let value = 0;
    let timeS = times[0];
    for (let i = 0; i < length && within(times[i], horizonS); i++) {
      const v = Math.abs(at(i));
      if (!finite(v)) fail(`non-finite ${kind} sample at ${id}`);
      if (v > value) [value, timeS] = [v, times[i]];
    }
    rows.push({ key: `${kind}|${id}`, kind, id, unit, source: 'series', value, timeS, inside: true });
  };
  for (const probe of s.probeMotion ?? [])
    AXES.forEach((axis, k) =>
      series('probeTranslation', `N${probe.nodeId}.${axis}`, 'm', (i) => probe.translationM[i][k], probe.translationM.length),
    );
  if (s.maxDisplacementM) series('maxDisplacement', 'model', 'm', (i) => s.maxDisplacementM[i], s.maxDisplacementM.length);
  if (s.governingRatio) series('stressRatio', 'model', '-', (i) => s.governingRatio[i], s.governingRatio.length);
  return rows;
}

/**
 * Contrasts each coarser grid with the finest one, peak by peak.
 * `runs` are `{ minReaches, data }`. A peak is judged only when every grid holds it inside the
 * horizon and the grids agree on column separation; otherwise the row says why not.
 */
export function compare(runs, protocol = PROTOCOL) {
  if (!Array.isArray(runs) || runs.length < 2) fail('need at least two runs');
  const withGrid = runs.map((r) => ({ ...r, grid: gridOf(r.data) })).sort((a, b) => b.grid.dtS - a.grid.dtS);
  const horizon = commonHorizon(withGrid.map((r) => r.grid));
  const regimes = new Set(withGrid.map((r) => (r.grid.separation ? `edge ${r.grid.separation.edgeId}` : 'none')));
  const sameRegime = regimes.size === 1;
  const perRun = withGrid.map((r) => new Map(peaksOf(r.data, horizon.horizonS).map((p) => [p.key, p])));
  const fine = perRun.at(-1);
  for (const rows of perRun) {
    if (rows.size !== fine.size) fail('grids hold different peaks');
    for (const key of rows.keys()) if (!fine.has(key)) fail(`peak ${key} missing on the finest grid`);
  }
  const scale = new Map();
  for (const p of fine.values()) scale.set(p.kind, Math.max(scale.get(p.kind) ?? 0, p.value));
  const coarsestDtS = withGrid[0].grid.dtS;
  const rows = [...fine.values()].map((ref) => {
    const cells = perRun.map((rows, i) => {
      const p = rows.get(ref.key);
      const difference = Math.abs(p.value - ref.value);
      return {
        minReaches: withGrid[i].minReaches,
        value: p.value,
        timeS: p.timeS,
        inside: p.inside,
        difference,
        percent: ref.value > 0 ? (100 * difference) / ref.value : 0,
        timeShiftS: Math.abs(p.timeS - ref.timeS),
      };
    });
    const status = !sameRegime
      ? 'regimeDiffers'
      : cells.some((c) => !c.inside)
        ? 'tailPeak'
        : ref.value <= protocol.negligible * scale.get(ref.kind)
          ? 'negligible'
          : 'comparable';
    const worst = cells.slice(0, -1).reduce((a, c) => (c.difference > a.difference ? c : a));
    return {
      key: ref.key,
      kind: ref.kind,
      id: ref.id,
      unit: ref.unit,
      source: ref.source,
      status,
      cells,
      worstPercent: worst.percent,
      exceeds: status === 'comparable' && worst.difference > protocol.relative * ref.value,
      // The same peak, not another cycle: its instant moves by less than two coarse steps.
      sameInstant: cells.every((c) => c.timeShiftS <= 2 * coarsestDtS),
    };
  });
  const count = (status) => rows.filter((r) => r.status === status).length;
  return {
    horizon,
    grids: withGrid.map((r) => ({ minReaches: r.minReaches, ...r.grid })),
    sameRegime,
    rows,
    summary: {
      comparable: count('comparable'),
      tailPeak: count('tailPeak'),
      negligible: count('negligible'),
      regimeDiffers: count('regimeDiffers'),
      exceed: rows.filter((r) => r.exceeds).length,
      movedInstant: rows.filter((r) => r.status === 'comparable' && !r.sameInstant).length,
    },
  };
}

const sig = (x, n = 4) => (x === 0 ? '0' : Number(x).toPrecision(n));

export function render(name, result) {
  const lines = [`## ${name}`, '', '| minReaches | dt (ms) | steps | end (s) | tail past horizon (ms) | last step inside (s) | min reaches | wave-speed adj. | separation | collapses |', '|---|---|---|---|---|---|---|---|---|---|'];
  result.grids.forEach((g, i) => {
    const h = result.horizon.runs[i];
    lines.push(
      `| ${g.minReaches} | ${sig(1000 * g.dtS)} | ${g.steps} | ${g.endS.toFixed(6)} | ${sig(1000 * g.overshootS, 3)} | ${h.coveredS.toFixed(6)} | ${g.minPipeReaches} | ${(100 * g.waveSpeedAdjustment).toFixed(2)} % | ${g.separation ? `E${g.separation.edgeId} @ ${g.separation.timeS.toFixed(5)} s` : 'none'} | ${g.cavityCollapses} |`,
    );
  });
  const s = result.summary;
  lines.push(
    '',
    `Horizon ${result.horizon.horizonS} s, shared sample instants: ${result.horizon.sharedInstants}. ` +
      `Peaks: ${s.comparable} comparable (${s.exceed} beyond ${100 * PROTOCOL.relative} %, ${s.movedInstant} at a different instant), ` +
      `${s.tailPeak} in a tail, ${s.negligible} negligible, ${s.regimeDiffers} with a different separation regime.`,
    '',
    `| peak | unit | status | ${result.grids.map((g) => `r=${g.minReaches}`).join(' | ')} | worst vs finest | same instant |`,
    `|---|---|---|${result.grids.map(() => '---').join('|')}|---|---|`,
  );
  for (const r of result.rows) {
    if (r.status === 'negligible') continue;
    lines.push(
      `| ${r.kind} ${r.id} | ${r.unit} | ${r.status}${r.exceeds ? ' ⚠' : ''} | ${r.cells.map((c) => `${sig(c.value)} @ ${c.timeS.toFixed(4)}`).join(' | ')} | ${r.worstPercent.toFixed(2)} % | ${r.sameInstant ? 'yes' : 'no'} |`,
    );
  }
  return lines.join('\n');
}

/** The request the Water Hammer form sends for this protocol, built here on its own. */
export function request(network, closureTimeS, minReaches, protocol = PROTOCOL) {
  return {
    command: 'analyzeSurge',
    network,
    event: { kind: 'valveClosure', edgeId: protocol.valveEdge, closureTimeS, startTimeS: 0, exponent: 1 },
    options: {
      minReaches,
      durationS: protocol.durationS,
      maxHistoryPoints: protocol.samples,
      demandModel: 'orifice',
      historyNodes: protocol.probes,
      recordWaveProfile: false,
    },
    stress: {
      dynamicLoadFactor: protocol.dynamicLoadFactor,
      timeHistory: true,
      recordProbeMotion: true,
      modes: protocol.modes,
      damping: protocol.damping,
      dampers: [],
    },
  };
}

async function main(argv) {
  const only = argv.includes('--case') ? argv[argv.indexOf('--case') + 1] : null;
  const wasm = await import('../../web/src/wasm/piping_wasm.js');
  wasm.initSync({ module: readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm', import.meta.url)) });
  const run = (command) => {
    const response = JSON.parse(wasm.execute_command_json(JSON.stringify(command)));
    if (response.status !== 'ok') fail(response.message ?? 'command failed');
    return response.data;
  };
  const network = run({ command: 'loadExample', name: PROTOCOL.example });
  const cases = CASES.filter((c) => !only || c.name === only);
  if (cases.length === 0) fail(`unknown case "${only}"`);
  const out = {};
  for (const c of cases) {
    const runs = PROTOCOL.minReaches.map((minReaches) => ({ minReaches, data: run(request(network, c.closureTimeS, minReaches)) }));
    out[c.name] = { ...c, ...compare(runs) };
  }
  if (argv.includes('--json')) console.log(JSON.stringify({ protocol: PROTOCOL, cases: out }, null, 2));
  else for (const [name, result] of Object.entries(out)) console.log(render(`${name} (closure ${result.closureTimeS} s, ${result.role})`, result) + '\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
