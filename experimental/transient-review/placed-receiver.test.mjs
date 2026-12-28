// Offline checks of placed-receiver.mjs origin and mapping gates on a tiny
// synthetic trio. No native build: every run uses --origin-only.
//
//   node --test experimental/transient-review/placed-receiver.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./placed-receiver.mjs", import.meta.url));
const RUN = "0".repeat(32), REVISION = "1".repeat(64), NODE = 5;
// onPipe rows in plant axes: [time, Fx, Fy, Fz, Mx, My, Mz].
const onPipe = [[0.01, 2, -3, 5, 0.5, -0.25, 0.125], [0.03, -1, 4, -6, 0.75, 1.5, -2], [0.05, 7, 0.5, 1, -1, 0.25, 3]];
const arm = [0.5, -0.25, 2];

function trio(change = () => {}) {
  const bytes = Buffer.alloc(onPipe.length * 56);
  onPipe.forEach((row, i) => row.forEach((x, j) => bytes.writeDoubleLE(x, i * 56 + j * 8)));
  const support = { node_id: NODE, rows: 3, full_modes: 2, load_mode_check: "withinThreshold",
    on_pipe_sha256: createHash("sha256").update(bytes).digest("hex") };
  const header = "node_id,sample,time_s,fx_kn,fy_kn,fz_kn,mx_knm,my_knm,mz_knm,load_side,axes,scope,clock,full_modes," +
    "history_rows,export_rows,hydraulic_pass,column_separation,separation_time_s,stress_verified,stress_issues,load_mode_check,review_only," +
    "run_id,network_sha256,condition_id,event,event_edge_id";
  const csv = [header, ...onPipe.map(([t, ...v], i) => [NODE, i + 1, t, ...v.map(x => -x), "onStructure,plantXYZ,dynamicOnly,midpoint",
    2, 3, 3, true, false, "", true, "", "withinThreshold", true, RUN, REVISION, "OPE1", "valveClosure", 11].join(","))].join("\r\n") + "\r\n";
  // Written out by hand for a quarter turn about Z: x' = −y, y' = x. Loads on
  // the structure are the opposite of the raw record, and M' = R·M + r × F'.
  const samples = onPipe.map(([t, fx, fy, fz, mx, my, mz]) => {
    const [x, y, z] = [fy, -fx, -fz];
    return [t, x, y, z, my + arm[1] * z - arm[2] * y, -mx + arm[2] * x - arm[0] * z, -mz + arm[0] * y - arm[1] * x];
  });
  const hypot = (v, k) => Math.hypot(v[k], v[k + 1], v[k + 2]);
  const measures = [v => hypot(v, 0), v => hypot(v, 3), ...[0, 1, 2, 3, 4, 5].map(k => v => v[k])];
  const labels = ["|F|", "|M|", "Fx", "Fy", "Fz", "Mx", "My", "Mz"];
  const metrics = measures.map((measure, i) => {
    const best = samples.reduce((b, s) => Math.abs(measure(s.slice(1))) > Math.abs(measure(b.slice(1))) ? s : b);
    return { label: labels[i], source: { timeS: best[0], value: measure(best.slice(1)), components: best.slice(1) } };
  });
  const review = { format: "piping-receiver-placement/v1", reviewOnly: true, transferApproved: false,
    trace: { run: RUN, condition: "OPE1", event: "valveClosure", edge: 11, revision: REVISION }, support,
    loadSide: "onStructure", axes: "receiverXYZ", scope: "dynamicOnly",
    components: ["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"],
    assumptions: { start: "zeroRamp", between: "linear", end: "holdLast", staticLoadsIncluded: false },
    steps: 6, stepS: 0.01, durationS: 0.06, metrics,
    placement: { nodeId: 8, rotationZDeg: 90, receiverToSupportM: arm }, samples };
  const run = { format: "piping-load-review/v1", run_id: RUN, network_sha256: REVISION, condition_id: "OPE1",
    event: "valveClosure", event_edge_id: 11, support_histories: [support] };
  const files = { "review.json": JSON.stringify(review), "run.json": JSON.stringify(run), "history.csv": csv };
  change({ review, run, files });
  return files;
}

