// Receiver probe: can Stabileo's engine receive a Piping transient support
// history (six simultaneous components, plant axes, onStructure) as it is?
//
// The probe never edits ../stabileo. It copies engine/src and the manifest
// into a temporary directory, adds one small binary that mirrors the WASM
// entry `solve_time_history_3d` and calls its traced variant, builds offline and
// feeds it a synthetic history written by Piping's real `supportHistoryCsv`.
//
//   node experimental/transient-review/receiver-probe.mjs [--stabileo DIR] [--keep]
//
// Exit 0: every observation matched what this file documents.
// Exit 1: an observation changed (the receiver moved); read the report.
// Exit 2: the probe could not run (no toolchain, no offline crates, no engine).
//
// Diagnostic variants below (an added record at t = 0, reversed records, the
// onPipe sign) exist only to expose what the receiver does. None is a
// recommended physical input.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const stabileo = resolve(option("--stabileo") ?? join(root, "../stabileo"));
const keep = args.includes("--keep");

const unavailable = message => { console.log(JSON.stringify({ ran: false, reason: message })); process.exit(2); };

// ---- 1. Synthetic history through Piping's real exporter -------------------
const { supportHistoryCsv, supportHistories } = await import(join(root, "web/src/surge-support.ts"))
  .catch(e => unavailable("cannot import web/src/surge-support.ts: " + e.message));

const { receiverClock } = await import(join(root, "web/src/receiver-clock.ts"))
  .catch(e => unavailable("cannot import web/src/receiver-clock.ts: " + e.message));

const SAMPLES = 50, DT = 0.004, NODE = 5;
const timesS = Array.from({ length: SAMPLES + 1 }, (_, k) => k / 250);
const mid = Array.from({ length: SAMPLES }, (_, i) => (timesS[i] + timesS[i + 1]) / 2);
const wave = (a, f, phase) => t => a * Math.sin(2 * Math.PI * f * t + phase);
// Every component is non-zero at the first midpoint, so a receiver that
// starts from zero is distinguishable from one that does not.
const F = [wave(2.0, 11, 0.9), wave(-1.5, 17, 0.4), wave(0.8, 23, 1.3)];
const M = [wave(0.30, 13, 0.7), wave(-0.25, 19, 1.1), wave(0.12, 29, 0.5)];
const row = { nodeId: NODE, timesS: mid, forceKn: mid.map(t => F.map(f => f(t))), momentKnm: mid.map(t => M.map(f => f(t))) };
const peak = values => values.reduce((b, v, i) => Math.hypot(...v) > Math.hypot(...values[b]) ? i : b, 0);
const peakRow = i => ({ nodeId: NODE, timeS: mid[i], forceKn: row.forceKn[i], momentKnm: row.momentKnm[i] });
const history = { timesS, supportHistory: [row], supportPeaks: [peakRow(peak(row.forceKn))],
  supportMomentPeaks: [peakRow(peak(row.momentKnm))], frequenciesHz: [3, 7, 12], supportModeCheck: "notCompared",
  verified: false, verificationIssues: ["modeNotCompared"] };
supportHistories(history, [NODE]); // Piping's own consistency checks accept the synthetic record.
const data = { structuralHistory: history, pass: true };
const trace = { run: "0".repeat(32), revision: "0".repeat(64), condition: "synthetic", event: "valveClosure", edge: 1 };
const csv = side => supportHistoryCsv(row, side, data, trace);

// ---- 2. The mapping a receiver has to write today --------------------------
// One record per CSV row at the CSV time. No record is added, moved or dropped.
function records(text, expectedSide, stabileoNode) {
  const [header, ...lines] = text.trimEnd().split("\r\n").map(l => l.split(","));
  const col = name => header.indexOf(name);
  return lines.map(c => {
    for (const [k, v] of [["load_side", expectedSide], ["axes", "plantXYZ"], ["scope", "dynamicOnly"], ["clock", "midpoint"]])
      if (c[col(k)] !== v) throw Error("refused: " + k + " is " + c[col(k)]);
    const v = ["fx_kn", "fy_kn", "fz_kn", "mx_knm", "my_knm", "mz_knm"].map(k => Number(c[col(k)]));
    return { time: Number(c[col("time_s")]), loads: [{ nodeId: stabileoNode, fx: v[0], fy: v[1], fz: v[2], mx: v[3], my: v[4], mz: v[5] }] };
  });
}

