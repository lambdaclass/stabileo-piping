// Unresolved fitting population of a CAESAR II XML input, and what it does to the compared ends.
// Step 1, input alone: every node whose stress factor the input does not settle is put in one
// population, and every pipe end that touches it becomes a flagged directed end.
//   - typed record, two elements: a SIF record with a type code where no branch pipe is modelled.
//   - blank record: a SIF record without a type code, split by entered values and by leg count.
//   - junction without type: three or more elements meet and no record exists.
//   - size change: two elements of different outside diameter meet with no REDUCER record, split
//     by the outcome of the importer's catalogue gate (length, offset, size not listed, not measured).
// Step 2, optional: a comparison report of the same pair says how many flagged ends are compared,
// how many pass the stress screen, and how many of those still carry a different stress factor.
// Step 3, optional: the importer notes of that report say which flagged nodes the product names today.
// No factor is guessed and no tolerance is widened: the screen and the 10 MPa peak are the existing ones.
// Output is aggregated and holds no node numbers, names, paths or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readFittings } from "./fitting-factors.mjs";
import { readRecords, typeClass, importOutcome } from "./joint-evidence.mjs";
import { gate, gateTable } from "./reducer-audit.mjs";

// Mirrors `screenLimits` of web/src/commercial-ends.ts (stress part) and the peak used by the earlier audits.
export const SCREEN = Object.freeze({ relative: 0.05, stressMpa: 1, peakMpa: 10 });
const FACTOR_TOL = 2e-3;
// Same size test as the importer (`same_od_mm`), in millimetres.
const sameOdMm = (a, b) => Math.abs(a - b) <= (Math.min(a, b) <= 406.5 ? 0.06 : 0.6);
const key = (node, toward) => `${node}/${toward}`;
const legsLabel = (n) => (n >= 3 ? "three or more elements" : n === 2 ? "two elements" : "one element");

/**
 * Population of every unresolved node, from input alone. Exclusive: a record outranks topology,
 * so a size change at a node with a record is counted under the record and noted as `alsoSizeChange`.
 * `resolved` holds the typed records the importer does read, as the control group.
 * Returns `{ nodes: Map(node -> {population, group, ...}), ends: Map("node/toward" -> same entry) }`.
 */
export function populations(elements, records, table = null) {
  const at = new Map();
  for (const e of elements) for (const n of [e.from, e.to]) at.set(n, [...(at.get(n) ?? []), e]);
  const gated = table ? gate(elements, table) : [];
  const gateAt = new Map(gated.map((g) => [g.element.to, g]));
  const changes = (n) => {
    const m = at.get(n) ?? [];
    return m.length === 2 && !sameOdMm(m[0].od * 1e3, m[1].od * 1e3);
  };
  const nodes = new Map();
  for (const [node, members] of at) {
    const legs = members.length, r = records.get(node);
    let entry = null;
    if (r) {
      const cls = typeClass(r.type), o = importOutcome(r, legs);
      if (cls === "blank") entry = { group: "blank record", population: `blank record, ${r.stated ? "values entered" : "empty"}, ${legsLabel(legs)}` };
      else if (legs < 3) entry = { group: o.unitFactor ? "typed record, two elements" : "resolved", population: `typed record (${cls}${r.stated ? ", values entered" : ""}), ${legsLabel(legs)}` };
      else entry = { group: o.unitFactor ? "typed record, not read" : "resolved", population: `typed record (${cls}${r.stated ? ", values entered" : ""}), three or more elements` };
      entry.importOutcome = o.outcome; entry.leftAtUnitFactor = o.unitFactor;
      entry.alsoSizeChange = changes(node);
    } else if (legs >= 3) {
      entry = { group: "junction without type", population: "no record, three or more elements" };
    } else if (changes(node)) {
      if (members.some((e) => e.reducer)) continue; // a REDUCER record settles it
      const g = gateAt.get(node);
      const outcome = !table ? "catalogue not supplied" : !g ? "not measured by the gate"
        : g.outcome === "candidate" ? "catalogue candidate" : g.outcome === "length" ? "length outside catalogue" : g.outcome;
      entry = { group: "size change", population: `size change, ${outcome}`, body: g?.element ?? null, catalogueCandidate: outcome === "catalogue candidate" };
    }
    if (entry) nodes.set(node, { ...entry, node, legs });
  }
  // Flagged ends: every non-rigid element end at the node, plus the far end of a measured size-change body.
  const ends = new Map();
  for (const [node, entry] of nodes) {
    for (const e of at.get(node)) {
      if (e.rigid) continue;
      ends.set(key(node, e.from === node ? e.to : e.from), { ...entry, bodyFarEnd: false });
    }
    const b = entry.body;
    if (b && !b.rigid && !ends.has(key(b.from, b.to))) ends.set(key(b.from, b.to), { ...entry, bodyFarEnd: true });
  }
  return { nodes, ends };
}

