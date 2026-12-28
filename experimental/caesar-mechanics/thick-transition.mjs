// Attribution of the expansion gaps left at inferred size transitions whose factor the comparison
// withholds: a thick small end (diameter over wall at or below 5), an offset, or both.
// Inputs: the CAESAR II input XML and ONE comparison report (the exact replay under study).
// The cause of each body comes from the input alone: sections, axis and offsets. The stress of
// each end is recomputed here from those sections and the signed end force and moment rows of the
// report, so the report's own `End S_E` is checked, not trusted. No solver is called.
// The error of an end splits exactly into four signed terms:
//   replay  = reported − applied(calculated actions)   section or recovery mismatch, expected ~0
//   factor  = applied(calc) − printed(calc)            our factor against the one the reference printed
//   actions = printed(calc) − printed(reference)       force and moment differences
//   closure = printed(reference) − reference           what section, factor and actions leave open
// Nothing is fitted or calibrated. The reference's printed factor is evidence, never a rule, and
// nothing here states what a code requires. Output is aggregated: no nodes, names or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readFittings } from "./fitting-factors.mjs";
import { gate, gateTable } from "./reducer-audit.mjs";
import { factors, endStress } from "./reducer-replay.mjs";

export const LIMITS = Object.freeze({ peakMpa: 10, offsetMm: 1, collinear: 1e-10, factorMatch: 1e-3, isotropic: 1e-6 });
const UNIT = { bending: 1, torsion: 1 };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(...a);
const vec = (x) => (Array.isArray(x) && x.length === 3 && x.every(Number.isFinite) ? x : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/**
 * Cause of a gated size-change body, from input geometry only.
 * `thick`: the first failing range test of the equation is the small-end slenderness.
 * `offset`: the body leaves the axis of its continuation by more than 1 mm, the importer's own
 * tolerance for a concentric body. `skew`: the two axes are not collinear to 1e-10 yet the lateral
 * stays within that 1 mm. A skew body is concentric for the importer and is no offset here; the
 * flag locates rows withheld by the previous angular check.
 */
export function cause(g, limits = LIMITS) {
  const { element: e, next } = g, [large, small] = e.od > next.od ? [e, next] : [next, e];
  const f = factors(large, small), length = norm(e.delta), nextLength = norm(next.delta ?? [0, 0, 0]);
  let offset = Boolean(g.eccentric), skew = false, reversed = false;
  if (length > 0 && nextLength > 0) {
    const axis = next.delta.map((v) => v / nextLength), along = dot(e.delta, axis);
    const across = norm(e.delta.map((v, k) => v - along * axis[k])) * 1e3;
    offset ||= across > limits.offsetMm;
    reversed = along <= 0;
    skew = !offset && along / length <= 1 - limits.collinear;
  }
  const thick = f.limit === "smallEndSlenderness" && f.tested <= 5;
  const label = thick && offset ? "thickAndOffset" : thick ? "thick" : offset ? (f.limit ? "offsetAndOtherLimit" : "offset") : f.limit ? "otherLimit" : "inRange";
  return { label, thick, offset, skew, reversed, limit: f.limit, equation: f.unrestricted };
}

/**
 * The four signed terms of one end, MPa. `printed` is the reference's isotropic bending factor,
 * `applied` the factors of the report under study (unit when it applies none).
 */
export function decompose({ section, axis, printed, torsion = 1, applied = UNIT, calc, ref, reported, reference }) {
  const f = { bending: printed, torsion };
  const unit = endStress(section, axis, applied, calc.force, calc.moment);
  const atCalc = endStress(section, axis, f, calc.force, calc.moment);
  const atRef = endStress(section, axis, f, ref.force, ref.moment);
  return { error: reported - reference, replay: reported - unit, factor: unit - atCalc, actions: atCalc - atRef, closure: atRef - reference, unit, atCalc };
}

// Change one set of actions at a time on the same section. The norm in
// endStress is nonlinear, so these effects must not be added together.
export function actionEffects(section, axis, equation, calc, ref) {
  const stress = (force, moment) => endStress(section, axis, equation, force, moment);
  const start = stress(ref.force, ref.moment);
  const twistChange = dot(calc.moment, axis) - dot(ref.moment, axis);
  const bendingOnly = calc.moment.map((m, i) => m - twistChange * axis[i]);
  const twistOnly = ref.moment.map((m, i) => m + twistChange * axis[i]);
  return {
    axialMpa: stress(calc.force, ref.moment) - start,
    bendingMpa: stress(ref.force, bendingOnly) - start,
    torsionMpa: stress(ref.force, twistOnly) - start,
    combinedMpa: stress(calc.force, calc.moment) - start,
  };
}

const rowOf = (c, quantity, node, to) => {
  const hits = c.rows.filter((r) => r.quantity === quantity && r.node === node && r.to === to);
  return hits.length === 1 ? hits[0] : null;
};

/** One record per body end and expansion case. `candidates` are gate outcomes to study. */
export function ends(candidates, report, limits = LIMITS) {
  const out = [];
  for (const g of candidates) {
    const { element: e, next } = g, length = norm(e.delta);
    if (!(length > 0)) continue;
    const axis = e.delta.map((v) => v / length), why = cause(g, limits), nodes = [e.from, e.to], sections = [e, next];
    for (const c of report.cases) {
      const reasons = new Map((c.fittingChecks ?? []).map(([a, b, r]) => [a + "/" + b, r]));
      for (const k of [0, 1]) {
        const [node, to] = [nodes[k], nodes[1 - k]];
        const s = rowOf(c, "End S_E", node, to), F = rowOf(c, "End force", node, to), M = rowOf(c, "End moment", node, to);
        if (!s) continue;
        const v = [F?.calculated, M?.calculated, F?.reference, M?.reference].map(vec);
        const record = {
          outcome: g.outcome, cause: why.label, thick: why.thick, offset: why.offset, skew: why.skew,
          side: sections[k].od > sections[1 - k].od ? "large" : "small", rigidNext: Boolean(g.rigidNext),
          reason: reasons.get(node + "/" + to) ?? null, table: (c.reducerEnds ?? []).some((r) => r.node === node && r.toward === to),
          error: s.calculated[0] - s.reference[0], reference: s.reference[0], body: e, caseName: c.name,
        };
        const fac = (c.endFactors ?? []).filter((x) => x.node === node && x.toward === to);
        const p = fac.length === 1 ? fac[0].reported : null;
        if (v.some((x) => !x) || !p || !(p[0] > 0) || Math.abs(p[0] - p[1]) > limits.isotropic) {
          out.push({ ...record, terms: null, withheld: v.some((x) => !x) ? "actions" : !p ? "printedFactor" : "anisotropicFactor" });
          continue;
        }
        const b = fac[0].bending, own = b && Math.abs(b[0] - b[1]) <= limits.isotropic && fac[0].torsion > 0 ? { bending: b[0], torsion: fac[0].torsion } : UNIT;
        const terms = decompose({ section: sections[k], axis, printed: p[0], applied: own, calc: { force: v[0], moment: v[1] }, ref: { force: v[2], moment: v[3] }, reported: s.calculated[0], reference: s.reference[0] });
        // Independent of the reference: the repository equation with no range test, default taper.
        const withEquation = endStress(sections[k], axis, why.equation, v[0], v[1]) - s.reference[0];
        const effects = actionEffects(sections[k], axis, why.equation,
          { force: v[0], moment: v[1] }, { force: v[2], moment: v[3] });
        out.push({ ...record, terms, effects, printed: p[0], applied: own.bending, withPrinted: terms.atCalc - s.reference[0], withEquation,
          equationMatchesPrinted: Math.abs(why.equation.bending - p[0]) <= limits.factorMatch * p[0] });
      }
    }
  }
  return out;
}

const tally = (xs, key) => xs.reduce((m, x) => { const k = key(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
const maxAbs = (xs) => (xs.length ? Math.max(...xs.map(Math.abs)) : null);

/** Aggregates of a group of end records. `control` covers every end, not only those above the peak. */
export function group(list, limits = LIMITS) {
  const t = list.filter((x) => x.terms), above = (x) => Math.abs(x.error) > limits.peakMpa;
  const share = (x) => (x.error ? x.terms.factor / x.error : null);
  const control = (key) => {
    const better = t.filter((x) => Math.abs(x[key]) < Math.abs(x.error) - 1e-9), worse = t.filter((x) => Math.abs(x[key]) > Math.abs(x.error) + 1e-9);
    return { improved: better.length, worsened: worse.length, unchanged: t.length - better.length - worse.length,
      worstWorseningMpa: maxAbs(worse.map((x) => Math.abs(x[key]) - Math.abs(x.error))), above10Before: t.filter(above).length,
      above10After: t.filter((x) => Math.abs(x[key]) > limits.peakMpa).length, newlyAbove10: t.filter((x) => !above(x) && Math.abs(x[key]) > limits.peakMpa).length,
      peakAfterMpa: maxAbs(t.map((x) => x[key])), signFlips: t.filter((x) => x.error * x[key] < 0 && Math.abs(x[key]) > 1).length };
  };
  return {
    ends: list.length, bodies: new Set(list.map((x) => x.body)).size, withheld: tally(list.filter((x) => !x.terms), (x) => x.withheld),
    above10: list.filter(above).length, underestimates: t.filter((x) => above(x) && x.error < 0).length,
    bySide: tally(list.filter(above), (x) => x.side), inSupplementalTable: list.filter((x) => above(x) && x.table).length,
    factorOmitted: t.filter((x) => Math.abs(x.applied - 1) < 1e-9 && x.printed > 1 + 1e-6).length,
    skewWithinTolerance: list.filter((x) => above(x) && x.skew).length,
    equationMatchesPrinted: t.filter((x) => x.equationMatchesPrinted).length,
    terms: t.length ? {
      peakReplayMpa: maxAbs(t.map((x) => x.terms.replay)), peakFactorMpa: maxAbs(t.map((x) => x.terms.factor)),
      peakActionsMpa: maxAbs(t.map((x) => x.terms.actions)), peakClosureMpa: maxAbs(t.map((x) => x.terms.closure)),
      medianFactorShareAbove10: median(t.filter(above).map(share).filter((v) => v !== null)),
      minFactorShareAbove10: t.filter(above).length ? Math.min(...t.filter(above).map(share)) : null,
      dominantAbove10: tally(t.filter(above), (x) => ["replay", "factor", "actions", "closure"].reduce((a, b) => (Math.abs(x.terms[b]) > Math.abs(x.terms[a]) ? b : a))),
    } : null,
    equationPeakEffects: t.reduce((peak, x) =>
      !peak || Math.abs(x.withEquation) > Math.abs(peak.deltaMpa)
        ? { deltaMpa: x.withEquation, ...x.effects } : peak, null),
    controlPrintedFactor: control("withPrinted"), controlEquation: control("withEquation"),
  };
}

export function study(inputText, report, table, limits = LIMITS) {
  const { elements } = readFittings(inputText);
  const gated = gate(elements, table).filter((g) => g.outcome === "candidate" || g.outcome === "length");
  const all = ends(gated, report, limits), selected = all.filter((x) => x.reason === "sizeChange");
  const hot = selected.filter((x) => Math.abs(x.error) > limits.peakMpa);
  const round = (_, v) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
  const by = (list, key) => Object.fromEntries([...new Set(list.map(key))].sort().map((k) => [k, group(list.filter((x) => key(x) === k), limits)]));
  return JSON.parse(JSON.stringify({
    schema: "caesar-thick-transition/1", status: "hold", signOff: false, limits,
    bodies: tally(gated, (g) => `${g.outcome}:${cause(g, limits).label}`),
    axes: tally(gated, (g) => { const c = cause(g, limits); return c.offset ? "offsetAboveTolerance" : c.skew ? "skewWithinTolerance" : "collinear"; }),
    expansionCases: report.cases.filter((c) => c.rows.some((r) => r.quantity === "End S_E")).length,
    // The question: ends above the peak whose fitting reason is the plain size change.
    sizeChangeAbove10: { ends: hot.length, byCause: tally(hot, (x) => x.cause), failThickLimit: hot.filter((x) => x.thick).length, haveOffset: hot.filter((x) => x.offset).length,
        thickOnly: hot.filter((x) => x.thick && !x.offset).length, offsetOnly: hot.filter((x) => x.offset && !x.thick).length,
      skewWithinTolerance: hot.filter((x) => x.skew).length, missingFromSupplementalTable: hot.filter((x) => !x.table).length,
      skewExplainsMissing: hot.some((x) => !x.table) && hot.every((x) => x.skew === !x.table) },
    sizeChangeByCause: by(selected, (x) => x.cause),
    // Every end of every studied body, whatever its reason or error: the adverse-case control.
    allEndsByReason: by(all, (x) => x.reason ?? "none"),
    allEnds: group(all, limits),
  }, round));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, report] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    if (!input || !report || process.argv.length !== 4) throw Error();
    const table = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
    console.log(JSON.stringify(study(input, JSON.parse(report), table), null, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node thick-transition.mjs <CAESAR input XML> <comparison report JSON>. The files could not be read or paired.");
    process.exitCode = 1;
  }
}
