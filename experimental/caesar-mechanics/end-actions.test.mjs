import test from "node:test";
import assert from "node:assert/strict";
import { elements, audit, attribute, summarize, transfer, expansionStress, section, runElements, add, scale, cross, sub, dot, norm } from "./end-actions.mjs";

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol*Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const cases = { operating: "OPE", sustained: "SUS", expansion: "EXP" };
const OD = 0.1, WALL = 0.01, R = 0.3, IIN = 1.6, IOUT = 1.3;

// An invented pipe: 1 m along X, a 90 degree bend to Y, then 1 m along Y. All data are synthetic.
// The mid point is stationed. The near tangent is stationed only when `near` is true.
function model({ near = true, wrongSign = false } = {}) {
  const F = [300, -200, 500], M = [400, -700, 900], q = Math.SQRT1_2;
  const points = { 1: [0,0,0], 2: [1-R,0,0], 3: [1-R+R*q, R*(1-q), 0], 4: [1,R,0], 5: [1,1,0] };
  const axis = { 1: [1,0,0], 2: [1,0,0], 3: [q,q,0], 4: [0,1,0], 5: [0,1,0] };
  const chain = near ? [1,2,3,4,5] : [1,3,4,5], { z, area } = section(OD, WALL), pairs = chain.slice(1).map((to, i) => [chain[i], to]);
  // Range moment acting on the cut whose outward side is the remaining pipe.
  const cut = n => transfer(F, M, points[n]).moment;
  const v = (tag, p, a) => `<${tag} ${["X","Y","Z"].map((c, i) => `${p}${c}="${a[i]}"`).join(" ")}/>`;
  const forces = (name, extra) => `<GLOBAL_FORCE_REPORT LOADCASE="${name}">` + pairs.map(([a, b]) => {
    const m0 = add(scale(cut(a), -1), extra), m1 = add(scale(cut(b), wrongSign ? -1 : 1), scale(extra, -1));
    return `<ELEMENT FROM_NODE="${a}" TO_NODE="${b}"><FORCES>${v("FROM","F",F)}${v("TO","F",scale(F,-1))}</FORCES>` +
      `<MOMENTS>${v("FROM","M",m0)}${v("TO","M",m1)}</MOMENTS><UNITS FORCE=" N." MOMENT=" N.m. "/></ELEMENT>`;
  }).join("") + "</GLOBAL_FORCE_REPORT>";
  const none = `<GLOBAL_FORCE_REPORT LOADCASE="SUS">` + pairs.map(([a, b]) => `<ELEMENT FROM_NODE="${a}" TO_NODE="${b}"><FORCES>` +
    `${v("FROM","F",[0,0,0])}${v("TO","F",[0,0,0])}</FORCES><MOMENTS>${v("FROM","M",[5,6,7])}${v("TO","M",[-5,-6,-7])}</MOMENTS>` +
    `<UNITS FORCE=" N." MOMENT=" N.m. "/></ELEMENT>`).join("") + "</GLOBAL_FORCE_REPORT>";
  const stress = report => `<${report} LOADCASE="EXP">` + pairs.map(([a, b]) => {
    const onBend = a > 1 && b < 5, ends = [a, b].map((n, e) => {
      const f = onBend || (!near && a === 1 && e === 1) ? [IIN, IOUT] : [1, 1], axial = dot(F, axis[n])/area;
      return { f, axial, ...expansionStress({ moment: cut(n), axis: axis[n], normal: [0,0,1], iIn: f[0], iOut: f[1], axialPa: axial, z }) };
    });
    const t = (tag, get) => `<${tag} FROM="${get(ends[0])}" TO="${get(ends[1])}"/>`;
    return `<ELEMENT FROM_NODE="${a}" TO_NODE="${b}" STRESS_UNITS=" KPa">` + t("CODE_STRESS", e => e.code/1e3) +
      t("BENDING_STRESS", e => e.bending/1e3) + t("TORSION_STRESS", e => e.torsion/1e3) + t("F_A", e => e.axial/1e3) +
      t("SIF_IN_PLANE", e => e.f[0]) + t("SIF_OUT_PLANE", e => e.f[1]) + t("SIF_TORSION", () => 1) + t("SIF_AXIAL", () => 1) + "</ELEMENT>";
  }).join("") + `</${report}>`;
  const output = forces("OPE", [5,6,7]) + none + stress("STRESS_REPORT") + stress("COMPONENT_STRESS_REPORT");
  const blank = 'DIAMETER="-1.010100" WALL_THICK="-1.010100"';
  const input = '<LENGTH LABEL="mm."/><DIAMETER LABEL="mm."/><THICKNESS LABEL="mm."/>' +
    `<PIPINGELEMENT FROM_NODE="1" TO_NODE="4" DELTA_X="1000" DELTA_Y="-1.010100" DELTA_Z="-1.010100" DIAMETER="100" WALL_THICK="10">` +
    `<BEND RADIUS="300" ANGLE1="-2.0202" NODE1="3" ANGLE2="${near ? 0 : -1.0101}" NODE2="${near ? 2 : -1.0101}" ANGLE3="-1.0101" NODE3="-1.0101"/></PIPINGELEMENT>` +
    `<PIPINGELEMENT FROM_NODE="4" TO_NODE="5" DELTA_X="-1.010100" DELTA_Y="1000" DELTA_Z="-1.010100" ${blank}/>`;
  return { input, output, cut, z };
}

