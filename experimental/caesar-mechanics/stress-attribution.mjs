// Splits each end stress difference of a CAESAR II comparison into an action part and a
// recovery part. The recovery rule is first proven on the reference alone: it must rebuild
// the printed stress from the printed actions. Nothing is fitted. Output is aggregate only.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { legs, elements, runElements, bendPath, section, expansionStress, dot, cross, norm, scale } from "./end-actions.mjs";

export const LIMITS = { stressMpa: 10, forceKn: 1, momentKnm: 1, closureMpa: 0.05, matchMpa: 0.5, printMpa: 0.005 };
const BLANK = -1.0101, MID = -2.0202, MPA = 1e-6;
const near = (a, b) => Math.abs(a - b) < 1e-4;
const unit = a => scale(a, 1/norm(a));
const attrs = text => Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));

/** Code stress in Pa from end actions in N and N·m. `pressurePa` is the printed pressure term. */
export function recover({ force, moment }, { axis, normal, iIn, iOut, iT, iA, z, area, pressurePa = 0, sign = 1, axial = true }) {
  const x = expansionStress({ moment, axis, normal, iIn, iOut, iT, z });
  const a = axial ? sign*iA*dot(force, axis)/area + pressurePa : pressurePa;
  return Math.hypot(Math.abs(a) + x.bending, 2*x.torsion);
}

/**
 * One end. `sections` lists named candidates {name, z, area}; `printed` holds the reference
 * factors and stress in Pa. The reference must close with one candidate before anything is
 * said about the calculated stress. Returns a class and the two parts in MPa.
 */
export function attributeEnd({ reference, calculated, sections, printed, frame, stressPa, applied }, limits = LIMITS) {
  const base = { ...frame, iIn: printed.iIn, iOut: printed.iOut, iT: printed.iT, iA: printed.iA, pressurePa: printed.pressurePa ?? 0 };
  let closing = null, rejected = false;
  for (const s of sections) for (const sign of [1, -1]) {
    const cfg = { ...base, z: s.z, area: s.area, sign };
    if (closing || !(Math.abs(recover(reference, cfg) - stressPa.reference)*MPA <= limits.closureMpa)) continue;
    // A section beyond the flexible legs at the node must also reproduce the two printed
    // components, which the total does not determine. Otherwise it is not a closure.
    if (s.extended && !components(reference, s, printed, frame, limits)) { rejected = true; continue; }
    closing = { cfg, basis: s.name };
  }
  if (!closing) return { ...(rejected ? { rejected } : {}), cause: outside(reference, sections, printed, frame, limits) ? "reference section outside candidates" : "reference not reproduced" };
  const same = recover(calculated, closing.cfg);
  const actionMpa = (same - stressPa.reference)*MPA, recoveryMpa = (stressPa.calculated - same)*MPA;
  const out = { basis: closing.basis, actionMpa, recoveryMpa };
  if (Math.abs(recoveryMpa) <= limits.matchMpa) return { ...out, cause: "actions" };
  // Use the actual recovery factors at this end when available. Two independent
  // checks use the same proven section and signed actions. Never search for a
  // factor, section or sign to improve this test. A straight end with unequal
  // factors has no known plane in this audit.
  if (applied && applied.reported[0] === printed.iIn && applied.reported[1] === printed.iOut &&
      Number.isFinite(applied.withReportedBendingMpa) &&
      (applied.bending[0] === applied.bending[1] || frame.bendStation || frame.plane) &&
      [...applied.bending,applied.axial,applied.torsion].every(x => Number.isFinite(x) && x >= 1) &&
      [applied.axial,...applied.bending,applied.torsion].some(x => x !== 1)) {
    const cfg = { ...closing.cfg, iA: applied.axial, iT: applied.torsion };
    const trial = recover(calculated, cfg)*MPA;
    const actual = recover(calculated, { ...cfg, iIn: applied.bending[0], iOut: applied.bending[1] })*MPA;
    if (Math.abs(actual - stressPa.calculated*MPA) <= limits.matchMpa &&
        Math.abs(trial - applied.withReportedBendingMpa) <= limits.matchMpa &&
        Math.abs(actual - same*MPA) > limits.matchMpa) return { ...out, cause: "applied end factors" };
  }
  // A fixed list of single departures from the proven rule. None has a free parameter.
  const unitFactors = { iIn: 1, iOut: 1, iT: 1, iA: 1 }, found = [];
  for (const s of sections) for (const factors of [false, true]) for (const axial of [true, false]) {
    const names = [s.name !== closing.basis && `section ${s.name}`, factors && "unit factors", !axial && "no axial force"].filter(Boolean);
    if (!names.length) continue;
    const cfg = { ...closing.cfg, ...(factors ? unitFactors : {}), z: s.z, area: s.area, axial };
    const fits = [1, -1].some(sign => Math.abs(recover(calculated, { ...cfg, sign }) - stressPa.calculated)*MPA <= limits.matchMpa);
    if (fits) found.push(names);
  }
  // A departure that changes nothing at this end cannot be told apart, so it is not a finding.
  const fewest = Math.min(...found.map(n => n.length)), best = found.filter(n => n.length === fewest);
  if (best.length === 1) return { ...out, cause: best[0].join(" + "), candidates: found.length };
  // Nominal and corroded wall of the same leg can both fit a small stress. When that is the
  // only thing the smallest departures disagree on, the departure is named with the wall left open.
  const open = new Set(best.map(n => n.join(" + ").replace(/ (nominal|corroded)\b/, " either wall")));
  const cause = best.length > 1 && open.size === 1 && [...open][0].includes(" either wall") ? [...open][0] : "unattributed";
  return { ...out, cause, candidates: found.length };
}

