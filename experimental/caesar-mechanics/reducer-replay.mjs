// Replay, end by end, of the stress at the two ends of each inferred reducer candidate.
// Before: the base comparison, where the body is plain pipe. After: the "infer reducers" trial.
// Every stress is recomputed here from the signed end force and moment rows of a comparison
// report and from the two sections the XML input holds, so the reports' own `End S_E` and the
// `reducerEnds` table are checked, not trusted.
// The reference enters in two places only, never as an input of a calculated stress: as the
// value the results are compared with, and as evidence of which section it used at an end.
// Nothing is fitted. Output is aggregated and holds no node numbers, names, paths or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readFittings, readExpansion } from "./fitting-factors.mjs";
import { gate, gateTable, referenceBodies } from "./reducer-audit.mjs";

const REPLAY_TOL = 1e-3, FLOOR = 1e-3, PEAK = 10; // relative, MPa, MPa
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(...a);
const same = (a, b, tol = REPLAY_TOL) => Math.abs(a - b) <= Math.max(FLOOR, tol * Math.abs(b));
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const UNIT = { bending: 1, torsion: 1 };

/**
 * `reducer_factors`, `reducer_equation` and `xml_wall_sensitivity` of
 * `crates/piping-stress/src/tees.rs` with default taper geometry. Transcribed from the code text
 * at the time of writing. `basis` is what the trial may apply: "inRange", "wallRatio", "smallEndSlenderness" (the
 * report-only extrapolation) or "withheld", with the first failing range test in `limit` and the
 * value of the tested ratio in `tested`. `unrestricted` is the same algebra with no range test.
 */
export function factors(large, small) {
  const [d1, t1, d2, t2] = [large.od, large.wall, small.od, small.wall];
  const alpha = Math.min(60 * (d1 / d2 - 1), 60), r2 = 0.1 * d1, l2 = 0.1 * d2;
  const tests = [
    ["coneAngle", alpha, alpha > 5 && alpha < 60],
    ["smallEndSlenderness", d2 / t2, d2 / t2 > 5 && d2 / t2 < 80],
    ["knuckleRadius", r2 / d2, r2 / d2 > 0.08 && r2 / d2 < 0.7],
    ["wallRatio", t1 / t2, t1 / t2 > 1 && t1 / t2 < 2.12],
  ];
  const failed = tests.find((t) => !t[2]) ?? null;
  const term = (alpha * t2 / t1) ** 0.8 * (d2 / t2) ** 0.25 * (d2 / r2), shortEnd = Math.sqrt(d2 * t2);
  const lengthFactor = l2 < shortEnd ? 2 - l2 / shortEnd : 1;
  const clamp = (v) => Math.min(2, Math.max(1, v * lengthFactor));
  const unrestricted = { bending: clamp(0.6 + 0.003 * term), torsion: clamp(0.3 + 0.0015 * term) };
  const thickOnly = failed?.[0] === "smallEndSlenderness" && d2/t2 <= 5 &&
    d2 > 2*t2 && t2 > 0 && d1 > 2*t1 && tests.slice(2).every(t => t[2]);
  const basis = !failed ? "inRange" : thickOnly ? "smallEndSlenderness" :
    failed[0] === "wallRatio" && t1 < t2 && t1 > 0 && 2 * t2 < d2 ? "wallRatio" : "withheld";
  return { basis, limit: failed?.[0] ?? null, tested: failed?.[1] ?? null, applied: basis === "withheld" ? null : unrestricted, unrestricted };
}

const area = (s) => Math.PI / 4 * (s.od ** 2 - (s.od - 2 * s.wall) ** 2);
const modulus = (s) => Math.PI / 32 * (s.od ** 4 - (s.od - 2 * s.wall) ** 4) / s.od;

/**
 * Expansion stress in MPa on `section` (metres) from a signed force (kN) and moment (kN m) in
 * global axes, split along `axis`. The bending factor multiplies axial and bending stress, the
 * torsion factor the torsion stress, as `EdgeSection::expansion` and `reducer_ends::stress` do.
 */
