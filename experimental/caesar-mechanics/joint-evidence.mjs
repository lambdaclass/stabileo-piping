// Two questions the input of a CAESAR II export pair can answer on its own, and what the output adds:
// 1. What does each SIF record at a node with fewer than three elements declare, and what does the
//    import do with it today?
// 2. Which straight elements are transition bodies: a short pipe whose outside diameter changes at
//    exactly one end, against a pipe or a rigid element?
// The output is optional and only checks whether the reference intensified those ends.
// Nothing is fitted. Output is aggregated and holds no node numbers, names or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseXml } from "./tee-evidence.mjs";
import { readFittings, readExpansion, endEvidence, modulus } from "./fitting-factors.mjs";

const BLANK = -1.0101, TOL = 2e-3;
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
// Entered diameters of one size can differ in the last digits, so sizes are compared to 0.5 %.
const sameOd = (a, b) => Math.abs(a.od - b.od) <= 5e-3 * Math.max(a.od, b.od);
const length = (e) => Math.hypot(...(e.delta ?? [0, 0, 0]));

/** SIF records by node: type code (0 when blank) and whether a factor or fitting dimension was entered. */
export function readRecords(text) {
  const out = new Map();
  for (const x of kids(kid(parseXml(text), "PIPINGMODEL"), "PIPINGELEMENT")) for (const s of kids(x, "SIF")) {
    const node = value(s, "NODE");
    if (!(node > 0)) continue;
    // Same rule as the importer: BRANCHNODE is a node number, not an entered value.
    const stated = Object.keys(s.attrs).some((k) => !["SIF_NUM", "NODE", "TYPE", "BRANCHNODE"].includes(k) && (value(s, k) ?? 0) !== 0);
    const type = Math.round(value(s, "TYPE") ?? 0), old = out.get(node);
    out.set(node, { type: old?.type || type, stated: Boolean(old?.stated) || stated });
  }
  return out;
}

/** Type codes as the importer groups them. The meaning of each code is the importer's, not re-derived here. */
export const typeClass = (type) => (type === 0 ? "blank" : type >= 1 && type <= 6 ? "branch" : type >= 11 && type <= 13 ? "joint" : "other");

/**
 * What the import does with one record today (`cii.rs`, section "SIF & Tees"), from input alone.
 * `unitFactor` marks the outcomes that leave the end at a factor of one although the record names a fitting.
 */
export function importOutcome(record, legs) {
  const cls = typeClass(record.type);
  if (cls === "blank") return { outcome: record.stated ? "entered value not read" : "empty record ignored", unitFactor: record.stated };
  if (cls === "joint") return record.stated ? { outcome: "entered value not read", unitFactor: true } : { outcome: "joint table", unitFactor: false };
  if (cls === "branch") return legs < 3 ? { outcome: "branch type without branch pipe: retained for review at unit factor", unitFactor: true }
    : { outcome: "branch table", unitFactor: false };
  return { outcome: "type not read", unitFactor: true };
}

const legCount = (elements) => {
  const at = new Map();
  for (const e of elements) for (const n of [e.from, e.to]) at.set(n, [...(at.get(n) ?? []), e]);
  return at;
};

/** Records grouped by leg count, type class and import outcome. */
export function declarations(elements, records) {
  const at = legCount(elements), out = {};
  for (const [node, r] of records) {
    const legs = at.get(node)?.length ?? 0, o = importOutcome(r, legs);
    const k = `${legs >= 3 ? "3+" : legs} legs | ${typeClass(r.type)}${r.type ? ` ${r.type}` : ""} | ${o.outcome}`;
    const s = out[k] ??= { records: 0, stated: 0, leftAtUnitFactor: o.unitFactor };
    s.records++; if (r.stated) s.stated++;
  }
  return out;
}

/**
 * Transition bodies from input alone. A straight element (no bend, rigid or reducer record) whose
 * outside diameter differs from its only neighbour at exactly one end. The neighbour may be rigid.
 * - `importerGate`: the neighbour is the only element leaving the far node and nothing else arrives
 *   there, which is what the importer's reducer candidate test requires before it looks at lengths.
 * - `short`: length at most `maxRatio` times the larger outside diameter. Not a B16.9 length check.
 */
export function transitions(elements, { maxRatio = 2 } = {}) {
  const at = legCount(elements), out = [];
  for (const e of elements) {
    if (e.bend || e.rigid || e.reducer) continue;
    const sides = [e.from, e.to].map((n) => {
      const m = at.get(n);
      return m.length === 2 ? m.find((x) => x !== e) : null;
    });
    const changed = sides.map((x) => Boolean(x) && !sameOd(e, x));
    if (changed[0] === changed[1]) continue; // none, or a different size on both sides
    const k = changed[1] ? 1 : 0, other = sides[k], node = k ? e.to : e.from;
    const large = Math.max(e.od, other.od);
    out.push({
      element: e, node, neighbour: other, neighbourRigid: Boolean(other.rigid), ownIsLarge: e.od >= other.od,
      importerGate: k === 1 && other.from === node,
      lengthRatio: length(e) / large, short: length(e) <= maxRatio * large,
    });
  }
  return out;
}

/**
 * Welding tee out-of-plane factor as commonly tabulated for B31.3 Appendix D, h = 3.1 T/r2.
 * Written from memory, NOT checked against the code text: a consistency probe only.
 */
export const weldingTeeProbe = (e) => 0.9 / (3.1 * e.wall / ((e.od - e.wall) / 2)) ** (2 / 3);

