// Traces the directed ends whose stress differs from a CAESAR II reference by more than the
// stress filter while their end actions also differ by more than the action filters. Every test
// reads a completed comparison. Nothing is fitted and no solver input is tuned. Output is
// aggregate only: counts and magnitudes, never names, node numbers, tags or dimensions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { study as recoveryStudy, summarize as recoverySummary } from "./stress-attribution.mjs";

// Filters select ends for study. They are not design tolerances.
export const LIMITS = { stressMpa: 10, forceKn: 1, momentKnm: 1, closeKn: 0.05, sourceKn: 0.5, travelMm: 0.05 };
const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, k) => a.map(v => v*k), norm = v => Math.hypot(...v), ZERO = [0, 0, 0];
const error = row => sub(row.calculated, row.reference);
const endKey = r => `${r.node}>${r.to}`;
const tally = (into, name) => { into[name] = (into[name] ?? 0) + 1; };
const median = v => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const magnitudes = v => ({ count: v.length, median: median(v), peak: v.length ? Math.max(...v) : null });

/** Rows of one case by quantity. End rows are keyed by directed pair and nodal rows by node. */
export function indexCase(c) {
  const out = {};
  for (const r of c.rows) (out[r.quantity] ??= new Map()).set(r.to == null ? r.node : endKey(r), r);
  return out;
}

/** Ends above the stress filter whose force or moment error is at or above its filter. */
export function outliers(c, limits = LIMITS) {
  const q = indexCase(c), found = [];
  for (const quantity of ["End S_L", "End S_E"]) for (const [key, row] of q[quantity] ?? []) {
    const force = q["End force"]?.get(key), moment = q["End moment"]?.get(key);
    if (!force || !moment) continue;
    const delta = row.calculated[0] - row.reference[0], df = norm(error(force)), dm = norm(error(moment));
    if (Math.abs(delta) > limits.stressMpa && !(df < limits.forceKn && dm < limits.momentKnm))
      found.push({ key, node: row.node, to: row.to, quantity, delta, df, dm, force, moment });
  }
  return found;
}

/** Number, kind and generic load terms of a case name. Digits are dropped from the label. */
export function caseInfo(name) {
  const m = /^CASE (\d+) \(([^)]*)\)\s*(.*)$/.exec(name);
  if (!m) return null;
  const terms = m[3].replace(/\s/g, ""), range = /^L\d+=L(\d+)-L(\d+)$/.exec(terms);
  return { number: Number(m[1]), kind: m[2], range: range ? [Number(range[1]), Number(range[2])] : null,
    label: range ? `${m[2]} range` : `${m[2]} ${terms.replace(/\d+/g, "")}` };
}

/** Signed basic cases of a range case, following nested ranges. Null when a term is unknown. */
export function expand(infos, number, coefficient = 1, into = new Map(), depth = 0) {
  const info = infos.get(number);
  if (!info || depth > 8) return null;
  if (!info.range) { into.set(number, (into.get(number) ?? 0) + coefficient); return into; }
  if (!expand(infos, info.range[0], coefficient, into, depth + 1)) return null;
  if (!expand(infos, info.range[1], -coefficient, into, depth + 1)) return null;
  for (const [k, v] of into) if (v === 0) into.delete(k);
  return into;
}

/**
 * Whether the action error is a sign or end convention. `flipped` holds when the calculation
 * with reversed sign meets both action filters. `swapped` holds when each end of the member meets
 * them against the calculated actions of the other end, with either sign.
 */
export function signedEnd(end, q, limits = LIMITS) {
  const within = (f, m, s) => norm(sub(scale(f.calculated, s), end.force.reference)) < limits.forceKn &&
    norm(sub(scale(m.calculated, s), end.moment.reference)) < limits.momentKnm;
  // A swapped member must match both ways: each end against the calculation of the other.
  const other = `${end.to}>${end.node}`, f = q["End force"].get(other), m = q["End moment"].get(other);
  const cross = (cf, cm, rf, rm) => [1, -1].some(s => norm(sub(scale(cf.calculated, s), rf.reference)) < limits.forceKn &&
    norm(sub(scale(cm.calculated, s), rm.reference)) < limits.momentKnm);
  return { flipped: within(end.force, end.moment, -1),
    swapped: Boolean(f && m && cross(f, m, end.force, end.moment) && cross(end.force, end.moment, f, m)) };
}

/**
 * Splits the action error of a range end over its basic cases. The identity error(range) =
 * sum of signed errors of the basic cases is checked first. The dominant case is the one with
 * the largest error relative to the action filters. Returns null when a term is unavailable.
 */
