// Read-only cross-check of straight size changes in the split trial. All stresses in MPa.
// No observation, derived section or index is sent to the solver. Aggregate output only.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { legs, elements, section, dot, cross, norm, scale } from "./end-actions.mjs";
import { factors } from "./reducer-replay.mjs";
import { sustainedReview } from "./transition-trial.mjs";

const check = ok => { if (!ok) throw Error("Insufficient sustained evidence"); };
const only = list => { check(list.length === 1); return list[0]; };
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.0001;
const agrees = (a, b) => near(a, b) && b !== 0 && Math.abs(a/b - 1) < 0.001;
const attrs = s => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const pair = r => r.from + ">" + r.to;
const directed = x => y => y.node === x.node && y.to === x.to;
const row = (c, x, q) => only(c.rows.filter(y => directed(x)(y) && y.quantity === "End " + q));

// Only accept the explicit pressure units and simple load cases of this replay.
// Inherit only a blank sentinel. A missing or invalid field breaks the chain.
function inputs(input, slot) {
  const u = attrs(only([...input.matchAll(/<PRESSURE\s([^>]*)>/g)])[1]);
  check(u.LABEL?.trim() === "KPa" && near(Number(u.FACTOR), 6.894757));
  let p, ca;
  const inherit = (s, last) => !s?.trim() ? NaN : near(Number(s), -1.0101) ? last : Number(s)/1000;
  return [...input.matchAll(/<PIPINGELEMENT\s([^>]*)>/g)].map(([, head]) => {
    const a = attrs(head);
    p = inherit(a["PRESSURE" + slot], p);
    ca = inherit(a.CORR_ALLOW, ca);
    return { from: Number(a.FROM_NODE), to: Number(a.TO_NODE), p, ca };
  });
}

function ring(od, wall) {
  check(od > 2*wall && wall > 0);
  const { area, z } = section(od, wall);
  return { area, z, ratio: Math.PI*(od - 2*wall)**2/(4*area) };
}

function parts({ n, m, t }, { area, z, ratio }, p, i, axial = 1) {
  const pressure = p*ratio, force = n*axial/area/1e6, bend = i*m/z/1e6, twist = t/(2*z)/1e6;
  const total = Math.hypot(Math.abs(pressure + force) + bend, 2*twist);
  return { pressure, force, bend, twist, total };
}

function actions(c, x, axis, end, global) {
  const f = row(c, x, "force"), m = row(c, x, "moment");
  const vector = a => { check(a.length === 3 && a.every(Number.isFinite)); return scale(a, 1000); };
  const project = (force, moment) => ({
    n: (end ? 1 : -1)*dot(force, axis), m: norm(cross(moment, axis)), t: Math.abs(dot(moment, axis))
  });
  const force = vector(f.reference), moment = vector(m.reference);
  if (global) {
    check(force.every((v, i) => near(v, global.force[end][i])) &&
      moment.every((v, i) => near(v, global.moment[end][i])));
  }
  return { reference: project(force, moment), calculated: project(vector(f.calculated), vector(m.calculated)) };
}

function prints({ stress, detail }, key, end) {
  const s = stress.get(key), d = detail.get(key);
  const i = s.SIF_IN_PLANE[end];
  check(i > 1 && [s.SIF_OUT_PLANE, d.SIF_IN_PLANE, d.SIF_OUT_PLANE].every(a => a[end] === i));
  check(d.SIF_TORSION[end] === 1);
  for (const name of ["CODE_STRESS", "BENDING_STRESS", "TORSION_STRESS"])
    check(near(s[name][end]/1000, d[name][end]/1000));
  return { i, axial: d.SIF_AXIAL[end], pressure: d.SLP[end]/1000, force: d.F_A[end]/1000,
    bend: s.BENDING_STRESS[end]/1000, twist: Math.abs(s.TORSION_STRESS[end])/1000,
    total: s.CODE_STRESS[end]/1000, longitudinal: s.AXIAL_STRESS[end]/1000 };
}

const components = (a, b) => ["bend", "twist", "force"].every(k => agrees(a[k], b[k]));
const keys = ["pressure", "force", "bend", "twist", "total"];