function probe(t, change) {
  const dir = mkdtempSync(join(tmpdir(), "placed-receiver-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(trio(change))) if (text !== null) writeFileSync(join(dir, name), text);
  const r = spawnSync(process.execPath, [script, join(dir, "review.json"), "--origin-only"], { encoding: "utf8" });
  assert.ifError(r.error);
  return { status: r.status, ...JSON.parse(r.stdout) };
}

test("a legacy run still reproduces the mapping and flags unknown modal mass", t => {
  const r = probe(t);
  assert.deepEqual([r.status, r.ran, r.mappedRows, r.changed, r.transferAuthorized], [1, true, 3, [], false]);
  assert.deepEqual(r.origin.modalMass, { reported: null, belowTarget: null, reviewRequired: true });
  assert.deepEqual(r.origin.modalDiagnostics, { reported: null, reviewRequired: true });
});

test("reports a mapped sample that the CSV does not explain", t => {
  const r = probe(t, ({ review, files }) => { review.samples[1][4] += 1e-6; files["review.json"] = JSON.stringify(review); });
  // The edited row also holds peaks, so the stored source peaks may differ too.
  assert.deepEqual([r.status, r.mappedRows, r.changed.includes("mappedRows")], [1, 2, true]);
});

test("reports a source peak that the samples do not explain", t => {
  const r = probe(t, ({ review, files }) => { review.metrics[2].source.value *= 2; files["review.json"] = JSON.stringify(review); });
  assert.deepEqual([r.status, r.sourcePeakDifferences, r.changed], [1, ["Fx"], ["sourcePeaks"]]);
});

const refusals = {
  "a missing force component": [({ files }) => { files["history.csv"] = files["history.csv"].replace(",-2,3,-5,", ",,3,-5,"); }, /missing or invalid numeric/],
  "a substituted condition": [({ files }) => { files["history.csv"] = files["history.csv"].replace("OPE1", "OPE2"); }, /condition/],
  "duplicate columns": [({ files }) => { files["history.csv"] = files["history.csv"].replace("full_modes", "history_rows"); }, /duplicate/],
  "a CSV edited after the solve": [({ files }) => { files["history.csv"] = files["history.csv"].replace(",-2,3,-5,", ",-2,3,-5.5,"); }, /on_pipe_sha256/],
  "a CSV on the pipe side": [({ files }) => { files["history.csv"] = files["history.csv"].replaceAll("onStructure", "onPipe"); }, /not onStructure/],
  "a run.json from another solve": [({ run, files }) => { files["run.json"] = JSON.stringify({ ...run, run_id: "f".repeat(32) }); }, /different solves/],
  "a missing run.json": [({ files }) => { files["run.json"] = null; }, /cannot read/],
  "a review approved for transfer": [({ review, files }) => { files["review.json"] = JSON.stringify({ ...review, transferApproved: true }); }, /review-only/],
  "a clock review without placement": [({ review, files }) => { files["review.json"] = JSON.stringify({ ...review, format: "piping-receiver-clock/v1" }); }, /format/],
  "more steps than the receiver takes": [({ review, files }) => { files["review.json"] = JSON.stringify({ ...review, steps: 200001 }); }, /steps must be/],
  "a duration that stops at the last midpoint": [({ review, files }) => { files["review.json"] = JSON.stringify({ ...review, durationS: 0.05 }); }, /duration/],
};
for (const [name, [change, reason]] of Object.entries(refusals)) test("refuses " + name, t => {
  const r = probe(t, change);
  assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false]);
  assert.match(r.refused, reason);
});

const enough = { x: 0.9, y: 1, z: 0.95, target: 0.9 };
function recorded(t, mutate, afterDiagnostics) {
  return probe(t, ({ run, files, review }) => {
    Object.assign(run, {settings:{event:{kind:"valveClosure",edgeId:11},options:{historyNodes:[13,5,7]},
      stress:{modes:3,timeHistory:true,recordSupportHistory:true,dampers:[]}},requested_supports:[7,5],
      load_rows:{supports:4,dampers:0}, stress_verified:true, stress_issues:"", network_peak_stress_ratio:.5,
      hydraulics:{pass:true,column_separation:false,separation_time_s:null,warnings:0,violations:0},
      resolved:{timeStepS:.02,durationS:.055,lastSampleS:.06,steps:3,retainedModes:2,
        reducedModes:1,reducedPeakRatio:.5,modalMass:{...enough},
        supportModeCheck:"withinThreshold",reactingSupports:2,
        modalDiagnostics:{nullModeCount:0,finiteSpectrumReported:false,solver:[]}},timeline_samples:4});
    review.checks = { hydraulicPass:true, columnSeparation:false, separationTimeS:null, stressVerified:true,
      stressIssues:[], modeCheck:"withinThreshold" };
    files["review.json"] = JSON.stringify(review);
    run.support_histories.push({...run.support_histories[0],node_id:7});
    mutate?.(run, files, review);
    const d = run.resolved?.modalDiagnostics;
    if (d !== undefined) {
      run.modal_diagnostics_columns = true;
      const entries = Array.isArray(d?.solver) ? d.solver.map(e => e?.code + ":" + e?.severity).join("|") : "";
      const suffix = d === null ? ",,," : "," + [d.nullModeCount, d.finiteSpectrumReported, entries].join(",");
      files["history.csv"] = files["history.csv"].split("\r\n").map((line, i) =>
        i ? line && line + suffix : line + ",modal_null_mode_count,modal_finite_spectrum_reported,modal_solver_diagnostics"
      ).join("\r\n");
    }
    afterDiagnostics?.(run, files);
    files["run.json"] = JSON.stringify(run);
  });
}