export function sourceCase(end, own, infos, indexed, limits = LIMITS) {
  const terms = own.range ? expand(infos, own.number) : new Map([[own.number, 1]]);
  if (!terms) return null;
  const parts = [];
  let force = ZERO, moment = ZERO;
  for (const [number, coefficient] of terms) {
    const q = indexed.get(number), f = q?.["End force"]?.get(end.key), m = q?.["End moment"]?.get(end.key);
    if (!f || !m) return null;
    const ef = scale(error(f), coefficient), em = scale(error(m), coefficient);
    force = add(force, ef); moment = add(moment, em);
    parts.push({ number, coefficient, force: ef, moment: em, size: Math.max(norm(ef)/limits.forceKn, norm(em)/limits.momentKnm) });
  }
  parts.sort((a, b) => b.size - a.size);
  const closes = norm(sub(force, error(end.force))) < limits.closeKn && norm(sub(moment, error(end.moment))) < limits.closeKn;
  return { closes, dominant: parts[0], rest: parts.slice(1), share: parts[0].size/parts.reduce((s, p) => s + p.size, 0) };
}

/** Restraint records of an input export. Types are XML codes. 31 to 33 are two-slope stops. */
export function restraints(input) {
  const out = [];
  for (const [tag] of input.matchAll(/<RESTRAINT\s[^>]*>/g)) {
    const number = name => Number(new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]);
    const node = number("NODE"), type = Math.round(number("TYPE"));
    if (!(node > 0) || !(type >= 0)) continue;
    const twoSlope = type >= 31 && type <= 33, cnode = number("CNODE");
    out.push({ node, type, twoSlope, cnode: cnode > 0 ? cnode : null,
      gap: !twoSlope && number("GAP") > 0 ? number("GAP") : null, friction: !twoSlope && number("FRIC_COEF") > 0,
      direction: ["XCOSINE", "YCOSINE", "ZCOSINE"].map(number) });
  }
  return out;
}

const features = list => {
  if (!list.length) return "no restraint";
  const names = [list.some(r => r.twoSlope) && "two-slope stop", list.some(r => r.gap) && "gap", list.some(r => r.friction) && "friction"].filter(Boolean);
  return names.length ? names.join(" + ") : "plain restraint";
};

/** Nodes joined by connecting-node restraints share one free body. Returns node to group id. */
function groups(nodes, supports) {
  const parent = new Map(nodes.map(n => [n, n]));
  const find = n => { while (parent.get(n) !== n) n = parent.get(n); return n; };
  for (const r of supports) if (r.cnode && parent.has(r.node) && parent.has(r.cnode)) parent.set(find(r.node), find(r.cnode));
  return new Map(nodes.map(n => [n, find(n)]));
}

/**
 * Statics of the error field of one basic case. At a free body with every member end compared,
 * end forces and the printed reaction must sum to zero. The reference is tested first as the
 * control. A body where the end force errors do not cancel is a source of action error. It is
 * explained when the printed reaction error balances it, and it is named by the restraints there.
 */
export function errorStatics(c, edges, supports, limits = LIMITS) {
  const q = indexCase(c), degree = new Map();
  for (const [a, b] of edges) for (const n of [a, b]) degree.set(n, (degree.get(n) ?? 0) + 1);
  const group = groups([...degree.keys()], supports), bodies = new Map();
  for (const [node, id] of group) {
    const b = bodies.get(id) ?? bodies.set(id, { nodes: [], ends: 0, degree: 0, reference: ZERO, error: ZERO, reaction: ZERO, reactionReference: ZERO }).get(id);
    b.nodes.push(node); b.degree += degree.get(node);
    const r = q.Force?.get(node);
    if (r) { b.reaction = add(b.reaction, error(r)); b.reactionReference = add(b.reactionReference, r.reference); }
  }
  for (const r of q["End force"]?.values() ?? []) {
    const b = bodies.get(group.get(r.node));
    if (!b) continue;
    b.ends++; b.reference = add(b.reference, r.reference); b.error = add(b.error, error(r));
  }
  const out = { bodies: 0, referenceCloses: 0, errorCloses: 0, sources: {}, sourcesBalanced: 0, sourceKn: [] };
  for (const b of bodies.values()) {
    if (b.ends !== b.degree) continue;
    out.bodies++;
    if (norm(add(b.reference, b.reactionReference)) < limits.closeKn) out.referenceCloses++;
    const balanced = norm(add(b.error, b.reaction)) < limits.closeKn;
    if (balanced) out.errorCloses++;
    if (norm(b.error) <= limits.sourceKn) continue;
    tally(out.sources, features(supports.filter(r => b.nodes.includes(r.node))));
    if (balanced) out.sourcesBalanced++;
    out.sourceKn.push(norm(b.error));
  }
  out.sourceKn = magnitudes(out.sourceKn);
  return out;
}

