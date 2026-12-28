// Splits the directed-end expansion stress difference of every size-change body that the
// reducer gate measures into an action part and a recovery part, per trial option.
// The reducer audit says which section the reference used. This study asks how much of the
// stress difference at those ends is the rule and how much is the end actions, and whether a
// change of option moved the actions or the rule.
// Two fixed rules, no fitted value:
//   reference rule: own section at the from end, next element's section at the to end, the
//                   printed factor on bending and axial stress, torsion without a factor.
//   plain rule:     own section at both ends, unit factor.
// An end is split only when the reference rule rebuilds the printed stress from the printed
// actions. Output is aggregated and holds no node numbers, names, paths or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readFittings, readExpansion, modulus } from "./fitting-factors.mjs";
import { gate, gateTable, referenceBodies } from "./reducer-audit.mjs";

export const LIMITS = { stressMpa: 10, closureMpa: 0.5, matchMpa: 0.5 };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(...a);
const area = (e) => Math.PI / 4 * (e.od ** 2 - (e.od - 2 * e.wall) ** 2);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/** Expansion stress in Pa from end actions in N and N·m on one section with one factor. */
export function endRule({ force, moment }, { axis, z, area, factor }) {
  const twist = Math.abs(dot(moment, axis)), bending = Math.sqrt(Math.max(0, dot(moment, moment) - twist ** 2));
  return Math.hypot(factor * (Math.abs(dot(force, axis)) / area + bending / z), twist / z);
}

/** The four fixed rules at end `k` (0 from, 1 to), named against the reference's choice. */
export function rules(body, next, k, factor) {
  const length = norm(body.delta), axis = body.delta.map((v) => v / length);
  const ref = k ? next : body, other = k ? body : next;
  const cfg = (e, f) => ({ axis, z: modulus(e), area: area(e), factor: f });
  return {
    "reference section and factor": cfg(ref, factor), "reference section, unit factor": cfg(ref, 1),
    "other section and factor": cfg(other, factor), "other section, unit factor": cfg(other, 1),
    plain: cfg(body, 1),
  };
}

/**
 * One end under one option. Stresses in MPa, actions in N and N·m.
 * `actionMpa` is the reference rule on the calculated actions minus the reference stress.
 * `recoveryMpa` is the calculated stress minus the reference rule on the calculated actions.
 * `plainOnReferenceMpa` is the plain rule on the reference actions: the stress the plain rule
 * would report with perfect actions. `follows` names the fixed rules that rebuild the
 * calculated stress from the calculated actions.
 */
export function splitEnd({ body, next, k, factor, stress, reference, calculated }, limits = LIMITS) {
  const r = rules(body, next, k, factor), mpa = (a, cfg) => endRule(a, cfg) / 1e6;
  const closure = mpa(reference, r["reference section and factor"]) - stress.reference;
  if (!(Math.abs(closure) <= limits.closureMpa)) return { closed: false };
  const same = mpa(calculated, r["reference section and factor"]);
  const follows = Object.keys(r).filter((n) => n !== "plain" && Math.abs(mpa(calculated, r[n]) - stress.calculated) <= limits.matchMpa);
  return {
    closed: true, errorMpa: stress.calculated - stress.reference, actionMpa: same - stress.reference, recoveryMpa: stress.calculated - same,
    plainOnReferenceMpa: mpa(reference, r.plain), referenceMpa: stress.reference,
    momentRatio: norm(reference.moment) > 0 ? norm(calculated.moment) / norm(reference.moment) : null,
    // Two rules that give the same number at this end cannot be told apart.
    follows: follows.length === 1 ? follows[0] : follows.length ? "ambiguous" : "none of the four",
  };
}

const rowOf = (c, quantity, node, to) => {
  const hits = c?.rows.filter((r) => r.quantity === quantity && r.node === node && r.to === to) ?? [];
  return hits.length === 1 ? hits[0] : null;
};

/** Every directed end of the bodies in one comparison report. Report units: kN, kN·m, MPa. */
export function groupEnds(bodies, report, limits = LIMITS) {
  const out = [];
  for (const b of bodies) {
    if (!(b.factor > 0)) continue;
    const { element: e, next } = b;
    for (const c of report.cases) for (const k of [0, 1]) {
      const [node, to] = k ? [e.to, e.from] : [e.from, e.to];
      const s = rowOf(c, "End S_E", node, to), f = rowOf(c, "End force", node, to), m = rowOf(c, "End moment", node, to);
      if (!s || !f || !m) continue;
      const act = (key) => ({ force: f[key].map((v) => v * 1e3), moment: m[key].map((v) => v * 1e3) });
      out.push({ outcome: b.outcome, toEnd: k === 1, ...splitEnd({ body: e, next, k, factor: b.factor,
        stress: { reference: s.reference[0], calculated: s.calculated[0] }, reference: act("reference"), calculated: act("calculated") }, limits) });
    }
  }
  return out;
}

const tally = (list, key) => list.reduce((o, x) => ({ ...o, [key(x)]: (o[key(x)] ?? 0) + 1 }), {});
const peak = (xs) => (xs.length ? Math.max(...xs.map(Math.abs)) : null);