test("moment transfer follows equilibrium about either end", () => {
  const f = [1,2,3], m = [4,5,6], r = [7,-8,9], far = transfer(f, m, r);
  assert.deepEqual(add(f, far.force), [0,0,0]);
  assert.ok(norm(add(add(m, far.moment), cross(r, far.force))) < 1e-12);
  assert.ok(norm(sub(transfer(far.force, far.moment, scale(r, -1)).moment, m)) < 1e-12);
});

test("planes are weighted separately and sign does not change the range", () => {
  const p = { axis: [1,0,0], normal: [0,0,1], iIn: 2, iOut: 3, z: 1 };
  close(expansionStress({ ...p, moment: [0,0,5] }).bending, 10);
  close(expansionStress({ ...p, moment: [0,5,0] }).bending, 15);
  close(expansionStress({ ...p, moment: [8,0,3], axialPa: -2 }).code, Math.hypot(8, 8));
  close(expansionStress({ ...p, moment: [-8,0,-3], axialPa: 2 }).code, Math.hypot(8, 8));
});

test("signed range closes on straights and bends and reproduces printed stress", () => {
  const { input, output } = model(), s = summarize(audit(input, output, cases));
  for (const k of ["forceClosureN", "straightMomentClosureNm", "bendMomentClosureNm"]) assert.ok(s[k].count && s[k].peak < 1e-8, k);
  assert.ok(s.stressMpa.unitFactors.count && s.stressMpa.unitFactors.peak < 1e-6);
  assert.ok(s.stressMpa.bends.count && s.stressMpa.bends.peak < 1e-6);
  assert.equal(s.nearTangentHoldoutMpa.count, 1);
  assert.ok(s.nearTangentHoldoutMpa.peak < 1e-6);
});

test("a reversed end convention is detected", () => {
  const { input, output } = model({ wrongSign: true });
  assert.ok(summarize(audit(input, output, cases)).straightMomentClosureNm.peak > 100);
});

test("an unprinted near tangent is recovered from the leg start", () => {
  const { input, output, cut, z } = model({ near: false }), a = audit(input, output, cases);
  assert.equal(summarize(a).nearTangentsNotPrinted, 1);
  assert.ok(norm(sub(a.bends[0].moment, cut(2))) < 1e-9);
  close(a.bends[0].near.mi, cut(2)[2]);
  assert.ok(z > 0);
});

test("a missing factor and a wrong action are separated and can cancel", () => {
  const { input, output } = model(), a = audit(input, output, cases);
  const path = runElements(a.act, 2, 4), ends = a.ends.filter(e => path.includes(e.key));
  const ref = Math.max(...ends.map(e => e.printed.code))/1e6, plain = Math.max(...ends.map(e => e.plain.code))/1e6;
  const row = (quantity, r, c) => ({ quantity, node: 2, to: 4, reference: [r], calculated: [c] });
  const report = calc => ({ cases: [{ name: "EXP", rows: [row("S_E", ref, calc), row("SIF", IIN, 1)] }] });
  const run = attribute(a, report(ref), "EXP").largest[0];
  close(run.error, 0); close(run.split.factors, plain - ref); close(run.split.actions, ref - plain);
  close(attribute(a, report(plain), "EXP").largest[0].split.actions, 0);
  assert.throws(() => attribute(a, { cases: [] }, "EXP"), /Missing/);
});

test("ambiguous paths, units and duplicate cases are refused", () => {
  const act = new Map([["1>2",{from:1,to:2}],["2>3",{from:2,to:3}],["1>3",{from:1,to:3}]]);
  assert.equal(runElements(act, 1, 3), null);
  const { input, output } = model();
  assert.throws(() => audit(input.replace('LENGTH LABEL="mm."', 'LENGTH LABEL="in."'), output, cases), /units/);
  assert.throws(() => audit(input, output.replaceAll(" N.m. ", " ft.lb. "), cases), /units/);
  assert.throws(() => audit(input, output + output, cases), /ambiguous/);
});

test("N per square millimetre scales stress and pressure but never factors or ratios", () => {
  const read = units => elements(`<STRESS_REPORT LOADCASE="L1"><ELEMENT FROM_NODE="1" TO_NODE="2" STRESS_UNITS="${units}">
    <CODE_STRESS FROM="2.5" TO="0"/><SLP FROM="-1" TO="12"/><SIF_IN_PLANE FROM="2" TO="1"/><RATIO FROM="1" TO="0.5"/>
    </ELEMENT></STRESS_REPORT>`, "STRESS_REPORT", "L1").get("1>2");
  const row = read(" N./sq.mm. ");
  assert.deepEqual(row.CODE_STRESS, [2500, 0]);
  assert.deepEqual(row.SLP, [-1000, 12000]);
  assert.deepEqual(row.SIF_IN_PLANE, [2, 1]);
  assert.deepEqual(row.RATIO, [1, 0.5]);
  assert.deepEqual(read("KPa").CODE_STRESS, [2.5, 0]);
  assert.throws(() => read("unknown"), /Unsupported units/);
});
