// Where the section conflicts at the ends of size-change bodies of a CAESAR II XML pair come from.
// A conflict is an end where the reference's printed bending and torsion imply one section
// modulus and that modulus is neither the body's nor the next element's.
// Three questions, answered from the input and the output alone, with no Stabileo run:
// 1. Reading. Are the wall and diameter read with their own unit factors, and does a wall
//    inherited in file order cross a size change or come from an element that is not connected?
// 2. Candidates. Does a section from a fixed, named family that the input already holds close
//    the implied modulus? The family is declared before looking at the output.
// 3. External. When none does, does one wall on the far diameter reproduce both the modulus
//    and the printed factor? That is evidence of a value the export does not carry.
// The reference only classifies. No section, wall or factor found here is an input of a solve.
// Nothing is fitted. Output is aggregated and holds no node numbers, names, paths or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseXml } from "./tee-evidence.mjs";
import { readFittings, readExpansion, modulus } from "./fitting-factors.mjs";
import { gate, gateTable, endSection, repoEquation, wallForModulus } from "./reducer-audit.mjs";

const TOL = 5e-3, FACTOR_TOL = 2e-3, BLANK = -1.0101;
const kids = (n, name) => (n?.children ?? []).filter((c) => c.name === name);
const kid = (n, name) => kids(n, name)[0];
const value = (n, key) => {
  const raw = n?.attrs[key], v = raw == null || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(v) && Math.abs(v - BLANK) > 1e-4 ? v : null;
};
const close = (a, b, tol = TOL) => Math.abs(a - b) <= tol * Math.abs(b);
const differs = (a, b) => Math.abs(a.od - b.od) > 1e-9 || Math.abs(a.wall - b.wall) > 1e-9;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const tally = (list, key) => list.reduce((o, x) => ({ ...o, [key(x)]: (o[key(x)] ?? 0) + 1 }), {});

/**
 * Elements of an input export with what the section fields held before inheritance.
 * Diameter and wall are scaled with their own unit factors and carried in file order, as the
 * importer does. `odEntered` and `wallEntered` say the field was not blank. `fittingWall` is a
 * bend's own fitting thickness when the record gives one.
 */
export function readSections(text) {
  const model = readFittings(text), m = kid(parseXml(text), "PIPINGMODEL"), units = kid(m, "UNITS"), raw = kids(m, "PIPINGELEMENT");
  const factor = (name) => value(kid(units, name), "FACTOR"), length = factor("LENGTH");
  const scale = { od: 0.0254 / (factor("DIAMETER") ?? length), wall: 0.0254 / (factor("THICKNESS") ?? length) };
  let od = null, wall = null;
  const elements = model.elements.map((e, index) => {
    const given = { od: value(raw[index], "DIAMETER"), wall: value(raw[index], "WALL_THICK") }, fitting = value(kid(raw[index], "BEND"), "FITTINGTHICKNESS");
    od = given.od ?? od; wall = given.wall ?? wall;
    return { ...e, index, od: od * scale.od, wall: wall * scale.wall, odEntered: given.od !== null, wallEntered: given.wall !== null,
      fittingWall: fitting > 0 ? fitting * scale.wall : null };
  });
  return { elements, unitFactorsAgree: close(scale.od, 0.0254 / length, 1e-9) && close(scale.wall, 0.0254 / length, 1e-9) };
}

/** A blank wall that crosses a size change: the diameter is entered, the wall repeats the file predecessor's. */
export const wallCrossesSizeChange = (elements, e) => e.index > 0 && e.odEntered && !e.wallEntered && Math.abs(elements[e.index - 1].od - e.od) > 1e-9;

/**
 * A blank section field taken from a file predecessor that does not end where this element
 * starts, while an element that does end there has another section. Only then can the order
 * of the elements decide a section.
 */
export const orderDecidesSection = (elements, e) => {
  if (e.index === 0 || (e.odEntered && e.wallEntered) || elements[e.index - 1].to === e.from) return false;
  return elements.some((p) => p !== e && p.to === e.from && differs(p, e));
};