test("settings require the complete recorded selection and the original structural clock", t => {
  const check = mutate => recorded(t, mutate);
  assert.equal(check().status,0);
  for (const change of [
    r=>r.support_histories.pop(),r=>r.support_histories[1].node_id=5,r=>r.support_history_error=true,
    r=>r.settings.options.historyNodes=[5],r=>r.settings.event.edgeId=12,r=>delete r.resolved,
    r=>r.resolved.retainedModes=1,r=>r.resolved.lastSampleS=.055,r=>r.timeline_samples=3,
    r=>Object.assign(r.resolved,{timeStepS:.01,durationS:.03,lastSampleS:.03}),
  ]) assert.equal(check(change).status,2,String(change));
});

const noDiagnostics = { nullModeCount: 0, finiteSpectrumReported: false, solver: [] };
const warning = { code: "KnownIssue", severity: "warning" };

test("modal review distinguishes missing evidence, null modes and solver errors from notices", t => {
  for (const [reported, reviewRequired] of [
    [undefined, true], [null, true], [noDiagnostics, false],
    [{ ...noDiagnostics, finiteSpectrumReported: true }, false],
    [{ ...noDiagnostics, solver: [warning] }, false],
    [{ ...noDiagnostics, finiteSpectrumReported: true, solver: [warning, { ...warning, code: "A_1" }] }, false],
    [{ ...noDiagnostics, nullModeCount: 1 }, true],
    [{ ...noDiagnostics, solver: [{ code: "ResidualHigh", severity: "error" }] }, true],
    [{ ...noDiagnostics, solver: [warning, { ...warning, severity: "error" }] }, true],
  ]) {
    const r = recorded(t, run => { run.resolved.modalDiagnostics = reported; });
    assert.deepEqual(r.origin.modalDiagnostics, { reported: reported ?? null, reviewRequired });
    assert.deepEqual([r.status, r.ran, r.mappedRows, r.changed, r.transferAuthorized],
      [Number(reviewRequired), true, 3, [], false]);
    assert.equal(r.origin.supportChecks.reviewRequired, false);
  }
});

test("malformed modal diagnostics refuse the origin even when a review is already required", t => {
  for (const bad of [
    false, 0, "unknown", [], {}, { ...noDiagnostics, extra: true },
    ...[undefined, null, false, -1, 0.5, "0", 2 ** 53].map(nullModeCount => ({ ...noDiagnostics, nullModeCount })),
    ...[undefined, null, 1, "false"].map(finiteSpectrumReported => ({ ...noDiagnostics, finiteSpectrumReported })),
    ...[undefined, null, {}, "warning", [null], [[]], [{}], [warning, { ...warning }],
      [{ ...warning, extra: 1 }], [{ code: "X" }], [{ severity: "error" }],
      ...[false, 1, ["X"], "", "_X", "3D", "X-Y", "a/b", "X "].map(code => [{ ...warning, code }]),
      ...[null, false, "info", "Error"].map(severity => [{ ...warning, severity }]),
    ].map(solver => ({ ...noDiagnostics, nullModeCount: 1, solver })),
  ]) {
    const r = recorded(t, run => { run.resolved.modalDiagnostics = bad; });
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], JSON.stringify(bad));
    assert.match(r.refused, /resolved\.modalDiagnostics/);
  }
});

test("modal mass checks use all three unrounded fractions, independently of mapping", t => {
  const exact = recorded(t);
  assert.deepEqual([exact.status, exact.changed, exact.transferAuthorized], [0, [], false]);
  assert.deepEqual(exact.origin.modalMass, { reported: enough, belowTarget: [], reviewRequired: false });
  assert.deepEqual(exact.origin.damperMotion, { reported: null, check: "noDampers", reviewRequired: false });
  for (const axis of ["x", "y", "z"]) {
    const reported = { ...enough, [axis]: 0.8999999999999999 };
    const r = recorded(t, run => { run.resolved.modalMass = reported; });
    assert.deepEqual([r.status, r.ran, r.mappedRows, r.changed, r.transferAuthorized], [1, true, 3, [], false]);
    assert.deepEqual(r.origin.modalMass, { reported, belowTarget: [axis.toUpperCase()], reviewRequired: true });
  }
  const low = recorded(t, run => { run.resolved.modalMass = { ...enough, x: 0, z: 0.6 }; });
  assert.deepEqual(low.origin.modalMass.belowTarget, ["X", "Z"]);
  assert.equal(low.status, 1);
});

test("a recorded structural clock can predate the modal mass field", t => {
  for (const mutate of [r => delete r.resolved.modalMass, r => { r.resolved.modalMass = null; }]) {
    const r = recorded(t, mutate);
    assert.deepEqual([r.status, r.changed, r.transferAuthorized], [1, [], false]);
    assert.deepEqual(r.origin.modalMass, { reported: null, belowTarget: null, reviewRequired: true });
  }
});

