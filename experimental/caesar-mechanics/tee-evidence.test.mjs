import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { codeStress, difference, indexOnly, investigate, parseXml, readInput, readOutput, states, surfaceStub, tees } from "./tee-evidence.mjs";

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const add = (a, b, s = 1) => a.map((v, i) => v + s * b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const E = 2e11, NU = 0.3;
const RUN = { od: 0.3, wall: 0.01 }, BRANCH = { od: 0.15, wall: 0.008 };
const inertia = ({ od, wall }) => (Math.PI * (od ** 4 - (od - 2 * wall) ** 4)) / 64;
const at = { 1: [0, 0, 0], 2: [2, 0, 0], 3: [4, 0, 0], 4: [6, 0, 0], 5: [4, 1.5, 0], 6: [4, 3, 0] };
const loads = { 4: [0, 700, -900], 6: [400, 0, 1200] };
// Free ends at 4 and 6, so statics alone fixes every moment and no stiffness assumption enters it.
const pipes = [
  { a: 1, b: 2, s: RUN, beyond: [4, 6] }, { a: 2, b: 3, s: RUN, beyond: [4, 6] }, { a: 3, b: 4, s: RUN, beyond: [4] },
  { a: 3, b: 5, s: BRANCH, beyond: [6] }, { a: 5, b: 6, s: BRANCH, beyond: [6] },
];

/** An invented export pair. `k` adds joint flexibility on the branch, `sif` scales the branch stress. */
function pair({ k = 0, sif = [1, 1], shownSif = sif, reversed = false, kind = "EXP", declared = 0, scale = 1 } = {}) {
  const rotation = { 1: [0, 0, 0] }, rows = [];
  for (const { a, b, s, beyond } of pipes) {
    const moment = (p) => beyond.reduce((m, n) => add(m, cross(add(at[n], at[p], -1), loads[n].map((v) => v * scale))), [0, 0, 0]);
    const force = beyond.reduce((f, n) => add(f, loads[n].map((v) => v * scale)), [0, 0, 0]);
    const d = add(at[b], at[a], -1), L = Math.hypot(...d), axis = d.map((v) => v / L), I = inertia(s);
    const mean = add(moment(a), moment(b)).map((v) => v / 2);
    const twist = mean.reduce((q, v, i) => q + v * axis[i], 0);
    let turn = mean.map((v, i) => (L / (E * I)) * (v + NU * twist * axis[i]));
    const branch = a === 3 && b === 5;
    if (branch) turn = add(turn, moment(a).map((v, i) => (axis[i] ? 0 : (k * v * s.od) / (E * I))));
    rotation[b] = add(rotation[a], turn);
    const Z = (2 * I) / s.od, Ma = moment(a), Mb = moment(b);
    const [ii, io] = branch ? sif : [1, 1], [si, so] = branch ? shownSif : [1, 1];
    // The branch runs along Y in the XY plane: Z is in-plane and X out-of-plane.
    const bend = (M, i, o) => (branch || a === 5 ? Math.hypot(i * M[2], o * M[0]) : Math.hypot(M[1], M[2])) / Z;
    const row = { a, b, F: [force.map((v) => -v), force], M: [Ma.map((v) => -v), Mb], S: [bend(Ma, ii, io), bend(Mb, 1, 1)], in: [si, 1], out: [so, 1] };
    if (reversed && branch) {
      Object.assign(row, { a: b, b: a });
      for (const key of ["F", "M", "S", "in", "out"]) row[key].reverse();
    }
    rows.push(row);
  }
  const label = `CASE 1 (${kind}) SYNTHETIC ${kind}`, xyz = (p, v, n = 9) => ["X", "Y", "Z"].map((c, i) => `${p}${c}="${v[i].toFixed(n)}"`).join(" ");
  const mpa = (v) => (v / 1e6).toFixed(6), two = (name, v, f) => `<${name} FROM="${f(v[0])}" TO="${f(v[1])}"/>`;
  const ends = (name, p, v) => `<${name}><FROM ${xyz(p, v[0], 6)}/><TO ${xyz(p, v[1], 6)}/></${name}>`;
  let last = null;
  const input = `<CAESARII xmlns="COADE" XML_TYPE="Input"><PIPINGMODEL JOBNAME="INVENTED" NUMISECT="${declared}">${pipes.map(({ a, b, s }) => {
    const section = s === last ? 'DIAMETER="-1.010100" WALL_THICK="-1.010100" MODULUS="-1.010100"' : `DIAMETER="${s.od * 1e3}" WALL_THICK="${s.wall * 1e3}" MODULUS="200000"`;
    last = s;
    const d = add(at[b], at[a], -1).map((v) => (v ? v * 1e3 : -1.0101));
    return `<PIPINGELEMENT FROM_NODE="${a}" TO_NODE="${b}" DELTA_X="${d[0]}" DELTA_Y="${d[1]}" DELTA_Z="${d[2]}" ${section} POISSONS="${NU}"/>`;
  }).join("")}<UNITS><LENGTH FACTOR="25.4"/><EMOD FACTOR="0.006894757293168"/></UNITS></PIPINGMODEL></CAESARII>`;
  const output = `<CAESARII XML_TYPE="Output"><PIPINGMODEL>
    <DISPLACEMENT_REPORT LOADCASE="${label}">${Object.entries(rotation).map(([n, r]) => `<NODE NUMBER="${n}"><ROTATIONS ${xyz("R", r.map((v) => (v * 180) / Math.PI), 6)}/></NODE>`).join("")}</DISPLACEMENT_REPORT>
    <GLOBAL_FORCE_REPORT LOADCASE="${label}">${rows.map((r) => `<ELEMENT FROM_NODE="${r.a}" TO_NODE="${r.b}">${ends("FORCES", "F", r.F)}${ends("MOMENTS", "M", r.M)}<UNITS FORCE_CNVCON="4.4482216" MOMENT_CNVCON="0.1129848"/></ELEMENT>`).join("")}</GLOBAL_FORCE_REPORT>
    <STRESS_REPORT LOADCASE="${label}">${rows.map((r) => `<ELEMENT FROM_NODE="${r.a}" TO_NODE="${r.b}" STRESS_CNVCON="0.006894757293168">${two("BENDING_STRESS", r.S, mpa)}${two("CODE_STRESS", r.S, mpa)}${two("SIF_IN_PLANE", r.in, String)}${two("SIF_OUT_PLANE", r.out, String)}</ELEMENT>`).join("")}</STRESS_REPORT>
    </PIPINGMODEL></CAESARII>`;
  return { input, output };
}
const run = (options) => {
  const { input, output } = pair(options), source = readInput(input), [state] = states(readOutput(output));
  const result = investigate(source, state);
  return { source, state, result, branch: result.tees[0].legs[2] };
};

test("a plain junction closes with a rigid joint and unit stress factors", () => {
  const { result, branch } = run();
  assert.equal(result.tees.length, 1);
  assert.deepEqual(result.tees[0].legs.map((l) => [l.role, l.flexibility]), [["run", "rigid"], ["run", "rigid"], ["branch", "rigid"]]);
  near(branch.impliedSif, 1, 1e-5);
  assert.equal(branch.surfaceStub, "absent");
  assert.ok(branch.detectableK < 0.02);
});

test("flexibility and stress factors are found independently", () => {
  const soft = run({ k: 0.5 }).branch;
  assert.equal(soft.flexibility, "flexible");
  near(soft.impliedSif, 1, 1e-5);
  assert.ok(soft.addedK > 0.4 && soft.addedK < 0.7);
  const stressed = run({ sif: [2, 5] }).branch;
  assert.equal(stressed.flexibility, "rigid");
  assert.deepEqual(stressed.printedSif, [2, 5]);
  near(stressed.bendingOverPrintedSif, 1, 1e-5); // both planes must be assigned correctly
});

test("a printed unit factor does not hide a stress built with another one", () => {
  const { branch } = run({ sif: [2, 5], shownSif: [1, 1] });
  assert.deepEqual(branch.printedSif, [1, 1]);
  assert.ok(branch.impliedSif > 2 && branch.bendingOverPrintedSif > 2);
});

test("a generated surface node on the branch is reported, and one elsewhere is unresolved", () => {
  const { source, state } = run(), [tee] = tees(source.elements);
  const stubbed = (far) => ({ ...state, actions: [
    ...state.actions.filter((r) => !(r.from === 3 && r.to === 5)), { from: 3, to: 99 }, { from: 99, to: far }] });
  const found = surfaceStub(source.elements, tee, stubbed(5));
  assert.deepEqual([found.element.from, found.element.to], [99, 5]);
  near(found.length, 1.5 - RUN.od / 2, 1e-9);
  assert.equal(surfaceStub(source.elements, tee, stubbed(98)), "unresolved");
});

test("reversing a reported leg changes nothing", () => {
  const [a, b] = [false, true].map((reversed) => run({ k: 0.5, sif: [2, 5], reversed }).branch);
  for (const key of ["flexibility", "surfaceStub"]) assert.equal(a[key], b[key]);
  for (const key of ["impliedSif", "addedK", "bendingOverPrintedSif"]) near(a[key], b[key], 1e-6);
});

test("too little load or no control pipe is inconclusive, never rigid", () => {
  assert.equal(run({ scale: 1e-4 }).branch.flexibility, "inconclusive");
  const { source, state } = run();
  const bare = { ...source, elements: source.elements.filter((e) => e.from === 2 || e.from === 3) };
  const result = investigate(bare, state);
  assert.equal(result.controls.usable, false);
  assert.ok(result.tees[0].legs.every((l) => l.flexibility === "inconclusive"));
});

test("stress change from indices alone matches a hand calculation", () => {
  const { source, state } = run();
  const { od, wall } = BRANCH, Z = (2 * inertia(BRANCH)) / od, A = (Math.PI * (od ** 2 - (od - 2 * wall) ** 2)) / 4;
  // The branch tip load gives in-plane 400 × 3, out-of-plane 1200 × 3 and no axial force.
  near(indexOnly(source, state, 0, 2, [5, 2, 5, 1]), Math.hypot(2 * 1200, 5 * 3600) / Z / 1e6, 1e-3);
  near(codeStress([5, 1, 1, 1], { axial: -4000, inPlane: 0, outPlane: 0, torsion: 0 }, { A, Z }), 20000 / A, 1e-6);
});

test("an operating minus sustained difference replaces a missing expansion case", () => {
  const load = (kind, scale) => readOutput(pair({ kind, scale }).output)[0];
  const [state] = states([load("OPE", 3), load("SUS", 1)]);
  assert.equal(state.kind, "DIFF");
  const branch = investigate(readInput(pair().input), state).tees[0].legs[2];
  assert.equal(branch.flexibility, "rigid");
  assert.equal(states([load("SUS", 1)]).length, 0);
  assert.throws(() => difference(load("OPE", 1), { rotations: new Map(), actions: [] }));
});

test("the declared count is carried and only square junctions are used", () => {
  assert.equal(run({ declared: 3 }).result.declaredIntersections, 3);
  const { elements } = run().source;
  assert.equal(tees(elements.map((e) => (e.to === 5 ? { ...e, delta: [1, 1, 0] } : e))).length, 0);
  assert.throws(() => parseXml("<A><B></A>"));
  assert.throws(() => readInput(pair().output));
});

test("the command prints no node number, name or path", () => {
  const dir = mkdtempSync(join(tmpdir(), "tee-evidence-")), tool = fileURLToPath(new URL("tee-evidence.mjs", import.meta.url));
  try {
    const { input, output } = pair(), files = ["in.xml", "out.xml"].map((f) => join(dir, f));
    writeFileSync(files[0], input); writeFileSync(files[1], output);
    const text = execFileSync(process.execPath, [tool, ...files], { encoding: "utf8" });
    assert.equal(JSON.parse(text).signOff, false);
    assert.doesNotMatch(text, /INVENTED|SYNTHETIC|node|\.xml/i);
    const failed = spawnSync(process.execPath, [tool, files[1], files[0]], { encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.ok(!failed.stderr.includes(dir));
  } finally { rmSync(dir, { recursive: true }); }
});