export function endStress(section, axis, f, force, moment) {
  const twist = dot(moment, axis), bend = norm(cross(axis, moment));
  return Math.hypot(f.bending * (Math.abs(dot(force, axis)) / area(section) + bend / modulus(section)), f.torsion * twist / modulus(section)) / 1000;
}

/**
 * The moment at mid-length of a body without load along it, from the force and moment that act
 * on it at one end, and how far the two ends disagree about it relative to the larger end moment.
 * `sign` is +1 from the from end and -1 from the to end.
 */
export function midMoment(axis, length, force, moment, sign) {
  const arm = cross(axis, force).map((v) => sign * 0.5 * length * v);
  return moment.map((v, k) => -v + arm[k]);
}

const rowOf = (c, quantity, node, to) => {
  const hits = c?.rows.filter((r) => r.quantity === quantity && r.node === node && r.to === to) ?? [];
  return hits.length === 1 ? hits[0] : null;
};
const vec = (x) => (Array.isArray(x) && x.length === 3 && x.every(Number.isFinite) ? x : null);

/**
 * One record per candidate end and paired case. `evidence` is `referenceBodies` of the same
 * candidates, or null. Stresses in MPa.
 */
export function replay(candidates, base, trial, evidence = null) {
  const out = [];
  for (const g of candidates) {
    const { element: e, next } = g, length = norm(e.delta), nodes = [e.from, e.to], sections = [e, next];
    if (!(length > 0)) continue;
    const axis = e.delta.map((v) => v / length), [large, small] = e.od > next.od ? [e, next] : [next, e];
    const f = factors(large, small), ev = evidence?.find((b) => b.element === e) ?? null;
    // Reconstruct the lateral displacement in metres independently of the
    // importer's flag. Only the thick-end diagnostic follows its 1 mm band.
    const direction = next.delta?.map(v => v / norm(next.delta));
    const projection = direction ? dot(e.delta, direction) : 0;
    const concentricThick = f.basis === "smallEndSlenderness" && projection > 0 &&
      norm(e.delta.map((v, k) => v - projection * direction[k])) <= 0.001;
    const offset = g.eccentric || (!concentricThick && direction && dot(axis, direction) <= 1 - 1e-10);
    const applied = offset && f.basis !== "inRange" ? null : f.applied;
    base.cases.forEach((c, i) => {
      const t = trial.cases[i];
      if (!t || t.name !== c.name) return;
      const printed = rowOf(c, "SIF", e.from, e.to)?.reference ?? null;
      const actions = [0, 1].map((k) => {
        const [node, to] = [nodes[k], nodes[1 - k]];
        const rows = ["End S_E", "End force", "End moment"].flatMap((q) => [rowOf(c, q, node, to), rowOf(t, q, node, to)]);
        if (rows.some((r) => !r)) return null;
        const v = [rows[2].calculated, rows[3].calculated, rows[3].reference, rows[4].calculated, rows[5].calculated, rows[5].reference].map(vec);
        if (v.some((x) => !x)) return null;
        return { ref: rows[0].reference[0], base: rows[0].calculated[0], trial: rows[1].calculated[0], fBase: v[0], fTrial: v[1], fRef: v[2], mBase: v[3], mTrial: v[4], mRef: v[5] };
      });
      for (const k of [0, 1]) {
        const a = actions[k];
        if (!a || !(a.ref > 0)) continue;
        const section = sections[k], closes = ev ? (k ? ev.toEnd : ev.fromEnd) : null, mine = k ? "next" : "own";
        const mid = midMoment(axis, length, a.fTrial, a.mTrial, k ? -1 : 1);
        const other = actions[1 - k] && midMoment(axis, length, actions[1 - k].fTrial, actions[1 - k].mTrial, k ? 1 : -1);
        const table = (t.reducerEnds ?? []).filter((r) => r.node === nodes[k] && r.toward === nodes[1 - k]);
        const at = (fac, force, moment, s = section) => (fac ? endStress(s, axis, fac, force, moment) : null);
        out.push({
          toEnd: k === 1, rigidNext: g.rigidNext, eccentric: Boolean(offset), side: section.od > sections[1 - k].od ? "large" : "small",
          basis: applied ? f.basis : "withheld", limit: f.limit, tested: f.tested, body: e,
          // null without evidence, "unloaded" when the reference carries too little moment to tell
          sectionSupported: closes === null ? null : closes === "unloaded" ? "unloaded" : closes === mine || closes === "both",
          ref: a.ref, base: a.base, trial: a.trial,
          baseReplay: at(UNIT, a.fBase, a.mBase, e), trialReplay: at(f.basis === "inRange" ? f.applied : UNIT, a.fTrial, a.mTrial),
          trialUnit: at(UNIT, a.fTrial, a.mTrial),
          trialWithFactor: at(applied, a.fTrial, a.mTrial), referenceActionsWithFactor: at(applied, a.fRef, a.mRef),
          trialUnrestricted: at(f.unrestricted, a.fTrial, a.mTrial), referenceActionsUnrestricted: at(f.unrestricted, a.fRef, a.mRef),
          // The same factor and section, on the moment at mid-length where the import puts the factor.
          atMidpointUnrestricted: endStress(section, axis, f.unrestricted, a.fTrial, mid),
          midpointClosure: other ? norm(mid.map((v, j) => v + other[j])) / Math.max(norm(a.mTrial), norm(actions[1 - k].mTrial), 1e-9) : null,
          factor: f.unrestricted.bending, printed: printed && Math.max(...printed),
          table: table.length === 1 ? table[0] : null,
        });
      }
    });
  }
  return out;
}