test("invalid fractions or a substituted surge target refuse the record", t => {
  for (const bad of [false, [], {}, "unknown", { ...enough, extra: 0.9 }, { ...enough, x: undefined }, { ...enough, y: null },
    { ...enough, z: true }, { ...enough, x: "0.99" }, { ...enough, y: -1e-16 }, { ...enough, z: 1.0000000000000002 },
    { ...enough, target: undefined }, { ...enough, target: 0.89 }, { ...enough, target: "0.9" }]) {
    const r = recorded(t, run => { run.resolved.modalMass = bad; });
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], JSON.stringify(bad));
    assert.match(r.refused, /modalMass/);
  }
});

const damper = { nodeId: NODE, axis: [0, 0, 1], dampingNsM: 1000, deadbandMS: 0 };
const projected = { nodeId: NODE, modalMotion: true, reducedModalMotion: true };

function withDamper(t, mutate) {
  return recorded(t, (run, files, review) => {
    run.settings.stress.dampers = [{ ...damper }];
    run.load_rows.dampers = 2;
    Object.assign(run.resolved, { reducedModes: 1, reducedPeakRatio: 0.5, damperModeCheck: "withinThreshold", damperMotion: [{ ...projected }] });
    mutate?.(run, files, review);
  });
}

test("support reactions cannot establish whether a damper axis projects onto the modal bases", t => {
  // All cases retain the same nonzero reactions at the damper's node.
  for (const [reported, check] of [
    [[projected], "projected"],
    [[{ ...projected, reducedModalMotion: false }], "unprojected"],
    [[{ nodeId: NODE, modalMotion: false, reducedModalMotion: false }], "unprojected"],
    [undefined, "unknown"],
  ]) {
    const r = withDamper(t, run => { run.resolved.damperMotion = reported; });
    const reviewRequired = check !== "projected";
    assert.deepEqual(r.origin.damperMotion, { reported: reported ?? null, check, reviewRequired });
    assert.deepEqual([r.status, r.ran, r.native, r.mappedRows, r.changed, r.transferAuthorized],
      [Number(reviewRequired), true, false, 3, [], false]);
    assert.equal(r.origin.modalMass.reviewRequired, false);
  }
});

test("the second damper at the same node can still require review", t => {
  const reported = [projected, { ...projected, reducedModalMotion: false }];
  const r = withDamper(t, run => {
    run.settings.stress.dampers.push({ ...damper, axis: [1, 0, 0] });
    run.load_rows.dampers = 4;
    run.resolved.damperMotion = reported;
  });
  assert.deepEqual(r.origin.damperMotion, { reported, check: "unprojected", reviewRequired: true });
  assert.deepEqual([r.status, r.changed, r.transferAuthorized], [1, [], false]);
});

test("older damper receipts without the reduced mode count remain readable but need review", t => {
  const r = withDamper(t, run => {
    delete run.resolved.damperMotion;
    delete run.resolved.damperModeCheck;
    legacySupports(run);
    delete run.resolved.reducedModes;
    delete run.resolved.reducedPeakRatio;
  });
  assert.deepEqual([r.status, r.changed, r.transferAuthorized], [1, [], false]);
  assert.deepEqual(r.origin.damperMotion, { reported: null, check: "unknown", reviewRequired: true });
});

test("the missing reduced basis has a null projection, distinct from an unprojected axis", t => {
  for (const modalMotion of [false, true]) {
    const reported = [{ nodeId: NODE, modalMotion, reducedModalMotion: null }];
    const r = withDamper(t, (run, files, review) => {
      evidence(run, files, review, { issues:"modeNotCompared", mode:"notCompared" });
      run.load_rows.supports = 0;
      run.load_rows.dampers = 1;
      Object.assign(run.resolved, { reducedModes: 0, reducedPeakRatio: null, damperModeCheck: "notCompared", damperMotion: reported });
    });
    const check = modalMotion ? "projected" : "unprojected";
    assert.deepEqual(r.origin.damperMotion, { reported, check, reviewRequired: !modalMotion });
    assert.deepEqual([r.status, r.origin.damperModeCheck, r.transferAuthorized], [1, "notCompared", false]);
  }
});

test("projected devices can need review for sensitivity or an older missing force comparison", t => {
  assert.equal(recorded(t).origin.damperModeCheck, "noDampers");
  for (const mode of ["review", "withinThreshold", undefined]) {
    const r = withDamper(t, run => { run.resolved.damperModeCheck = mode; });
    assert.equal(r.origin.damperModeCheck, mode ?? "unknown");
    assert.equal(r.origin.damperMotion.check, "projected");
    assert.deepEqual([r.status, r.changed, r.transferAuthorized], [Number(mode !== "withinThreshold"), [], false]);
  }
  const empty = recorded(t, run => { run.resolved.damperModeCheck = "notCompared"; });
  assert.deepEqual([empty.status, empty.ran], [2, false]);
});