/** What the reference did at the ends named by the input study, in one expansion case. */
export function referenceCheck(model, records, bodies, c) {
  const at = legCount(model.elements), bodyOf = new Map(bodies.map((b) => [b.element, b]));
  const decl = {}, three = new Map(), two = new Map();
  const undeclared = { endsAboveOne: 0, onShortBody: 0, onLongBody: 0, elsewhere: 0, unequalPlanes: 0 };
  const body = new Map();
  for (const row of c.stresses) for (const k of [0, 1]) {
    const node = k ? row.to : row.from, other = k ? row.from : row.to;
    const ev = endEvidence(model, c, row, k), e = model.end(node, other).element;
    if (!e || e.rigid || e.bend || ev.kind === "bend") continue;
    const legs = at.get(node)?.length ?? 0, r = records.get(node), above = ev.maxPrinted > 1 + TOL;
    const equal = Math.abs(ev.printed[0] - ev.printed[1]) <= TOL * ev.maxPrinted;
    if (r) {
      const sec = `${r.type}|${(e.od / e.wall).toFixed(2)}`;
      if (legs >= 3) { three.set(sec, Math.max(three.get(sec) ?? 0, ev.maxPrinted)); continue; }
      const o = importOutcome(r, legs), key = `${typeClass(r.type)}${r.type ? ` ${r.type}` : ""}`;
      const s = decl[key] ??= { ends: 0, printedAboveOne: 0, equalPlanes: 0, loaded: 0, stressContainsFactor: 0, importLeavesUnitFactor: o.unitFactor, probe: [] };
      s.ends++;
      if (above) { s.printedAboveOne++; if (equal) s.equalPlanes++; two.set(sec, [...(two.get(sec) ?? []), ev.maxPrinted]); }
      if (ev.implied != null) { s.loaded++; if (ev.verdict === "factor applied") s.stressContainsFactor++; }
      if (above && r.type === 3) s.probe.push(ev.maxPrinted / weldingTeeProbe(e));
      continue;
    }
    const b = bodyOf.get(e);
    if (b) {
      const s = body.get(e) ?? { b, above: [false, false], contains: 0, neighbourSection: 0, loaded: 0 };
      body.set(e, s);
      const far = node === b.node;
      s.above[far ? 1 : 0] = above;
      if (ev.implied != null && above) {
        s.loaded++;
        if (ev.verdict === "factor applied") s.contains++;
        else if (far) {
          // The printed stress at the changing end, rebuilt with the neighbour's section, rigid or not.
          const v = ev.implied * modulus(b.neighbour) / modulus(e);
          if (v >= Math.min(...ev.printed) * (1 - TOL) && v <= ev.maxPrinted * (1 + TOL)) s.neighbourSection++;
        }
      }
    }
    if (legs <= 2 && above) {
      undeclared.endsAboveOne++;
      if (!equal) undeclared.unequalPlanes++;
      undeclared[b ? (b.short ? "onShortBody" : "onLongBody") : "elsewhere"]++;
    }
  }
  for (const s of Object.values(decl)) { s.probeChecked = s.probe.length; s.probeMedianRatio = median(s.probe); delete s.probe; }
  // Does a two-leg declaration print the factor of a three-leg one of the same type and section?
  const sameSection = { compared: 0, equalToThreeLeg: 0 };
  for (const [sec, values] of two) {
    if (!three.has(sec)) continue;
    sameSection.compared++;
    if (values.every((v) => Math.abs(v - three.get(sec)) <= 0.01 * v)) sameSection.equalToThreeLeg++;
  }
  const printedBodies = [...body.values()];
  const group = (list) => ({
    bodies: list.length,
    factorAboveOneAtBothEnds: list.filter((s) => s.above[0] && s.above[1]).length,
    factorAboveOneAtOneEnd: list.filter((s) => s.above[0] !== s.above[1]).length,
    unitFactor: list.filter((s) => !s.above[0] && !s.above[1]).length,
    neighbourRigid: list.filter((s) => s.b.neighbourRigid).length,
    importerGate: list.filter((s) => s.b.importerGate).length,
    intensifiedOutsideImporterGate: list.filter((s) => (s.above[0] || s.above[1]) && !s.b.importerGate).length,
    loadedEndsAboveOne: list.reduce((n, s) => n + s.loaded, 0),
    stressContainsFactorOwnSection: list.reduce((n, s) => n + s.contains, 0),
    stressContainsFactorNeighbourSection: list.reduce((n, s) => n + s.neighbourSection, 0),
  });
  return {
    twoLegDeclarations: decl, twoLegAgainstThreeLegSameSection: sameSection, undeclaredFactors: undeclared,
    shortBodies: group(printedBodies.filter((s) => s.b.short)), longBodies: group(printedBodies.filter((s) => !s.b.short)),
  };
}

export function study(inputText, outputText = null) {
  const model = readFittings(inputText), records = readRecords(inputText), bodies = transitions(model.elements);
  const count = (list) => ({
    bodies: list.length, neighbourRigid: list.filter((b) => b.neighbourRigid).length,
    importerGate: list.filter((b) => b.importerGate).length, ownSectionIsLarge: list.filter((b) => b.ownIsLarge).length,
  });
  return {
    schema: "caesar-joint-evidence/1", signOff: false,
    reducerRecords: model.elements.filter((e) => e.reducer).length,
    declarations: declarations(model.elements, records),
    transitions: { short: count(bodies.filter((b) => b.short)), long: count(bodies.filter((b) => !b.short)) },
    reference: outputText === null ? null : readExpansion(outputText).map((c, i) => ({
      expansionCase: i + 1, momentSource: c.momentSource, ...referenceCheck(model, records, bodies, c),
    })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const texts = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    if (!texts.length) throw Error();
    console.log(JSON.stringify(study(...texts), (_, v) => (typeof v === "number" ? Number(v.toPrecision(4)) : v), 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node joint-evidence.mjs <CAESAR input XML> [CAESAR output XML]. The files could not be read.");
    process.exitCode = 1;
  }
}