const peak = (list, value) => list.reduce((m, x) => Math.max(m, Math.abs(value(x) - x.ref)), 0);
const over = (list, value) => list.filter((x) => Math.abs(value(x) - x.ref) > PEAK).length;
const tally = (list, key) => list.reduce((o, x) => ({ ...o, [key(x)]: (o[key(x)] ?? 0) + 1 }), {});

export function summarize(ends) {
  const against = (list, value) => (list.length ? { ends: list.length, peakMpa: peak(list, value), above10Mpa: over(list, value) } : null);
  const group = (list) => {
    const withFactor = list.filter((x) => x.trialWithFactor !== null), tabled = list.filter((x) => x.table);
    const bodies = [...new Set(list.map((x) => x.body))], one = (b) => list.find((x) => x.body === b);
    const withheld = bodies.map(one).filter((x) => x.basis === "withheld");
    return {
      ends: list.length, bodies: bodies.length, basis: tally(bodies.map(one), (x) => x.basis),
      withheldBy: tally(withheld, (x) => `${x.eccentric && ["wallRatio","smallEndSlenderness"].includes(x.limit) ? "offset with " : ""}${x.limit}`),
      // Which side of the failed range test: below its lower bound or above its upper one.
      withheldSlenderness: tally(withheld.filter((x) => x.limit === "smallEndSlenderness"), (x) => (x.tested >= 80 ? "at or above 80" : "at or below 5")),
      // The reports' own stress, recomputed from their own signed end actions with unit factors on plain pipe and in-range factors on the inferred halves.
      replayOfReports: { base: list.filter((x) => same(x.baseReplay, x.base)).length, trial: list.filter((x) => same(x.trialReplay, x.trial)).length },
      // The trial's `reducerEnds` rows, recomputed.
      replayOfEndTable: { rows: tabled.length, endsWithFactorHere: withFactor.length,
        trialActions: tabled.filter((x) => x.trialWithFactor !== null && same(x.trialWithFactor, x.table.trialActionsMpa)).length,
        referenceActions: tabled.filter((x) => x.referenceActionsWithFactor !== null && same(x.referenceActionsWithFactor, x.table.referenceActionsMpa)).length,
        factors: tabled.filter((x) => same(x.factor, x.table.bendingSif, 1e-9)).length },
      sectionSupported: tally(list, (x) => String(x.sectionSupported)),
      equationOverPrintedFactor: { median: median(list.filter((x) => x.printed > 0).map((x) => x.factor / x.printed)),
        within2PerMille: list.filter((x) => x.printed > 0 && Math.abs(x.factor / x.printed - 1) <= 2e-3).length, ends: list.filter((x) => x.printed > 0).length },
      againstReference: {
        base: against(list, (x) => x.base), trial: against(list, (x) => x.trial),
        trialWithFactor: against(withFactor, (x) => x.trialWithFactor), referenceActionsWithFactor: against(withFactor, (x) => x.referenceActionsWithFactor),
        trialUnrestricted: against(list, (x) => x.trialUnrestricted), referenceActionsUnrestricted: against(list, (x) => x.referenceActionsUnrestricted),
        atMidpointUnrestricted: against(list, (x) => x.atMidpointUnrestricted),
      },
      // Ends the factor brings closer to the reference than unit factors at the same section, and the others.
      factorMoves: { closer: withFactor.filter((x) => Math.abs(x.trialWithFactor - x.ref) < Math.abs(x.trialUnit - x.ref)).length,
        farther: withFactor.filter((x) => Math.abs(x.trialWithFactor - x.ref) >= Math.abs(x.trialUnit - x.ref)).length,
        unrestrictedCloser: list.filter((x) => Math.abs(x.trialUnrestricted - x.ref) < Math.abs(x.trialUnit - x.ref)).length },
      // What taking the factor at mid-length instead of at the end changes, same section and factor.
      midpointOverEnd: { median: median(list.map((x) => x.atMidpointUnrestricted / x.trialUnrestricted)),
        largestDeparture: list.reduce((m, x) => Math.max(m, Math.abs(x.atMidpointUnrestricted / x.trialUnrestricted - 1)), 0),
        beyond5Percent: list.filter((x) => Math.abs(x.atMidpointUnrestricted / x.trialUnrestricted - 1) > 0.05).length,
        largestClosureError: list.reduce((m, x) => Math.max(m, x.midpointClosure ?? 0), 0) },
    };
  };
  const supported = ends.filter((x) => x.sectionSupported === true), not = ends.filter((x) => x.sectionSupported === false);
  return { all: group(ends), fromEnds: group(ends.filter((x) => !x.toEnd)), toEnds: group(ends.filter((x) => x.toEnd)),
    sectionSupportedByXml: supported.length ? group(supported) : null, sectionNotSupportedByXml: not.length ? group(not) : null };
}

export function study(inputText, outputText, base, trial, table) {
  const { elements } = readFittings(inputText), gated = gate(elements, table), candidates = gated.filter((g) => g.outcome === "candidate");
  const evidence = referenceBodies(candidates, readExpansion(outputText).filter((c) => c.stresses && c.moments));
  const round = (_, v) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
  return JSON.parse(JSON.stringify({ schema: "caesar-reducer-replay/1", signOff: false, candidates: candidates.length, ...summarize(replay(candidates, base, trial, evidence)) }, round));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, output] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    if (!input || !output) throw Error();
    const table = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
    const wasm = await import("../../web/src/wasm/piping_wasm.js");
    wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
    const run = (text) => { const r = JSON.parse(text); if (r.status !== "ok") throw Error(); return r.data; };
    const base = run(wasm.compare_caesar_exports(input, output, true));
    const trial = run(wasm.compare_caesar_trial(input, output, JSON.stringify({ bilinear: true, inferReducers: true })));
    console.log(JSON.stringify({ bilinear: true, ...study(input, output, base, trial, table) }, null, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node reducer-replay.mjs <CAESAR input XML> <CAESAR output XML>. The files could not be read or compared.");
    process.exitCode = 1;
  }
}
