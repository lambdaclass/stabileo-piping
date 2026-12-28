// Invented line, sections and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { modulus } from "./fitting-factors.mjs";
import { gateTable, gate, repoEquation } from "./reducer-audit.mjs";
import { readSections, reading, wallCrossesSizeChange, orderDecidesSection, family, endVerdict, chance, rigidRule } from "./section-evidence.mjs";

const TABLE = gateTable("const B169_REDUCERS: [(f64, f64, f64); 1] = [\n    (200.0, 100.0, 150.0),\n];");
const BIG = [0.2, 0.01], SMALL = [0.15, 0.008], OTHER = [0.15, 0.009];
const pipe = (from, to, delta, [od, wall], extra = {}) => ({ from, to, delta, od, wall, bend: false, rigid: false, reducer: false, plain: true, odEntered: true, wallEntered: true, fittingWall: null, ...extra });
const index = (list) => list.map((e, i) => ({ ...e, index: i }));
// Lead pipe, body, neighbour, and the pipe past the neighbour.
const line = (neighbour = {}, past = SMALL, section = SMALL) => index([
  pipe(1, 2, [2, 0, 0], BIG), pipe(2, 3, [0.15, 0, 0], BIG, { wallEntered: false }), pipe(3, 4, [0.3, 0, 0], section, neighbour), pipe(4, 5, [2, 0, 0], past),
]);
const M = [500, 2000, 0]; // 500 N m of torsion and 2000 N m of bending about a body along x
/** One expansion case whose printed stresses at both ends of the body follow from the given sections. */
const printed = (used, { factor = [1.5, 1.5], split = false, twist = 1 } = {}) => {
  const at = (k) => factor[k] * 2000 / modulus({ od: used[k][0], wall: used[k][1] }), tw = (k) => twist * 500 / (2 * modulus({ od: used[k][0], wall: used[k][1] }));
  return [{ stresses: [{ from: 2, to: 3, inPlane: factor, outPlane: split ? [1, 1] : factor, bending: [at(0), at(1)], torsion: [tw(0), tw(1)] }], moments: new Map([["2>3", [M, M]]]) }];
};
const verdicts = (els, cases) => {
  const gated = gate(els, TABLE);
  return { gated, all: gated.flatMap((g) => [0, 1].map((k) => ({ g, ...endVerdict(els, g, cases, k) }))) };
};
const to = (els, cases) => verdicts(els, cases).all.find((v) => v.toEnd);

test("diameter and wall are read with their own unit factors and inheritance is recorded", () => {
  const el = (from, to, od, wall) => `<PIPINGELEMENT FROM_NODE="${from}" TO_NODE="${to}" DELTA_X="1000" DELTA_Y="-1.010100" DELTA_Z="-1.010100" DIAMETER="${od}" WALL_THICK="${wall}" MODULUS="${from === 1 ? 200000 : -1.0101}"><BEND RADIUS="300" FITTINGTHICKNESS="${from === 2 ? 12 : -1.0101}"/></PIPINGELEMENT>`;
  const xml = (thickness) => `<CAESARII XML_TYPE="Input"><PIPINGMODEL><UNITS><LENGTH FACTOR="25.4"/><EMOD FACTOR="1"/><DIAMETER FACTOR="25.4"/><THICKNESS FACTOR="${thickness}"/></UNITS>${
    el(1, 2, 200, 10)}${el(2, 3, 150, -1.0101)}${el(7, 8, -1.0101, -1.0101)}${el(3, 4, 150, 8)}</PIPINGMODEL></CAESARII>`;
  const s = readSections(xml(25.4)), e = s.elements;
  assert.equal(s.unitFactorsAgree, true);
  assert.deepEqual(e.map((x) => [x.odEntered, x.wallEntered]), [[true, true], [true, false], [false, false], [true, true]]);
  assert.ok(Math.abs(e[1].wall - 0.01) < 1e-12 && Math.abs(e[1].fittingWall - 0.012) < 1e-12 && e[0].fittingWall === null);
  assert.deepEqual([0, 1, 2, 3].map((i) => wallCrossesSizeChange(e, e[i])), [false, true, false, false]);
  assert.deepEqual(reading(s), { unitFactorsAgree: true, elements: 4, wallInherited: 2, wallInheritedAcrossSizeChange: 1, ofThoseRigid: 0, notAfterItsFilePredecessor: 2, orderDecidesSection: 0 });
  const inches = readSections(xml(1));
  assert.equal(inches.unitFactorsAgree, false);
  assert.ok(Math.abs(inches.elements[0].wall - 0.254) < 1e-12 && Math.abs(inches.elements[0].od - 0.2) < 1e-12);
});

test("element order decides a section only through a blank field and an unconnected predecessor", () => {
  const els = index([pipe(1, 2, [2, 0, 0], BIG), pipe(9, 10, [1, 0, 0], SMALL), pipe(2, 3, [1, 0, 0], SMALL, { odEntered: false, wallEntered: false })]);
  assert.equal(orderDecidesSection(els, els[2]), true);
  assert.equal(orderDecidesSection(els, { ...els[2], odEntered: true, wallEntered: true }), false); // entered values do not depend on order
  assert.equal(orderDecidesSection(els, els[1]), false); // nothing ends where it starts
  const chained = index([pipe(1, 2, [2, 0, 0], BIG), pipe(2, 3, [1, 0, 0], BIG, { wallEntered: false })]);
  assert.equal(orderDecidesSection(chained, chained[1]), false);
});

