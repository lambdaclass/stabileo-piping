// Invented line and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { fittings, modulus, endEvidence, evidence, summarize, pair, readExpansion, study, bendFormula } from "./fitting-factors.mjs";

const pipe = (from, to, od = 0.2, wall = 0.01, extra = {}) => ({ from, to, od, wall, bend: false, rigid: false, reducer: false, bendNodes: [], bendRadius: null, ...extra });
// 1-2-3 straight, bend ending at 4 with a generated point 39, tee at 5 (branch to 9), smaller pipe after 6.
const line = () => [
  pipe(1, 2), pipe(2, 3), pipe(3, 4, 0.2, 0.01, { bend: true, bendRadius: 0.3, bendNodes: [39] }), pipe(4, 5),
  pipe(5, 6), pipe(5, 9), pipe(6, 7, 0.15, 0.008), pipe(7, 8, 0.15, 0.008, { rigid: true }),
];

/** A printed end built from a bending moment, a torque and the factor the "reference" really used. */
function printed(e, ends, { used, shown = used, Z = modulus(e) } = {}) {
  const row = { from: e.from, to: e.to, axial: [0, 0], bending: [], torsion: [], code: [], inPlane: [], outPlane: [] }, moments = [];
  ends.forEach(([mb, mt], k) => {
    moments.push([mb, 0, mt]);
    row.bending[k] = used[k] * mb / Z; row.torsion[k] = mt / (2 * Z);
    row.code[k] = Math.hypot(row.bending[k], 2 * row.torsion[k]);
    row.inPlane[k] = shown[k]; row.outPlane[k] = shown[k];
  });
  return { row, moments };
}
const state = (parts) => ({
  stresses: parts.map((p) => p.row),
  moments: new Map(parts.map((p) => [`${p.row.from}>${p.row.to}`, p.moments])),
});

test("fitting type comes from input topology and records only", () => {
  const m = fittings(line(), new Set([2]));
  assert.equal(m.end(1, 2).kind, "plain");
  assert.equal(m.end(2, 1).kind, "declared inline");
  assert.equal(m.end(4, 3).kind, "bend");
  assert.equal(m.end(4, 5).kind, "bend");
  assert.equal(m.end(39, 3).kind, "bend"); // generated station
  assert.equal(m.end(5, 9).kind, "undeclared junction");
  assert.equal(fittings(line(), new Set([5])).end(5, 9).kind, "declared tee");
  assert.equal(m.end(6, 5).kind, "size change");
  assert.equal(m.end(6, 7).kind, "size change");
  assert.equal(m.end(7, 6).kind, "beside size change");
  assert.equal(m.end(8, 7).kind, "rigid");
  assert.equal(m.end(77, 78).kind, "generated");
});

test("the implied factor recovers what was used, with torsion present and no axis assumed", () => {
  const els = line(), m = fittings(els);
  const p = printed(els[0], [[4000, 3000], [9000, 3000]], { used: [1, 2.5] });
  const c = state([p]);
  const [a, b] = [0, 1].map((k) => endEvidence(m, c, p.row, k));
  assert.ok(Math.abs(a.implied - 1) < 1e-12 && a.verdict === "unit factor applied");
  assert.ok(Math.abs(b.implied - 2.5) < 1e-12 && b.verdict === "factor applied");
  assert.ok(a.codeCloses && b.codeCloses);
});

test("a printed factor that the stress does not contain is not accepted", () => {
  const els = line(), m = fittings(els);
  const p = printed(els[0], [[4000, 0], [9000, 0]], { used: [1, 1], shown: [1, 2.5] });
  assert.equal(endEvidence(m, state([p]), p.row, 1).verdict, "unexplained");
});

test("unequal plane factors bound the implied value instead of fixing it", () => {
  const els = line(), m = fittings(els);
  const p = printed(els[0], [[4000, 0], [9000, 0]], { used: [1, 1.8] });
  p.row.inPlane[1] = 2; p.row.outPlane[1] = 1.5;
  assert.equal(endEvidence(m, state([p]), p.row, 1).verdict, "factor applied");
  p.row.inPlane[1] = 1.2; p.row.outPlane[1] = 1.5;
  assert.equal(endEvidence(m, state([p]), p.row, 1).verdict, "unexplained");
});

test("too little bending, a missing moment or a missing section are never a verdict on the factor", () => {
  const els = line(), m = fittings(els);
  const p = printed(els[0], [[1, 0], [1, 0]], { used: [1, 3] });
  assert.equal(endEvidence(m, state([p]), p.row, 1).verdict, "unloaded");
  assert.equal(endEvidence(m, { moments: new Map(), stresses: [p.row] }, p.row, 1).verdict, "no moments");
  const g = { ...p.row, from: 77, to: 78 };
  assert.equal(endEvidence(m, state([{ row: g, moments: p.moments }]), g, 0).verdict, "no section");
});

