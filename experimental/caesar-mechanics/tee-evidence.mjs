// What a CAESAR II export pair says about its own tees, before any Stabileo solve.
// SIF and flexibility are tested separately, using only the reference's input geometry,
// end moments, rotations and stresses. No Stabileo result enters the classification.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DEG = Math.PI / 180;
const add = (a, b, s = 1) => a.map((v, i) => v + s * b[i]);
const mul = (a, s) => a.map((v) => v * s);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = (a) => Math.hypot(...a);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Elements and attributes only, which is all these exports use. */
export function parseXml(text) {
  const root = { name: "", attrs: {}, children: [] }, stack = [root];
  const clean = text.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, "");
  for (const [, close, name, body, self] of clean.matchAll(/<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g)) {
    if (close) {
      if (stack.length < 2 || stack.pop().name !== name) throw Error("Malformed XML.");
      continue;
    }
    const attrs = Object.fromEntries([...body.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], m[2] ?? m[3]]));
    const node = { name, attrs, children: [] };
    stack.at(-1).children.push(node);
    if (!self) stack.push(node);
  }
  if (stack.length !== 1) throw Error("Malformed XML.");
  return root.children[0];
}
const kids = (n, name) => (n?.children ?? []).filter((c) => c.name === name);
const kid = (n, name) => kids(n, name)[0];
const BLANK = -1.0101;
const value = (n, key) => {
  const raw = n?.attrs[key];
  const v = raw == null || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(v) && Math.abs(v - BLANK) > 1e-4 ? v : null;
};
const required = (n, key) => {
  const v = value(n, key);
  if (v === null) throw Error(`Missing ${key}.`);
  return v;
};
const model = (text, type) => {
  const root = parseXml(text);
  if (root?.name !== "CAESARII" || root.attrs.XML_TYPE !== type) throw Error(`Expected a CAESAR II ${type} export.`);
  return kid(root, "PIPINGMODEL");
};

/** Straight geometry in SI. Blank section fields repeat the previous element. */
export function readInput(text) {
  const m = model(text, "Input"), units = kid(m, "UNITS");
  const length = 0.0254 / required(kid(units, "LENGTH"), "FACTOR");
  const modulus = 6894.757293168 / required(kid(units, "EMOD"), "FACTOR");
  let od = null, wall = null, e = null;
  const elements = kids(m, "PIPINGELEMENT").map((x) => {
    od = value(x, "DIAMETER") ?? od; wall = value(x, "WALL_THICK") ?? wall; e = value(x, "MODULUS") ?? e;
    if (!(od > 0 && wall > 0 && e > 0)) throw Error("Missing section or modulus.");
    const bend = kid(x, "BEND");
    return {
      from: required(x, "FROM_NODE"), to: required(x, "TO_NODE"),
      delta: ["X", "Y", "Z"].map((k) => (value(x, `DELTA_${k}`) ?? 0) * length),
      od: od * length, wall: wall * length, modulus: e * modulus, poisson: value(x, "POISSONS") ?? 0.292,
      bendRadius: bend ? (value(bend, "RADIUS") ?? NaN) * length : null,
      plain: !["BEND", "RIGID", "EXPANSIONJOINT", "REDUCER"].some((k) => kid(x, k)),
    };
  });
  return {
    elements,
    declaredIntersections: value(m, "NUMISECT"),
    sifRecords: kids(m, "PIPINGELEMENT").flatMap((x) => kids(x, "SIF")).filter((s) => value(s, "NODE")).length,
  };
}

const ends = (x, name, keys, scale) => ["FROM", "TO"].map((end) =>
  keys.map((k) => required(kid(kid(x, name), end), k) * scale));
const pair = (x, name) => ["FROM", "TO"].map((end) => required(kid(x, name), end));