/** True when section `s` reproduces the printed bending and torsion stress separately. Equal bending factors only. */
export function components(reference, s, printed, frame, limits = LIMITS) {
  const { bendingPa, torsionPa } = printed;
  if (!(bendingPa > 0) || !Number.isFinite(torsionPa) || printed.iIn !== printed.iOut) return false;
  const x = expansionStress({ moment: reference.moment, axis: frame.axis, normal: frame.normal, iIn: printed.iIn, iOut: printed.iOut, iT: printed.iT, z: s.z });
  return Math.abs(x.bending - bendingPa)*MPA <= limits.closureMpa && Math.abs(x.torsion - Math.abs(torsionPa))*MPA <= limits.closureMpa;
}

/**
 * True when the reference components show a section that is not a candidate. The printed
 * bending stress gives one modulus. That modulus must reproduce the printed torsion stress,
 * and no candidate may reproduce either component. Equal bending factors only, so no plane
 * enters. The modulus is not used for anything else.
 */
export function outside(reference, sections, printed, frame, limits = LIMITS) {
  const { bendingPa, torsionPa } = printed;
  if (printed.sustained || !(bendingPa > 0) || !Number.isFinite(torsionPa) || printed.iIn !== printed.iOut) return false;
  const x = expansionStress({ moment: reference.moment, axis: frame.axis, normal: frame.normal, iIn: printed.iIn, iOut: printed.iOut, iT: printed.iT, z: 1 });
  const far = (a, b) => Math.abs(a - b)*MPA > limits.closureMpa, z = x.bending/bendingPa, t = Math.abs(torsionPa);
  return !far(x.torsion/z, t) && sections.every(s => far(x.bending/s.z, bendingPa) && far(x.torsion/s.z, t));
}

/**
 * Plane normal for unequal factors at an end that is not a bend station. Two sources, both
 * from input geometry alone: a bend that ends at the node and leaves along this axis, and
 * legs at the node that are not collinear with this axis. Every source must give the same
 * plane, otherwise there is none. `bends` lists { axis, normal } at the far tangent and
 * `others` lists leg directions.
 */
