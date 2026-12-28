// Independent audit of the expansion range printed by a CAESAR II export.
// Uses signed end actions of the two source cases, statics and printed factors only.
// Stabileo results are optional, and nothing here is fitted. Keep both exports local.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const CASES = { operating: "CASE 2 (OPE) W+T1+P1", sustained: "CASE 8 (SUS) W+P1", expansion: "CASE 9 (EXP) L9=L2-L8" };

export const add = (a, b) => a.map((v, i) => v + b[i]);
export const sub = (a, b) => a.map((v, i) => v - b[i]);
export const scale = (a, s) => a.map(v => v * s);
export const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
export const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
export const norm = a => Math.hypot(...a);
const unit = a => scale(a, 1 / norm(a));
const BLANK = -1.0101, MID = -2.0202;
const near = (a, b) => Math.abs(a - b) < 1e-4;

function attrs(text) {
  return Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
}

/** Element rows of one report and case, keyed by directed node pair. */
export function elements(output, report, loadCase) {
  const block = [...output.matchAll(new RegExp(`<${report}\\s([^>]*)>([\\s\\S]*?)</${report}>`, "g"))]
    .filter(m => attrs(m[1]).LOADCASE === loadCase);
  if (block.length !== 1) throw Error("Missing or ambiguous report");
  const rows = new Map();
  for (const [, head, body] of block[0][2].matchAll(/<ELEMENT\s([^>]*)>([\s\S]*?)<\/ELEMENT>/g)) {
    const h = attrs(head), from = Number(h.FROM_NODE), to = Number(h.TO_NODE), key = `${from}>${to}`;
    if (rows.has(key)) throw Error("Duplicate element");
    const row = { from, to };
    if (report === "GLOBAL_FORCE_REPORT") {
      const u = attrs(body.match(/<UNITS\s[^>]*>/)?.[0] ?? "");
      if (u.FORCE?.trim() !== "N." || u.MOMENT?.trim() !== "N.m.") throw Error("Unsupported units");
      for (const [name, tag, p] of [["force", "FORCES", "F"], ["moment", "MOMENTS", "M"]]) {
        const part = body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? "";
        row[name] = ["FROM", "TO"].map(end => {
          const a = attrs(part.match(new RegExp(`<${end}\\s[^>]*>`))?.[0] ?? "");
          const v = ["X", "Y", "Z"].map(axis => Number(a[p + axis]));
          if (!v.every(Number.isFinite)) throw Error("Invalid end action");
          return v;
        });
      }
    } else {
      const units = h.STRESS_UNITS?.trim();
      if (units !== "KPa" && units !== "N./sq.mm.") throw Error("Unsupported units");
      for (const m of body.matchAll(/<(\w+) FROM="([^"]*)" TO="([^"]*)"/g)) {
        // Keep the audit's kPa convention. Factors and ratios are dimensionless.
        const stress = /(?:_STRESS|_ALLOW)$/.test(m[1]) ||
          ["SLP", "SL", "F_A", "MAX_STRESS_INTENSITY", "HOOP_IN_PLANE", "HOOP_OUT_PLANE", "RING_BEND", "ROPING"].includes(m[1]);
        const factor = stress && units === "N./sq.mm." ? 1000 : 1;
        row[m[1]] = [Number(m[2]) * factor, Number(m[3]) * factor];
      }
    }
    rows.set(key, row);
  }
  if (!rows.size) throw Error("No elements");
  return rows;
}