const stressQuantity = (name) => (name.includes("(EXP)") ? "End S_E" : name.includes("(SUS)") ? "End S_L" : null);
const blank = () => ({ flaggedEndCases: 0, compared: 0, notCompared: 0, passes: 0, between: 0, peaks: 0, factorKnown: 0, referenceAboveOne: 0, factorDiffers: 0, passesWithFactorDifference: 0, passesWithReferenceAboveOneAtUnit: 0, peaksWithFactorDifference: 0, worstMpa: 0 });

/**
 * Join the flagged ends with a comparison report (`data` of compare_caesar_exports).
 * Per population and stress kind: compared ends, ends passing the screen, peaks, and how many passing
 * ends still differ in stress factor. A passing end with a factor difference passes on load, not on fitting.
 * `unflagged` is the complement: compared ends outside every population, for coverage.
 */
export function impact(ends, data, kindOf = null) {
  const out = {}, unflagged = {}, unflaggedFactorDifferences = {};
  for (const c of data.cases) {
    const q = stressQuantity(c.name);
    if (!q) continue;
    const kind = q === "End S_E" ? "EXP" : "SUS";
    const rows = new Map(c.rows.filter((r) => r.quantity === q && r.to != null).map((r) => [key(r.node, r.to), r]));
    const factors = new Map((c.endFactors ?? []).map((f) => [key(f.node, f.toward), f]));
    const score = (s, k) => {
      const r = rows.get(k), f = factors.get(k);
      if (!r) { s.notCompared++; return; }
      const ref = r.reference[0], d = r.calculated[0] - ref, a = Math.abs(d);
      s.compared++;
      const pass = a <= SCREEN.stressMpa + SCREEN.relative * Math.abs(ref);
      if (pass) s.passes++; else if (a > SCREEN.peakMpa) s.peaks++; else s.between++;
      if (a > Math.abs(s.worstMpa)) s.worstMpa = d;
      // Printed factors belong to the expansion range. Sustained indices are another quantity and are not compared.
      if (!f || kind !== "EXP") return;
      s.factorKnown++;
      const refF = Math.max(...f.reported), calcF = Math.max(...f.bending);
      const differs = f.reported.some((v, i) => Math.abs(f.bending[i] - v) > FACTOR_TOL * Math.max(1, v));
      if (refF > 1 + FACTOR_TOL) s.referenceAboveOne++;
      if (differs) s.factorDiffers++;
      if (pass && differs) s.passesWithFactorDifference++;
      if (!pass && a > SCREEN.peakMpa && differs) s.peaksWithFactorDifference++;
      if (pass && refF > 1 + FACTOR_TOL && calcF <= 1 + FACTOR_TOL) s.passesWithReferenceAboveOneAtUnit++;
      return differs;
    };
    for (const [k, e] of ends) {
      const s = ((out[e.population] ??= {})[kind] ??= blank());
      s.flaggedEndCases++; score(s, k);
    }
    const u = (unflagged[kind] ??= blank());
    for (const [k, r] of rows) {
      if (ends.has(k)) continue;
      u.flaggedEndCases++;
      if (score(u, k) && kindOf) { const t = kindOf(r.node, r.to); unflaggedFactorDifferences[t] = (unflaggedFactorDifferences[t] ?? 0) + 1; }
    }
  }
  return { byPopulation: out, unflagged, unflaggedFactorDifferences };
}