export function readOutput(text) {
  const m = model(text, "Output"), cases = new Map();
  const put = (report, key, data) => {
    const label = report.attrs.LOADCASE;
    if (!cases.has(label)) cases.set(label, { label, kind: /\((\w+)\)/.exec(label)?.[1] ?? "" });
    const c = cases.get(label);
    // The comparison harness keeps the first of repeated reports too.
    if (c[key]) c.repeated = true;
    else c[key] = data;
  };
  for (const r of kids(m, "DISPLACEMENT_REPORT")) put(r, "rotations", new Map(kids(r, "NODE").map((n) => [
    required(n, "NUMBER"), ["RX", "RY", "RZ"].map((k) => required(kid(n, "ROTATIONS"), k) * DEG)])));
  for (const r of kids(m, "GLOBAL_FORCE_REPORT")) put(r, "actions", kids(r, "ELEMENT").map((x) => {
    const u = kid(x, "UNITS");
    return {
      from: required(x, "FROM_NODE"), to: required(x, "TO_NODE"),
      forces: ends(x, "FORCES", ["FX", "FY", "FZ"], 4.4482216 / required(u, "FORCE_CNVCON")),
      moments: ends(x, "MOMENTS", ["MX", "MY", "MZ"], 0.1129848 / required(u, "MOMENT_CNVCON")),
    };
  }));
  for (const r of kids(m, "STRESS_REPORT")) put(r, "stresses", kids(r, "ELEMENT").map((x) => {
    const pa = 6894.757293168 / required(x, "STRESS_CNVCON");
    return {
      from: required(x, "FROM_NODE"), to: required(x, "TO_NODE"),
      bending: mul(pair(x, "BENDING_STRESS"), pa), code: mul(pair(x, "CODE_STRESS"), pa),
      inPlane: pair(x, "SIF_IN_PLANE"), outPlane: pair(x, "SIF_OUT_PLANE"),
    };
  }));
  return [...cases.values()];
}

const only = (rows, e) => {
  const found = rows.filter((r) => (r.from === e.from && r.to === e.to) || (r.from === e.to && r.to === e.from));
  if (found.length !== 1) throw Error("Missing or ambiguous element record.");
  return [found[0], found[0].from === e.from];
};
const oriented = (values, same) => (same ? values : [values[1], values[0]]);

/** Weight, and any other load along the pipe, cancels in a difference of two cases. */
export function difference(a, b) {
  return {
    label: "difference", kind: "DIFF",
    rotations: new Map([...a.rotations].map(([n, r]) => {
      if (!b.rotations.has(n)) throw Error("Cases have different stations.");
      return [n, add(r, b.rotations.get(n), -1)];
    })),
    actions: a.actions.flatMap((x) => {
      let y, same;
      try { [y, same] = only(b.actions, x); } catch { return []; }
      const minus = (p, q) => p.map((v, i) => add(v, oriented(q, same)[i], -1));
      return [{ ...x, forces: minus(x.forces, y.forces), moments: minus(x.moments, y.moments) }];
    }),
    printed: a.printed && b.printed ? a.printed + b.printed : 2,
  };
}

const section = (e) => {
  const inner = e.od - 2 * e.wall, I = Math.PI * (e.od ** 4 - inner ** 4) / 64;
  return { I, Z: 2 * I / e.od, A: Math.PI * (e.od ** 2 - inner ** 2) / 4 };
};

/** Straight length: a bend at FROM consumes its tangent of this element. */
function straight(elements, e) {
  const L = norm(e.delta), before = elements.filter((x) => x !== e && x.to === e.from && x.bendRadius !== null);
  if (!before.length) return L;
  if (before.length > 1) return NaN;
  const turn = Math.acos(Math.max(-1, Math.min(1, dot(before[0].delta, e.delta) / (norm(before[0].delta) * L))));
  return L - before[0].bendRadius * Math.tan(turn / 2);
}

/**
 * Rotation closure of a straight pipe. Beam theory turns the printed end moments into the relative
 * end rotation. Anything left over is local flexibility at an end of the element.
 */