// ---- 3. Temporary copy of the real receiver --------------------------------
const engine = join(stabileo, "engine");
const fixture = join(engine, "tests/fixtures/ex-3d-portal-frame-input.json");
if (!existsSync(join(engine, "src/lib.rs")) || !existsSync(fixture)) unavailable("no Stabileo engine at " + engine);
const work = mkdtempSync(join(tmpdir(), "receiver-probe-"));
if (keep) console.error("Retained native build:", work);
const cleanup = () => { if (!keep) rmSync(work, { recursive: true, force: true }); };
cpSync(join(engine, "src"), join(work, "src"), { recursive: true });
cpSync(join(engine, "build.rs"), join(work, "build.rs"));
cpSync(join(stabileo, "Cargo.lock"), join(work, "Cargo.lock"));
if (existsSync(join(stabileo, "rust-toolchain.toml"))) cpSync(join(stabileo, "rust-toolchain.toml"), join(work, "rust-toolchain.toml"));
// Keep package, lib, features and dependencies. Drop the test and bench
// targets (their files are not copied) and detach from the parent workspace.
const manifest = readFileSync(join(engine, "Cargo.toml"), "utf8");
writeFileSync(join(work, "Cargo.toml"), manifest.slice(0, manifest.search(/^\[\[(test|bench)\]\]/m)) + "\n[workspace]\n");
mkdirSync(join(work, "src/bin"), { recursive: true });
writeFileSync(join(work, "src/bin/receiver_probe.rs"), `
// Mirrors the WASM entry solve_time_history_3d: JSON text in, JSON text out.
use dedaliano_engine::{solver::{dof::DofNumbering, time_integration::*}, types::TimeHistoryInput3D};
use std::io::Read;
use serde_json::{json, Value};

fn solve(text: &str, trace_node: Option<usize>) -> Result<Value, String> {
    let input: TimeHistoryInput3D = serde_json::from_str(text).map_err(|e| format!("Parse error: {}", e))?;
    let Some(node) = trace_node else { return Ok(json!({"ok": solve_time_history_3d(&input)?})); };
    let (result, trace) = solve_time_history_3d_traced(&input)?;
    // The public portal has no curved elements or dependent DOFs. Refuse
    // reduced traces where the free DOF indices would no longer apply.
    let dofs = DofNumbering::build_3d(&input.solver);
    let indices = (0..6).map(|axis| dofs.global_dof(node, axis)
        .filter(|&d| d < dofs.n_free).ok_or("expected six free DOFs"))
        .collect::<Result<Vec<_>, _>>()?;
    let mut loads = Vec::new();
    for f in &trace.f {
        if f.len() != dofs.n_free || f.iter().enumerate().any(|(d, &x)| !indices.contains(&d) && x != 0.0) {
            return Err("unexpected reduced space or load outside target node".into());
        }
        loads.push(indices.iter().map(|&d| f[d]).collect::<Vec<_>>());
    }
    Ok(json!({"ok": result, "indices": indices, "dt": trace.dt, "f": loads}))
}
fn main() {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).unwrap();
    let inputs: Vec<(String, Option<usize>)> = serde_json::from_str(&text).unwrap();
    let out: Vec<_> = inputs.iter().map(|(text, node)| {
        solve(text, *node).unwrap_or_else(|e| json!({"error": e}))
    }).collect();
    println!("{}", serde_json::to_string(&out).unwrap());
}
`);
const env = { ...process.env, CARGO_TARGET_DIR: join(work, "target"), STABILEO_GIT_COMMIT: "receiver-probe", CARGO_NET_OFFLINE: "true" };
const build = spawnSync("cargo", ["build", "--offline", "--quiet", "--bin", "receiver_probe"], { cwd: work, env, encoding: "utf8" });
if (build.status !== 0) { cleanup(); unavailable("offline build failed: " + (build.stderr ?? build.error?.message ?? "").slice(-600)); }