test("the family is fixed by the input and stops at a rigid run that changes diameter", () => {
  const els = line({ rigid: true, plain: false }, OTHER), f = family(els, els[1], els[2]);
  assert.deepEqual(Object.keys(f), ["own", "next", "afterRigid", "afterNext", "upstream", "fileSuccessor", "filePredecessor", "farDiameterOwnWall", "ownDiameterFarWall"]);
  assert.equal(f.afterRigid, els[3]);
  assert.equal(family(line({}, OTHER), els[1], line({}, OTHER)[2]).afterRigid, undefined); // neighbour is a pipe
  const wider = line({ rigid: true, plain: false }, BIG);
  assert.equal(family(wider, wider[1], wider[2]).afterRigid, undefined); // the pipe past the rigid has another diameter
  const bend = line({ fittingWall: 0.012 });
  assert.deepEqual(family(bend, bend[1], bend[2]).farBendFittingWall, { od: 0.15, wall: 0.012 });
});

test("positive: a rigid neighbour with an inherited wall, closed by the pipe past it", () => {
  const els = line({ rigid: true, plain: false, wallEntered: false }, OTHER, [0.15, 0.01]);
  const v = to(els, printed([BIG, OTHER]));
  assert.equal(v.verdict, "xmlCandidate");
  assert.deepEqual(v.closing, ["afterRigid", "afterNext"]);
  assert.equal(v.cause, "wallInheritedAcrossSizeChange");
  const { all } = verdicts(els, printed([BIG, OTHER]));
  assert.equal(all.find((x) => !x.toEnd).verdict, "supported");
  assert.deepEqual(rigidRule(els, all), { toEnds: 1, pipePastRigidFound: 1, pipePastRigidIsAnotherSection: 1, ofThoseClosesOnNeighbour: 0, ofThoseClosesOnPipePastRigid: 1 });
  assert.equal(to(els, printed([BIG, OTHER], { factor: [1, 1] })).farWall, "unit factor printed");
});

test("negative: the same line is supported when the reference used the neighbour as entered", () => {
  const els = line({ rigid: true, plain: false }, OTHER), { all } = verdicts(els, printed([BIG, SMALL]));
  assert.deepEqual(all.map((v) => v.verdict), ["supported", "supported"]);
  assert.deepEqual(all.map((v) => [v.closing, v.cause]), [[[], null], [[], null]]);
  assert.equal(rigidRule(els, all).ofThoseClosesOnNeighbour, 1);
  assert.equal(rigidRule(els, all).ofThoseClosesOnPipePastRigid, 0);
});

test("a wall the input does not hold is external, with or without the factor agreeing", () => {
  const els = line(), absent = [0.15, 0.0065], f = repoEquation({ od: 0.2, wall: 0.01 }, { od: 0.15, wall: 0.0065 }).factor;
  const v = to(els, printed([BIG, absent], { factor: [f, f] }));
  assert.deepEqual([v.verdict, v.closing, v.cause, v.farWall], ["external", [], "none", "equation then equals the printed factor"]);
  assert.equal(to(els, printed([BIG, absent], { factor: [1.9, 1.9] })).farWall, "equation still differs");
  assert.equal(to(els, printed([BIG, [0.3, 0.02]])).farWall, "no wall on the far diameter gives the modulus");
});

test("one component alone never confirms a conflict", () => {
  const els = line(), absent = [0.15, 0.0065];
  assert.equal(to(els, printed([BIG, absent], { twist: 1.02 })).verdict, "unconfirmed"); // torsion implies another modulus
  assert.equal(to(els, printed([BIG, absent], { twist: 0 })).verdict, "unconfirmed"); // no torsion to check with
  assert.equal(to(els, printed([BIG, absent], { split: true })).verdict, "unconfirmed"); // in-plane and out-plane factors differ
  const two = [...printed([BIG, absent]), ...printed([BIG, [0.15, 0.007]])];
  assert.equal(to(els, two).verdict, "unconfirmed"); // cases disagree
  assert.equal(to(els, [...printed([BIG, SMALL]), ...printed([BIG, absent])]).verdict, "mixed");
  assert.equal(to(els, [{ stresses: printed([BIG, SMALL])[0].stresses, moments: new Map([["2>3", [[0, 1, 0], [0, 1, 0]]]]) }]).verdict, "unloaded");
});

test("the far wall of the body's own diameter and the near wall are named when they close", () => {
  const els = line({ wallEntered: false }, SMALL, [0.15, 0.01]);
  assert.equal(to(els, printed([BIG, [0.15, 0.01]])).verdict, "supported"); // an inherited wall the reference also used
  const v = to(line(), printed([BIG, [0.15, 0.01]]));
  assert.deepEqual([v.verdict, v.closing, v.cause], ["xmlCandidate", ["farDiameterOwnWall"], "none"]);
});

test("the chance control offers each conflict the other bodies' sections only", () => {
  const second = [pipe(11, 12, [2, 0, 0], BIG), pipe(12, 13, [0.15, 0, 0], BIG), pipe(13, 14, [0.3, 0, 0], [0.15, 0.0065]), pipe(14, 15, [2, 0, 0], [0.15, 0.0065])];
  const els = index([...line(), ...second]), cases = printed([BIG, [0.15, 0.0065]]);
  const { gated, all } = verdicts(els, cases);
  assert.equal(all.find((v) => v.toEnd && v.g.element.from === 2).verdict, "external");
  // Other body: its far section and its own diameter with that wall are new. Its near section is shared and not offered.
  assert.deepEqual(chance(els, gated, all), { trials: 2, closures: 1 });
  assert.deepEqual(chance(els, gated, all.filter((v) => v.verdict === "supported")), { trials: 0, closures: 0 });
});