function observe(model, reports, x, c) {
  const slot = /^CASE \d+ \(SUS\) W\+P([1-9])$/.exec(c.name)?.[1];
  check(slot);
  const body = only(model.filter(l => (l.from === x.node && l.to === x.to) || (l.to === x.node && l.from === x.to)));
  const next = only(model.filter(l => l !== body && (l.from === body.to || l.to === body.to)));
  check(next.from === body.to && next.od !== body.od && !body.bend && !body.rigid && norm(body.delta) > 0);
  const end = +(x.node === body.to), key = pair(body), axis = scale(body.delta, 1/norm(body.delta));
  const data = reports(c, slot), sample = l => only(data.input.filter(a => pair(a) === pair(l)));
  const { p, ca } = sample(body);
  check(p > 0 && ca > 0 && sample(next).p === p && sample(next).ca === ca);
  const cut = end ? next : body, actual = ring(cut.od, cut.wall - ca);
  const candidates = [body, next].flatMap(l => [ring(l.od, l.wall), ring(l.od, l.wall - ca)]);
  const [large, small] = body.od > next.od ? [body, next] : [next, body];
  const probe = factors(large, small), thick = probe.basis === "smallEndSlenderness";
  check(thick || probe.basis === "inRange");
  const a = only(c.endFactors.filter(f => f.node === x.node && f.toward === x.to));
  const i = thick ? 1 : Math.max(1, 0.75*probe.applied.bending);
  const printed = prints(data, key, end), global = data.global.get(key);
  check(global && printed.axial === 1 && a.axial === 1 && a.torsion === 1 &&
    a.bending.length === 2 && a.bending.every(b => near(i, b)) &&
    a.reported.length === 2 && a.reported.every(b => b === printed.i));
  const { reference, calculated } = actions(c, x, axis, end, global);
  const ours = parts(calculated, actual, p, i);
  // Fixed order for the signed decomposition. Use the XML section on both sets of
  // actions before changing the index. Recompute pressure on each section.
  const fixed = parts(reference, actual, p, printed.i);
  const withPrinted = parts(calculated, actual, p, printed.i);
  const steps = { section: fixed.total - printed.total, actions: withPrinted.total - fixed.total,
    index: ours.total - withPrinted.total };
  check(near(ours.total, x.calculated[0]) && near(printed.total, x.reference[0]) &&
    Number.isFinite(a.withReportedBendingMpa) && near(withPrinted.total, a.withReportedBendingMpa));
  return { key, end, axis, cut, ca, p, actual, candidates, reference, printed, ours, steps, thick,
    alteredGap: Math.abs(withPrinted.total - printed.total) };
}

// A pressure-derived bore can predict axial and moment components, never qualify a fitting.
function verify(o, section) {
  const { reference, printed, p } = o;
  const r = parts(reference, section, p, printed.i);
  check(components(r, printed) && agrees(r.pressure, printed.pressure) &&
    near(r.pressure + r.force, printed.longitudinal) && near(r.total, printed.total));
  const reduced = parts(reference, section, p, Math.max(1, 0.75*printed.i));
  const unit = parts(reference, section, p, 1);
  check(Math.abs(reduced.bend - printed.bend) > 0.5 && Math.abs(unit.bend - printed.bend) > 0.5);
  return { reducedMiss: Math.abs(reduced.bend - printed.bend), unitMiss: Math.abs(unit.bend - printed.bend),
    error: Math.max(...keys.map(k => Math.abs(r[k] - printed[k]))) };
}

function differences({ printed, ours }) {
  check(printed.pressure + printed.force > 0 && ours.pressure + ours.force > 0);
  const d = Object.fromEntries(keys.map(k => [k, ours[k] - printed[k]]));
  d.torsionContribution = d.total - d.pressure - d.force - d.bend;
  return d;
}