test("malformed damper evidence is refused before integration", t => {
  for (const mutate of [
    ...[null, "unknown", "notCompared", {}, ["review"], true].map(value => r => { r.resolved.damperModeCheck = value; }),
    r => delete r.settings.stress.dampers,
    r => r.settings.stress.dampers[0].axis = [0, 0, 0],
    r => r.load_rows.dampers = true,
    r => r.load_rows.dampers = 1,
    r => r.load_rows.dampers = 3,
    r => delete r.resolved.reducedModes,
    r => r.resolved.reducedModes = false,
    r => { r.load_rows.dampers = 1; r.resolved.reducedModes = 0; r.resolved.reducedPeakRatio = null; },
    ...[null, {}, [], [null], [projected, projected], [{ ...projected, extra: true }],
      [{ ...projected, nodeId: 7 }], [{ ...projected, modalMotion: 1 }], [{ ...projected, modalMotion: false }],
      [{ ...projected, reducedModalMotion: 0 }], [{ ...projected, reducedModalMotion: null }],
      [{ nodeId: NODE, modalMotion: true }]].map(value => r => { r.resolved.damperMotion = value; }),
  ]) {
    const r = withDamper(t, mutate);
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], String(mutate));
    assert.match(r.refused, /damper/i);
  }
});

function withMassColumns(t, mass, mutate, afterDiagnostics) {
  return recorded(t, (run, files) => {
    run.modal_mass_columns = true;
    run.resolved.modalMass = mass;
    const rows = files["history.csv"].split("\r\n").slice(0, -1).map(line => line.split(","));
    rows[0].push("modal_mass_x", "modal_mass_y", "modal_mass_z", "modal_mass_target");
    for (const row of rows.slice(1)) row.push(...["x", "y", "z", "target"].map(key => String(mass?.[key] ?? "")));
    mutate?.(run, rows);
    files["history.csv"] = rows.map(row => row.join(",")).join("\r\n") + "\r\n";
  }, afterDiagnostics);
}

test("each signed support sample carries the exact retained modal fractions or four empty cells", t => {
  for (const mass of [enough, { ...enough, x: 0, z: 1.23e-8 }, null, undefined]) {
    const r = withMassColumns(t, mass);
    assert.deepEqual([r.status, r.mappedRows, r.changed, r.transferAuthorized],
      [mass === enough ? 0 : 1, 3, [], false]);
    assert.deepEqual(r.origin.modalMass.reported, mass ?? null);
    assert.equal(r.origin.modalMass.reviewRequired, mass !== enough);
  }
});

test("the mass marker and four columns must agree", t => {
  for (const mutate of [
    run => delete run.modal_mass_columns,
    ...[false, null, 1, "true"].map(value => run => { run.modal_mass_columns = value; }),
    (_, rows) => rows.forEach(row => row.splice(-4)),
    (_, rows) => rows.forEach(row => row.pop()),
    (_, rows) => rows.forEach(row => row.push("")),
    (_, rows) => rows.forEach((row, i) => row.splice(13, 0, i ? "0" : "modal_mass_extra")),
    (_, rows) => rows.forEach(row => row.splice(-4, 4, ...row.slice(-4).reverse())),
    (run, rows) => {
      delete run.modal_mass_columns;
      for (const row of rows) row.splice(13, 0, ...row.splice(-4));
    },
  ]) {
    const r = withMassColumns(t, enough, mutate);
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], String(mutate));
    assert.match(r.refused, /columns/);
  }
});

test("an incompatible fraction anywhere in the CSV refuses the origin before integration", t => {
  for (const [mass, row, column, value] of [
    [enough, 1, 0, "0.8999999999999999"], [enough, 2, 1, "true"], [enough, 3, 2, "NaN"],
    [enough, 3, 3, "0.89"], [enough, 3, 1, "0x1"], [enough, 3, 2, " "],
    [{ ...enough, x: 0 }, 3, 0, ""], [{ ...enough, x: 0 }, 3, 0, "1e-9999"],
    [null, 3, 1, "0"], [undefined, 2, 3, "0.9"],
  ]) {
    const r = withMassColumns(t, mass, (_, rows) => { rows[row][rows[row].length-4+column] = value; });
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false]);
    assert.match(r.refused, new RegExp("row " + row + " .*modal mass"));
  }
  const stale = withMassColumns(t, enough, (_, rows) => { rows[3][rows[0].indexOf("event_edge_id")] = "12"; });
  assert.deepEqual([stale.status, stale.ran, stale.transferAuthorized], [2, false, false]);
  assert.match(stale.refused, /different solve/);
});

function legacySupports(run) {
  delete run.resolved.supportModeCheck;
  delete run.resolved.reactingSupports;
}