/**
 * Travel at each gapped restraint along its own direction, in the reference and in the
 * calculation. Gap and translation must share one length unit. A restraint where the reference
 * travels and the calculation stays at zero is `held`: the calculation does not use the gap.
 */
export function gapTravel(c, supports, limits = LIMITS) {
  const q = indexCase(c), states = {}, held = new Set(), reactionKn = [];
  const state = (u, gap) => Math.abs(u) <= limits.travelMm ? "held at zero" : Math.abs(u) < gap - limits.travelMm ? "inside gap" :
    Math.abs(u) <= gap + limits.travelMm ? "at gap" : "beyond gap";
  let restraintsSeen = 0;
  for (const r of supports) {
    const t = q.Translation?.get(r.node);
    if (!r.gap || r.cnode || !t || Math.abs(norm(r.direction) - 1) > 1e-6) continue;
    restraintsSeen++;
    const along = v => v.reduce((s, x, i) => s + x*r.direction[i], 0);
    const reference = state(along(t.reference), r.gap), calculated = state(along(t.calculated), r.gap);
    tally(states, `reference ${reference}, calculation ${calculated}`);
    if (reference !== "held at zero" && calculated === "held at zero" && !held.has(r.node)) {
      held.add(r.node);
      const f = q.Force?.get(r.node);
      if (f) reactionKn.push(norm(error(f)));
    }
  }
  return { restraints: restraintsSeen, states, held, heldReactionErrorKn: magnitudes(reactionKn) };
}

/**
 * Where ends sit relative to the `held` gap restraints. A line is a connected part of the pipe
 * graph. Connecting-node restraints tie lines together. Returns, per end, whether its own line
 * carries a held restraint and the number of elements and ties to the nearest one. Statics
 * cannot split the error further when ties close loops, so this locates and does not apportion.
 */
export function locate(ends, edges, held, supports = []) {
  const walk = pairs => {
    const next = new Map();
    for (const [a, b] of pairs) for (const [x, y] of [[a, b], [b, a]]) (next.get(x) ?? next.set(x, []).get(x)).push(y);
    const hops = new Map([...held].filter(n => next.has(n)).map(n => [n, 0])), queue = [...hops.keys()];
    for (let i = 0; i < queue.length; i++) for (const m of next.get(queue[i])) if (!hops.has(m)) { hops.set(m, hops.get(queue[i]) + 1); queue.push(m); }
    return hops;
  };
  const line = walk(edges), nodes = new Set(edges.flat());
  const tied = walk([...edges, ...supports.filter(r => r.cnode && nodes.has(r.node) && nodes.has(r.cnode)).map(r => [r.node, r.cnode])]);
  return ends.map(e => ({ sameLine: line.has(e.node), hops: tied.get(e.node) ?? null }));
}

