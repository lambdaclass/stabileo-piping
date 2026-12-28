// Invented line, sections, report rows and loads. No value here comes from a real export or report.
import test from "node:test";
import assert from "node:assert/strict";
import { modulus } from "./fitting-factors.mjs";
import { gateTable } from "./reducer-audit.mjs";
import { consistentPrintedFactor, readReducerReport, recordEquation, defaults, lengthAngle, compareRecord, study } from "./fitting-sources.mjs";

const TABLE = gateTable("const B169_REDUCERS: [(f64, f64, f64); 1] = [\n    (200.0, 100.0, 150.0),\n];");
const f = (v, n = 3) => v.toFixed(n).padStart(8);
/** A report page with bytes that are not text around a reducer table in the given unit. */
const report = (rows, unit = "mm.") => `\x00\x01 CAESAR II  MISCELLANEOUS REPORT\r\n 10 20 1.0\r\n CAESAR II  REDUCER REPORT \r\n\r\n U - overwritten\r\n     FROM       TO    D1      T1      D2      T2    ALPHA     R2      L2   SIFi   SIFo   SIFt   U\r\n   (${unit}) (${unit})\r\n-----\r\n${
  rows.map((r) => `${String(r.from).padStart(9)}${String(r.to).padStart(9)}${[r.d1, r.t1, r.d2, r.t2].map((v) => f(v)).join("")}${f(r.alpha, 2)}${f(r.r2)}${f(r.l2)}${f(r.sif)}${f(r.sif)}${f(1)}${r.user ? "   U" : ""}`).join("\r\n")}\r\n\x00\x00\r\nCAESAR II  Ver.0  Page: 2\r\n    7    8   1.000   2.000   3.000   4.000   5.00   6.000   7.000   1.000   1.000   1.000\r\n`;
const el = (from, to, dx, od, wall, extra = "") => `<PIPINGELEMENT FROM_NODE="${from}" TO_NODE="${to}" DELTA_X="${dx}" DELTA_Y="-1.010100" DELTA_Z="-1.010100" DIAMETER="${od}" WALL_THICK="${wall}" MODULUS="200000">${extra}</PIPINGELEMENT>`;
// Lead pipe, body on the large section, neighbour and tail on the small one, then a second size change back up.
const input = (neighbourWall = 8, neighbour = "") => `<CAESARII XML_TYPE="Input"><PIPINGMODEL><UNITS><LENGTH FACTOR="25.4"/><EMOD FACTOR="1"/><DIAMETER FACTOR="25.4"/><THICKNESS FACTOR="25.4"/></UNITS>${
  el(1, 2, 2000, 200, 10)}${el(2, 3, 150, 200, 10)}${el(3, 4, 300, 150, neighbourWall, neighbour)}${el(4, 5, 2000, 150, 8)}${el(5, 6, 150, 150, 8)}${el(6, 7, 2000, 200, 10)}</PIPINGMODEL></CAESARII>`;
const BIG = { od: 0.2, wall: 0.01 }, SMALL = { od: 0.15, wall: 0.008 }, THICK = { od: 0.15, wall: 0.009 };
const row = (from, to, small, geometry = {}, extra = {}) => {
  const g = { ...defaults({ large: BIG, small }), ...geometry };
  return { from, to, d1: 200, t1: 10, d2: small.od * 1e3, t2: small.wall * 1e3, alpha: g.alpha, r2: g.r2 * 1e3, l2: g.l2 * 1e3, sif: recordEquation({ large: BIG, small, ...g }), ...extra };
};

test("the reducer table is read past bytes that are not text and stops at the next page", () => {
  const { found, records } = readReducerReport(report([row(2, 3, SMALL), row(5, 6, SMALL, {}, { user: true })]));
  assert.equal(found, true);
  assert.equal(records.length, 2);
  assert.ok(Math.abs(records[0].large.od - 0.2) < 1e-12 && Math.abs(records[0].small.wall - 0.008) < 1e-12);
  assert.deepEqual(records.map((r) => r.userFactor), [false, true]);
  assert.equal(readReducerReport("no table here").found, false);
});

test("inch tables are scaled and a table without a unit line yields no record", () => {
  const inch = { from: 2, to: 3, d1: 8, t1: 0.4, d2: 6, t2: 0.3, alpha: 20, r2: 0.8, l2: 0.6, sif: 1.2 };
  assert.ok(Math.abs(readReducerReport(report([inch], "in.")).records[0].large.od - 0.2032) < 1e-12);
  assert.equal(readReducerReport(report([inch], "ft.")).records.length, 0);
});

test("a record equal to the input is asInput with default geometry, and the equation gives its factor", () => {
  const s = study(input(), report([row(2, 3, SMALL), row(5, 6, SMALL)]), TABLE);
  assert.equal(s.records, 2);
  assert.equal(s.linkedToASizeChange, 2);
  assert.deepEqual(s.farWall, { asInput: 2 });
  assert.deepEqual(s.ownWall, { asInput: 2 });
  assert.deepEqual(s.coneAngle, { default: 2 });
  assert.equal(s.equationOnRecordIsListedFactor, 2);
  assert.equal(s.equationOnInputDefaultsIsListedFactor, 2);
  assert.equal(s.gatedBodies, 2);
  assert.equal(s.gatedBodiesWithRecord, 2);
});

