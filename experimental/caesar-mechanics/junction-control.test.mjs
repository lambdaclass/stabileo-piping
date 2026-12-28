import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readInput, readOutput } from "./tee-evidence.mjs";
import { assess, controlPipes, declarations, expansionStates, readStressParts, verdict } from "./junction-control.mjs";

const add = (a, b, s = 1) => a.map((v, i) => v + s * b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const E = 2e11, NU = 0.3, RUN = { od: 0.3, wall: 0.01 }, BRANCH = { od: 0.15, wall: 0.008 };
const inertia = ({ od, wall }) => (Math.PI * (od ** 4 - (od - 2 * wall) ** 4)) / 64;
// An invented tee at node 5 with free ends at 6 and 10, so statics alone fixes every moment.
const at = { 1: [0, 0, 0], 2: [2, 0, 0], 3: [4, 0, 0], 4: [6, 0, 0], 5: [8, 0, 0], 6: [10, 0, 0], 7: [8, 1.5, 0], 8: [8, 3, 0], 9: [8, 4.5, 0], 10: [8, 6, 0] };
const pipes = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]].map(([a, b]) => ({ a, b, s: RUN, beyond: b === 6 ? [6] : [6, 10] }))
  .concat([[5, 7], [7, 8], [8, 9], [9, 10]].map(([a, b]) => ({ a, b, s: BRANCH, beyond: [10] })));
const CASES = [
  { n: 1, kind: "OPE", loads: { 6: [0, 9000, -7000], 10: [6000, 0, 11000] } },
  { n: 2, kind: "SUS", loads: { 6: [0, 1000, 500], 10: [-800, 0, 1500] } },
];

/** `k` adds joint flexibility on the branch, `sif` scales its stress, `shown` is the printed column,
 * `torsionFactor` scales the torsion stress of one run leg and `link` unbalances the branch moment in one case. */
