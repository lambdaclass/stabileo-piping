// Which size-change bodies of a CAESAR II XML input pass the importer's reducer candidate gate,
// which section the reference used at each end of those bodies, and why the expansion stress of
// a directed end moves when the candidates are taken as reducers.
// Three independent parts:
// 1. Gate, from input alone. The B16.9 table is read from the importer source, not restated.
// 2. Reference, from input and output alone: printed bending and torsion against the printed end
//    moments, for the body's own section and for the next element's section.
// 3. Trial, from two Stabileo comparison reports (base and "infer reducers") of the same pair.
// Nothing is fitted. Output is aggregated and holds no node numbers, names, paths or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readFittings, readExpansion, modulus } from "./fitting-factors.mjs";

const TOL = 5e-3, FACTOR_TOL = 2e-3, LOADED = 1e6, TWISTED = 1e5; // Pa of unintensified stress
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(...a);
const close = (a, b, tol = TOL) => Math.abs(a - b) <= tol * Math.abs(b);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const straight = (e) => e.plain !== false && !e.bend && !e.rigid && !e.reducer;

/** Rows of `B169_REDUCERS` in the importer source: large end, smallest listed small end, length H, in mm. */
export function gateTable(rustSource) {
  const body = /const B169_REDUCERS[^=]*=\s*\[([\s\S]*?)\];/.exec(rustSource)?.[1];
  const rows = [...(body ?? "").matchAll(/\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\s*\)/g)].map((m) => m.slice(1).map(Number));
  if (!rows.length || rows.some((r) => !r.every((v) => v > 0) || r[1] >= r[0])) throw Error("Reducer table not found in the importer source.");
  return rows;
}

// Mirrors `same_od_mm` and the ±1 mm tests of `apply_reducer_choices`. Kept in step by the tests.
const sameOdMm = (a, b) => Math.abs(a - b) <= (Math.min(a, b) <= 406.5 ? 0.06 : 0.6);

/**
 * The importer's candidate test, one outcome per straight element whose only continuation has
 * another outside diameter. Elements in metres, table in millimetres.
 * Outcomes: candidate, length, offset, large end not listed, small end below listed range.
 * Elements that never reach the dimension test are reported by `outsideGate`.
 */
export function gate(elements, table) {
  const out = [];
  for (const e of elements) {
    if (!straight(e)) continue;
    const leaving = elements.filter((x) => x.from === e.to), meeting = elements.filter((x) => x.to === e.to).length;
    if (leaving.length !== 1 || meeting !== 1) continue;
    const next = leaving[0], d1 = e.od * 1e3, d2 = next.od * 1e3;
    if (sameOdMm(d1, d2)) continue;
    const large = Math.max(d1, d2), small = Math.min(d1, d2), row = table.find((r) => sameOdMm(large, r[0]));
    const length = norm(next.delta);
    let outcome = "candidate", eccentric = false;
    if (!row) outcome = "large end not listed";
    else if (small < row[1] - 0.06) outcome = "small end below listed range";
    else if (!(length > 0)) outcome = "offset";
    else {
      const axis = next.delta.map((v) => v / length), along = dot(e.delta, axis) * 1e3;
      const across = norm(e.delta.map((v, k) => v * 1e3 - along * axis[k]));
      eccentric = across > 1;
      if (Math.abs(along - row[2]) > 1) outcome = "length";
      else if (eccentric && Math.abs(across - 0.5 * (large - small)) > 1) outcome = "offset";
    }
    out.push({ element: e, next, outcome, eccentric: outcome === "candidate" && eccentric, rigidNext: Boolean(next.rigid), ownIsLarge: d1 > d2 });
  }
  return out;
}

/**
 * Straight elements with a size change at an end that the gate never measures: the change is at
 * the from end only, or the far node is a junction or a line end.
 */
export function outsideGate(elements, gated) {
  const seen = new Set(gated.map((g) => g.element)), out = { "size change at the from end": 0, "far node is a junction or line end": 0 };
  for (const e of elements) {
    if (!straight(e) || seen.has(e)) continue;
    const prev = elements.filter((x) => x.to === e.from), into = elements.filter((x) => x.from === e.from).length;
    const leaving = elements.filter((x) => x.from === e.to), meeting = elements.filter((x) => x.to === e.to).length;
    const structural = leaving.length === 1 && meeting === 1;
    if (!structural && leaving.some((x) => !sameOdMm(x.od * 1e3, e.od * 1e3))) out["far node is a junction or line end"]++;
    // The follower of a measured body changes size at its from end too. It is not counted again.
    else if (prev.length === 1 && into === 1 && !seen.has(prev[0]) && !sameOdMm(prev[0].od * 1e3, e.od * 1e3)) out["size change at the from end"]++;
  }
  return out;
}