// ---- 4. Inputs --------------------------------------------------------------
const solver = JSON.parse(readFileSync(fixture, "utf8"));
const TARGET = 8; // Free node of the public portal fixture. Not a mapped Piping support.
if (Object.values(solver.supports).some(s => s.nodeId === TARGET)) { cleanup(); unavailable("fixture changed: target node is supported"); }
const densities = Object.fromEntries(Object.keys(solver.materials).map(k => [k, 7850]));
// timeStep = half the sample spacing: odd steps land on the midpoints and the
// run ends on the last one, so nothing after the final sample is exercised.
const base = { solver, densities, timeStep: DT / 2, nSteps: 2 * SAMPLES - 1, dampingXi: 0.03 };
const onStructure = records(csv("onStructure"), "onStructure", TARGET);
const onPipe = records(csv("onPipe"), "onPipe", TARGET);
const zero = { time: 0, loads: [{ nodeId: TARGET, fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }] };
const cases = {
  asReceived: { ...base, forceHistory: onStructure },
  explicitZeroAtT0: { ...base, forceHistory: [zero, ...onStructure] },
  heldFirstAtT0: { ...base, forceHistory: [{ time: 0, loads: onStructure[0].loads }, ...onStructure] },
  onPipeSign: { ...base, forceHistory: onPipe },
  reversedRecords: { ...base, forceHistory: [...onStructure].reverse() },
  staticOnlyModel: { ...base, forceHistory: [{ time: 0, loads: [] }] },
  sideMetadata: { ...base, forceHistory: onStructure.map(r => ({ ...r, loadSide: "onStructure" })) },
  unknownNode: { ...base, forceHistory: [{ time: 0, loads: [{ ...zero.loads[0], nodeId: 999 }] }] },
  groundOnly: { ...base, groundAccelX: Array(2 * SAMPLES).fill(0) },
};
// Preserve the 99-step response experiments above. Only these additional
// runs request the raw load trace. The 50 source records stay unchanged.
const durationS = timesS.at(-1), grids = [25, 50, 100];
for (const nSteps of grids) cases["clock" + nSteps] = {
  ...base, nSteps, timeStep: durationS / nSteps, forceHistory: onStructure
};
const inputs = Object.entries(cases).map(([name, c]) => [JSON.stringify(c), name.startsWith("clock") ? TARGET : null]);
const run = spawnSync(join(work, "target/debug/receiver_probe"), { input: JSON.stringify(inputs),
  encoding: "utf8", maxBuffer: 1 << 28 });
cleanup();
if (run.status !== 0) unavailable("probe binary failed: " + (run.stderr ?? "").slice(-400));
const results = JSON.parse(run.stdout);
const out = Object.fromEntries(Object.keys(cases).map((k, i) => [k, results[i]]));

// ---- 5. Observations --------------------------------------------------------
const DOF = ["ux", "uy", "uz", "rx", "ry", "rz"];
const at = (r, node = TARGET) => r.ok.nodeHistories.find(h => h.nodeId === node);
const peakAbs = v => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const maxDiff = (a, b, sign = -1) => Math.max(...DOF.map(d => peakAbs(a[d].map((x, i) => x + sign * b[d][i]))));
const ref = out.asReceived.ok ? at(out.asReceived) : null;
const scale = ref ? Math.max(...DOF.map(d => peakAbs(ref[d]))) : NaN;
const rel = name => out[name].ok ? maxDiff(ref, at(out[name])) / scale : null;
const allNodesPeak = r => Math.max(...r.ok.nodeHistories.flatMap(h => DOF.map(d => peakAbs(h[d]))));

// Read receiver peaks from DynamicTrace.f and source peaks independently
// from the signed CSV records supplied to the native solver.
const labels = ["|F|", "|M|", "Fx", "Fy", "Fz", "Mx", "My", "Mz"];
const sourceTimes = onStructure.map(r => r.time);
const source = onStructure.map(r => labels.slice(2).map(k => r.loads[0][k.toLowerCase()]));
const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
const sameVector = (a, b) => a?.length === 6 && b?.length === 6 && a.every((x, i) => close(x, b[i]));
function extreme(times, vectors, metric) {
  const measure = metric < 2
    ? v => Math.hypot(...v.slice(metric * 3, metric * 3 + 3))
    : v => v[metric - 2];
  const index = vectors.reduce((best, v, i) => Math.abs(measure(v)) > Math.abs(measure(vectors[best])) ? i : best, 0);
  return { timeS: times[index], value: measure(vectors[index]), components: vectors[index] };
}
const samePeak = (a, b) => b && close(a.timeS, b.timeS) && close(a.value, b.value) && sameVector(a.components, b.components);

// On this uniform synthetic fixture every interior instant is either an
// original midpoint or exactly halfway between adjacent CSV records.
function fixtureLoad(k) {
  if (!k) return Array(6).fill(0);
  if (k === SAMPLES * 2) return source.at(-1);
  if (k % 2) return source[(k - 1) / 2];
  return source[k / 2].map((x, j) => (x + source[k / 2 - 1][j]) / 2);
}