// Change all copies of source evidence together. The force and moment
// samples, their digest, mapped rows and extrema are untouched.
function evidence(run, files, review, { issues = "", mode = "withinThreshold", pass = true, onset = null }) {
  const verified = !issues, separated = onset !== null;
  Object.assign(run.hydraulics, { pass, column_separation: separated, separation_time_s: onset });
  Object.assign(run, { stress_verified: verified, stress_issues: issues });
  if (mode === "unknown") legacySupports(run);
  else run.resolved.supportModeCheck = mode;
  for (const r of run.support_histories) r.load_mode_check = mode;
  Object.assign(review.checks, { hydraulicPass:pass, columnSeparation:separated, separationTimeS:onset,
    stressVerified:verified, stressIssues:issues === "unverified" ? null : issues ? issues.split("|") : [], modeCheck:mode });
  files["review.json"] = JSON.stringify(review);
  const rows = files["history.csv"].split("\r\n").map(line => line.split(","));
  for (const row of rows.slice(1, -1)) row.splice(rows[0].indexOf("hydraulic_pass"), 6,
    pass, separated, onset ?? "", verified, issues, mode);
  files["history.csv"] = rows.map(row => row.join(",")).join("\r\n");
}

test("the network support comparison covers every reacting node, including unrecorded ones", t => {
  const extra = recorded(t, run => {
    run.resolved.reactingSupports = 3;
    run.load_rows.supports = 6;
  });
  assert.deepEqual([extra.status, extra.origin.supportChecks.reactingSupports], [0, 3]);
  const legacy = recorded(t, legacySupports);
  assert.deepEqual([legacy.status, legacy.origin.supportChecks.missing], [1, ["supportModeCheck", "reactingSupports"]]);
  for (const mutate of [
    ...[undefined, null, "unknown", "noSupports", "review", "notCompared"].map(value =>
      run => { run.resolved.supportModeCheck = value; }),
    ...[undefined, null, false, 0, 1, 2.5, "2", 3, 2 ** 53].map(value =>
      run => { run.resolved.reactingSupports = value; }),
    run => run.load_rows.supports = 6,
    run => { delete run.resolved.reducedModes; delete run.resolved.reducedPeakRatio; },
  ]) {
    const r = recorded(t, mutate);
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false]);
    assert.match(r.refused, /support comparison/);
  }
});

test("no reduced basis still requires all recorded supports and zero comparison rows", t => {
  for (const [count, rows, status] of [[2, 0, 1], [1, 0, 2], [2, 4, 2]]) {
    const r = recorded(t, (run, files, review) => {
      evidence(run, files, review, { issues:"modeNotCompared", mode:"notCompared" });
      Object.assign(run.resolved, { reducedModes:0, reducedPeakRatio:null, reactingSupports:count });
      run.load_rows.supports = rows;
    });
    assert.equal(r.status, status);
  }
});

test("matching samples cannot clear stress, SIF, support or hydraulic review", t => {
  for (const flags of [
    { issues:"coarseTimeStep" }, { issues:"unverifiedSif" }, { issues:"unverified" },
    { issues:"unknownIssue" }, { mode:"review" }, { mode:"unknown" },
    { pass:false }, { onset:0 }, { onset:0.03 }, { warnings:1 }, { violations:2 },
    { ratio:1.0000000000000002 }, { ratio:null },
  ]) {
    const r = recorded(t, (run, files, review) => {
      evidence(run, files, review, flags);
      if (flags.issues === "unverifiedSif") run.resolved.unverifiedSifNodes = [3, 10];
      if ("ratio" in flags) run.network_peak_stress_ratio = flags.ratio;
      run.hydraulics.warnings = flags.warnings ?? 0;
      run.hydraulics.violations = flags.violations ?? 0;
    });
    assert.deepEqual([r.status, r.ran, r.changed, r.transferAuthorized], [1, true, [], false], JSON.stringify(flags));
    const checks = r.origin.supportChecks;
    assert.equal(checks.reviewRequired, true);
    if (flags.issues === "unverifiedSif") assert.deepEqual(checks.unverifiedSifNodes, [3, 10]);
    if ("ratio" in flags) assert.equal(checks.overLimit, flags.ratio === null ? null : true);
  }
  const exact = recorded(t, run => { run.network_peak_stress_ratio = 1; });
  assert.deepEqual([exact.status, exact.origin.supportChecks.reviewRequired, exact.transferAuthorized], [0, false, false]);
});

test("either mesh limit retains review and a legacy issue still holds without a mesh record", t => {
  const clear = { limitedEdgeIds: [], targetHz: 10_000, highestHz: 10_000 };
  const edges = { ...clear, limitedEdgeIds: [0, 17, 700, Number.MAX_SAFE_INTEGER], highestHz: 9.5 };
  const high = { ...clear, highestHz: 10_000.000000000002 };
  const probeMesh = (issues, mesh) => recorded(t, (run, files, review) => {
    evidence(run, files, review, { issues });
    run.resolved.meshRefinement = mesh;
  });
  for (const [issues, mesh] of [["", clear], ["spanMeshLimit", edges], ["spanMeshLimit", high],
    ["spanMeshLimit|coarseTimeStep", { ...high, limitedEdgeIds: [1] }], ["", undefined], ["spanMeshLimit", undefined]]) {
    const r = probeMesh(issues, mesh);
    assert.equal(r.status, issues ? 1 : 0);
    assert.deepEqual(r.origin.supportChecks.meshRefinement, mesh);
    assert.equal("meshRefinement" in r.origin.supportChecks, mesh !== undefined);
  }
  for (const [issues, mesh] of [["spanMeshLimit", clear], ["", edges], ["coarseTimeStep", high]]) {
    const r = probeMesh(issues, mesh);
    assert.equal(r.status, 2);
    assert.match(r.refused, /inconsistent resolved\.meshRefinement/);
  }
});