export function planeAt(axis, bends, others) {
  const normals = bends.filter(b => Math.abs(Math.abs(dot(b.axis, axis)) - 1) < 1e-6).map(b => b.normal);
  for (const d of others) { const n = cross(axis, unit(d)); if (norm(n) > 1e-6) normals.push(unit(n)); }
  if (!normals.length || !normals.every(n => Math.abs(Math.abs(dot(n, normals[0])) - 1) < 1e-6)) return null;
  return normals[0];
}

/** Corrosion allowance in metres per input leg. Blank fields inherit the previous leg. */
export function corrosion(input) {
  const out = new Map();
  let value = 0;
  for (const [, head] of input.matchAll(/<PIPINGELEMENT\s([^>]*?)(?:\/>|>)/g)) {
    const a = attrs(head), c = Number(a.CORR_ALLOW);
    if (Number.isFinite(c) && !near(c, BLANK)) value = c/1e3;
    out.set(`${Number(a.FROM_NODE)}>${Number(a.TO_NODE)}`, value);
  }
  return out;
}

/** Output element key to its input leg and, on a bend, the path and stations. */
export function owners(model) {
  const owner = new Map();
  for (const leg of model) {
    const key = `${leg.from}>${leg.to}`, next = model.filter(n => n.from === leg.to);
    let path = null;
    if (leg.bend && next.length === 1) try { path = bendPath(leg, next[0]); } catch { path = null; }
    if (!path) { owner.set(key, { leg }); continue; }
    const stations = leg.bend.stations.map(s => ({ node: s.node, angle: near(s.angle, MID) ? path.angle/2 : s.angle*Math.PI/180 }))
      .concat({ node: leg.to, angle: path.angle }).sort((a, b) => a.angle - b.angle);
    let from = leg.from;
    for (const s of stations) { owner.set(`${from}>${s.node}`, { leg, path, stations }); from = s.node; }
  }
  return owner;
}

const nodesOf = leg => [leg.from, leg.to, ...(leg.bend?.stations.map(s => s.node) ?? [])];

/**
 * Printed element end that holds one end of a directed run. A record under the same node pair
 * is used as printed. Otherwise the run must be one input leg that the report prints in pieces:
 * a single chain of printed elements joins the two nodes, every node inside the chain is a bend
 * station of that leg or absent from the input, and the stress printed at the outer element end
 * equals the reference stress of the run end. Topology selects and the print confirms. The
 * calculated stress is never read. Returns { key, end, owner, via } or { why }.
 */
export function locate(stress, model, owner, node, to, referenceMpa, limits = LIMITS) {
  for (const [key, end] of [[`${node}>${to}`, 0], [`${to}>${node}`, 1]])
    if (stress.has(key)) return { key, end, owner: owner.get(key), via: "direct" };
  const forward = runElements(stress, node, to), backward = runElements(stress, to, node);
  if (!forward === !backward) return { why: "no single printed chain" };
  const chain = forward ?? backward, key = forward ? chain[0] : chain.at(-1), end = forward ? 0 : 1;
  const holds = model.filter(l => nodesOf(l).includes(node) && nodesOf(l).includes(to));
  if (holds.length !== 1 || holds[0].rigid) return { why: "no single input leg" };
  const leg = holds[0], input = new Set(model.flatMap(nodesOf)), stations = new Set(nodesOf(leg).slice(2));
  const inside = chain.slice(0, -1).map(k => stress.get(k).to);
  if (!inside.every(n => stations.has(n) || !input.has(n))) return { why: "chain crosses an input node" };
  const o = [...owner.values()].find(x => x.leg === leg);
  // Without bend geometry the axis at a station or past the bend is not known.
  if (!o || (leg.bend && !o.path)) return { why: "bend geometry unavailable" };
  const printed = stress.get(key).CODE_STRESS?.[end];
  if (!(Math.abs(printed/1e3 - referenceMpa) <= limits.printMpa)) return { why: "printed stress differs" };
  return { key, end, owner: o, via: "split" };
}

const median = v => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const magnitudes = v => ({ count: v.length, median: median(v.map(Math.abs)), peak: v.length ? Math.max(...v.map(Math.abs)) : null });
const tally = (into, key) => { into[key] = (into[key] ?? 0) + 1; };