/** Input legs with bend geometry in metres. Blank section fields inherit the previous leg. */
export function legs(input) {
  const label = name => attrs(input.match(new RegExp(`<${name}\\s[^>]*>`))?.[0] ?? "").LABEL?.trim();
  if (!["LENGTH", "DIAMETER", "THICKNESS"].every(k => label(k) === "mm.")) throw Error("Unsupported units");
  const out = [];
  let od, wall;
  for (const [, head, body = ""] of input.matchAll(/<PIPINGELEMENT\s([^>]*?)(?:\/>|>([\s\S]*?)<\/PIPINGELEMENT>)/g)) {
    const a = attrs(head), value = k => near(Number(a[k]), BLANK) ? null : Number(a[k]);
    od = value("DIAMETER") ?? od; wall = value("WALL_THICK") ?? wall;
    const b = body.match(/<BEND\s[^>]*>/), bend = b && attrs(b[0]);
    out.push({ from: Number(a.FROM_NODE), to: Number(a.TO_NODE), od: od/1e3, wall: wall/1e3,
      delta: ["DELTA_X", "DELTA_Y", "DELTA_Z"].map(k => (value(k) ?? 0)/1e3),
      rigid: /<RIGID\s/.test(body), bend: bend && {
        radius: Number(bend.RADIUS)/1e3,
        stations: [1, 2, 3].map(i => ({ node: Number(bend["NODE"+i]), angle: Number(bend["ANGLE"+i]) })).filter(s => s.node > 0),
      } });
  }
  if (!out.length) throw Error("No input legs");
  // Deltas join tangent intersections. A leg leaving a bend physically starts at its far tangent.
  for (const leg of out) {
    const before = out.filter(b => b.bend && b.to === leg.from);
    leg.start = [0, 0, 0];
    if (before.length === 1) {
      const u = unit(before[0].delta), v = unit(leg.delta), angle = Math.atan2(norm(cross(u, v)), dot(u, v));
      leg.start = scale(v, before[0].bend.radius*Math.tan(angle/2));
    }
    leg.span = sub(leg.delta, leg.start);
  }
  return out;
}

export const section = (od, wall) => {
  const id = od - 2*wall;
  return { z: Math.PI*(od**4 - id**4)/(32*od), area: Math.PI*(od*od - id*id)/4 };
};

/** Range action on each end. The end convention is force and moment acting ON the element. */
export function range(a, b) {
  if (a.size !== b.size) throw Error("Different element coverage");
  return new Map([...a].map(([key, p]) => {
    const q = b.get(key);
    if (!q) throw Error("Different element coverage");
    return [key, { from: p.from, to: p.to, force: p.force.map((v, i) => sub(v, q.force[i])),
      moment: p.moment.map((v, i) => sub(v, q.moment[i])) }];
  }));
}

/** Action on the far cut of an unloaded body, given the action on its near end and the arm. */
export const transfer = (force, moment, arm) => ({ force: scale(force, -1), moment: add(scale(moment, -1), cross(arm, force)) });

/** Bend points from the leg start: near tangent, stations and far tangent. */
export function bendPath(leg, next) {
  const along = unit(leg.delta), out = unit(next.delta), n = cross(along, out);
  if (norm(n) < 1e-6) throw Error("Degenerate bend");
  const angle = Math.atan2(norm(n), dot(along, out)), r = leg.bend.radius;
  const tangent = norm(leg.span) - r*Math.tan(angle/2), normal = unit(n), inward = cross(normal, along);
  if (tangent < -1e-6) throw Error("Bend longer than leg");
  const at = t => ({ arm: add(scale(along, tangent + r*Math.sin(t)), scale(inward, r*(1-Math.cos(t)))),
    axis: add(scale(along, Math.cos(t)), scale(inward, Math.sin(t))) });
  return { angle, normal, at };
}

/** Displacement stress range with factors on each plane. SI in, Pa out. */
export function expansionStress({ moment, axis, normal, iIn, iOut, iT = 1, axialPa = 0, z }) {
  const mi = dot(moment, normal), mo = dot(moment, cross(axis, normal)), mt = dot(moment, axis);
  const bending = Math.hypot(iIn*mi, iOut*mo)/z, torsion = iT*Math.abs(mt)/(2*z);
  return { mi, mo, mt, bending, torsion, code: Math.hypot(Math.abs(axialPa) + bending, 2*torsion) };
}

export function stats(values) {
  return { count: values.length, peak: values.length ? Math.max(...values) : null,
    rms: values.length ? Math.sqrt(values.reduce((s, v) => s + v*v, 0)/values.length) : null };
}