/** Model-wide counts of how the section fields were inherited. */
export function reading({ elements, unitFactorsAgree }) {
  const crossing = elements.filter((e) => wallCrossesSizeChange(elements, e));
  return {
    unitFactorsAgree, elements: elements.length, wallInherited: elements.filter((e) => !e.wallEntered).length,
    wallInheritedAcrossSizeChange: crossing.length, ofThoseRigid: crossing.filter((e) => e.rigid).length,
    notAfterItsFilePredecessor: elements.filter((e) => e.index > 0 && elements[e.index - 1].to !== e.from).length,
    orderDecidesSection: elements.filter((e) => orderDecidesSection(elements, e)).length,
  };
}

const only = (list) => (list.length === 1 ? list[0] : null);

/**
 * The named sections the input offers for the ends of a body, fixed before any output is read.
 * `afterRigid` is the first element that is not rigid along unique continuations past a rigid
 * neighbour, and only when it keeps the neighbour's diameter.
 */
export function family(elements, body, next) {
  const after = (e) => only(elements.filter((x) => x.from === e.to));
  let past = next.rigid ? next : null;
  for (const seen = new Set(); past?.rigid; past = after(past)) {
    if (seen.has(past)) { past = null; break; }
    seen.add(past);
  }
  const out = {
    own: body, next,
    afterRigid: past && Math.abs(past.od - next.od) <= 1e-9 ? past : null,
    afterNext: after(next), upstream: only(elements.filter((x) => x.to === body.from)),
    fileSuccessor: elements[body.index + 1] ?? null, filePredecessor: elements[body.index - 1] ?? null,
    farDiameterOwnWall: { od: next.od, wall: body.wall }, ownDiameterFarWall: { od: body.od, wall: next.wall },
    farBendFittingWall: next.fittingWall ? { od: next.od, wall: next.fittingWall } : null,
  };
  return Object.fromEntries(Object.entries(out).filter(([, s]) => s && s.wall > 0 && s.od > 2 * s.wall));
}

/**
 * What the reference says about the section at end `k` (0 from, 1 to) of a gated body, over all
 * expansion cases that load it.
 * Verdicts: unloaded, supported (the body's section at the from end, the next element's at the
 * to end), mixed, unconfirmed (bending alone, a split factor, a torsion that disagrees, or
 * cases that disagree), and for a confirmed conflict: xmlCandidate (one other section of the
 * family closes), ambiguous (two distinct ones do) or external (none does).
 */
export function endVerdict(elements, g, cases, k) {
  const { element: body, next } = g, key = `${body.from}>${body.to}`, canonical = k ? next : body, loaded = [];
  for (const c of cases) {
    const row = c.stresses.find((s) => s.from === body.from && s.to === body.to);
    if (!row) continue;
    const s = endSection(body, next, row, c.moments.get(key), k);
    if (s.loaded) loaded.push({ ...s, split: !close(row.inPlane[k], row.outPlane[k], 1e-9) });
  }
  const out = { toEnd: k === 1, outcome: g.outcome, rigidNeighbour: g.rigidNext, loadedCases: loaded.length, verdict: "unloaded", closing: [], cause: null, farWall: null };
  if (!loaded.length) return out;
  const mine = (s) => close(s.impliedModulus, modulus(canonical));
  if (loaded.every(mine)) return { ...out, verdict: "supported" };
  if (loaded.some(mine)) return { ...out, verdict: "mixed" };
  const Z = median(loaded.map((s) => s.impliedModulus)), factor = Math.max(...loaded.map((s) => s.factor));
  out.impliedModulus = Z;
  const twisted = loaded.filter((s) => s.torsionAgrees !== null);
  if (loaded.some((s) => s.split || !close(s.impliedModulus, Z)) || !twisted.length || twisted.some((s) => !s.torsionAgrees)) return { ...out, verdict: "unconfirmed" };
  const hits = Object.entries(family(elements, body, next)).filter(([, s]) => close(modulus(s), Z));
  const distinct = hits.filter(([, s], i) => hits.findIndex(([, o]) => close(modulus(o), modulus(s), 1e-9)) === i);
  out.closing = hits.map(([name]) => name);
  out.verdict = distinct.length === 1 ? "xmlCandidate" : distinct.length ? "ambiguous" : "external";
  // What in the reading could have produced the section the comparison assumed at this end.
  out.cause = wallCrossesSizeChange(elements, canonical) ? "wallInheritedAcrossSizeChange" : orderDecidesSection(elements, canonical) ? "elementOrder" : "none";
  // Second, independent check: the printed factor against the repository equation on the section that closed the modulus.
  const far = k ? (distinct.length === 1 ? distinct[0][1] : { od: next.od, wall: wallForModulus(next.od, Z) }) : null;
  if (far?.wall) {
    const [large, small] = body.od > far.od ? [body, far] : [far, body];
    out.farWall = factor <= 1 + FACTOR_TOL ? "unit factor printed" : close(repoEquation(large, small).factor, factor, FACTOR_TOL) ? "equation then equals the printed factor" : "equation still differs";
  } else if (k) out.farWall = "no wall on the far diameter gives the modulus";
  return out;
}