test("a stress printed with the neighbouring pipe's section is recognized as such", () => {
  const els = line(), m = fittings(els);
  // Element 5-6 at the size change, stress built with the smaller pipe's modulus and a factor of 1.6.
  const p = printed(els[4], [[5000, 0], [5000, 0]], { used: [1, 1.6], Z: modulus(els[6]) });
  p.row.bending[0] = 5000 / modulus(els[4]); p.row.code[0] = p.row.bending[0];
  const e = endEvidence(m, state([p]), p.row, 1);
  assert.equal(e.kind, "size change");
  assert.equal(e.verdict, "adjoining section");
  assert.ok(e.implied > 1.6 * 1.5); // with its own section the factor would look far too large
});

test("pairing separates a factor difference from an end action difference", () => {
  const els = line(), m = fittings(els);
  const tee = printed(els[5], [[6000, 0], [0, 0]], { used: [1, 1] }); // junction end printed with unit factor
  const run = printed(els[0], [[3000, 0], [8000, 0]], { used: [1, 1] });
  const c = state([tee, run]), mpa = (p) => Math.max(...p.row.code) / 1e6;
  const rows = [
    // Same moments, calculated factor 3: all of the difference is the factor.
    { quantity: "S_E", node: 5, to: 9, reference: [mpa(tee)], calculated: [3 * mpa(tee)] },
    { quantity: "SIF", node: 5, to: 9, reference: [1], calculated: [3] },
    // Same factor, larger calculated stress: none of it is the factor.
    { quantity: "S_E", node: 1, to: 2, reference: [mpa(run)], calculated: [mpa(run) + 12] },
    { quantity: "SIF", node: 1, to: 2, reference: [1], calculated: [1] },
    { quantity: "End S_E", node: 5, to: 9, reference: [mpa(tee)], calculated: [3 * mpa(tee)] },
    { quantity: "S_E", node: 70, to: 71, reference: [1], calculated: [1] },
  ];
  const out = pair(m, c, { rows });
  const j = out.runs["undeclared junction"].worst, p = out.runs.plain.worst;
  assert.ok(j.factorMismatch && Math.abs(j.factorPartMpa - j.deltaMpa) < 1e-9 && Math.abs(j.remainderMpa) < 1e-9);
  assert.equal(j.referenceEvidence, "unit factor applied");
  assert.ok(!p.factorMismatch && Math.abs(p.factorPartMpa) < 1e-9 && Math.abs(p.remainderMpa - 12) < 1e-9);
  assert.equal(out.runs.plain.peaks, 1);
  assert.equal(out.runs.plain.peaksWithFactorMismatch, 0);
  assert.equal(out.unmatchedRuns, 1);
  assert.equal(out.ends["undeclared junction"].ends, 1);
});

test("the factor split is withheld when the printed stress does not close on its own parts", () => {
  const els = line(), m = fittings(els);
  const run = printed(els[0], [[3000, 0], [8000, 0]], { used: [1, 1] });
  run.row.code[1] *= 1.3;
  const out = pair(m, state([run]), { rows: [
    { quantity: "S_E", node: 1, to: 2, reference: [50], calculated: [80] },
    { quantity: "SIF", node: 1, to: 2, reference: [1], calculated: [2] },
  ] });
  assert.equal(out.runs.plain.worst.factorPartMpa, null);
});

test("the summary counts by type and carries no identifiers", () => {
  const els = line(), m = fittings(els);
  const c = state([printed(els[0], [[4000, 0], [9000, 0]], { used: [1, 1] }), printed(els[3], [[7000, 0], [2000, 0]], { used: [2, 1] })]);
  const s = summarize(evidence(m, c));
  assert.equal(s.plain.ends, 2);
  assert.equal(s.bend.printedAboveOne, 1);
  assert.equal(s.bend.verdicts["factor applied"], 1);
  assert.ok(!/\b(39|from|to|node)\b/.test(JSON.stringify(s)));
});

test("bend probe: the two planes keep the tabulated 0.75/0.9 ratio and never fall below one", () => {
  const [i, o] = bendFormula(pipe(1, 2, 0.2, 0.01, { bendRadius: 0.3 }));
  assert.ok(Math.abs(o / i - 0.75 / 0.9) < 1e-12 && i > 1);
  assert.deepEqual(bendFormula(pipe(1, 2, 0.2, 0.05, { bendRadius: 2 })), [1, 1]);
});