/**
 * `reducer_equation` of `crates/piping-stress/src/tees.rs` with that function's default cone
 * angle, knuckle radius and small-end length, and the range tests of `reducer_factors`.
 * Transcribed from the repository, NOT checked against the code text: a consistency probe that
 * asks whether the reference printed what this repository would compute. `limits` is empty in range.
 */
export function repoEquation(large, small) {
  const [d1, t1, d2, t2] = [large.od, large.wall, small.od, small.wall];
  const alpha = Math.min(60 * (d1 / d2 - 1), 60), r2 = 0.1 * d1, l2 = 0.1 * d2, limits = [];
  if (!(alpha > 5 && alpha < 60)) limits.push("coneAngle");
  if (!(d2 / t2 > 5 && d2 / t2 < 80)) limits.push("smallEndSlenderness");
  if (!(r2 / d2 > 0.08 && r2 / d2 < 0.7)) limits.push("knuckleRadius");
  if (!(t1 / t2 > 1 && t1 / t2 < 2.12)) limits.push("wallRatio");
  const term = (alpha * t2 / t1) ** 0.8 * (d2 / t2) ** 0.25 * (d2 / r2), shortEnd = Math.sqrt(d2 * t2);
  const lengthFactor = l2 < shortEnd ? 2 - l2 / shortEnd : 1;
  return { factor: Math.min(2, Math.max(1, (0.6 + 0.003 * term) * lengthFactor)), limits };
}

const ordered = (a, b) => (a.od > b.od ? [a, b] : [b, a]);

