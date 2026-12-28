// Stress intensification factors of a CAESAR II export pair, grouped by fitting type.
// Step 1 uses the reference alone: printed bending stress against the printed end moments.
// Step 2 pairs the expansion stress of each run with a Stabileo comparison and splits the
// difference into a factor part, taken at the reference moments, and the rest.
// Expansion cases only. Sustained indices are a different quantity and are never mixed in.
// Nothing is fitted. Output is aggregated by fitting type and holds no node numbers or sizes.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseXml, readInput } from "./tee-evidence.mjs";

const BLANK = -1.0101;
const kids = (n, name) => (n?.children ?? []).filter((c) => c.name === name);
const kid = (n, name) => kids(n, name)[0];
const value = (n, key) => {
  const raw = n?.attrs[key], v = raw == null || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(v) && Math.abs(v - BLANK) > 1e-4 ? v : null;
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const key = (a, b) => `${a}>${b}`;

export const KINDS = ["reducer", "declared tee", "undeclared junction", "declared inline", "bend", "size change", "beside size change", "plain", "generated", "rigid"];
const rank = (k) => KINDS.indexOf(k);

export const modulus = (e) => {
  const inner = e.od - 2 * e.wall, I = Math.PI * (e.od ** 4 - inner ** 4) / 64;
  return 2 * I / e.od;
};

/**
 * Fitting type of every element end, from input topology and records only.
 * - reducer: the element carries a REDUCER record.
 * - declared tee / undeclared junction: three or more elements meet, with or without a SIF record at the node.
 * - declared inline: a SIF record at a node where fewer than three elements meet.
 * - bend: a bend element ends at the node, or the station is one of its generated points.
 * - size change: two pipes of different outside diameter meet with no reducer record.
 * - beside size change: the far end of an element that touches a size change. Either neighbour may be
 *   the reducer body, so its other end is kept apart from plain pipe.
 * The type code of a SIF record is not interpreted.
 */
export function fittings(elements, declared = new Set()) {
  const at = new Map(), byPair = new Map(), bendAt = new Map(), station = new Map();
  for (const e of elements) {
    for (const n of [e.from, e.to]) at.set(n, [...(at.get(n) ?? []), e]);
    byPair.set(key(e.from, e.to), e);
    if (e.bend) {
      bendAt.set(e.to, e);
      for (const n of e.bendNodes ?? []) station.set(n, e);
    }
  }
  const known = (n) => at.has(n);
  const changes = (n) => {
    // A rigid neighbour still locates a size transition. Never evaluate its stress.
    const m = at.get(n) ?? [];
    return m.length === 2 && Math.abs(m[0].od - m[1].od) > 0.005 * Math.max(m[0].od, m[1].od);
  };
  const find = (a, b) => byPair.get(key(a, b)) ?? byPair.get(key(b, a)) ?? null;
  /** Kind and nominal section of the end at `node` of the printed element between `node` and `other`. */
  const end = (node, other) => {
    const e = find(node, other);
    if (e) {
      if (e.rigid) return { kind: "rigid", element: e };
      if (e.reducer) return { kind: "reducer", element: e };
      if (at.get(node).length >= 3) return { kind: declared.has(node) ? "declared tee" : "undeclared junction", element: e };
      if (declared.has(node)) return { kind: "declared inline", element: e };
      if (bendAt.has(node)) return { kind: "bend", element: e, bend: bendAt.get(node) };
      if (changes(node)) return { kind: "size change", element: e };
      return { kind: changes(other) ? "beside size change" : "plain", element: e };
    }
    // Stations the reference generated: bend points and tee surface stubs.
    const b = station.get(node) ?? station.get(other)
      ?? elements.find((x) => x.bend && [x.from, x.to].some((n) => n === node || n === other));
    if (b) return { kind: "bend", element: b, bend: b };
    const k = [node, other].find(known);
    if (k !== undefined && at.get(k).length >= 3) return { kind: declared.has(k) ? "declared tee" : "undeclared junction", element: null };
    return { kind: "generated", element: null };
  };
  /** The other pipe at the node when its section differs, for stresses printed with the neighbour's section. */
  const adjoining = (node, e) => (at.get(node) ?? []).filter((x) => x !== e && !x.rigid
    && (Math.abs(x.od - e.od) > 1e-9 || Math.abs(x.wall - e.wall) > 1e-9));
  return { end, adjoining, elements };
}

export function readFittings(text) {
  const geo = readInput(text), raw = kids(kid(parseXml(text), "PIPINGMODEL"), "PIPINGELEMENT");
  const elements = geo.elements.map((e, i) => {
    const b = kid(raw[i], "BEND");
    return {
      ...e, bend: Boolean(b), rigid: Boolean(kid(raw[i], "RIGID")), reducer: Boolean(kid(raw[i], "REDUCER")),
      bendNodes: b ? ["NODE1", "NODE2", "NODE3"].map((k) => value(b, k)).filter((n) => n !== null) : [],
    };
  });
  const declared = new Set(raw.flatMap((x) => kids(x, "SIF")).map((s) => value(s, "NODE")).filter((n) => n !== null));
  return { ...fittings(elements, declared), declaredIntersections: geo.declaredIntersections, sifRecords: geo.sifRecords };
}

/** Expansion cases of an output export: stresses in Pa, end moment magnitudes in N·m. */
export function readExpansion(text) {
  const root = parseXml(text);
  if (root?.name !== "CAESARII" || root.attrs.XML_TYPE !== "Output") throw Error("Expected an Output export.");
  const m = kid(root, "PIPINGMODEL"), cases = new Map();
  const slot = (r) => {
    const label = r.attrs.LOADCASE;
    if (!cases.has(label)) cases.set(label, { label, kind: /\((\w+)\)/.exec(label)?.[1] ?? "", number: Number(/CASE\s+(\d+)/.exec(label)?.[1]) });
    return cases.get(label);
  };
  for (const r of kids(m, "GLOBAL_FORCE_REPORT")) {
    const c = slot(r);
    if (c.moments) continue; // the comparison harness keeps the first of repeated reports too
    c.moments = new Map();
    for (const x of kids(r, "ELEMENT")) {
      const scale = 0.1129848 / value(kid(x, "UNITS"), "MOMENT_CNVCON"), mo = kid(x, "MOMENTS");
      const v = ["FROM", "TO"].map((e) => ["MX", "MY", "MZ"].map((k) => value(kid(mo, e), k) * scale));
      if (v.flat().every(Number.isFinite)) c.moments.set(key(value(x, "FROM_NODE"), value(x, "TO_NODE")), v);
    }
  }
  for (const r of kids(m, "STRESS_REPORT")) {
    const c = slot(r);
    if (c.stresses) continue;
    c.stresses = kids(r, "ELEMENT").map((x) => {
      const pa = 6894.757293168 / value(x, "STRESS_CNVCON");
      const two = (name, s = pa) => ["FROM", "TO"].map((e) => value(kid(x, name), e) * s);
      return {
        from: value(x, "FROM_NODE"), to: value(x, "TO_NODE"),
        axial: two("AXIAL_STRESS"), bending: two("BENDING_STRESS"), torsion: two("TORSION_STRESS"), code: two("CODE_STRESS"),
        inPlane: two("SIF_IN_PLANE", 1), outPlane: two("SIF_OUT_PLANE", 1),
      };
    });
  }
  const all = [...cases.values()];
  return all.filter((c) => c.kind === "EXP" && c.stresses).map((c) => {
    if (c.moments) return { ...c, momentSource: "printed" };
    // An expansion range with no force report of its own: signed difference of its two source cases.
    const src = /L\d+\s*=\s*L(\d+)\s*-\s*L(\d+)\s*$/.exec(c.label)?.slice(1).map((n) => all.find((o) => o.number === Number(n))?.moments);
    if (!src?.[0] || !src[1]) return { ...c, moments: new Map(), momentSource: "none" };
    const moments = new Map();
    for (const [k, a] of src[0]) {
      const b = src[1].get(k);
      if (b) moments.set(k, a.map((v, i) => v.map((x, j) => x - b[i][j])));
    }
    return { ...c, moments, momentSource: "difference" };
  });
}

const TOL = 2e-3, LOADED = 1e6; // 0.2 %, and 1 MPa of unintensified bending

/**
 * What one printed end says about its own factor. The bending moment is the total end moment less the
 * torsion recovered from the printed torsion stress, so no element axis or bend plane is assumed.
 * `implied` must fall between the two printed factors if those were really used.
 */
export function endEvidence(model, c, row, k) {
  const node = k ? row.to : row.from, other = k ? row.from : row.to;
  const { kind, element, bend } = model.end(node, other);
  const out = { kind, printed: [row.inPlane[k], row.outPlane[k]], verdict: "no section", row, k };
  out.maxPrinted = Math.max(...out.printed);
  const M = c.moments.get(key(row.from, row.to))?.[k];
  if (!element || kind === "rigid" || !M) return { ...out, verdict: !M && element ? "no moments" : out.verdict };
  const total = Math.hypot(...M), lo = Math.min(...out.printed), hi = out.maxPrinted;
  const attempt = (e) => {
    const Z = modulus(e), twist = 2 * Z * Math.abs(row.torsion[k]);
    const bare = Math.sqrt(Math.max(0, total ** 2 - twist ** 2)) / Z;
    return { bare, implied: row.bending[k] / bare };
  };
  const inside = (v) => v >= lo * (1 - TOL) && v <= hi * (1 + TOL);
  const own = attempt(element);
  out.implied = own.implied; out.bare = own.bare;
  // B31.3 (2018 form) displacement stress, used only to decide whether the factor split below may be trusted.
  out.codeCloses = Math.abs(Math.hypot(Math.abs(row.axial[k]) + row.bending[k], 2 * row.torsion[k]) - row.code[k]) <= TOL * row.code[k] + 1e3;
  if (!(own.bare > LOADED)) return { ...out, implied: null, verdict: "unloaded" };
  if (inside(own.implied)) out.verdict = hi > 1 + TOL ? "factor applied" : "unit factor applied";
  else if (model.adjoining(node, element).some((e) => inside(attempt(e).implied))) out.verdict = "adjoining section";
  else out.verdict = "unexplained";
  if (bend && bend.bendRadius > 0) out.bendFormula = bendFormula(bend);
  return out;
}

/**
 * Flexibility characteristic and factors of a welding elbow as commonly tabulated for B31.3 Appendix D.
 * Written from memory of the table, NOT checked against the code text: a consistency probe only.
 */
export function bendFormula(e) {
  const r = (e.od - e.wall) / 2, h = e.wall * e.bendRadius / r ** 2;
  return [Math.max(1, 0.9 / h ** (2 / 3)), Math.max(1, 0.75 / h ** (2 / 3))];
}

export function evidence(model, c) {
  return c.stresses.flatMap((row) => [0, 1].map((k) => endEvidence(model, c, row, k)));
}

/** Reference-only table: per fitting type, were printed factors above one and were they really used? */
export function summarize(ends) {
  const out = {};
  for (const e of ends) {
    if (e.kind === "rigid") continue;
    const s = out[e.kind] ??= { ends: 0, printedAboveOne: 0, verdicts: {}, implied: [], bendDeviation: [] };
    s.ends++;
    if (e.maxPrinted > 1 + TOL) s.printedAboveOne++;
    s.verdicts[e.verdict] = (s.verdicts[e.verdict] ?? 0) + 1;
    if (e.implied != null && e.verdict !== "unloaded") s.implied.push(e.implied);
    if (e.bendFormula && e.maxPrinted > 1 + TOL) s.bendDeviation.push(Math.max(...e.printed.map((p, i) => Math.abs(p / e.bendFormula[i] - 1))));
  }
  for (const s of Object.values(out)) {
    s.impliedMedian = median(s.implied); s.impliedMax = s.implied.length ? Math.max(...s.implied) : null;
    s.bendFormulaChecked = s.bendDeviation.length;
    s.bendFormulaWithin1pct = s.bendDeviation.filter((d) => d < 0.01).length;
    delete s.implied; delete s.bendDeviation;
  }
  return out;
}

/**
 * Pair one expansion case with a comparison case ({rows:[{quantity,node,to,reference,calculated}]}, MPa).
 * The comparison gives one factor per run, so the factor change is applied to the reference end that
 * holds the run's largest printed factor, both planes scaled alike, at the reference moments and axial
 * stress. When both ends print the same factor it goes to the end(s) of the run's fitting type. That is the stress change that needs no change of stiffness or end action.
 */
export function pair(model, c, comparison, { peak = 10 } = {}) {
  const ends = new Map();
  for (const row of c.stresses) for (const k of [0, 1]) ends.set(key(k ? row.to : row.from, k ? row.from : row.to), endEvidence(model, c, row, k));
  const pick = (q) => new Map(comparison.rows.filter((r) => r.quantity === q).map((r) => [key(r.node, r.to), r]));
  const sif = pick("SIF"), runs = {}, endRows = {};
  let unmatched = 0;
  for (const [id, r] of pick("S_E")) {
    const both = [ends.get(key(r.node, r.to)), ends.get(key(r.to, r.node))];
    if (both.some((e) => !e)) { unmatched++; continue; }
    const kind = both.map((e) => e.kind).sort((a, b) => rank(a) - rank(b))[0];
    const f = sif.get(id) ?? sif.get(key(r.to, r.node));
    const [fr, fc] = f ? [f.reference[0], f.calculated[0]] : [null, null];
    const mismatch = fr !== null && Math.abs(fc - fr) > 0.01 * fr;
    const delta = r.calculated[0] - r.reference[0];
    // Factor part at reference actions, only where the printed stress closes on its own parts.
    let factorPart = null;
    if (fr !== null && both.every((e) => e.codeCloses)) {
      const top = Math.max(...both.map((e) => e.maxPrinted)), tie = Math.abs(both[0].maxPrinted - both[1].maxPrinted) < 1e-6;
      const swapped = both.map((e) => {
        const s = Math.abs(e.maxPrinted - top) < 1e-6 && (!tie || e.kind === kind) ? fc / fr : 1;
        return Math.hypot(Math.abs(e.row.axial[e.k]) + s * e.row.bending[e.k], 2 * e.row.torsion[e.k]);
      });
      factorPart = (Math.max(...swapped) - Math.max(...both.map((e) => e.row.code[e.k]))) / 1e6;
    }
    const s = runs[kind] ??= { runs: 0, factorMismatch: 0, peaks: 0, peaksWithFactorMismatch: 0, worst: null, deltas: [] };
    s.runs++; s.deltas.push(Math.abs(delta));
    if (mismatch) s.factorMismatch++;
    if (Math.abs(delta) > peak) { s.peaks++; if (mismatch) s.peaksWithFactorMismatch++; }
    if (!s.worst || Math.abs(delta) > Math.abs(s.worst.deltaMpa)) {
      const gov = both.reduce((a, b) => (b.row.code[b.k] > a.row.code[a.k] ? b : a));
      s.worst = {
        deltaMpa: delta, referenceMpa: r.reference[0], factorMismatch: mismatch,
        factorRatio: fr ? fc / fr : null, factorPartMpa: factorPart, remainderMpa: factorPart === null ? null : delta - factorPart,
        referenceEvidence: gov.verdict, endKinds: both.map((e) => e.kind).sort().join(" + "),
      };
    }
  }
  for (const s of Object.values(runs)) { s.medianAbsDeltaMpa = median(s.deltas); delete s.deltas; }
  for (const r of pick("End S_E").values()) {
    const e = ends.get(key(r.node, r.to));
    if (!e) continue;
    const s = endRows[e.kind] ??= { ends: 0, maxAbsDeltaMpa: 0, ratios: [] };
    s.ends++; s.maxAbsDeltaMpa = Math.max(s.maxAbsDeltaMpa, Math.abs(r.calculated[0] - r.reference[0]));
    if (r.reference[0] >= 20) s.ratios.push(r.calculated[0] / r.reference[0]);
  }
  for (const s of Object.values(endRows)) { s.loadedEnds = s.ratios.length; s.medianRatioAbove20Mpa = median(s.ratios); delete s.ratios; }
  return { runs, ends: endRows, unmatchedRuns: unmatched };
}

/** Whole study of one pair. `comparison` is the optional `data` of `compare_caesar_exports`. */
export function study(inputText, outputText, comparison = null) {
  const model = readFittings(inputText), cases = readExpansion(outputText);
  return {
    schema: "caesar-fitting-factors/1", signOff: false,
    declaredIntersections: model.declaredIntersections, sifRecords: model.sifRecords,
    reducerRecords: model.elements.filter((e) => e.reducer).length,
    bilinearTrial: comparison ? Boolean(comparison.bilinear) : null,
    cases: cases.map((c, i) => {
      const paired = comparison?.cases.find((x) => x.name === c.label);
      return {
        expansionCase: i + 1, momentSource: c.momentSource, reference: summarize(evidence(model, c)),
        paired: paired && c.momentSource !== "none" ? pair(model, c, paired) : null,
      };
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, output, wasm] = process.argv.slice(2, 5);
    const texts = [input, output].map((p) => readFileSync(p, "utf8"));
    let comparison = null;
    if (wasm) {
      const api = await import(pathToFileURL(`${wasm}/piping_wasm.js`).href);
      api.initSync({ module: readFileSync(`${wasm}/piping_wasm_bg.wasm`) });
      // Bilinear stops where the pair has them; the harness falls back to the base model otherwise.
      comparison = JSON.parse(api.compare_caesar_exports(...texts, true)).data;
    }
    console.log(JSON.stringify(study(...texts, comparison), (_, v) => (typeof v === "number" ? Number(v.toPrecision(4)) : v), 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node fitting-factors.mjs <CAESAR input XML> <CAESAR output XML> [web/src/wasm]. The pair could not be read.");
    process.exitCode = 1;
  }
}
