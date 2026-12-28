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
  const support = { node_id: NODE, rows: 3, full_modes: 2, load_mode_check: "review",
    on_pipe_sha256: createHash("sha256").update(bytes).digest("hex") };
  const header = "node_id,sample,time_s,fx_kn,fy_kn,fz_kn,mx_knm,my_knm,mz_knm,load_side,axes,scope,clock,full_modes," +
    "history_rows,export_rows,hydraulic_pass,column_separation,separation_time_s,stress_verified,stress_issues,load_mode_check,review_only," +
    "run_id,network_sha256,condition_id,event,event_edge_id";
  const csv = [header, ...onPipe.map(([t, ...v], i) => [NODE, i + 1, t, ...v.map(x => -x), "onStructure,plantXYZ,dynamicOnly,midpoint",
    2, 3, 3, true, false, "", true, "", "review", true, RUN, REVISION, "OPE1", "valveClosure", 11].join(","))].join("\r\n") + "\r\n";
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

test("accepts a consistent trio and reproduces its mapping", t => {
  const r = probe(t);
  assert.deepEqual([r.status, r.ran, r.mappedRows, r.changed, r.transferAuthorized], [0, true, 3, [], false]);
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

test("settings require the complete recorded selection and the original structural clock", t => {
  function check(mutate) {
    return probe(t, ({run, files}) => {
      Object.assign(run, {settings:{event:{kind:"valveClosure",edgeId:11},options:{historyNodes:[13,5,7]},
        stress:{modes:3,timeHistory:true,recordSupportHistory:true}},requested_supports:[7,5],
        resolved:{timeStepS:.02,durationS:.055,lastSampleS:.06,steps:3,retainedModes:2},timeline_samples:4});
      run.support_histories.push({...run.support_histories[0],node_id:7});
      mutate?.(run);
      files["run.json"]=JSON.stringify(run);
    });
  }
  assert.equal(check().status,0);
  for (const change of [
    r=>r.support_histories.pop(),r=>r.support_histories[1].node_id=5,r=>r.support_history_error=true,
    r=>r.settings.options.historyNodes=[5],r=>r.settings.event.edgeId=12,r=>delete r.resolved,
    r=>r.resolved.retainedModes=1,r=>r.resolved.lastSampleS=.055,r=>r.timeline_samples=3,
    r=>Object.assign(r.resolved,{timeStepS:.01,durationS:.03,lastSampleS:.03}),
  ]) assert.equal(check(change).status,2,String(change));
});