/** Wall on outside diameter `od` whose section modulus is `Z`, or null when no wall gives it. */
export function wallForModulus(od, Z) {
  let lo = od * 1e-6, hi = od / 2 * (1 - 1e-9);
  if (!(Z > modulus({ od, wall: lo }) && Z < modulus({ od, wall: hi }))) return null;
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    if (modulus({ od, wall: mid }) < Z) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Which section the reference used at end `k` (0 from, 1 to) of a body. The moment is split along
 * the body's own axis. `closes` is "own", "next" or "neither", `torsionAgrees` says the printed
 * torsion stress, which carries no factor, implies the same modulus as the printed bending.
 */
export function endSection(body, next, row, moments, k) {
  const M = moments?.[k], length = norm(body.delta), factor = Math.max(row.inPlane[k], row.outPlane[k]);
  const out = { factor, loaded: false, closes: null, torsionAgrees: null, impliedModulus: null };
  if (!M || !(length > 0) || !(factor > 0)) return out;
  const axis = body.delta.map((v) => v / length), twist = Math.abs(dot(M, axis));
  const bending = Math.sqrt(Math.max(0, dot(M, M) - twist ** 2));
  if (!(bending / Math.max(modulus(body), modulus(next)) > LOADED) || !(row.bending[k] > 0)) return out;
  out.loaded = true;
  out.impliedModulus = factor * bending / row.bending[k];
  const own = close(out.impliedModulus, modulus(body)), other = close(out.impliedModulus, modulus(next));
  out.closes = own && other ? "both" : own ? "own" : other ? "next" : "neither";
  if (twist / (2 * out.impliedModulus) > TWISTED) out.torsionAgrees = close(twist / (2 * Math.abs(row.torsion[k])), out.impliedModulus);
  return out;
}

const unanimous = (xs) => (xs.length === 0 ? "unloaded" : xs.every((x) => x === xs[0]) ? xs[0] : "mixed");

/** One record per gated body: what the reference printed and which section each end closed on. */
export function referenceBodies(gated, cases) {
  return gated.map((g) => {
    const { element: e, next } = g, key = `${e.from}>${e.to}`, ends = [[], []], factors = [], torsion = [], implied = [];
    for (const c of cases) {
      const row = c.stresses.find((s) => s.from === e.from && s.to === e.to);
      if (!row) continue;
      factors.push(...row.inPlane, ...row.outPlane);
      for (const k of [0, 1]) {
        const s = endSection(e, next, row, c.moments.get(key), k);
        if (!s.loaded) continue;
        ends[k].push(s.closes);
        if (s.torsionAgrees !== null) torsion.push(s.torsionAgrees);
        if (k === 1) implied.push(s.impliedModulus);
      }
    }
    const printed = factors.length > 0, top = printed ? Math.max(...factors) : null;
    const state = !printed ? "not printed" : top > 1 + FACTOR_TOL ? (Math.min(...factors) > 1 + FACTOR_TOL ? "intensified" : "intensified at some ends") : "unit factor";
    const [large, small] = ordered(e, next), probe = repoEquation(large, small);
    const out = { ...g, state, factor: top, fromEnd: unanimous(ends[0]), toEnd: unanimous(ends[1]), torsionChecked: torsion.length, torsionAgrees: torsion.filter(Boolean).length,
      limits: probe.limits, equation: state === "intensified" ? (close(probe.factor, top, FACTOR_TOL) ? "equal" : "differs") : null, impliedWall: null };
    if (out.toEnd === "neither") {
      // A far section of the next element's diameter with another wall: does it also explain the factor?
      const wall = wallForModulus(next.od, median(implied));
      if (wall !== null) {
        const far = { od: next.od, wall }, [l, s] = ordered(e, far);
        out.impliedWall = state !== "intensified" ? "found" : close(repoEquation(l, s).factor, top, FACTOR_TOL) ? "found, equation then equal" : "found, equation still differs";
      }
    }
    return out;
  });
}

const tally = (list, key) => list.reduce((o, x) => ({ ...o, [key(x)]: (o[key(x)] ?? 0) + 1 }), {});

export function summarizeReference(bodies) {
  const group = (list) => ({
    bodies: list.length, rigidNeighbour: list.filter((b) => b.rigidNext).length, eccentric: list.filter((b) => b.eccentric).length,
    reference: tally(list, (b) => b.state), fromEndSection: tally(list, (b) => b.fromEnd), toEndSection: tally(list, (b) => b.toEnd),
    toEndSectionRigidNeighbour: tally(list.filter((b) => b.rigidNext), (b) => b.toEnd),
    torsionChecked: list.reduce((n, b) => n + b.torsionChecked, 0), torsionAgrees: list.reduce((n, b) => n + b.torsionAgrees, 0),
    printedAgainstRepoEquation: tally(list.filter((b) => b.equation), (b) => `${b.equation}, ${b.limits.length ? `outside ${b.limits.join("+")}` : "in range"}`),
    neitherSectionImpliedWall: tally(list.filter((b) => b.toEnd === "neither"), (b) => b.impliedWall ?? "none"),
  });
  const byOutcome = {};
  for (const o of new Set(bodies.map((b) => b.outcome))) byOutcome[o] = group(bodies.filter((b) => b.outcome === o));
  return byOutcome;
}

const rowOf = (c, quantity, node, to) => {
  const hits = c?.rows.filter((r) => r.quantity === quantity && r.node === node && r.to === to) ?? [];
  return hits.length === 1 ? hits[0] : null;
};

/**
 * Why the directed-end expansion stress of the candidates moves between two comparison reports.
 * `expected` is the change that a new far section and the redistributed end moment alone would
 * give: |M trial| / |M base|, times Z own / Z next at the to end. `missing` is reference / trial
 * with the moment difference removed, to be read against the printed factor.
 */
export function trialEnds(candidates, base, trial) {
  const out = [];
  for (const g of candidates) {
    const { element: e, next } = g, nodes = [e.from, e.to];
    base.cases.forEach((c, i) => {
      const t = trial.cases[i], sif = rowOf(c, "SIF", e.from, e.to), tsif = rowOf(t, "SIF", e.from, e.to);
      if (!t || t.name !== c.name) return;
      for (const k of [0, 1]) {
        const [node, to] = [nodes[k], nodes[1 - k]];
        const s = rowOf(c, "End S_E", node, to), ts = rowOf(t, "End S_E", node, to), m = rowOf(c, "End moment", node, to), tm = rowOf(t, "End moment", node, to);
        if (!s || !ts || !m || !tm) continue;
        const [ref, b, tr] = [s.reference[0], s.calculated[0], ts.calculated[0]];
        const [mRef, mBase, mTrial] = [m.reference, m.calculated, tm.calculated].map(norm);
        if (![ref, b, tr, mRef, mBase, mTrial].every((v) => v > 0)) continue;
        const section = k ? modulus(e) / modulus(next) : 1, printed = sif ? Math.max(...sif.reference) : null, own = tsif ? Math.max(...tsif.calculated) : null;
        out.push({ rigidNext: g.rigidNext, toEnd: k === 1, ref, base: b, trial: tr, change: tr / b, expected: section * mTrial / mBase,
          missing: (ref / tr) / (mRef / mTrial), printed, trialFactor: own });
      }
    });
  }
  return out;
}

export function summarizeTrial(ends) {
  const group = (list) => {
    const withPrinted = list.filter((x) => x.printed !== null), withOwn = list.filter((x) => x.trialFactor !== null);
    const err = (x, f = 1) => Math.abs(x.trial * f - x.ref);
    return {
      ends: list.length,
      medianChange: median(list.map((x) => x.change)), medianExpectedFromSectionAndMoment: median(list.map((x) => x.expected)),
      changeWithin5PercentOfExpected: list.filter((x) => close(x.change, x.expected, 0.05)).length,
      medianMissingOverPrintedFactor: median(withPrinted.map((x) => x.missing / x.printed)),
      missingWithin5PercentOfPrintedFactor: withPrinted.filter((x) => close(x.missing, x.printed, 0.05)).length, endsWithPrintedFactor: withPrinted.length,
      trialFactorAboveOne: withOwn.filter((x) => x.trialFactor > 1 + FACTOR_TOL).length,
      above10Mpa: { base: list.filter((x) => Math.abs(x.base - x.ref) > 10).length, trial: list.filter((x) => err(x) > 10).length,
        trialTimesItsOwnMidpointFactor: withOwn.length === list.length ? list.filter((x) => err(x, x.trialFactor) > 10).length : null,
        trialTimesPrintedBendingFactor: withPrinted.length === list.length ? list.filter((x) => err(x, x.printed) > 10).length : null },
    };
  };
  return { fromEnds: group(ends.filter((x) => !x.toEnd)), toEnds: group(ends.filter((x) => x.toEnd)), toEndsRigidNeighbour: group(ends.filter((x) => x.toEnd && x.rigidNext)) };
}

export function study(inputText, outputText, { table, base = null, trial = null, importerCandidates = null } = {}) {
  const { elements } = readFittings(inputText), gated = gate(elements, table);
  const candidates = gated.filter((g) => g.outcome === "candidate");
  const cases = outputText == null ? null : readExpansion(outputText);
  const round = (_, v) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
  return JSON.parse(JSON.stringify({
    schema: "caesar-reducer-audit/1", signOff: false,
    gate: {
      measured: tally(gated, (g) => g.outcome), measuredRigidNeighbour: tally(gated.filter((g) => g.rigidNext), (g) => g.outcome),
      neverMeasured: outsideGate(elements, gated),
      agreesWithImporter: importerCandidates === null ? null
        : importerCandidates.length === candidates.length && candidates.every((g) => importerCandidates.some((p) => p[0] === g.element.from && p[1] === g.element.to)),
    },
    reference: cases && { expansionCases: cases.length, casesWithMoments: cases.filter((c) => c.moments.size).length, ...summarizeReference(referenceBodies(gated, cases)) },
    trial: base && trial ? summarizeTrial(trialEnds(candidates, base, trial)) : null,
  }, round));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, output] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    if (!input || !output) throw Error();
    const table = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
    const wasm = await import("../../web/src/wasm/piping_wasm.js");
    wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
    const run = (text) => { const r = JSON.parse(text); return r.status === "ok" ? r.data : null; };
    const base = run(wasm.compare_caesar_exports(input, output, true));
    const trial = base && run(wasm.compare_caesar_trial(input, output, JSON.stringify({ bilinear: true, inferReducers: true })));
    // The importer lists its candidates in a note. Only their count and identity are compared here.
    const note = base?.notes.find((n) => n.startsWith("ciiXmlReducerCandidates"));
    const importerCandidates = base ? [...(note ?? "").matchAll(/(\d+)-(\d+) \(/g)].map((m) => [Number(m[1]), Number(m[2])]) : null;
    console.log(JSON.stringify({ bilinear: true, trialWithheld: !trial, ...study(input, output, { table, base, trial, importerCandidates }) }, null, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node reducer-audit.mjs <CAESAR input XML> <CAESAR output XML>. The files could not be read or compared.");
    process.exitCode = 1;
  }
}
