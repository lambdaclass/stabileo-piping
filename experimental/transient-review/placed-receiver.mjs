// Placed-receiver probe: does a mapped review history ('piping-receiver-placement/v1',
// saved from the browser) reach Stabileo's native integrator as the review says?
//
//   node experimental/transient-review/placed-receiver.mjs <review.json> [--stabileo DIR] [--origin-only]
//
// The review JSON must sit next to the run.json and history.csv (onStructure,
// full export) saved from the same solve. Nothing else is read.
//
// This is a probe for the public synthetic portal only. It is not a bridge,
// writes no certificate and authorizes no transfer: the receiving node is a
// free node of a Stabileo test fixture, not a mapped pipe support.
//
// The native build is not reimplemented here. receiver-probe.mjs is run
// unchanged with --keep and its retained binary is reused, then deleted.
// Neither that script nor ../stabileo is modified.
//
// Origin is checked here, since no external verifier is run: the trio must
// share run, revision, event and edge, and the CSV rows must reproduce the
// on_pipe_sha256 of run.json. The mapping is then recomputed from the CSV,
// independently of web/src/receiver-placement.ts.
//
// Exit 0: every observation matched. Exit 1: an observation differs; read the
// report. Exit 2: refused (origin, limits) or could not run (toolchain, engine).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const originOnly = args.includes("--origin-only");
const stabileo = resolve(option("--stabileo") ?? join(here, "../../../stabileo"));
const reviewPath = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--stabileo");

let retained;
const cleanup = () => { if (retained) rmSync(retained, { recursive: true, force: true }); };
const stop = (key, message) => { cleanup(); console.log(JSON.stringify({ ran: false, [key]: message, transferAuthorized: false })); process.exit(2); };
const refuse = message => stop("refused", message);
const unavailable = message => stop("reason", message);
const need = (ok, message) => { if (!ok) refuse(message); };

// ---- 1. The saved trio and its origin ---------------------------------------
if (!reviewPath) refuse("usage: placed-receiver.mjs <review.json> [--stabileo DIR] [--origin-only]");
const dir = dirname(resolve(reviewPath));
const read = name => { try { return readFileSync(name, "utf8"); } catch { return refuse("cannot read " + name); } };
const json = name => { try { return JSON.parse(read(name)); } catch { return refuse("not JSON: " + name); } };
const review = json(resolve(reviewPath)), run = json(join(dir, "run.json")), csvText = read(join(dir, "history.csv"));

need(review && run && Array.isArray(review.components) && Array.isArray(run.support_histories), "invalid review or run");
need(review.format === "piping-receiver-placement/v1", "review format is " + review.format);
need(run.format === "piping-load-review/v1", "run format is " + run.format);
need(review.reviewOnly === true && review.transferApproved === false, "review is not marked review-only");
need(review.loadSide === "onStructure" && review.axes === "receiverXYZ" && review.scope === "dynamicOnly",
  "review is not onStructure, receiverXYZ, dynamicOnly");
need(["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"].join() === review.components?.join(), "unexpected components or units");
const a = review.assumptions ?? {};
need(a.start === "zeroRamp" && a.between === "linear" && a.end === "holdLast" && a.staticLoadsIncluded === false,
  "review assumes another start, interpolation, end or static content");
const trace = review.trace ?? {};
need(trace.run === run.run_id && trace.revision === run.network_sha256 && trace.event === run.event && trace.edge === run.event_edge_id,
  "review and run.json come from different solves");
const plain = typeof trace.condition === "string" && /^[\w.-]+$/.test(trace.condition);
need(plain && trace.condition === run.condition_id, "review and run.json name different conditions");
const support = review.support ?? {};
// Old records lack the submission. A partial new record cannot fall back to that format.
const receipts = run.support_histories;
const ids = receipts.map(r => r?.node_id);
need(!("support_history_error" in run) && new Set(ids).size === ids.length &&
  ids.every(id => Number.isSafeInteger(id) && id >= 0), "invalid or duplicate support receipts");