test("a far wall the input does not hold is other, in either direction of the body", () => {
  const down = study(input(), report([row(2, 3, THICK)]), TABLE);
  assert.deepEqual(down.farWall, { other: 1 });
  assert.equal(down.farWallOtherHeldElsewhereInInput, 0);
  assert.equal(down.equationOnRecordIsListedFactor, 1);
  assert.equal(down.equationOnInputDefaultsIsListedFactor, 0);
  assert.equal(down.gatedBodiesWithRecord, 1);
  // The body 5>6 is on the small section, so the record's small end is its own wall.
  const up = study(input(), report([row(5, 6, THICK)]), TABLE);
  assert.deepEqual(up.ownWall, { other: 1 });
  assert.deepEqual(up.farWall, { asInput: 1 });
  // A record wall that differs from the neighbour but that another element of the input has.
  assert.equal(study(input(9), report([row(2, 3, SMALL)]), TABLE).farWallOtherHeldElsewhereInInput, 1);
});

test("a record whose nodes or diameters are not a size change of the input is not linked", () => {
  assert.equal(study(input(), report([row(1, 2, SMALL)]), TABLE).linkedToASizeChange, 0);
  assert.equal(study(input(), report([row(9, 10, SMALL)]), TABLE).linkedToASizeChange, 0);
  assert.equal(study(input(), report([row(2, 3, { od: 0.1, wall: 0.008 })]), TABLE).linkedToASizeChange, 0);
});

test("a cone angle over 0.6 of the body length is told from the default and from any other", () => {
  const body = { delta: [0.15, 0, 0] }, byLength = lengthAngle({ large: BIG, small: SMALL }, body);
  assert.ok(Math.abs(byLength - Math.atan(0.025 / 0.09) * 180 / Math.PI) < 1e-12);
  const s = study(input(), report([row(2, 3, SMALL, { alpha: byLength }), row(5, 6, SMALL, { alpha: 11 })]), TABLE);
  assert.deepEqual(s.coneAngle, { bodyLength: 1, other: 1 });
  assert.equal(s.equationOnRecordIsListedFactor, 2);
  assert.equal(s.equationOnInputDefaultsIsListedFactor, 0);
});

test("a listed factor the equation does not give, and a user flag, are counted", () => {
  const s = study(input(), report([row(2, 3, SMALL, {}, { sif: 1.9, user: true })]), TABLE);
  assert.equal(s.equationOnRecordIsListedFactor, 0);
  assert.equal(s.userFactorFlag, 1);
});

/** An output export whose printed stresses at both ends of body 2>3 follow from the given far section and factor. */
const output = (far, factor) => {
  const Zs = [modulus(BIG), modulus(far)], bend = 2000, twist = 500;
  const stress = Zs.map((Z) => [factor * bend / Z, twist / (2 * Z)]);
  return { cases: [{ stresses: [{ from: 2, to: 3, inPlane: [factor, factor], outPlane: [factor, factor], bending: stress.map((s) => s[0]), torsion: stress.map((s) => s[1]) }], moments: new Map([["2>3", [[twist, bend, 0], [twist, bend, 0]]]]) }] };
};

test("the record's far section closes a conflict that the input sections do not, and only then", async () => {
  const { endVerdict } = await import("./section-evidence.mjs"), { gate } = await import("./reducer-audit.mjs"), { readSections } = await import("./section-evidence.mjs");
  const { elements: els } = readSections(input()), g = gate(els, TABLE).find((x) => x.element.from === 2);
  const verdict = (far) => endVerdict(els, g, output(far, 1.3).cases, 1);
  const conflict = verdict(THICK), record = (small) => compareRecord(els, readReducerReport(report([row(2, 3, small)])).records[0]);
  assert.equal(conflict.verdict, "external");
  assert.ok(Math.abs(modulus(record(THICK).farSection) / conflict.impliedModulus - 1) < 5e-3);
  assert.ok(Math.abs(modulus(record(SMALL).farSection) / conflict.impliedModulus - 1) > 5e-3);
  assert.equal(verdict(SMALL).verdict, "supported");
});

test("duplicate input bodies and duplicate report records never select the first wall", () => {
  const r = row(2, 3, SMALL);
  const s = study(input(), report([r, row(2, 3, THICK)]), TABLE);
  assert.equal(s.duplicateRecordsWithheld, 2);
  assert.equal(s.linkedToASizeChange, 0);
  const first = { from: 2, to: 3, ...BIG };
  const next = { from: 3, to: 4, ...SMALL };
  const source = readReducerReport(report([r])).records[0];
  for (const extra of [{ ...first }, { ...first, from: 8 }])
    assert.equal(compareRecord([first, next, extra], source).linked, false);
});

test("printed bending factors must agree on both planes, both ends and every case", () => {
  const body = { from: 2, to: 3 };
  const pair = f => ({ ...body, inPlane: [f, f], outPlane: [f, f] });
  const c = { stresses: [pair(1.5)] };
  assert.equal(consistentPrintedFactor([c, c], body), 1.5);
  for (const stresses of [[], [pair(1.4)], [pair(1.5), pair(1.5)], [{ ...pair(1.5), outPlane: [1, 1.5] }]])
    assert.equal(consistentPrintedFactor([c, { stresses }], body), null);
});