export function summarize(ends, limits = LIMITS) {
  const group = (all) => {
    const list = all.filter((x) => x.closed), over = (key) => list.filter((x) => Math.abs(x[key]) > limits.stressMpa).length;
    const worst = list.reduce((w, x) => (!w || Math.abs(x.errorMpa) > Math.abs(w.errorMpa) ? x : w), null);
    return {
      ends: all.length, referenceRuleCloses: list.length,
      aboveLimit: { calculated: over("errorMpa"), actionPartAlone: over("actionMpa"), recoveryPartAlone: over("recoveryMpa"),
        plainRuleOnReferenceActions: list.filter((x) => Math.abs(x.plainOnReferenceMpa - x.referenceMpa) > limits.stressMpa).length },
      peakMpa: { calculated: peak(list.map((x) => x.errorMpa)), actionPartAlone: peak(list.map((x) => x.actionMpa)), recoveryPartAlone: peak(list.map((x) => x.recoveryMpa)) },
      worstEnd: worst && { errorMpa: worst.errorMpa, actionMpa: worst.actionMpa, recoveryMpa: worst.recoveryMpa, momentRatio: worst.momentRatio, toEnd: worst.toEnd },
      // Parts of opposite sign hide each other in the calculated difference.
      partsOppose: list.filter((x) => Math.abs(x.errorMpa) > limits.stressMpa && x.actionMpa * x.recoveryMpa < 0 && Math.min(Math.abs(x.actionMpa), Math.abs(x.recoveryMpa)) > limits.stressMpa).length,
      medianMomentRatio: median(list.filter((x) => x.momentRatio !== null).map((x) => x.momentRatio)),
      calculationFollows: { fromEnds: tally(list.filter((x) => !x.toEnd), (x) => x.follows), toEnds: tally(list.filter((x) => x.toEnd), (x) => x.follows) },
    };
  };
  const out = {};
  for (const o of new Set(ends.map((x) => x.outcome))) out[o] = group(ends.filter((x) => x.outcome === o));
  return out;
}

/**
 * Input-only margins of the measured bodies, as ratios. `lengthOverTable` is the length along
 * the next element's axis over the table length. `offsetIsHalfDifference` mirrors the gate's
 * own eccentric test (1 mm). Nothing here says a body is a reducer.
 */
export function margins(gated, table) {
  const out = {};
  for (const g of gated) {
    const { element: e, next } = g, large = Math.max(e.od, next.od) * 1e3, small = Math.min(e.od, next.od) * 1e3;
    const row = table.find((r) => Math.abs(large - r[0]) <= 0.6), length = norm(next.delta);
    if (!row || !(length > 0)) continue;
    const axis = next.delta.map((v) => v / length), along = dot(e.delta, axis) * 1e3, across = norm(e.delta.map((v, k) => v * 1e3 - along * axis[k]));
    const o = (out[g.outcome] ??= { bodies: 0, ratios: [], inline: 0, offsetIsHalfDifference: 0, otherOffset: 0 });
    o.bodies++; o.ratios.push(along / row[2]);
    if (across <= 1) o.inline++; else if (Math.abs(across - 0.5 * (large - small)) <= 1) o.offsetIsHalfDifference++; else o.otherOffset++;
  }
  for (const o of Object.values(out)) { o.lengthOverTable = { min: Math.min(...o.ratios), max: Math.max(...o.ratios) }; delete o.ratios; }
  return out;
}

export function study(inputText, outputText, reports, table, limits = LIMITS) {
  const { elements } = readFittings(inputText), gated = gate(elements, table), bodies = referenceBodies(gated, readExpansion(outputText));
  const round = (_, v) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
  return JSON.parse(JSON.stringify({
    schema: "caesar-peak-group/1", signOff: false, declaredReducers: elements.filter((e) => e.reducer).length,
    reference: tally(bodies, (b) => `${b.outcome}: ${b.state}, from ${b.fromEnd}, to ${b.toEnd}`),
    margins: margins(gated, table),
    options: Object.fromEntries(Object.entries(reports).map(([name, report]) => [name, summarize(groupEnds(bodies, report, limits), limits)])),
  }, round));
}

export const OPTIONS = {
  bilinear: { bilinear: true }, bilateralGuides: { bilinear: true, bilateralGuides: true },
  inferReducers: { bilinear: true, inferReducers: true }, bilateralGuidesInferReducers: { bilinear: true, bilateralGuides: true, inferReducers: true },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, output] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    if (!input || !output) throw Error();
    const table = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
    const wasm = await import("../../web/src/wasm/piping_wasm.js");
    wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
    const reports = {};
    for (const [name, option] of Object.entries(OPTIONS)) {
      const r = JSON.parse(wasm.compare_caesar_trial(input, output, JSON.stringify(option)));
      if (r.status === "ok") reports[name] = r.data;
    }
    console.log(JSON.stringify(study(input, output, reports, table), null, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node peak-group.mjs <CAESAR input XML> <CAESAR output XML>. The files could not be read or compared.");
    process.exitCode = 1;
  }
}