/** `compared` is the data of compare_caesar_exports for one pair. `input` is its input export. */
export function study(input, compared, limits = LIMITS) {
  const supports = restraints(input), infos = new Map(), indexed = new Map(), byNumber = new Map();
  for (const c of compared.cases) {
    const info = caseInfo(c.name);
    if (!info) continue;
    infos.set(info.number, info); indexed.set(info.number, indexCase(c)); byNumber.set(info.number, c);
  }
  const sameUnit = /<LENGTH\s[^>]*LABEL="mm\."/.test(input);
  const out = { ends: 0, quantity: {}, kind: {}, filters: {}, stressMpa: [], forceKn: [], momentKnm: [],
    signedEnd: { flipped: 0, swapped: 0 }, range: { ends: 0, unavailable: 0, identityCloses: 0, dominant: {}, share: [], dominantForceKn: [], restForceKn: [] },
    place: { ends: 0, endsWithoutHeld: 0, endsOnHeldLine: 0, endsReached: 0, endHops: [], compared: 0, comparedOnHeldLine: 0, comparedReached: 0, comparedHops: [] }, statics: {}, gaps: {}, selected: [] };
  const dominantCases = new Set(), cuts = [];
  for (const c of compared.cases) {
    const own = caseInfo(c.name);
    if (!own) continue;
    for (const end of outliers(c, limits)) {
      out.ends++; tally(out.quantity, end.quantity.slice(4)); tally(out.kind, own.label);
      tally(out.filters, end.df >= limits.forceKn && end.dm >= limits.momentKnm ? "force and moment" : end.df >= limits.forceKn ? "force only" : "moment only");
      out.stressMpa.push(Math.abs(end.delta)); out.forceKn.push(end.df); out.momentKnm.push(end.dm);
      out.selected.push({ caseName: c.name, key: end.key });
      const sign = signedEnd(end, indexed.get(own.number), limits);
      if (sign.flipped) out.signedEnd.flipped++;
      if (sign.swapped) out.signedEnd.swapped++;
      const source = sourceCase(end, own, infos, indexed, limits);
      out.range.ends++;
      if (!source) { out.range.unavailable++; continue; }
      if (source.closes) out.range.identityCloses++;
      tally(out.range.dominant, infos.get(source.dominant.number).label);
      out.range.share.push(source.share);
      out.range.dominantForceKn.push(norm(source.dominant.force));
      out.range.restForceKn.push(Math.max(0, ...source.rest.map(p => norm(p.force))));
      dominantCases.add(source.dominant.number);
      cuts.push({ end, number: source.dominant.number, caseNumber: own.number });
    }
  }
  // Statics and gap travel for every basic case with motion rows, so the cases that do not
  // feed the selected ends serve as controls.
  const travel = new Map(), heldAnywhere = new Set();
  for (const [number, info] of infos) {
    if (info.range || !indexed.get(number).Translation) continue;
    const label = `${info.label}${dominantCases.has(number) ? " (dominant)" : ""}`, c = byNumber.get(number);
    const s = errorStatics(c, compared.edges, supports, limits);
    const merge = (into, from) => { for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v; };
    const t = out.statics[label] ??= { cases: 0, bodies: 0, referenceCloses: 0, errorCloses: 0, sources: {}, sourcesBalanced: 0, sourcePeakKn: 0 };
    t.cases++; for (const k of ["bodies", "referenceCloses", "errorCloses", "sourcesBalanced"]) t[k] += s[k];
    merge(t.sources, s.sources); t.sourcePeakKn = Math.max(t.sourcePeakKn, s.sourceKn.peak ?? 0);
    if (!sameUnit) continue;
    const g = gapTravel(c, supports, limits);
    travel.set(number, g.held); for (const n of g.held) heldAnywhere.add(n);
    const u = out.gaps[label] ??= { cases: 0, restraints: 0, states: {}, heldReactionErrorPeakKn: 0 };
    u.cases++; u.restraints += g.restraints; merge(u.states, g.states);
    u.heldReactionErrorPeakKn = Math.max(u.heldReactionErrorPeakKn, g.heldReactionErrorKn.peak ?? 0);
  }
  // Control: every compared stress end of the same case, selected or not.
  const everyEnd = new Map();
  for (const { end, number, caseNumber } of cuts) {
    const held = travel.get(number) ?? new Set(), id = `${caseNumber}|${number}`;
    if (!held.size) { out.place.endsWithoutHeld++; continue; }
    if (!everyEnd.has(id)) {
      const all = [...(indexed.get(caseNumber)[end.quantity]?.values() ?? [])];
      everyEnd.set(id, true);
      for (const at of locate(all, compared.edges, held, supports)) {
        out.place.compared++;
        if (at.sameLine) out.place.comparedOnHeldLine++;
        if (at.hops !== null) { out.place.comparedReached++; out.place.comparedHops.push(at.hops); }
      }
    }
    const [at] = locate([end], compared.edges, held, supports);
    out.place.ends++;
    if (at.sameLine) out.place.endsOnHeldLine++;
    if (at.hops !== null) { out.place.endsReached++; out.place.endHops.push(at.hops); }
  }
  out.gapSupports = { gapped: new Set(supports.filter(r => r.gap && !r.cnode).map(r => r.node)).size, neverUsed: heldAnywhere.size };
  return out;
}

/** The comparison reduced to the selected ends, for the recovery split of stress-attribution. */
export function onlySelected(compared, selected) {
  const keep = new Set(selected.map(s => `${s.caseName}|${s.key}`));
  return { ...compared, cases: compared.cases.map(c => ({ ...c, rows: c.rows.filter(r => r.to != null && keep.has(`${c.name}|${endKey(r)}`)) })) };
}

/** How the selected ends respond in another completed solve of the same pair. */
export function response(selected, compared, limits = LIMITS) {
  const now = new Map(compared.cases.map(c => [c.name, { q: indexCase(c), out: new Set(outliers(c, limits).map(e => e.key)) }]));
  const out = { outliers: [...now.values()].reduce((s, c) => s + c.out.size, 0), stillSelected: 0, forceKn: [], momentKnm: [] };
  for (const s of selected) {
    const c = now.get(s.caseName), f = c?.q["End force"]?.get(s.key), m = c?.q["End moment"]?.get(s.key);
    if (c?.out.has(s.key)) out.stillSelected++;
    if (f && m) { out.forceKn.push(norm(error(f))); out.momentKnm.push(norm(error(m))); }
  }
  out.forceKn = magnitudes(out.forceKn); out.momentKnm = magnitudes(out.momentKnm);
  return out;
}