// A minimal invented export pair, in mm, N·m and MPa.
const el = (a, b, more = "", inner = "") => `<PIPINGELEMENT FROM_NODE="${a}" TO_NODE="${b}" DELTA_X="1000" ${more}>${inner}</PIPINGELEMENT>`;
const INPUT = `<?xml version="1.0"?><CAESARII XML_TYPE="Input"><PIPINGMODEL NUMISECT="0">
<UNITS><LENGTH FACTOR="25.4"/><EMOD FACTOR="6894.757293168"/></UNITS>
${el(10, 20, 'DIAMETER="200" WALL_THICK="10" MODULUS="2e11"')}${el(20, 30, 'DIAMETER="-1.0101"', '<SIF NODE="30" TYPE="-1.0101"/>')}
</PIPINGMODEL></CAESARII>`;
const force = (label, rows) => `<GLOBAL_FORCE_REPORT LOADCASE="${label}">${rows.map(([a, b, m0, m1]) =>
  `<ELEMENT FROM_NODE="${a}" TO_NODE="${b}"><UNITS FORCE_CNVCON="4.4482216" MOMENT_CNVCON="0.1129848"/><FORCES><FROM FX="0" FY="0" FZ="0"/><TO FX="0" FY="0" FZ="0"/></FORCES>` +
  `<MOMENTS><FROM MX="0" MY="${m0}" MZ="0"/><TO MX="0" MY="${m1}" MZ="0"/></MOMENTS></ELEMENT>`).join("")}</GLOBAL_FORCE_REPORT>`;
const stress = (label, rows) => `<STRESS_REPORT LOADCASE="${label}">${rows.map(([a, b, s0, s1, i1]) =>
  `<ELEMENT FROM_NODE="${a}" TO_NODE="${b}" STRESS_CNVCON="0.006894757293168"><AXIAL_STRESS FROM="0" TO="0"/><BENDING_STRESS FROM="${s0}" TO="${s1}"/>` +
  `<TORSION_STRESS FROM="0" TO="0"/><CODE_STRESS FROM="${s0}" TO="${s1}"/><SIF_IN_PLANE FROM="1" TO="${i1}"/><SIF_OUT_PLANE FROM="1" TO="${i1}"/></ELEMENT>`).join("")}</STRESS_REPORT>`;

test("an expansion range without its own force report uses the signed difference of its source cases", () => {
  const Z = modulus(pipe(10, 20)), mpa = (m, i = 1) => (i * m / Z / 1e6).toFixed(9);
  const OUTPUT = `<CAESARII XML_TYPE="Output"><PIPINGMODEL>
${force("CASE 1 (OPE) W+T1+P1", [[10, 20, 9000, -7000], [20, 30, 7000, -11000]])}
${force("CASE 2 (SUS) W+P1", [[10, 20, 1000, -2000], [20, 30, 2000, -1000]])}
${stress("CASE 2 (SUS) W+P1", [[10, 20, 999, 999, 9], [20, 30, 999, 999, 9]])}
${stress("CASE 3 (EXP) L3=L1-L2", [[10, 20, mpa(8000), mpa(5000), 1], [20, 30, mpa(5000), mpa(10000, 1.7), 1.7]])}
</PIPINGMODEL></CAESARII>`;
  const cases = readExpansion(OUTPUT);
  assert.equal(cases.length, 1); // the sustained report, with its own indices, is never read as a factor
  assert.equal(cases[0].momentSource, "difference");
  const s = study(INPUT, OUTPUT, { bilinear: false, cases: [{ name: "CASE 3 (EXP) L3=L1-L2", rows: [
    { quantity: "S_E", node: 20, to: 30, reference: [Number(mpa(10000, 1.7))], calculated: [Number(mpa(10000))] },
    { quantity: "SIF", node: 20, to: 30, reference: [1.7], calculated: [1] },
  ] }] });
  assert.equal(s.sifRecords, 1);
  const ref = s.cases[0].reference;
  assert.equal(ref.plain.verdicts["unit factor applied"], 3);
  assert.equal(ref["declared inline"].verdicts["factor applied"], 1);
  assert.ok(Math.abs(ref["declared inline"].impliedMax - 1.7) < 1e-6);
  const w = s.cases[0].paired.runs["declared inline"].worst;
  assert.ok(w.factorMismatch && Math.abs(w.factorPartMpa - w.deltaMpa) < 1e-6);
});

test("an expansion case whose source cases are missing is reported, not guessed", () => {
  const OUTPUT = `<CAESARII XML_TYPE="Output"><PIPINGMODEL>${stress("CASE 3 (EXP) L3=L1-L2", [[10, 20, 5, 5, 1]])}</PIPINGMODEL></CAESARII>`;
  const s = study(INPUT, OUTPUT, { bilinear: false, cases: [{ name: "CASE 3 (EXP) L3=L1-L2", rows: [] }] });
  assert.equal(s.cases[0].momentSource, "none");
  assert.equal(s.cases[0].paired, null);
  assert.equal(s.cases[0].reference.plain.verdicts["no moments"], 2);
});

test("a rigid neighbour identifies a size transition without contributing its section", () => {
  for (const od of [0.15, 0.2001]) {
    const elements = [pipe(1, 2), pipe(2, 3, od, 0.01, { rigid: true })];
    for (const m of [fittings(elements), fittings(elements.slice().reverse())]) {
      assert.equal(m.end(1, 2).kind, od === 0.15 ? "beside size change" : "plain");
      assert.equal(m.end(2, 1).kind, od === 0.15 ? "size change" : "plain");
      assert.equal(m.end(2, 3).kind, "rigid");
    }
  }
});