function pair({ k = 0, sif = [1, 1], shown = sif, torsionFactor = 1, type = "", link = 0 } = {}) {
  const solve = (loads, first) => {
    const rotation = { 1: [0, 0, 0] }, rows = [];
    for (const { a, b, s, beyond } of pipes) {
      const moment = (p) => beyond.reduce((m, n) => add(m, cross(add(at[n], at[p], -1), loads[n])), [0, 0, 0]);
      const force = beyond.reduce((f, n) => add(f, loads[n]), [0, 0, 0]);
      const d = add(at[b], at[a], -1), L = Math.hypot(...d), axis = d.map((v) => v / L), I = inertia(s), branch = a === 5 && b === 7;
      const mean = add(moment(a), moment(b)).map((v) => v / 2), twist = mean.reduce((q, v, i) => q + v * axis[i], 0);
      let turn = mean.map((v, i) => (L / (E * I)) * (v + NU * twist * axis[i]));
      if (branch) turn = add(turn, moment(a).map((v, i) => (axis[i] ? 0 : (k * v * s.od) / (E * I))));
      rotation[b] = add(rotation[a], turn);
      // A hidden link moves the branch moment away from the node without a printed element.
      const Ma = branch ? add(moment(a), [first ? link : 0, 0, 0]) : moment(a);
      rows.push({ a, b, s, branch, axis, F: [force.map((v) => -v), force], M: [Ma.map((v) => -v), moment(b)] });
    }
    return { rotation, rows };
  };
  const solved = CASES.map((c, i) => ({ ...c, ...solve(c.loads, i === 0) }));
  const xyz = (p, v, n) => ["X", "Y", "Z"].map((c, i) => `${p}${c}="${v[i].toFixed(n)}"`).join(" ");
  const ends = (name, p, v) => `<${name}><FROM ${xyz(p, v[0], 6)}/><TO ${xyz(p, v[1], 6)}/></${name}>`;
  const two = (name, v) => `<${name} FROM="${v[0].toFixed(6)}" TO="${v[1].toFixed(6)}"/>`;
  const reports = solved.map(({ n, kind, rotation, rows }) => {
    const label = `CASE ${n} (${kind}) INVENTED`;
    return `<DISPLACEMENT_REPORT LOADCASE="${label}">${Object.entries(rotation).map(([node, r]) => `<NODE NUMBER="${node}"><ROTATIONS ${xyz("R", r.map((v) => (v * 180) / Math.PI), 6)}/></NODE>`).join("")}</DISPLACEMENT_REPORT>
    <GLOBAL_FORCE_REPORT LOADCASE="${label}">${rows.map((r) => `<ELEMENT FROM_NODE="${r.a}" TO_NODE="${r.b}">${ends("FORCES", "F", r.F)}${ends("MOMENTS", "M", r.M)}<UNITS FORCE_CNVCON="4.4482216" MOMENT_CNVCON="0.1129848"/></ELEMENT>`).join("")}</GLOBAL_FORCE_REPORT>`;
  });
  // The expansion case prints stresses only, built from the difference of the two solved cases.
  const stress = solved[0].rows.map((r, i) => {
    const Z = (2 * inertia(r.s)) / r.s.od, M = [0, 1].map((end) => add(r.M[end], solved[1].rows[i].M[end], -1));
    const along = (m) => m.reduce((q, v, j) => q + v * r.axis[j], 0);
    // Branch pipes run along Y in the XY plane: Z is in-plane and X out-of-plane.
    const bend = (m, [fi, fo]) => (r.s === BRANCH ? Math.hypot(fi * m[2], fo * m[0]) : Math.hypot(m[1], m[2])) / Z / 1e6;
    const f = r.branch ? [sif, [1, 1]] : [[1, 1], [1, 1]], t = r.b === 5 ? [1, torsionFactor] : [1, 1], col = r.branch ? shown : [1, 1];
    return `<ELEMENT FROM_NODE="${r.a}" TO_NODE="${r.b}" STRESS_CNVCON="0.006894757293168">${two("AXIAL_STRESS", [0, 0])}${two("BENDING_STRESS", M.map((m, e) => bend(m, f[e])))}${two("TORSION_STRESS", M.map((m, e) => (t[e] * Math.abs(along(m))) / (2 * Z) / 1e6))}${two("CODE_STRESS", [0, 0])}${two("SIF_IN_PLANE", [col[0], 1])}${two("SIF_OUT_PLANE", [col[1], 1])}</ELEMENT>`;
  });
  let last = null;
  const input = `<CAESARII XML_TYPE="Input"><PIPINGMODEL NUMISECT="${type ? 1 : 0}">${pipes.map(({ a, b, s }) => {
    const section = s === last ? 'DIAMETER="-1.010100" WALL_THICK="-1.010100" MODULUS="-1.010100"' : `DIAMETER="${s.od * 1e3}" WALL_THICK="${s.wall * 1e3}" MODULUS="200000"`;
    last = s;
    const d = add(at[b], at[a], -1).map((v) => (v ? v * 1e3 : -1.0101));
    const record = b === 5 ? `<SIF NODE="5.000000" TYPE="${type || "-1.010100"}" SIF_IN="-1.010100" BRANCHNODE="-1.010100"/><SIF NODE="-1.010100" TYPE="-1.010100"/>` : "";
    return `<PIPINGELEMENT FROM_NODE="${a}" TO_NODE="${b}" DELTA_X="${d[0]}" DELTA_Y="${d[1]}" DELTA_Z="${d[2]}" ${section} POISSONS="${NU}">${record}</PIPINGELEMENT>`;
  }).join("")}<UNITS><LENGTH FACTOR="25.4"/><EMOD FACTOR="0.006894757293168"/></UNITS></PIPINGMODEL></CAESARII>`;
  const output = `<CAESARII XML_TYPE="Output"><PIPINGMODEL>${reports.join("")}<STRESS_REPORT LOADCASE="CASE 3 (EXP) L3=L1-L2">${stress.join("")}</STRESS_REPORT></PIPINGMODEL></CAESARII>`;
  return { input, output };
}

function run(options) {
  const { input, output } = pair(options), source = readInput(input);
  const states = expansionStates(readOutput(output), readStressParts(output));
  const runs = states.map((s) => assess(source, declarations(input), s));
  return { runs, states, verdicts: verdict(runs) };
}