const hasSettings = ["settings", "requested_supports", "resolved"].some(k => k in run);
if (hasSettings) {
  const { event, options, stress } = run.settings ?? {};
  const probes = options?.historyNodes, requested = run.requested_supports;
  const grid = run.resolved;
  need(event?.kind === run.event && event.edgeId === run.event_edge_id &&
    stress?.timeHistory === true && stress.recordSupportHistory === true &&
    Array.isArray(probes) && probes.every(id => Number.isSafeInteger(id) && id >= 0) &&
    new Set(probes).size === probes.length && Array.isArray(requested) &&
    new Set(requested).size === requested.length && requested.length === ids.length &&
    requested.every(id => probes.includes(id) && ids.includes(id)), "incomplete or inconsistent support request");
  need(Number.isSafeInteger(grid?.steps) && grid.steps > 0 && grid.steps + 1 === run.timeline_samples &&
    Number.isFinite(grid.durationS) && grid.durationS > 0 && Number.isFinite(grid.timeStepS) && grid.timeStepS > 0 &&
    (options.durationS === undefined || options.durationS === grid.durationS) &&
    grid.steps === Math.max(1, Math.ceil(grid.durationS / grid.timeStepS)) &&
    grid.steps * grid.timeStepS === grid.lastSampleS, "inconsistent structural clock");
  need(Number.isSafeInteger(stress.modes) && Number.isSafeInteger(grid.retainedModes) &&
    grid.retainedModes > 0 && grid.retainedModes <= stress.modes && receipts.every(r => r.rows === grid.steps &&
      r.full_modes === grid.retainedModes && r.load_mode_check === receipts[0].load_mode_check &&
      typeof r.on_pipe_sha256 === "string" && /^[0-9a-f]{64}$/.test(r.on_pipe_sha256)),
    "inconsistent support settings");
}
const receipt = receipts.find(s => s.node_id === support.node_id);
need(receipt && ["rows", "full_modes", "load_mode_check", "on_pipe_sha256"].every(k => receipt[k] === support[k]),
  "support record differs from run.json");

const lines = csvText.split("\r\n");
need(lines.pop() === "", "history.csv does not end with CRLF");
const header = (lines.shift() ?? "").split(",");
need(new Set(header).size === header.length, "duplicate history column");
need(header.slice(0, 13).join() === "node_id,sample,time_s,fx_kn,fy_kn,fz_kn,mx_knm,my_knm,mz_knm,load_side,axes,scope,clock" &&
  header.slice(-5).join() === "run_id,network_sha256,condition_id,event,event_edge_id", "unexpected history.csv columns");
const col = name => header.indexOf(name);
need(lines.length === support.rows, "history.csv has " + lines.length + " rows, expected " + support.rows);
// Plant axes, onStructure: [time, Fx, Fy, Fz, Mx, My, Mz] in kN and kN·m.
const plant = lines.map((line, i) => {
  const c = line.split(",");
  // This probe deliberately accepts the simple, unquoted public fixture only.
  need(c.length === header.length && c.at(-3) === trace.condition, "unexpected columns or condition");
  need(c.slice(2, 9).every(v => /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v)), "missing or invalid numeric field");
  need(c[0] === String(support.node_id) && c[1] === String(i + 1), "history.csv row " + (i + 1) + " is another node or out of order");
  need(c.slice(9, 13).join() === "onStructure,plantXYZ,dynamicOnly,midpoint", "history.csv row " + (i + 1) + " is not onStructure, plantXYZ, dynamicOnly, midpoint");
  need(c[col("history_rows")] === String(support.rows) && c[col("export_rows")] === String(support.rows), "history.csv is not a full export");
  need(c.at(-5) === trace.run && c.at(-4) === trace.revision && c.at(-2) === trace.event && c.at(-1) === String(trace.edge),
    "history.csv row " + (i + 1) + " comes from a different solve");
  const v = c.slice(2, 9).map(Number);
  need(v.every(Number.isFinite), "history.csv row " + (i + 1) + " is not numeric");
  return v;
});
if (hasSettings) {
  const dt = run.resolved.timeStepS;
  need(plant.every(([t], i) => t === (i*dt + (i+1)*dt)/2), "history differs from structural clock");
  need(review.durationS === run.resolved.lastSampleS, "receiver uses a different structural duration");
}
// run.json retains the digest of the raw onPipe record. Each row has seven little-endian doubles.
const bytes = Buffer.alloc(plant.length * 56);
plant.forEach((v, i) => v.forEach((x, j) => bytes.writeDoubleLE(j ? -x || 0 : x, i * 56 + j * 8)));
need(createHash("sha256").update(bytes).digest("hex") === support.on_pipe_sha256, "history.csv does not reproduce on_pipe_sha256");