export function closure(elements, e, state, L = straight(elements, e)) {
  const { I } = section(e), axis = mul(e.delta, 1 / norm(e.delta));
  const [row, same] = only(state.actions, e);
  const [a, b] = oriented(row.moments, same);
  const [ra, rb] = [e.from, e.to].map((n) => state.rotations.get(n));
  if (!ra || !rb || !(L > 0)) throw Error("Missing station.");
  const mean = mul(add(b, a, -1), 0.5); // printed moments act on the element ends
  const twist = mul(axis, dot(mean, axis)), EI = e.modulus * I;
  const predicted = add(mul(add(mean, twist, -1), L / EI), mul(twist, (L * (1 + e.poisson)) / EI));
  const observed = add(rb, ra, -1);
  // Four or two printed rotations, each rounded to 1e-6 degree.
  const rounding = Math.sqrt(3) * (state.printed ?? 1) * 1e-6 * DEG;
  return { predicted, observed, residual: add(observed, predicted, -1), rounding, EI, mean };
}

/** Stress from given indices [axial, in-plane, out-of-plane, torsion], B31.3 form with |axial| + bending. */
export function codeStress([ia, ii, io, it], { axial, inPlane, outPlane, torsion }, { A, Z }) {
  const bending = Math.abs(ia * axial / A) + Math.hypot(ii * inPlane, io * outPlane) / Z;
  return Math.hypot(bending, it * torsion / Z);
}

/** Legs of each 90° three-way junction. The labels are ordinals, never source node numbers. */
export function tees(elements) {
  const at = new Map();
  for (const e of elements) for (const n of [e.from, e.to]) at.set(n, [...(at.get(n) ?? []), e]);
  const out = [];
  for (const [node, legs] of at) {
    if (legs.length !== 3) continue;
    const away = legs.map((e) => mul(e.delta, (e.from === node ? 1 : -1) / norm(e.delta)));
    const run = [[0, 1, 2], [0, 2, 1], [1, 2, 0]].find(([i, j]) => dot(away[i], away[j]) < -0.999);
    if (!run || Math.abs(dot(away[run[0]], away[run[2]])) > 0.01) continue;
    const [r, b] = [away[run[0]], away[run[2]]], normal = cross(r, b);
    out.push({ node, legs: run.map((k, i) => ({ element: legs[k], role: i === 2 ? "branch" : "run", axis: i === 2 ? b : r, out: i === 2 ? r : b, normal })) });
  }
  return out;
}

export function resultants(leg, node, state) {
  const [row, same] = only(state.actions, leg.element), end = leg.element.from === node ? 0 : 1;
  const M = oriented(row.moments, same)[end], F = oriented(row.forces, same)[end];
  return { axial: dot(F, leg.axis), inPlane: dot(M, leg.normal), outPlane: dot(M, leg.out), torsion: dot(M, leg.axis) };
}

/**
 * In the available exports with declared intersections, each junction prints a short element to a branch
 * node that is absent from the input. The branch pipe then starts there, half a run diameter out.
 * Observed in exports, not taken from CAESAR II documentation.
 */
export function surfaceStub(elements, tee, state) {
  const known = new Set(elements.flatMap((e) => [e.from, e.to])), { node, legs } = tee;
  const branch = legs[2].element, far = branch.from === node ? branch.to : branch.from;
  const generated = state.actions.filter((r) => r.from === node || r.to === node)
    .map((r) => (r.from === node ? r.to : r.from)).filter((n) => !known.has(n));
  // Bends generate nodes too. The stub lies on the branch side and is not on a run leg with a bend.
  const reaches = generated.filter((n) => state.actions.some((r) =>
    (r.from === n && r.to === far) || (r.to === n && r.from === far)));
  if (reaches.length === 1) {
    const moved = { ...branch, from: branch.from === node ? reaches[0] : branch.from, to: branch.to === node ? reaches[0] : branch.to };
    return { element: moved, length: norm(branch.delta) - legs[0].element.od / 2 };
  }
  return generated.length ? "unresolved" : null;
}

/**
 * Classify each tee leg. `rigid` needs a residual inside a band set by printed digits and by the worst
 * closure of plain pipes away from tees. Too little moment, or no control, is inconclusive.
 */