test("a plain junction is reported plain on every count", () => {
  const { runs, states, verdicts: [v] } = run();
  assert.equal(states.length, 1);
  assert.equal(runs[0].nullControls.closure.count, 6);
  assert.deepEqual([v.stressFactors, v.joint, v.offset], ["unit", "rigid within band", "absent"]);
  assert.equal(v.factors.measured, 3);
  assert.ok(v.factors.worstDeviation < 1e-4 && v.flexibility.worstK < 0.01);
  assert.ok(v.factors.torsionMeasured >= 1 && v.factors.worstTorsionDeviation < 1e-4);
});

test("the expansion state is the difference its label names, not either case", () => {
  const { states: [s] } = run();
  const row = s.actions.find((r) => r.from === 9 && r.to === 10);
  // 6800 N and 9500 N are the differences of the two free-end loads over 1.5 m.
  assert.ok(Math.abs(Math.hypot(...row.moments[0]) - 1.5 * Math.hypot(6800, 9500)) < 1e-3);
  assert.equal(s.printed, 2);
});

test("a factor in the stress is found even when the printed column says one", () => {
  assert.equal(run({ sif: [2.2, 3.1], shown: [1, 1] }).verdicts[0].stressFactors, "not unit");
  assert.equal(run({ sif: [1, 1], shown: [1.5, 1] }).verdicts[0].stressFactors, "not unit");
  const v = run({ sif: [2.2, 3.1] }).verdicts[0];
  assert.equal(v.factors.offUnit, 1);
  assert.equal(v.joint, "rigid within band");
});

test("a torsion factor is reported apart from bending", () => {
  const v = run({ torsionFactor: 1.7 }).verdicts[0];
  assert.equal(v.stressFactors, "unit");
  assert.ok(Math.abs(v.factors.worstTorsionDeviation - 0.7) < 1e-3);
});

test("joint flexibility is found with unit factors, and stays apart from them", () => {
  const v = run({ k: 1.5 }).verdicts[0];
  assert.deepEqual([v.stressFactors, v.joint], ["unit", "flexible"]);
  assert.equal(v.flexibility.outsideBand, 1);
  // The reported k is scaled by the mean moment of the leg, so it only approximates the entered 1.5.
  assert.ok(v.flexibility.worstK > 1 && v.flexibility.worstK < 2.5);
});

test("end actions that do not balance at the node are not called an absent offset", () => {
  assert.equal(run({ link: 4000 }).verdicts[0].offset, "unbalanced");
});

test("a typed junction is a positive control, never a target", () => {
  const { runs: [r], verdicts } = run({ type: "3.000000", sif: [1.4, 1.9] });
  assert.equal(verdicts.length, 0);
  assert.equal(r.positiveControls.length, 1);
  assert.ok(r.positiveControls[0].legs[2].factor.bending > 1.3);
});

test("controls are chosen from the input alone and never touch a junction", () => {
  const picked = controlPipes(readInput(pair().input).elements).map((e) => `${e.from}-${e.to}`);
  assert.deepEqual(picked, ["1-2", "2-3", "3-4", "7-8", "8-9", "9-10"]);
});

test("an unusable control band leaves flexibility unmeasured", () => {
  const { runs } = run();
  runs[0].nullControls.closure = { ...runs[0].nullControls.closure, p95: 0.2 };
  assert.equal(verdict(runs)[0].joint, "unmeasured");
});

test("the command prints aggregates only and hides paths on failure", () => {
  const dir = mkdtempSync(join(tmpdir(), "junction-control-")), script = fileURLToPath(new URL("./junction-control.mjs", import.meta.url));
  try {
    const { input, output } = pair();
    writeFileSync(join(dir, "in.xml"), input); writeFileSync(join(dir, "out.xml"), output);
    const ok = spawnSync(process.execPath, [script, join(dir, "in.xml"), join(dir, "out.xml")], { encoding: "utf8" });
    const report = JSON.parse(ok.stdout);
    assert.equal(report.schema, "caesar-junction-control/1");
    assert.equal(report.signOff, false);
    assert.equal(report.targets[0].stressFactors, "unit");
    assert.ok(!/FROM_NODE|in\.xml|"node"/.test(ok.stdout));
    const bad = spawnSync(process.execPath, [script, join(dir, "secret-name.xml"), join(dir, "out.xml")], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.ok(!bad.stderr.includes("secret-name") && !bad.stderr.includes(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
