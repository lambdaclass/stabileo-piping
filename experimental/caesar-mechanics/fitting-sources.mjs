// What an independent source says about the reducers of a CAESAR II XML pair.
// The XML input export carries no reducer record. The reference's own miscellaneous-data report
// has a reducer table: both diameters, both walls, cone angle, knuckle radius, small-end length
// and the factors it computed. That table is an echo of the record, not a printed stress.
// This module links the table to the input by node pair and asks, per record:
// 1. Do its diameters and walls equal the sections the input holds for the body and its neighbour?
// 2. Are its angle, radius and length the defaults the repository equation assumes?
// 3. Does the repository equation on the record's own data give the factor the table lists?
// With the output export it also asks whether the record's far section closes the modulus that
// section-evidence.mjs reported as a conflict, and whether the printed factor is the record's.
// Nothing is fitted and no value found here is an input of a solve.
// Output is aggregated and holds no node numbers, names, paths or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { modulus, readExpansion } from "./fitting-factors.mjs";
import { gate, gateTable } from "./reducer-audit.mjs";
import { readSections, endVerdict } from "./section-evidence.mjs";

const OD_TOL = 1e-4, WALL_TOL = 2e-6, GEOMETRY_TOL = 5e-3, FACTOR_TOL = 2e-3, FACTOR_ABS = 6e-4, MODULUS_TOL = 5e-3;
const near = (a, b, abs) => Math.abs(a - b) <= abs;
const close = (a, b, tol) => Math.abs(a - b) <= tol * Math.abs(b);
const sameFactor = (a, b) => close(a, b, FACTOR_TOL) || near(a, b, FACTOR_ABS);
const tally = (list, key) => list.reduce((o, x) => ({ ...o, [key(x)]: (o[key(x)] ?? 0) + 1 }), {});

/**
 * Rows of the reducer table of a miscellaneous-data report, in metres and degrees.
 * The report may hold bytes that are not text. D1 and T1 are the large end, whatever the
 * direction of the element. `userFactor` is the table's own flag for an overwritten factor.
 */
export function readReducerReport(text) {
  const lines = text.replace(/[^\x20-\x7e\n]/g, "\n").split("\n"), start = lines.findIndex((l) => /REDUCER REPORT/.test(l));
  if (start < 0) return { found: false, records: [] };
  const records = [];
  let scale = null, seen = false;
  for (const line of lines.slice(start + 1)) {
    scale ??= /\(mm\.\)/.test(line) ? 1e-3 : /\(in\.\)/.test(line) ? 0.0254 : null;
    const m = /^\s*(\d+)\s+(\d+)((?:\s+\d+\.\d+){10})(\s+U)?\s*$/.exec(line);
    if (!m) { if (seen && /\S/.test(line)) break; continue; }
    if (!scale) break;
    seen = true;
    const [d1, t1, d2, t2, alpha, r2, l2, inPlane, outPlane, torsion] = m[3].trim().split(/\s+/).map(Number);
    records.push({ from: Number(m[1]), to: Number(m[2]), large: { od: d1 * scale, wall: t1 * scale }, small: { od: d2 * scale, wall: t2 * scale },
      alpha, r2: r2 * scale, l2: l2 * scale, factors: { inPlane, outPlane, torsion }, userFactor: Boolean(m[4]) });
  }
  return { found: true, records };
}

/**
 * The repository's reducer equation on explicit geometry, without range tests or defaults.
 * Transcribed from the probe in reducer-audit.mjs, NOT checked against the code text.
 */
export function recordEquation({ large, small, alpha, r2, l2 }) {
  const term = (alpha * small.wall / large.wall) ** 0.8 * (small.od / small.wall) ** 0.25 * (small.od / r2), shortEnd = Math.sqrt(small.od * small.wall);
  return Math.min(2, Math.max(1, (0.6 + 0.003 * term) * (l2 < shortEnd ? 2 - l2 / shortEnd : 1)));
}

/** The defaults the repository assumes when a record gives no taper geometry. */
export const defaults = ({ large, small }) => ({ alpha: Math.min(60 * (large.od / small.od - 1), 60), r2: 0.1 * large.od, l2: 0.1 * small.od });

/** Cone angle in degrees of a straight taper between the two diameters over 0.6 of the body's length. */
export const lengthAngle = ({ large, small }, body) => Math.atan(0.5 * (large.od - small.od) / (0.6 * Math.hypot(...body.delta))) * 180 / Math.PI;

/**
 * One record against the input. `body` is the element with the record's node pair and `next`
 * its only continuation. Each wall is `asInput`, or `other` when the input holds another wall
 * for that end; `elsewhere` says another element of the model has that diameter and wall.
 */
export function compareRecord(elements, record) {
  const bodies = elements.filter((e) => e.from === record.from && e.to === record.to);
  if (bodies.length !== 1) return { linked: false };
  const [body] = bodies, leaving = elements.filter((e) => e.from === body.to);
  if (leaving.length !== 1 || elements.some((e) => e !== body && e.to === body.to)) return { linked: false };
  const next = leaving[0], ownIsLarge = body.od > next.od, [large, small] = ownIsLarge ? [body, next] : [next, body];
  if (!near(large.od, record.large.od, OD_TOL) || !near(small.od, record.small.od, OD_TOL)) return { linked: false };
  const wall = (input, rec) => (near(input.wall, rec.wall, WALL_TOL) ? "asInput" : "other");
  const held = (rec) => elements.some((e) => near(e.od, rec.od, OD_TOL) && near(e.wall, rec.wall, WALL_TOL));
  const d = defaults(record), far = ownIsLarge ? record.small : record.large, equation = recordEquation(record);
  return {
    linked: true, body, next, rigidNeighbour: Boolean(next.rigid), farIsSmall: ownIsLarge,
    ownWall: wall(body, ownIsLarge ? record.large : record.small), farWall: wall(next, far), farWallElsewhere: held(far), farSection: { od: next.od, wall: far.wall },
    // `bodyLength` is the angle of a straight cone over 0.6 of the body's length, a rule that needs no record.
    coneAngle: close(record.alpha, d.alpha, GEOMETRY_TOL) ? "default" : close(record.alpha, lengthAngle(record, body), GEOMETRY_TOL) ? "bodyLength" : "other",
    knuckleRadius: close(record.r2, d.r2, GEOMETRY_TOL) ? "default" : "other",
    smallEndLength: close(record.l2, d.l2, GEOMETRY_TOL) ? "default" : "other",
    equation, equationIsListedFactor: sameFactor(equation, record.factors.inPlane),
    defaultEquation: recordEquation({ large, small, ...defaults({ large, small }) }),
  };
}