test("malformed mesh records refuse the trio", t => {
  const clear = { limitedEdgeIds: [], targetHz: 10, highestHz: 2 };
  for (const mesh of [
    null, false, [], {}, { ...clear, extra: true }, { ...clear, targetHz: 10_000.000000000002 },
    ...[undefined, null, {}, [false], ["1"], [1.5], [-1], [2 ** 53], [2, 2], [3, 2]].map(limitedEdgeIds =>
      ({ ...clear, limitedEdgeIds })),
    ...["targetHz", "highestHz"].flatMap(key =>
      [undefined, null, false, "1", 0, -1].map(value => ({ ...clear, [key]: value }))),
  ]) {
    const r = recorded(t, run => { run.resolved.meshRefinement = mesh; });
    assert.equal(r.status, 2);
    assert.match(r.refused, /invalid resolved\.meshRefinement/);
  }
});

test("ignored bends hold review separately from junction factors at the same or different nodes", t => {
  for (const issues of ["ignoredBend", "unverifiedSif|ignoredBend"]) {
    const r = recorded(t, (run, files, review) => {
      evidence(run, files, review, { issues });
      run.resolved.ignoredBendNodes = [0, 2, 3, 12];
      if (issues.includes("unverifiedSif")) run.resolved.unverifiedSifNodes = [3, 10];
    });
    assert.deepEqual([r.status, r.ran, r.changed, r.transferAuthorized], [1, true, [], false]);
    const checks = r.origin.supportChecks;
    assert.equal(checks.reviewRequired, true);
    assert.deepEqual(checks.stressIssues, issues.split("|"));
    assert.deepEqual(checks.ignoredBendNodes, [0, 2, 3, 12]);
    assert.deepEqual(checks.unverifiedSifNodes, issues.includes("unverifiedSif") ? [3, 10] : null);
  }
});

test("ignored bend metadata must agree with the retained issue codes before integration", t => {
  for (const nodes of [undefined, null, [], [false], ["3"], [1.5], [-1], [2 ** 53], [3, 3], [3, 2]]) {
    const r = recorded(t, (run, files, review) => {
      evidence(run, files, review, { issues:"unverifiedSif|ignoredBend" });
      run.resolved.unverifiedSifNodes = [3];
      run.resolved.ignoredBendNodes = nodes;
    });
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false]);
    assert.match(r.refused, /ignored bend/);
  }
  const extra = recorded(t, run => { run.resolved.ignoredBendNodes = [2]; });
  assert.deepEqual([extra.status, extra.ran], [2, false]);
});

test("missing legacy evidence is readable but cannot clear review", t => {
  for (const mutate of [
    run => delete run.hydraulics,
    run => delete run.network_peak_stress_ratio,
    run => { delete run.stress_verified; delete run.stress_issues; },
    run => { legacySupports(run); delete run.resolved.reducedModes; delete run.resolved.reducedPeakRatio; },
    (_, files, review) => { delete review.checks; files["review.json"] = JSON.stringify(review); },
  ]) {
    const r = recorded(t, mutate);
    assert.deepEqual([r.status, r.ran, r.changed, r.transferAuthorized], [1, true, [], false]);
    assert.ok(r.origin.supportChecks.missing.length);
  }
});

test("invalid or contradictory source evidence refuses the trio", t => {
  for (const mutate of [
    run => run.stress_verified = false,
    run => run.stress_issues = "modeSensitive",
    run => run.hydraulics.pass = "true",
    run => run.hydraulics.warnings = true,
    run => run.hydraulics.violations = -1,
    run => run.hydraulics.separation_time_s = 0,
    run => run.load_rows.supports = 2,
    run => run.resolved.unverifiedSifNodes = [3],
    run => run.resolved.reducedPeakRatio = null,
    run => run.support_histories[0].load_mode_check = "review",
    ...[-1, "0.5", true].map(value => run => run.network_peak_stress_ratio = value),
    ...["spanMeshLimit|spanMeshLimit", "bad", "modeNotCompared", "unverifiedSif"].map(issues =>
      (run, files, review) => evidence(run, files, review, { issues })),
    ...[[], [3,3], [4,3], [false]].map(nodes => (run, files, review) => {
      evidence(run, files, review, { issues:"unverifiedSif" });
      run.resolved.unverifiedSifNodes = nodes;
    }),
    (run, files, review) => evidence(run, files, review, { onset:.061 }),
    (run, files, review) => evidence(run, files, review, { mode:"notCompared" }),
    (run, files, review) => {
      evidence(run, files, review, { issues:"unverifiedSif" });
      run.resolved.unverifiedSifNodes = [3];
      review.checks.stressIssues = [];
      files["review.json"] = JSON.stringify(review);
    },
  ]) {
    const r = recorded(t, mutate);
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], String(mutate));
  }
});