/** Reference-only audit. Returned `bends` and `ends` hold identifiers and must stay local. */
export function audit(input, output, { operating, sustained, expansion } = CASES) {
  const model = legs(input);
  const act = range(elements(output, "GLOBAL_FORCE_REPORT", operating), elements(output, "GLOBAL_FORCE_REPORT", sustained));
  const stress = elements(output, "STRESS_REPORT", expansion), detail = elements(output, "COMPONENT_STRESS_REPORT", expansion);
  const forceGap = [], momentGap = [], ends = [], bends = [], owner = new Map();
  for (const leg of model) {
    if (!leg.bend) { owner.set(`${leg.from}>${leg.to}`, { leg }); continue; }
    const next = model.filter(n => n.from === leg.to);
    if (next.length !== 1) { owner.set(`${leg.from}>${leg.to}`, { leg }); continue; }
    const path = bendPath(leg, next[0]);
    const stations = leg.bend.stations.map(s => ({ node: s.node, angle: near(s.angle, MID) ? path.angle/2 : s.angle*Math.PI/180 }))
      .concat({ node: leg.to, angle: path.angle }).sort((a, b) => a.angle - b.angle);
    let from = leg.from;
    for (const s of stations) { owner.set(`${from}>${s.node}`, { leg, path }); from = s.node; }
    bends.push({ leg, path, stations });
  }
  for (const [key, a] of act) {
    forceGap.push(norm(add(...a.force)));
    const o = owner.get(key);
    if (o && !o.path) momentGap.push(norm(sub(a.moment[1], transfer(a.force[0], a.moment[0], o.leg.span).moment)));
    const s = stress.get(key), d = detail.get(key);
    if (!s || !d || !o || o.leg.rigid) continue;
    const { z, area } = section(o.leg.od, o.leg.wall);
    for (const e of [0, 1]) {
      if (!(s.CODE_STRESS[e] > 0)) continue;
      const station = o.path && (e ? a.to : a.from);
      const st = o.path && bends.find(b => b.leg === o.leg).stations.find(x => x.node === station);
      const axis = st ? o.path.at(st.angle).axis : unit(o.leg.delta);
      const unitSif = s.SIF_IN_PLANE[e] === 1 && s.SIF_OUT_PLANE[e] === 1;
      const normal = o.path?.normal ?? unit(cross(axis, Math.abs(axis[1]) < 0.9 ? [0,1,0] : [1,0,0]));
      const planeKnown = Boolean(o.path) || unitSif || s.SIF_IN_PLANE[e] === s.SIF_OUT_PLANE[e];
      const calc = expansionStress({ moment: a.moment[e], axis, normal, iIn: s.SIF_IN_PLANE[e], iOut: s.SIF_OUT_PLANE[e],
        iT: d.SIF_TORSION[e], axialPa: d.F_A[e]*1e3, z });
      const plain = expansionStress({ moment: a.moment[e], axis, normal, iIn: 1, iOut: 1, axialPa: dot(a.force[e], axis)/area, z });
      // A diameter change can print its far end with the section of the next leg.
      const beside = model.filter(l => l !== o.leg && (e ? l.from === a.to : l.to === a.from));
      const other = !o.path && !unitSif && beside.length === 1 ? section(beside[0].od, beside[0].wall).z : z;
      const otherCode = Math.abs(other/z - 1) > 0.001 ? expansionStress({ moment: a.moment[e], axis, normal, iIn: s.SIF_IN_PLANE[e],
        iOut: s.SIF_OUT_PLANE[e], iT: d.SIF_TORSION[e], axialPa: d.F_A[e]*1e3, z: other }).code : null;
      ends.push({ key, otherCode, from: a.from, to: a.to, end: e, planeKnown, bend: Boolean(o.path), unitSif, z, calc, plain,
        iIn: s.SIF_IN_PLANE[e], iOut: s.SIF_OUT_PLANE[e], iT: d.SIF_TORSION[e], iA: d.SIF_AXIAL[e],
        printed: { code: s.CODE_STRESS[e]*1e3, bending: s.BENDING_STRESS[e]*1e3, torsion: Math.abs(s.TORSION_STRESS[e])*1e3,
          axial: d.F_A[e]*1e3 }, axialFromForce: dot(a.force[e], axis)/area });
    }
  }
  // Every bend: cut at the near tangent using ONLY the start of its leg and bend factors.
  for (const b of bends) {
    const first = `${b.leg.from}>${b.stations[0].node}`, a = act.get(first), s = stress.get(first), d = detail.get(first);
    if (!a || !s || !d || b.leg.rigid) continue;
    const at = b.path.at(0), moment = transfer(a.force[0], a.moment[0], at.arm).moment, { z } = section(b.leg.od, b.leg.wall);
    b.moment = moment;
    const last = b.stations.at(-1);
    const farKey = `${b.stations.at(-2)?.node ?? b.leg.from}>${last.node}`, far = act.get(farKey);
    if (far) b.farGap = norm(sub(far.moment[1], transfer(a.force[0], a.moment[0], b.path.at(last.angle).arm).moment));
    b.hasNear = Math.abs(b.stations[0].angle) < 1e-9;
    b.near = expansionStress({ moment, axis: at.axis, normal: b.path.normal, iIn: s.SIF_IN_PLANE[1], iOut: s.SIF_OUT_PLANE[1],
      iT: d.SIF_TORSION[1], axialPa: d.F_A[0]*1e3, z });
    b.factors = [s.SIF_IN_PLANE[1], s.SIF_OUT_PLANE[1]];
    if (b.hasNear) b.printedNear = s.CODE_STRESS[1]*1e3;
  }
  return { model, act, ends, bends, forceGap, momentGap };
}