// ---- 2. Limits of this probe -------------------------------------------------
const { nodeId, rotationZDeg, receiverToSupportM: arm } = review.placement ?? {};
const { steps, stepS, durationS, samples } = review;
need(Number.isSafeInteger(nodeId) && nodeId > 0, "placement.nodeId is not a node number");
need(Number.isFinite(rotationZDeg) && Math.abs(rotationZDeg) <= 180, "rotation is outside −180° to 180°");
need(Array.isArray(arm) && arm.length === 3 && arm.every(Number.isFinite), "placement needs three finite offsets in m");
const MAX_STEPS = 200_000; // Stabileo dynamic_validation::MAX_TIME_STEPS
need(Number.isSafeInteger(steps) && steps >= 1 && steps <= MAX_STEPS, "steps must be 1 to " + MAX_STEPS);
need(Array.isArray(samples) && samples.length === plant.length && samples.every(s => Array.isArray(s) && s.length === 7 && s.every(Number.isFinite)),
  "samples are not " + plant.length + " rows of seven finite numbers");
need(samples.every((s, i) => s[0] - (i ? samples[i - 1][0] : 0) >= 1e-15), "sample times do not increase from zero");
need(Number.isFinite(durationS) && durationS > samples.at(-1)[0], "duration does not pass the last midpoint");

// ---- 3. Independent mapping from the CSV ------------------------------------
const close = (x, y, tol = 1e-12) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= tol * Math.max(1, Math.abs(x), Math.abs(y));
const sameVector = (x, y, tol) => x?.length === y?.length && x.every((v, i) => close(v, y[i], tol));
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
const theta = rotationZDeg * Math.PI / 180, cos = Math.cos(theta), sin = Math.sin(theta);
const rotate = ([x, y, z]) => [cos * x - sin * y, sin * x + cos * y, z];
// Same force at the receiving node, plus the couple of that force about it.
const mapped = plant.map(([t, fx, fy, fz, mx, my, mz]) => {
  const f = rotate([fx, fy, fz]), couple = cross(arm, f);
  return [t, ...f, ...rotate([mx, my, mz]).map((m, j) => m + couple[j])];
});
const mappingRows = samples.filter((s, i) => s[0] === plant[i][0] && sameVector(s.slice(1), mapped[i].slice(1))).length;

const labels = ["|F|", "|M|", "Fx", "Fy", "Fz", "Mx", "My", "Mz"];
function extreme(times, vectors, metric) {
  const measure = metric < 2 ? v => Math.hypot(...v.slice(metric * 3, metric * 3 + 3)) : v => v[metric - 2];
  const index = vectors.reduce((best, v, i) => Math.abs(measure(v)) > Math.abs(measure(vectors[best])) ? i : best, 0);
  return { timeS: times[index], value: measure(vectors[index]), components: vectors[index] };
}
const samePeak = (p, q) => !!q && close(p.timeS, q.timeS) && close(p.value, q.value) && sameVector(p.components, q.components);
const sampleTimes = samples.map(s => s[0]), sampleLoads = samples.map(s => s.slice(1));
const sourcePeaks = labels.map((_, i) => extreme(sampleTimes, sampleLoads, i));
const sourcePeakLabels = labels.filter((_, i) => !samePeak(sourcePeaks[i], review.metrics?.[i]?.source) || review.metrics[i].label !== labels[i]);

const origin = { run: trace.run, revision: trace.revision, event: trace.event, edge: trace.edge, supportNode: support.node_id,
  rows: plant.length, onPipeSha256: "reproduced from history.csv", conditionCompared: plain,
  externalVerifier: "not run; origin is checked by this script" };
const placement = { nodeId, rotationZDeg, receiverToSupportM: arm };
if (originOnly) {
  const changed = [...(mappingRows === samples.length ? [] : ["mappedRows"]), ...(sourcePeakLabels.length ? ["sourcePeaks"] : [])];
  console.log(JSON.stringify({ ran: true, native: false, origin, placement, mappedRows: mappingRows, sourcePeakDifferences: sourcePeakLabels,
    changed, transferAuthorized: false }, null, 2));
  process.exit(changed.length ? 1 : 0);
}