// A printed longitudinal pressure stress belongs to one section. Carrying it to
// a different bore and area masks a section change. Only use a single, named
// input pressure with explicit units. A blank sentinel inherits a preceding value.
function metricPressureScale(input, slot) {
  const units = [...input.matchAll(/<PRESSURE\s([^>]*)>/g)];
  if (!slot || units.length !== 1) return null;
  const { LABEL, FACTOR } = attrs(units[0][1]);
  // Read the same two metric unit entries as the neutral importer's pressure table.
  const unitsByLabel = new Map([["bars", [0.0689476, 1e5]], ["kpa", [6.89476, 1e3]]]);
  const unit = unitsByLabel.get(LABEL?.trim().toLowerCase());
  if (!unit || !near(Number(FACTOR), unit[0])) return null;
  return unit[1];
}

function primaryPressure(input, c) {
  if (!c.primarySustained) return null;
  const slot = /\bW\+T\d+\+P([1-9])(?:\+H)?\s*$/.exec(c.name)?.[1];
  const scalePa = metricPressureScale(input, slot);
  if (!scalePa) return null;
  let first = null;
  for (const [, head] of input.matchAll(/<PIPINGELEMENT\s([^>]*)>/g)) {
    const value = Number(attrs(head)["PRESSURE"+slot]);
    if (first !== null && near(value, BLANK)) continue;
    if (!Number.isFinite(value) || value <= 0 || (first !== null && value !== first)) return null;
    first = value;
  }
  return first === null ? null : first*scalePa;
}

function sectionPressureMatch(data, own, adjacent, pressure, sign, limits) {
  const { printed, applied, reference, calculated, frame, stressPa } = data;
  if (!applied || ![printed.iIn, printed.iOut, printed.iA, printed.iT, ...applied.bending,
      applied.axial, applied.torsion].every(i => i === 1)) return false;
  const config = leg => {
    const { z, area } = section(leg.od, leg.wall);
    const boreArea = Math.PI/4*(leg.od - 2*leg.wall)**2;
    return { ...printed, ...frame, z, area, sign, pressurePa: pressure*boreArea/area };
  };
  const here = config(own), next = config(adjacent);
  const err = (a,b) => Math.abs(a-b)*MPA;
  return err(next.pressurePa, printed.pressurePa) <= limits.closureMpa &&
    err(here.pressurePa, printed.pressurePa) > limits.matchMpa &&
    err(recover(reference, next), stressPa.reference) <= limits.closureMpa &&
    err(recover(reference, here), stressPa.reference) > limits.matchMpa &&
    err(recover(calculated, here), stressPa.calculated) <= limits.matchMpa &&
    err(recover(calculated, next), stressPa.calculated) > limits.matchMpa;
}