/**
 * Nodes the product names today, by warning code, read from the notes of a comparison report.
 * Parentheses are dropped first, then the trailing list of node numbers or node pairs is taken.
 * A code whose note carries no list (a model-wide statement) is returned with `modelWide: true`.
 */
export function namedByProduct(data) {
  const out = new Map();
  const add = (code, nodes, modelWide = false) => {
    const s = out.get(code) ?? { nodes: new Set(), modelWide: false };
    for (const n of nodes) s.nodes.add(n);
    s.modelWide ||= modelWide; out.set(code, s);
  };
  for (const note of data.notes ?? []) {
    const m = /^(cii\w+) · ([\s\S]*)$/.exec(note);
    if (m) {
      const list = /:\s*([\d\s,\-–]+)$/.exec(m[2].replace(/\s*\([^()]*\)/g, ""));
      const nodes = list ? [...list[1].matchAll(/\d+/g)].map((x) => Number(x[0])) : [];
      add(m[1], nodes, nodes.length === 0);
      continue;
    }
    const n = /^Node (\d+): /.exec(note);
    if (n) add("solver note", [Number(n[1])]);
  }
  for (const c of data.cases ?? []) for (const note of c.notes ?? []) {
    if (!note.startsWith("Unverified branch factors")) continue;
    add("case note: unverified branch factors", [...note.matchAll(/\bN(\d+)/g)].map((x) => Number(x[1])));
  }
  return out;
}

/** Per population: nodes, flagged ends, and how many nodes a product note names (by code). */
export function summarize(pop, named = null) {
  const out = {};
  for (const e of pop.nodes.values()) {
    const s = out[e.population] ??= { group: e.group, nodes: 0, ends: 0, bodyFarEnds: 0, alsoSizeChange: 0, importOutcome: e.importOutcome ?? null, ...(named ? { namedNodes: 0, unnamedNodes: 0, namedBy: {} } : {}) };
    s.nodes++; if (e.alsoSizeChange) s.alsoSizeChange++;
    if (!named) continue;
    const codes = [...named].filter(([, v]) => v.nodes.has(e.node)).map(([k]) => k);
    if (codes.length) s.namedNodes++; else s.unnamedNodes++;
    for (const k of codes) s.namedBy[k] = (s.namedBy[k] ?? 0) + 1;
  }
  for (const e of pop.ends.values()) { out[e.population].ends++; if (e.bodyFarEnd) out[e.population].bodyFarEnds++; }
  return out;
}

export function study(inputText, { table = null, data = null } = {}) {
  const model = readFittings(inputText), records = readRecords(inputText);
  const pop = populations(model.elements, records, table);
  const named = data ? namedByProduct(data) : null;
  const pipeEnds = 2 * model.elements.filter((e) => !e.rigid).length;
  return {
    elements: model.elements.length, pipeEnds, records: records.size,
    flaggedEnds: [...pop.ends.values()].filter((e) => e.group !== "resolved").length,
    populations: summarize(pop, named),
    modelWideNotes: named ? [...named].filter(([, v]) => v.modelWide).map(([k]) => k) : null,
    // Every population is flagged here, the control included, so `unflagged` is what no record or size change explains.
    impact: data ? impact(pop.ends, data, (node, to) => model.end(node, to).kind) : null,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // node fitting-coverage.mjs <importer source> <input.xml> [<output.xml> ...pairs]. Needs the prebuilt WASM for pairs.
  const [source, ...files] = process.argv.slice(2);
  const table = gateTable(readFileSync(source, "utf8"));
  let wasm = null;
  if (files.length > 1) {
    wasm = await import(new URL("../../web/src/wasm/piping_wasm.js", import.meta.url));
    wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  }
  for (let i = 0; i < files.length; i += 2) {
    const input = readFileSync(files[i], "utf8");
    const r = wasm && files[i + 1] ? JSON.parse(wasm.compare_caesar_exports(input, readFileSync(files[i + 1], "utf8"), true)) : null;
    if (r && !r.data) throw Error("Comparison failed.");
    console.log(JSON.stringify({ model: "ABCDEFGH"[i / 2], ...study(input, { table, data: r?.data ?? null }) }, null, 1));
  }
}