export function investigate(input, state) {
  const { elements } = input, joints = tees(elements), nodes = new Set(joints.map((t) => t.node));
  const attempt = (e) => { try { return closure(elements, e, state); } catch { return null; } };
  const strong = (c) => c && norm(c.predicted) > 100 * c.rounding;
  const controls = elements.filter((e) => e.plain && !nodes.has(e.from) && !nodes.has(e.to)).map(attempt).filter(strong)
    .map((c) => norm(c.residual) / norm(c.predicted));
  const worst = controls.length ? Math.max(...controls) : null;
  const usable = worst !== null && worst < 0.01;
  return {
    repeatedReports: Boolean(state.repeated),
    declaredIntersections: input.declaredIntersections, sifRecords: input.sifRecords,
    controls: { count: controls.length, worstRelativeClosure: worst, usable },
    tees: joints.map((t, i) => ({
      tee: i + 1,
      legs: t.legs.map((leg) => {
        const { element: e, role } = leg, res = { role };
        let c = e.plain ? attempt(e) : null;
        if (role === "branch") {
          const stub = surfaceStub(elements, t, state);
          res.surfaceStub = stub === null ? "absent" : stub === "unresolved" ? stub : "present";
          if (stub?.element && e.plain) {
            try { c = closure(elements, stub.element, state, stub.length); } catch { c = null; }
          }
        }
        if (!usable || !strong(c)) res.flexibility = "inconclusive";
        else {
          const extra = norm(c.residual), band = 2 * c.rounding + 2 * worst * norm(c.predicted);
          // Another tee at the far end shares this residual, so it cannot be assigned to one joint.
          res.sharedWithAnotherTee = [e.from, e.to].every((n) => nodes.has(n));
          res.residualOverPipeRotation = extra / norm(c.predicted);
          res.flexibility = extra <= band ? "rigid" : "flexible";
          res.addedK = extra * c.EI / (norm(c.mean) * e.od);
          res.detectableK = band * c.EI / (norm(c.mean) * e.od);
        }
        let found = null;
        try { found = state.stresses && [only(state.stresses, e), only(state.actions, e)]; } catch { res.unmatched = true; }
        if (found) {
          const [row, same] = found[0], end = (e.from === t.node) === same ? 0 : 1;
          const r = resultants(leg, t.node, state), { Z } = section(e), bare = Math.hypot(r.inPlane, r.outPlane) / Z;
          res.printedSif = [row.inPlane[end], row.outPlane[end]];
          // A SIF column of one only counts if the printed stress was also built with one.
          res.impliedSif = bare > 1e4 ? row.bending[end] / bare : null;
          // Closes to one when the plane assignment and the printed SIFs reproduce the printed stress.
          res.bendingOverPrintedSif = bare > 1e4
            ? row.bending[end] * Z / Math.hypot(res.printedSif[0] * r.inPlane, res.printedSif[1] * r.outPlane) : null;
          res.printedCodeMpa = row.code[end] / 1e6;
        }
        return res;
      }),
    })),
  };
}

/** Same reference actions, other indices: the stress change that needs no change of stiffness. */
export function indexOnly(input, state, teeIndex, legIndex, indices) {
  const t = tees(input.elements)[teeIndex], leg = t.legs[legIndex];
  return codeStress(indices, resultants(leg, t.node, state), section(leg.element)) / 1e6;
}

/** The expansion cases, or an operating minus sustained difference when there are none. */
export function states(cases) {
  const full = cases.filter((c) => c.rotations && c.actions);
  const exp = full.filter((c) => c.kind === "EXP");
  if (exp.length) return exp;
  const [ope, sus] = ["OPE", "SUS"].map((k) => full.find((c) => c.kind === k));
  return ope && sus ? [difference(ope, sus)] : [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input, output] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    const source = readInput(input);
    const cases = states(readOutput(output)).map((s, i) => ({ state: i + 1, kind: s.kind, ...investigate(source, s) }));
    if (!cases.length) throw Error("No usable cases.");
    console.log(JSON.stringify({ schema: "caesar-tee-evidence/1", signOff: false, cases }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v), 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node tee-evidence.mjs <CAESAR input XML> <CAESAR output XML>. The pair could not be read.");
    process.exitCode = 1;
  }
}