/** Adds per-pair studies. Per-end identities are dropped. */
export function summarize(studies) {
  const total = { ends: 0, quantity: {}, kind: {}, filters: {}, stressMpa: [], forceKn: [], momentKnm: [], signedEnd: { flipped: 0, swapped: 0 },
    range: { ends: 0, unavailable: 0, identityCloses: 0, dominant: {}, share: [], dominantForceKn: [], restForceKn: [] },
    place: { ends: 0, endsWithoutHeld: 0, endsOnHeldLine: 0, endsReached: 0, endHops: [], compared: 0, comparedOnHeldLine: 0, comparedReached: 0, comparedHops: [] }, statics: {}, gaps: {}, gapSupports: {} };
  const merge = (into, from) => {
    for (const [k, v] of Object.entries(from)) {
      if (k === "selected") continue;
      if (Array.isArray(v)) into[k] = (into[k] ?? []).concat(v);
      else if (typeof v === "number") into[k] = k.endsWith("PeakKn") ? Math.max(into[k] ?? 0, v) : (into[k] ?? 0) + v;
      else merge(into[k] ??= {}, v);
    }
  };
  for (const s of studies) merge(total, s);
  const fold = o => { for (const [k, v] of Object.entries(o)) { if (Array.isArray(v)) o[k] = magnitudes(v); else if (v && typeof v === "object") fold(v); } return o; };
  return fold(total);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (!paths.length || paths.length % 2) { console.error("Usage: action-outliers.mjs INPUT.xml OUTPUT.xml [INPUT.xml OUTPUT.xml ...]"); process.exit(1); }
  const wasm = await import("../../web/src/wasm/piping_wasm.js");
  wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const { removeFriction } = await import("./friction-paired.mjs");
  const solve = (input, output, bilinear) => {
    const r = JSON.parse(wasm.compare_caesar_exports(input, output, bilinear));
    if (r.status !== "ok") throw Error("Replay withheld");
    return r.data;
  };
  const studies = [], recovery = [], perPair = [];
  const sensitivity = { base: [], firstSlopeOnly: [], frictionRemoved: [] };
  let withheld = 0;
  for (let i = 0; i < paths.length; i += 2) {
    try { // messages could name nodes
      const [input, output] = [paths[i], paths[i + 1]].map(p => readFileSync(p, "utf8"));
      const data = solve(input, output, true), s = study(input, data);
      studies.push(s); perPair.push({ ends: s.ends, ...s.gapSupports });
      if (!s.ends) continue;
      // Recovery split on the selected ends only. Infinite action filters keep all of them.
      recovery.push(recoveryStudy(input, output, onlySelected(data, s.selected), { stressMpa: 10, forceKn: Infinity, momentKnm: Infinity, closureMpa: 0.05, matchMpa: 0.5, printMpa: 0.005 }));
      // Two other completed solves of the same pair. They show sensitivity and tune nothing.
      const add = (name, make) => { try { sensitivity[name].push(response(s.selected, make())); } catch { sensitivity[name].push(null); } };
      add("base", () => data);
      add("firstSlopeOnly", () => solve(input, output, false));
      add("frictionRemoved", () => solve(removeFriction(input).xml, output, true));
    } catch { withheld++; }
  }
  const gather = list => {
    const done = list.filter(Boolean);
    return { pairs: done.length, withheld: list.length - done.length, outliers: done.reduce((s, r) => s + r.outliers, 0), stillSelected: done.reduce((s, r) => s + r.stillSelected, 0),
      perPairMedianForceKn: done.map(r => r.forceKn.median), perPairMedianMomentKnm: done.map(r => r.momentKnm.median) };
  };
  const split = recoverySummary(recovery);
  console.log(JSON.stringify({ signOff: false, limits: LIMITS, pairs: studies.length, withheld, perPair, total: summarize(studies),
    recovery: Object.fromEntries(Object.entries(split).map(([k, v]) => [k, { ends: v.target, causes: v.causes, partsMpa: v.partsMpa }])),
    sensitivity: Object.fromEntries(Object.entries(sensitivity).map(([k, v]) => [k, gather(v)])) },
    (_, v) => typeof v === "number" ? +v.toPrecision(4) : v, 1));
}