// For a plain W+Pn case, use the pressure at the two named elements.
// Only the blank marker inherits a value. A pressure change elsewhere in
// the model is immaterial. Neither the stress nor the printed pressure term
// selects a pressure, a wall or a sign.
function rigidPressureMatch(input, c, data, own, next, allowance, limits) {
  const slot = /^CASE \d+ \(SUS\) W\+P([1-9])$/.exec(c.name)?.[1];
  const scalePa = metricPressureScale(input, slot);
  const { printed, applied, stressPa, frame, reference, calculated } = data;
  if (!scalePa || !applied || !next.rigid || next.from !== own.to || own.od === next.od ||
      !Number.isFinite(applied.withReportedBendingMpa) ||
      !(printed.iIn > 1 && printed.iIn === printed.iOut) ||
      ![printed.iT, printed.iA, ...applied.bending, applied.axial, applied.torsion].every(x => x === 1) ||
      !applied.reported.every(x => x === printed.iIn)) return false;
  const pressure = new Map();
  let last = null;
  for (const [, head] of input.matchAll(/<PIPINGELEMENT\s([^>]*)>/g)) {
    const a = attrs(head), value = Number(a["PRESSURE"+slot]);
    if (!near(value, BLANK)) last = Number.isFinite(value) && value > 0 ? value * scalePa : null;
    const key = Number(a.FROM_NODE) + ">" + Number(a.TO_NODE);
    pressure.set(key, pressure.has(key) ? null : last);
  }
  const config = leg => {
    const key = leg.from + ">" + leg.to;
    const ca = allowance.get(key), p = pressure.get(key);
    if (!(ca > 0 && ca < leg.wall && p > 0)) return null;
    const wall = leg.wall - ca;
    const { z, area } = section(leg.od, wall);
    return { ...printed, ...frame, z, area, sign: 1, p,
      pressurePa: p * Math.PI / 4 * (leg.od - 2*wall)**2 / area };
  };
  const here = config(own), there = config(next);
  if (!here || !there || here.p !== there.p) return false;
  const unit = { iIn: 1, iOut: 1 };
  const err = (x, y) => Math.abs(x-y)*MPA;
  const substitute = recover(calculated, here);
  return err(there.pressurePa, printed.pressurePa) <= limits.closureMpa &&
    err(here.pressurePa, printed.pressurePa) > limits.matchMpa &&
    err(recover(reference, there), stressPa.reference) <= limits.closureMpa &&
    err(recover(reference, here), stressPa.reference) > limits.matchMpa &&
    err(recover(calculated, { ...here, ...unit }), stressPa.calculated) <= limits.matchMpa &&
    err(recover(calculated, { ...there, ...unit }), stressPa.calculated) > limits.matchMpa &&
    err(substitute, stressPa.calculated) > limits.matchMpa &&
    Math.abs(substitute*MPA - applied.withReportedBendingMpa) <= limits.matchMpa;
}