function checkGrid(steps) {
  const native = out["clock" + steps];
  const t = native.ok?.timeSteps, f = native.f;
  if (t?.length !== steps + 1 || f?.length !== steps + 1)
    return { steps, differences: ["missing trace"] };
  const preview = receiverClock(row, durationS, steps);
  const differences = [];
  if (preview.steps !== steps || !close(preview.stepS, native.dt) ||
      !t.every((time, k) => close(time, k * durationS / steps))) differences.push("clock");
  if (new Set(native.indices).size !== 6 ||
      !f.every((v, k) => sameVector(v, fixtureLoad(k * 2 * SAMPLES / steps)))) differences.push("raw loads");
  const heldLast = t.at(-1) > onStructure.at(-1).time && sameVector(f.at(-1), source.at(-1));
  if (!heldLast) differences.push("last vector");
  if (preview.metrics.length !== labels.length) differences.push("metric count");
  const metrics = labels.map((label, i) => {
    const p = extreme(sourceTimes, source, i);
    const q = extreme(t, f, i);
    const lossPercent = 100 * (Math.abs(p.value) - Math.abs(q.value)) / Math.abs(p.value);
    const predicted = preview.metrics.find(m => m.label === label);
    if (!samePeak(p, predicted?.source) || !samePeak(q, predicted?.receiver) ||
        !close(lossPercent, predicted?.lossPercent)) differences.push(label);
    return { label, sourceValue: p.value, sourceTimeS: p.timeS, value: q.value, timeS: q.timeS, lossPercent };
  });
  return { steps, stepS: native.dt, durationS: t.at(-1), rawVectors: f.length, indices: native.indices,
    heldLast, metrics, differences };
}
const receiverClocks = grids.map(checkGrid);

const observed = {
  receiverClockMatchesNative: receiverClocks.every(c => !c.differences.length),
  // Accepted: six simultaneous components per record at arbitrary times.
  acceptsSixComponentRecords: !!ref && DOF.every(d => peakAbs(ref[d]) > 0),
  // Steps coincide with the sample times only because this probe chose the step.
  stepsReturned: ref ? out.asReceived.ok.timeSteps.length : null,
  // The engine starts at t = 0 with zero load and ramps to the first sample:
  // an explicit zero record at t = 0 changes nothing.
  implicitRampEqualsExplicitZero: rel("explicitZeroAtT0") === 0,
  // ...and that choice matters: holding the first sample from t = 0 differs.
  startAssumptionChangesResponse: rel("heldFirstAtT0") > 1e-3,
  // No notion of load side: the opposite sign is accepted and mirrors the response.
  onPipeAcceptedAndMirrored: out.onPipeSign.ok ? maxDiff(ref, at(out.onPipeSign), 1) / scale < 1e-9 : false,
  // Time order is not validated.
  reversedRecordsAccepted: !!out.reversedRecords.ok,
  reversedRecordsChangeResponse: rel("reversedRecords") > 1e-3,
  // With a force history present the model's own static loads are not applied.
  staticLoadsIgnored: !!out.staticOnlyModel.ok && solver.loads.length > 0 && allNodesPeak(out.staticOnlyModel) === 0,
  // The record schema has no field for side, axes, units, clock or run identity.
  metadataFieldRejected: /unknown field/.test(out.sideMetadata.error ?? ""),
  unknownNodeRejected: /does not exist/.test(out.unknownNode.error ?? ""),
  // The motion result has a peakReactions field but withholds total reactions.
  resultKeys: ref ? Object.keys(out.asReceived.ok).sort().join(",") : null,
  nodeHistoryKeys: ref ? Object.keys(ref).sort().join(",") : null,
  // Ground acceleration is a separate input and was not used for the transfer.
  groundAccelIsSeparateInput: !!out.groundOnly.ok && !("forceHistory" in cases.groundOnly),
};
const expected = {
  receiverClockMatchesNative: true,
  acceptsSixComponentRecords: true, stepsReturned: 2 * SAMPLES, implicitRampEqualsExplicitZero: true,
  startAssumptionChangesResponse: true, onPipeAcceptedAndMirrored: true, reversedRecordsAccepted: true,
  reversedRecordsChangeResponse: true, staticLoadsIgnored: true, metadataFieldRejected: true, unknownNodeRejected: true,
  resultKeys: "method,nSteps,nodeHistories,peakDisplacements,peakReactions,structuredDiagnostics,timeSteps",
  nodeHistoryKeys: "ax,ay,az,nodeId,rx,ry,rz,ux,uy,uz,vx,vy,vz", groundAccelIsSeparateInput: true,
};
const changed = Object.keys(expected).filter(k => observed[k] !== expected[k]);
console.log(JSON.stringify({ ran: true, receiver: "engine solve_time_history_3d (temporary copy, native build)",
  csvRows: onStructure.length, firstSampleTimeS: onStructure[0].time, targetNode: TARGET,
  relativeDifference: { heldFirstAtT0: rel("heldFirstAtT0"), reversedRecords: rel("reversedRecords") },
  diagnostics: ref ? out.asReceived.ok.structuredDiagnostics : null,
  errors: Object.fromEntries(Object.entries(out).filter(([, v]) => v.error).map(([k, v]) => [k, v.error.slice(0, 160)])),
  receiverClocks, observed, changed, transferAuthorized: false }, null, 2));
process.exit(changed.length ? 1 : 0);