/** Output elements along a directed run. Null when the path is absent or ambiguous. */
export function runElements(act, from, to) {
  const out = new Map();
  for (const [key, a] of act) out.set(a.from, [...(out.get(a.from) ?? []), [key, a.to]]);
  const found = [];
  const walk = (node, path, seen) => {
    if (node === to) { found.push(path); return; }
    if (path.length > 5) return;
    for (const [key, next] of out.get(node) ?? []) if (!seen.has(next)) walk(next, [...path, key], new Set([...seen, next]));
  };
  walk(from, [], new Set([from]));
  return found.length === 1 ? found[0] : null;
}

const MPA = 1e-6, KNM = 1e-3;

/** Attribute each run's error to factors and actions, using the reference actions only. */
export function attribute(audited, report, expansion = CASES.expansion) {
  const found = report.cases.filter(c => c.name === expansion);
  if (found.length !== 1) throw Error("Missing or ambiguous case");
  const rows = found[0].rows, key = r => `${r.node}>${r.to}`;
  const sif = new Map(rows.filter(r => r.quantity === "SIF").map(r => [key(r), r]));
  const runs = rows.filter(r => r.quantity === "S_E").map(r => {
    const path = runElements(audited.act, r.node, r.to), f = sif.get(key(r));
    const ends = path ? audited.ends.filter(e => path.includes(e.key)) : [];
    const cuts = path ? audited.bends.filter(b => b.near && path.includes(`${b.leg.from}>${b.stations[0].node}`)) : [];
    if (!ends.length) return { reference: r.reference[0], calculated: r.calculated[0], audited: false };
    const top = ends.reduce((a, b) => b.printed.code > a.printed.code ? b : a);
    const unitCode = Math.max(...ends.map(e => e.plain.code))*MPA;
    return { audited: true, reference: r.reference[0], calculated: r.calculated[0], error: r.calculated[0] - r.reference[0],
      maxSif: f ? [f.reference[0], f.calculated[0]] : null, governingFactors: [top.iIn, top.iOut],
      momentsKnm: { inPlane: Math.abs(top.calc.mi)*KNM, outOfPlane: Math.abs(top.calc.mo)*KNM, torsion: Math.abs(top.calc.mt)*KNM },
      planeKnown: top.planeKnown, referenceWithUnitFactors: unitCode, bend: top.bend,
      nearTangent: cuts.length ? Math.max(...cuts.map(b => b.near.code))*MPA : null,
      // A calculated maximum of one fixes both planes. Any other maximum does not.
      split: f && f.calculated[0] === 1 ? { factors: unitCode - r.reference[0], actions: r.calculated[0] - unitCode } : null };
  });
  const ok = runs.filter(r => r.audited);
  const same = ok.filter(r => r.maxSif && Math.abs(r.maxSif[1]/r.maxSif[0] - 1) < 0.001);
  const ratios = same.filter(r => r.reference >= 20).map(r => r.calculated/r.reference).sort((a, b) => a - b);
  const ranked = [...ok].sort((a, b) => Math.abs(b.error) - Math.abs(a.error));
  return { runs: runs.length, audited: ok.length,
    notAudited: stats(runs.filter(r => !r.audited).map(r => Math.abs(r.calculated - r.reference))), error: stats(ok.map(r => Math.abs(r.error))),
    equalMaxSif: { ...stats(same.map(r => Math.abs(r.error))),
      ratioAbove20Mpa: { count: ratios.length, min: ratios[0], median: ratios[ratios.length >> 1], max: ratios.at(-1) } },
    differentMaxSif: stats(ok.filter(r => !same.includes(r)).map(r => Math.abs(r.error))),
    maximaRaisedByNearTangent: ok.filter(r => r.nearTangent > r.reference + 0.001).length,
    largest: ranked.slice(0, 5) };
}