/** `compared` is the data of compare_caesar_exports. Counts and magnitudes only, per quantity. */
export function study(input, output, compared, limits = LIMITS) {
  const model = legs(input), owner = owners(model), allowance = corrosion(input), result = {};
  for (const c of compared.cases) {
    const pressure = primaryPressure(input, c);
    const key = r => `${r.node}>${r.to}`, force = new Map(), moment = new Map();
    for (const r of c.rows) { if (r.quantity === "End force") force.set(key(r), r); if (r.quantity === "End moment") moment.set(key(r), r); }
    const applied = new Map();
    for (const f of c.endFactors ?? []) {
      const id = `${f.node}>${f.toward}`;
      applied.set(id, applied.has(id) ? null : f);
    }
    let stress = null, detail = null;
    try { stress = elements(output, "STRESS_REPORT", c.name); detail = elements(output, "COMPONENT_STRESS_REPORT", c.name); } catch { stress = null; }
    for (const r of c.rows) {
      if (r.quantity !== "End S_L" && r.quantity !== "End S_E") continue;
      const q = result[r.quantity.slice(4)] ??= { ends: 0, above: 0, target: 0, causes: {}, basis: {}, rejected: 0, rows: [], check: { ends: 0, reproduced: 0 }, checkBasis: {}, records: { all: {}, target: {} } };
      const f = force.get(key(r)), m = moment.get(key(r)), gap = x => Math.hypot(...x.calculated.map((v, i) => v - x.reference[i]));
      const big = Math.abs(r.calculated[0] - r.reference[0]) > limits.stressMpa;
      const target = big && f && m && gap(f) < limits.forceKn && gap(m) < limits.momentKnm;
      q.ends++; if (big) q.above++; if (target) q.target++;
      if (!f || !m) continue;
      const done = cause => { if (target) tally(q.causes, cause); };
      if (!stress) { done("no reference report"); continue; }
      const at0 = locate(stress, model, owner, r.node, r.to, r.reference[0], limits), k = at0.key, e = at0.end;
      const s = k && stress.get(k), d = k && detail.get(k), o = at0.owner;
      const record = s && d ? at0.via : at0.why ?? "no component record";
      tally(q.records.all, record); if (target) tally(q.records.target, record);
      if (!s || !d) { done("no reference record"); continue; }
      if (!o || o.leg.rigid) { done("rigid or no input leg"); continue; }
      const at = o.path && o.stations.find(x => x.node === r.node);
      const axis = at ? o.path.at(at.angle).axis : unit(o.leg.delta);
      // Off a bend station the plane comes from the joint geometry or is unknown.
      const joined = model.filter(l => l !== o.leg && (l.from === r.node || l.to === r.node));
      const plane = at ? null : planeAt(axis,
        joined.filter(l => l.bend && l.to === r.node).map(l => [...owner.values()].find(x => x.leg === l)?.path).filter(Boolean)
          .map(p => ({ axis: p.at(p.angle).axis, normal: p.normal })),
        joined.filter(l => norm(l.delta) > 0).map(l => l.delta));
      const normal = at ? o.path.normal : plane ?? unit(cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const unequal = s.SIF_IN_PLANE[e] !== s.SIF_OUT_PLANE[e];
      if (!at && !plane && unequal) { done("unknown plane"); continue; }
      const beside = model.filter(l => l !== o.leg && !l.rigid && (l.from === r.node || l.to === r.node));
      const cut = (leg, name, extended = false) => {
        const ca = allowance.get(`${leg.from}>${leg.to}`) ?? 0;
        return [{ name: `${name} nominal`, extended, ...section(leg.od, leg.wall) }, ...(ca > 0 ? [{ name: `${name} corroded`, extended, ...section(leg.od, leg.wall - ca) }] : [])];
      };
      // Two further sections, fixed by topology and listed last so that no earlier closure changes:
      // rigid legs at the node, and the single leg that continues a lone neighbour at its far node.
      const stiff = joined.filter(l => l.rigid), far = joined.length === 1 ? (joined[0].from === r.node ? joined[0].to : joined[0].from) : null;
      const onward = far === null ? [] : model.filter(l => l !== joined[0] && l !== o.leg && (l.from === far || l.to === far));
      const beyond = onward.length === 1 ? onward : [];
      const sustained = r.quantity === "End S_L";
      const data = {
        reference: { force: scale(f.reference, 1e3), moment: scale(m.reference, 1e3) },
        calculated: { force: scale(f.calculated, 1e3), moment: scale(m.calculated, 1e3) },
        sections: [...cut(o.leg, "own"), ...beside.flatMap(l => cut(l, "adjacent")),
          ...stiff.flatMap(l => cut(l, "rigid adjacent", true)), ...beyond.flatMap(l => cut(l, "beyond adjacent", true))], frame: { axis, normal, bendStation: Boolean(at), plane: Boolean(plane) }, applied: applied.get(key(r)),
        printed: { iIn: s.SIF_IN_PLANE[e], iOut: s.SIF_OUT_PLANE[e], iT: d.SIF_TORSION[e], iA: d.SIF_AXIAL[e], pressurePa: sustained ? d.SLP[e]*1e3 : 0, sustained,
          bendingPa: s.BENDING_STRESS?.[e]*1e3, torsionPa: s.TORSION_STRESS?.[e]*1e3 },
        stressPa: { reference: r.reference[0]/MPA, calculated: r.calculated[0]/MPA },
      };
      const got = attributeEnd(data, limits);
      // Restricted to an unambiguous direct straight end. Sign follows the end
      // order in the printed actions. Never choose it by minimizing the error.
      if (got.cause === "unattributed" && got.basis === "adjacent nominal" && sustained &&
          pressure !== null && record === "direct" && !o.leg.bend && joined.length === 1 &&
          beside.length === 1 && ![o.leg, beside[0]].some(l => allowance.get(`${l.from}>${l.to}`) !== 0) &&
          r.node === (e === 1 ? o.leg.to : o.leg.from) &&
          sectionPressureMatch(data, o.leg, beside[0], pressure, e === 1 ? 1 : -1, limits)) {
        got.cause = "own section and pressure thrust";
      }
      if (got.cause === "unattributed" && got.basis === "rigid adjacent corroded" && sustained &&
          record === "direct" && !o.leg.bend && !o.leg.rigid && e === 1 && r.node === o.leg.to &&
          joined.length === 1 && rigidPressureMatch(input, c, data, o.leg, joined[0], allowance, limits)) {
        got.cause = "own section and pressure thrust + unit factors";
      }
      // A derived plane that does not close the reference is not a proven plane.
      if (!got.basis && plane && unequal) got.cause = "unknown plane";
      if (got.basis) tally(q.basis, got.basis);
      if (got.rejected) q.rejected++;
      // Ends outside the target test the method: the proven rule should reproduce the calculation there.
      if (!big && got.basis) {
        q.check.ends++; if (got.cause === "actions") q.check.reproduced++;
        const b = q.checkBasis[got.basis] ??= { ends: 0, reproduced: 0 }; b.ends++; if (got.cause === "actions") b.reproduced++;
      }
      done(got.cause);
      if (target && got.basis) q.rows.push(got);
    }
  }
  return result;
}

/** Adds studies and drops per-end rows. */
export function summarize(studies) {
  const out = {};
  for (const one of studies) for (const [name, q] of Object.entries(one)) {
    const t = out[name] ??= { ends: 0, above: 0, target: 0, causes: {}, referenceBasis: {}, rejectedByComponents: 0, check: { ends: 0, reproduced: 0 }, checkBasis: {}, records: { all: {}, target: {} }, rows: [] };
    for (const k of ["ends", "above", "target"]) t[k] += q[k];
    for (const [k, v] of Object.entries(q.causes)) t.causes[k] = (t.causes[k] ?? 0) + v;
    for (const [k, v] of Object.entries(q.basis)) t.referenceBasis[k] = (t.referenceBasis[k] ?? 0) + v;
    t.check.ends += q.check.ends; t.check.reproduced += q.check.reproduced; t.rejectedByComponents += q.rejected ?? 0;
    for (const [k, v] of Object.entries(q.checkBasis ?? {})) { const b = t.checkBasis[k] ??= { ends: 0, reproduced: 0 }; b.ends += v.ends; b.reproduced += v.reproduced; }
    for (const part of ["all", "target"]) for (const [k, v] of Object.entries(q.records?.[part] ?? {})) t.records[part][k] = (t.records[part][k] ?? 0) + v;
    t.rows.push(...q.rows);
  }
  for (const t of Object.values(out)) {
    const groups = {};
    for (const r of t.rows) (groups[r.cause] ??= []).push(r);
    t.partsMpa = Object.fromEntries(Object.entries(groups).map(([cause, rows]) => [cause,
      { action: magnitudes(rows.map(r => r.actionMpa)), recovery: magnitudes(rows.map(r => r.recoveryMpa)) }]));
    delete t.rows;
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (!paths.length || paths.length % 2) { console.error("Usage: stress-attribution.mjs INPUT.xml OUTPUT.xml [INPUT.xml OUTPUT.xml ...]"); process.exit(1); }
  const wasm = await import("../../web/src/wasm/piping_wasm.js");
  wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const studies = [];
  let withheld = 0;
  for (let i = 0; i < paths.length; i += 2) {
    try {
      const [input, output] = [paths[i], paths[i + 1]].map(p => readFileSync(p, "utf8"));
      const r = JSON.parse(wasm.compare_caesar_exports(input, output, true));
      if (r.status !== "ok") throw Error("Replay withheld");
      studies.push(study(input, output, r.data));
    } catch { withheld++; } // messages could name nodes
  }
  const perPair = studies.map(s => Object.fromEntries(Object.entries(summarize([s])).map(([k, v]) => [k, { target: v.target, causes: v.causes }])));
  console.log(JSON.stringify({ signOff: false, limits: LIMITS, pairs: studies.length, withheld, total: summarize(studies), perPair },
    (_, v) => typeof v === "number" ? +v.toPrecision(5) : v, 1));
}