export function consistentPrintedFactor(cases, body) {
  let factor = null;
  for (const c of cases) {
    const hits = c.stresses.filter(s => s.from === body.from && s.to === body.to);
    if (hits.length !== 1) return null;
    const values = [...hits[0].inPlane, ...hits[0].outPlane];
    factor ??= values[0];
    if (values.length !== 4 || !Number.isFinite(factor) || factor < 1 ||
        values.some(value => value !== factor)) return null;
  }
  return factor;
}

/**
 * Records of the report against the input, and with `outputText` against what the reference
 * printed: the section conflicts of section-evidence.mjs and the factor at each loaded end.
 */
export function study(inputText, reportText, table, outputText = null) {
  const { elements } = readSections(inputText), report = readReducerReport(reportText), gated = gate(elements, table);
  const unique = report.records.filter(r =>
    !report.records.some(other => other !== r && r.from === other.from && r.to === other.to));
  const linked = unique.map(record => ({ record, ...compareRecord(elements, record) })).filter(c => c.linked);
  const measured = gated.filter((g) => g.outcome === "candidate" || g.outcome === "length");
  const out = {
    schema: "caesar-fitting-sources/1", signOff: false, reducerTableFound: report.found, records: report.records.length, linkedToASizeChange: linked.length,
    duplicateRecordsWithheld: report.records.length - unique.length,
    userFactorFlag: report.records.filter((r) => r.userFactor).length,
    gatedBodies: measured.length, gatedBodiesWithRecord: measured.filter((g) => linked.some((c) => c.body === g.element)).length,
    recordsOutsideTheGate: linked.filter((c) => !measured.some((g) => g.element === c.body)).length,
    ownWall: tally(linked, (c) => c.ownWall), farWall: tally(linked, (c) => c.farWall),
    farWallOtherHeldElsewhereInInput: linked.filter((c) => c.farWall === "other" && c.farWallElsewhere).length,
    farWallOtherAgainstRigid: linked.filter((c) => c.farWall === "other" && c.rigidNeighbour).length,
    coneAngle: tally(linked, (c) => c.coneAngle),
    coneAngleByOffset: tally(linked.filter((c) => measured.some((g) => g.element === c.body)), (c) => `${c.coneAngle}, ${gated.find((g) => g.element === c.body).eccentric ? "eccentric" : "concentric"}`),
    knuckleRadius: tally(linked, (c) => c.knuckleRadius), smallEndLength: tally(linked, (c) => c.smallEndLength),
    equationOnRecordIsListedFactor: linked.filter((c) => c.equationIsListedFactor).length,
    equationOnInputDefaultsIsListedFactor: linked.filter((c) => sameFactor(c.defaultEquation, c.record.factors.inPlane)).length,
  };
  if (outputText === null) return out;
  const cases = readExpansion(outputText), conflict = ["xmlCandidate", "ambiguous", "external"];
  const ends = measured.map((g) => ({ g, record: linked.find((c) => c.body === g.element) ?? null, verdict: endVerdict(elements, g, cases, 1) }));
  const conflicts = ends.filter((e) => conflict.includes(e.verdict.verdict)), withRecord = conflicts.filter((e) => e.record);
  // Avoid choosing a convenient case, plane or end when the export disagrees.
  const printed = linked.flatMap(c => {
    const factor = consistentPrintedFactor(cases, c.body);
    return factor === null ? [] : [{ c, factor }];
  });
  return {
    ...out, expansionCasesWithMoments: cases.length,
    toEndConflicts: conflicts.length, conflictsWithRecord: withRecord.length,
    conflictsWhereRecordWallIsOther: withRecord.filter((e) => e.record.farWall === "other").length,
    conflictsClosedByRecordSection: withRecord.filter((e) => close(modulus(e.record.farSection), e.verdict.impliedModulus, MODULUS_TOL)).length,
    supportedToEndsWhereRecordWallIsOther: ends.filter((e) => e.verdict.verdict === "supported" && e.record?.farWall === "other").length,
    recordsWithPrintedFactor: printed.length,
    printedFactorIsRecordEquation: printed.filter((p) => sameFactor(p.c.equation, p.factor)).length,
    printedFactorIsInputDefaultEquation: printed.filter((p) => sameFactor(p.c.defaultEquation, p.factor)).length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, report, output] = process.argv.slice(2, 5).map((p, i) => (p ? readFileSync(p, i === 1 ? "latin1" : "utf8") : null));
    if (!input || !report) throw Error();
    const table = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
    console.log(JSON.stringify(study(input, report, table, output ?? null), null, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node fitting-sources.mjs <CAESAR input XML> <miscellaneous-data report> [CAESAR output XML]. The files could not be read or compared.");
    process.exitCode = 1;
  }
}