test("checks cover first and subsequent rows even though the numeric digest is unchanged", t => {
  for (const [key, value] of Object.entries({ hydraulic_pass:false, column_separation:true, separation_time_s:"0",
    stress_verified:false, stress_issues:"unverifiedSif", load_mode_check:"review", review_only:false, full_modes:3 })) {
    for (const index of [1,3]) {
      const r = recorded(t, (_, files) => {
        const rows = files["history.csv"].split("\r\n").map(row => row.split(","));
        rows[index][rows[0].indexOf(key)] = value;
        files["history.csv"] = rows.map(row => row.join(",")).join("\r\n");
      });
      assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], key);
    }
  }
});

test("support receipts and omissions must partition the recorded probes", t => {
  const free = {nodeId:13, quantity:"supportHistory", reason:"noReaction"};
  const motion = {nodeId:13, quantity:"probeMotion", reason:"stationUnavailable"};
  const withRows = (rows, enable = true) => recorded(t, run => {
    run.settings.stress.recordProbeMotion = enable;
    run.resolved.recordingOmissions = rows;
  });
  const mixed = withRows([free]);
  assert.equal(mixed.status,0);
  assert.deepEqual(mixed.origin.recordingOmissions,[free]);
  for (const omissions of [[free,motion],[{...free,reason:"incompleteHistory"}]]) {
    const review = withRows(omissions);
    assert.equal(review.status,1);
    assert.equal(review.transferAuthorized,false);
    assert.deepEqual(review.origin.recordingOmissions,omissions);
  }
  for (const invalid of [null, [], free, [null], [free,free], [motion], [motion,free,motion],
    [free,{...free,nodeId:7}], [free,{...free,nodeId:5,reason:"incompleteHistory"}],
    [{...free,nodeId:9}], [{...free,nodeId:"13"}], [{...free,extra:true}], [{...free,quantity:"unknown"}],
    [{...free,reason:"sampleLimit"}], [free,{...motion,reason:"sampleLimit"}],
    [free,{...motion,reason:"noReaction"}]]) {
    assert.equal(withRows(invalid).status,2,JSON.stringify(invalid));
  }
  assert.equal(withRows([free,motion],false).status,2);
});

function dropDiagnosticColumns(files) {
  files["history.csv"] = files["history.csv"].split("\r\n").map(
    line => line.split(",").slice(0, -3).join(",")).join("\r\n");
}

test("retained modal diagnostics cannot be cleared or reordered independently of the CSV", t => {
  const error = { ...warning, severity: "error" };
  for (const [original, replacement] of [
    [{ ...noDiagnostics, nullModeCount: 2 }, noDiagnostics],
    [{ ...noDiagnostics, solver: [error] }, noDiagnostics],
    [{ ...noDiagnostics, finiteSpectrumReported: true }, noDiagnostics],
    [{ ...noDiagnostics, solver: [warning, error] }, { ...noDiagnostics, solver: [error, warning] }],
    [null, noDiagnostics], [noDiagnostics, null],
  ]) {
    const r = recorded(t, run => run.resolved.modalDiagnostics = original,
      run => run.resolved.modalDiagnostics = replacement);
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false]);
    assert.match(r.refused, /modal diagnostics/);
  }
});

test("the full final empty cell is required, as are all diagnostic columns and the marker", t => {
  const clear = recorded(t, undefined, (_, f) => assert.ok(f["history.csv"].endsWith(",0,false,\r\n")));
  assert.equal(clear.status, 0);
  for (const change of [
    (_, f) => f["history.csv"] = f["history.csv"].replace(/,\r\n$/, "\r\n"),
    (_, f) => f["history.csv"] = f["history.csv"].replace(/,0,false,\r\n$/, ",1,false,\r\n"),
    (_, f) => f["history.csv"] = f["history.csv"].replace(",0,false,", ",00,false,"),
    (_, f) => f["history.csv"] = f["history.csv"].replace(",modal_solver_diagnostics", ""),
    (_, f) => dropDiagnosticColumns(f),
    r => delete r.modal_diagnostics_columns, r => delete r.resolved.modalDiagnostics,
    ...[false, 1, "true", null].map(marker => r => r.modal_diagnostics_columns = marker),
  ]) {
    const r = recorded(t, undefined, change);
    assert.deepEqual([r.status, r.ran, r.transferAuthorized], [2, false, false], String(change));
  }
});

test("a legacy origin with clean diagnostics only in the run still needs review", t => {
  const r = withMassColumns(t, enough, undefined, (run, files) => {
    delete run.modal_diagnostics_columns;
    dropDiagnosticColumns(files);
  });
  assert.deepEqual([r.status, r.ran, r.mappedRows, r.changed, r.transferAuthorized], [1, true, 3, [], false]);
  assert.deepEqual(r.origin.modalDiagnostics, { reported: noDiagnostics, reviewRequired: true });
});