export function study(input, output, trial) {
  const { ends } = sustainedReview(trial), model = legs(input), cache = new Map();
  const reports = (c, slot) => {
    if (!cache.has(c)) cache.set(c, {
      stress: elements(output, "STRESS_REPORT", c.name),
      detail: elements(output, "COMPONENT_STRESS_REPORT", c.name),
      ...(slot && { input: inputs(input, slot), global: elements(output, "GLOBAL_FORCE_REPORT", c.name) })
    });
    return cache.get(c);
  };
  const sustained = trial.cases.filter(c => c.rows.some(r => r.quantity === "End S_L"));
  const expansion = trial.cases.filter(c => c.rows.some(r => r.quantity === "End S_E"));
  const thick = [], outside = [];
  let above = 0;
  for (const c of sustained) for (const x of c.rows) {
    if (x.quantity !== "End S_L" || Math.abs(x.reference[0] - x.calculated[0]) <= 10) continue;
    above++;
    try {
      const o = observe(model, reports, x, c);
      check(expansion.length > 0 && expansion.every(t => prints(reports(t), o.key, o.end).i === o.printed.i));
      if (o.thick) {
        check((c.reducerLimits ?? []).some(([a,b,r]) => a === x.node && b === x.to && r === "smallEndSlenderness"));
        check(o.candidates.filter(s => near(o.p*s.ratio, o.printed.pressure)).length === 1);
        thick.push({ ...verify(o, o.actual), ...o });
        continue;
      }
      check(o.end && sustained.length === 2);
      const other = only(sustained.filter(t => t !== c));
      const control = observe(model, reports, row(other, x, "S_L"), other);
      check(control.p !== o.p && control.printed.i === o.printed.i);
      // First SUS pressure alone fixes an effective annulus on the far OD.
      const wall = o.cut.od/2*(1 - Math.sqrt(o.printed.pressure/(o.printed.pressure + o.p)));
      const effective = ring(o.cut.od, wall);
      for (const sample of [o, control]) {
        check(sample.candidates.every(s => Math.abs(sample.p*s.ratio - sample.printed.pressure) > 0.05));
        verify(sample, effective);
      }
      const nominal = ring(o.cut.od, wall + o.ca);
      for (const t of expansion) {
        const q = prints(reports(t), o.key, o.end);
        const { reference } = actions(t, x, o.axis, o.end);
        check(q.axial === q.i && components(parts(reference, nominal, 0, q.i, q.axial), q));
      }
      outside.push({ delta: differences(o), steps: o.steps, control: differences(control),
        controlSteps: control.steps, alteredGap: o.alteredGap });
    } catch { /* No attribution on missing, ambiguous or contradictory evidence. */ }
  }
  const indices = {};
  for (const o of thick) indices[o.printed.i] = (indices[o.printed.i] ?? 0) + 1;
  const span = k => {
    const values = thick.map(o => o.steps[k]);
    return [Math.min(...values), Math.max(...values)];
  };
  return { signOff: false, ends, above, unresolved: above - thick.length - outside.length,
    smallEndSlenderness: thick.length ? { ends: thick.length, printedBending: indices, applied: 1,
      actionRangeMpa: span("actions"), indexRangeMpa: span("index"),
      minUnitMissMpa: Math.min(...thick.map(o => o.unitMiss)), minReducedMissMpa: Math.min(...thick.map(o => o.reducedMiss)),
      maxClosureMpa: Math.max(...thick.map(o => o.error)), peakWithPrintedMpa: Math.max(...thick.map(o => o.alteredGap)) } : null,
    outsideSections: outside.length, ...(outside.length === 1 && { isolatedMpa: outside[0], expansionChecks: expansion.length }) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const [input, output] = process.argv.slice(2).map(f => readFileSync(f, "utf8"));
    const wasm = await import("../../web/src/wasm/piping_wasm.js");
    wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
    const settings = { bilinear: true, inferReducers: true, bilateralGuides: true, splitShortTransitions: true, plainSingleJunction: true };
    const { data } = JSON.parse(wasm.compare_caesar_trial(input, output, JSON.stringify(settings)));
    check(data?.bilinear && data.bilateralGuides?.length && data.splitTransitions?.length && data.plainSingleJunction);
    console.log(JSON.stringify(study(input, output, data), null, 2));
  } catch {
    console.error("Sustained evidence withheld. Check XML pair, trial settings and coverage.");
    process.exitCode = 1;
  }
}