// ---- 4. The native receiver, built by receiver-probe.mjs --------------------
const fixture = join(stabileo, "engine/tests/fixtures/ex-3d-portal-frame-input.json");
if (!existsSync(fixture)) unavailable("no Stabileo portal fixture at " + fixture);
const solver = JSON.parse(readFileSync(fixture, "utf8"));
const supported = Object.values(solver.supports).map(s => s.nodeId);
need(Object.values(solver.nodes).some(n => n.id === nodeId), "node " + nodeId + " is not in the public portal");
need(!supported.includes(nodeId), "node " + nodeId + " is supported in the public portal");

const reference = spawnSync(process.execPath, [join(here, "receiver-probe.mjs"), "--stabileo", stabileo, "--keep"],
  { encoding: "utf8", maxBuffer: 1 << 28 });
retained = /^Retained native build: (.+)$/m.exec(reference.stderr ?? "")?.[1];
const binary = retained && join(retained, "target/debug/receiver_probe");
if (reference.status === 2 || reference.status === null || !binary || !existsSync(binary))
  unavailable("receiver-probe.mjs could not build the receiver: " + (reference.stdout || reference.stderr || "").slice(-400));

const record = load => ({ fx: load[0], fy: load[1], fz: load[2], mx: load[3], my: load[4], mz: load[5] });
const history = (loads, node = nodeId) => loads.map((load, i) => ({ time: sampleTimes[i], loads: [{ nodeId: node, ...record(load) }] }));
// The same forces with the couple of the lever arm removed, record by record.
const noCouple = sampleLoads.map(v => { const c = cross(arm, v); return [v[0], v[1], v[2], v[3] - c[0], v[4] - c[1], v[5] - c[2]]; });
const densities = Object.fromEntries(Object.keys(solver.materials).map(k => [k, 7850]));
const base = { solver, densities, timeStep: durationS / steps, nSteps: steps, dampingXi: 0.03 };
const cases = {
  placed: [{ ...base, forceHistory: history(sampleLoads) }, nodeId],
  withoutCouple: [{ ...base, forceHistory: history(noCouple) }, nodeId],
  tooManySteps: [{ ...base, nSteps: MAX_STEPS + 1, forceHistory: history(sampleLoads.slice(0, 1)) }, null],
  unknownNode: [{ ...base, nSteps: 1, forceHistory: history(sampleLoads.slice(0, 1), 999) }, null],
  supportedNode: [{ ...base, nSteps: 1, forceHistory: history(sampleLoads.slice(0, 1), supported[0]) }, supported[0]],
};
const native = spawnSync(binary, { input: JSON.stringify(Object.values(cases).map(([c, node]) => [JSON.stringify(c), node])),
  encoding: "utf8", maxBuffer: 1 << 29 });
cleanup();
if (native.status !== 0) unavailable("probe binary failed: " + (native.stderr ?? "").slice(-400));
const results = JSON.parse(native.stdout);
const out = Object.fromEntries(Object.keys(cases).map((k, i) => [k, results[i]]));

// ---- 5. Observations ---------------------------------------------------------
// What the review says the integrator receives: zero at t = 0, a ramp to the
// first record, straight lines between records, the last record held.
function expectedLoad(t) {
  const n = samples.length;
  if (t <= sampleTimes[0]) return sampleLoads[0].map(x => x * Math.max(t / sampleTimes[0], 0));
  if (t >= sampleTimes[n - 1]) return sampleLoads[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sampleTimes[mid] <= t) lo = mid; else hi = mid; }
  const fraction = (t - sampleTimes[lo]) / (sampleTimes[hi] - sampleTimes[lo]);
  return sampleLoads[lo].map((x, j) => x + fraction * (sampleLoads[hi][j] - x));
}
const placed = out.placed, bare = out.withoutCouple;
const t = placed.ok?.timeSteps ?? [], f = placed.f ?? [], g = bare.f ?? [];
const complete = t.length === steps + 1 && f.length === steps + 1 && g.length === steps + 1;
const count = test => complete ? t.reduce((n, time, k) => n + (test(time, k) ? 1 : 0), 0) : 0;
const clockSteps = count((time, k) => close(time, k * durationS / steps));
const loadSteps = count((time, k) => sameVector(f[k], expectedLoad(k * durationS / steps)));
// At every step the two runs differ by exactly r × F of the force received then.
const coupleSteps = count((_, k) => sameVector(f[k].slice(0, 3), g[k].slice(0, 3)) &&
  sameVector(f[k].slice(3).map((m, j) => m - g[k][3 + j]), cross(arm, f[k].slice(0, 3)), 1e-10));