/**
 * Negative control on the same data. Each confirmed conflict is offered the families of the
 * other gated bodies of the model, less any section its own family holds. A closure there is
 * chance, and says how much a closure inside the family is worth.
 */
export function chance(elements, gated, verdicts) {
  let trials = 0, closures = 0;
  for (const v of verdicts.filter((x) => x.impliedModulus && ["xmlCandidate", "ambiguous", "external"].includes(x.verdict))) {
    const mine = Object.values(family(elements, v.g.element, v.g.next)), seen = [];
    for (const g of gated.filter((o) => o !== v.g)) for (const s of Object.values(family(elements, g.element, g.next))) {
      if ([...mine, ...seen].some((o) => !differs(o, s))) continue;
      seen.push(s); trials++;
      if (close(modulus(s), v.impliedModulus)) closures++;
    }
  }
  return { trials, closures };
}

/**
 * To ends against a rigid neighbour whose section is decided: how often the first pipe past the
 * rigid run is another section, and which of the two the reference's modulus closes on.
 */
export function rigidRule(elements, verdicts) {
  const ends = verdicts.filter((v) => v.toEnd && v.rigidNeighbour && ["supported", "xmlCandidate", "ambiguous", "external"].includes(v.verdict));
  const past = (v) => family(elements, v.g.element, v.g.next).afterRigid ?? null;
  const other = ends.filter((v) => past(v) && !close(modulus(past(v)), modulus(v.g.next)));
  return { toEnds: ends.length, pipePastRigidFound: ends.filter(past).length, pipePastRigidIsAnotherSection: other.length,
    ofThoseClosesOnNeighbour: other.filter((v) => v.verdict === "supported").length, ofThoseClosesOnPipePastRigid: other.filter((v) => v.closing.includes("afterRigid")).length };
}

export function study(inputText, outputText, table) {
  const sections = readSections(inputText), { elements } = sections;
  const gated = gate(elements, table).filter((g) => g.outcome === "candidate" || g.outcome === "length");
  const cases = readExpansion(outputText).filter((c) => c.stresses && c.moments.size);
  const verdicts = gated.flatMap((g) => [0, 1].map((k) => ({ g, ...endVerdict(elements, g, cases, k) })));
  const conflicts = verdicts.filter((v) => ["xmlCandidate", "ambiguous", "external"].includes(v.verdict));
  return {
    schema: "caesar-section-evidence/1", signOff: false, reading: reading(sections), expansionCasesWithMoments: cases.length, bodies: tally(gated, (g) => g.outcome),
    fromEnds: tally(verdicts.filter((v) => !v.toEnd), (v) => v.verdict), toEnds: tally(verdicts.filter((v) => v.toEnd), (v) => v.verdict),
    conflicts: conflicts.map(({ toEnd, outcome, rigidNeighbour, loadedCases, verdict, closing, cause, farWall }) => ({ toEnd, outcome, rigidNeighbour, loadedCases, verdict, closing, cause, farWall })),
    // Does a wall inherited across the size change go with a conflict, and does the section past a rigid neighbour do better than the neighbour's own?
    farWallInheritedAcrossSizeChange: tally(verdicts.filter((v) => v.toEnd && wallCrossesSizeChange(elements, v.g.next)), (v) => v.verdict),
    rigidNeighbour: rigidRule(elements, verdicts),
    chanceControl: chance(elements, gated, verdicts),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, output] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    if (!input || !output) throw Error();
    const table = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
    console.log(JSON.stringify(study(input, output, table), null, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node section-evidence.mjs <CAESAR input XML> <CAESAR output XML>. The files could not be read or compared.");
    process.exitCode = 1;
  }
}