/** Counts and maxima only: no names, node numbers or dimensions. */
export function summarize(a) {
  const gap = e => Math.abs(e.calc.code - e.printed.code)*MPA;
  const cut = a.bends.filter(b => b.near), held = cut.filter(b => b.hasNear);
  const unknown = a.ends.filter(e => !e.planeKnown);
  const changed = a.ends.filter(e => e.otherCode !== null && e.iIn === e.iOut);
  return {
    forceClosureN: stats(a.forceGap), straightMomentClosureNm: stats(a.momentGap),
    bendMomentClosureNm: stats(a.bends.filter(b => b.farGap !== undefined).map(b => b.farGap)),
    stressMpa: { unitFactors: stats(a.ends.filter(e => e.unitSif).map(gap)),
      bends: stats(a.ends.filter(e => e.bend && !e.unitSif).map(gap)) },
    nearTangentHoldoutMpa: stats(held.map(b => Math.abs(b.near.code - b.printedNear)*MPA)),
    nearTangentsNotPrinted: cut.length - held.length,
    unknownPlane: { count: unknown.length, bracketed: unknown.filter(e => {
      const m = Math.hypot(e.calc.mi, e.calc.mo)/e.z, i = [e.iIn, e.iOut].sort((x, y) => x - y);
      return e.printed.bending >= m*i[0]*(1-1e-5) && e.printed.bending <= m*i[1]*(1+1e-5);
    }).length },
    diameterChange: changed.map(e => ({ ownSectionMpa: gap(e), adjacentSectionMpa: Math.abs(e.otherCode - e.printed.code)*MPA })),
  };
}

const compare = (input, output, bilinear) => new Promise((resolve, reject) => {
  const w = new Worker(new URL(import.meta.url), { workerData: { endActions: true, input, output, bilinear } });
  w.once("message", m => m.data ? resolve(m.data) : reject(Error("Replay withheld")));
  w.once("error", reject);
});

export async function study(input, output) {
  const a = audit(input, output);
  const [k1, bilinear] = await Promise.all([false, true].map(b => compare(input, output, b)));
  return { signOff: false, reference: summarize(a), k1: attribute(a, k1), bilinear: attribute(a, bilinear) };
}

if (!isMainThread && workerData?.endActions) {
  const wasm = await import("../../web/src/wasm/piping_wasm.js");
  wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const r = JSON.parse(wasm.compare_caesar_exports(workerData.input, workerData.output, workerData.bilinear));
  parentPort.postMessage({ data: r.status === "ok" ? r.data : null });
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await study(readFileSync(process.argv[2], "utf8"), readFileSync(process.argv[3], "utf8"));
    console.log(JSON.stringify(result, (_, v) => typeof v === "number" ? +v.toPrecision(6) : v, 1));
  } catch {
    console.error("End-action audit withheld. Check the exports, units and case names."); // messages could name nodes
    process.exitCode = 1;
  }
}