const metrics = labels.map((label, i) => {
  const said = review.metrics?.[i] ?? {}, got = complete ? extreme(t, f, i) : null, p = sourcePeaks[i];
  const lossPercent = got && p.value !== 0 ? 100 * (1 - Math.abs(got.value) / Math.abs(p.value)) : null;
  const matches = !!got && samePeak(got, said.receiver) &&
    (lossPercent === null ? said.lossPercent === null : Math.abs(lossPercent - said.lossPercent) <= 1e-9);
  return { label, unit: said.unit, source: { timeS: p.timeS, value: p.value }, native: got && { timeS: got.timeS, value: got.value },
    lossPercent, reviewLossPercent: said.lossPercent, matches };
});

const DOF = ["ux", "uy", "uz", "rx", "ry", "rz"];
const at = r => r.ok?.nodeHistories.find(h => h.nodeId === nodeId);
const peakAbs = v => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const motion = at(placed), bareMotion = at(bare);
const peaks = h => h && Object.fromEntries(DOF.map(d => [d, peakAbs(h[d])]));
// Relative to the largest translation and the largest rotation separately,
// since m and rad are not comparable.
const relative = dofs => motion && bareMotion
  ? Math.max(...dofs.map(d => peakAbs(motion[d].map((x, i) => x - bareMotion[d][i])))) / Math.max(...dofs.map(d => peakAbs(motion[d])))
  : null;
const coupleEffect = { translation: relative(DOF.slice(0, 3)), rotation: relative(DOF.slice(3)) };
const couplePeakKnm = sampleLoads.reduce((peak, v) => Math.max(peak, Math.hypot(...cross(arm, v))), 0);

const observed = {
  referenceProbeUnchanged: reference.status === 0,
  mappedRows: mappingRows,
  sourcePeaksMatchReview: !sourcePeakLabels.length,
  sixFreeDofs: new Set(placed.indices ?? []).size === 6,
  stepMatchesReview: close(placed.dt, stepS) && close(stepS, durationS / steps),
  clockSteps, loadSteps, coupleSteps,
  startsAtZero: complete && f[0].every(x => x === 0),
  lastRecordHeld: complete && t.at(-1) > sampleTimes.at(-1) && sameVector(f.at(-1), sampleLoads.at(-1)),
  receivedPeaksMatchReview: metrics.every(m => m.matches),
  coupleChangesResponse: couplePeakKnm > 0 ? coupleEffect.translation > 0 || coupleEffect.rotation > 0 : null,
  tooManyStepsRejected: /n_steps must be <=/.test(out.tooManySteps.error ?? ""),
  unknownNodeRejected: /does not exist/.test(out.unknownNode.error ?? ""),
  supportedNodeRefusedByProbe: /six free DOFs/.test(out.supportedNode.error ?? ""),
};
const expected = { referenceProbeUnchanged: true, mappedRows: samples.length, sourcePeaksMatchReview: true, sixFreeDofs: true,
  stepMatchesReview: true, clockSteps: steps + 1, loadSteps: steps + 1, coupleSteps: steps + 1, startsAtZero: true,
  lastRecordHeld: true, receivedPeaksMatchReview: true, coupleChangesResponse: couplePeakKnm > 0 ? true : null,
  tooManyStepsRejected: true, unknownNodeRejected: true, supportedNodeRefusedByProbe: true };
const changed = Object.keys(expected).filter(k => observed[k] !== expected[k]);
console.log(JSON.stringify({ ran: true, receiver: "engine solve_time_history_3d (temporary copy built by receiver-probe.mjs)",
  fixture: "ex-3d-portal-frame-input.json (public synthetic portal)", origin, placement,
  clock: { steps, stepS: placed.dt, durationS: t.at(-1), firstMidpointS: sampleTimes[0], lastMidpointS: sampleTimes.at(-1) },
  metrics, couple: { peakKnm: couplePeakKnm, relativeResponseDifference: coupleEffect,
    peakMotion: peaks(motion), peakMotionWithoutCouple: peaks(bareMotion) },
  errors: Object.fromEntries(Object.entries(out).filter(([, v]) => v.error).map(([k, v]) => [k, v.error.slice(0, 160)])),
  observed, changed, syntheticFixtureOnly: true, transferAuthorized: false }, null, 2));
process.exit(changed.length ? 1 : 0);
