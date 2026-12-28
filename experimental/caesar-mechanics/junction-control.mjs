// Does an untyped three-element junction of a CAESAR II export pair behave as a plain junction in the
// expansion cases? Unit stress factors, no added flexibility and no generated offset are tested apart,
// each against controls from the same pair. Only the reference input and output are read. No Stabileo
// result enters, so a comparison error cannot select the hypothesis.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { closure, difference, parseXml, readInput, readOutput, resultants, surfaceStub, tees } from "./tee-evidence.mjs";

const BLANK = -1.0101, PSI = 6894.757293168;
const norm = (a) => Math.hypot(...a);
const add = (a, b, s = 1) => a.map((v, i) => v + s * b[i]);
const kids = (n, name) => (n?.children ?? []).filter((c) => c.name === name);
const number = (n, key) => {
  const v = Number(n?.attrs[key]);
  return n?.attrs[key]?.trim() && Number.isFinite(v) && Math.abs(v - BLANK) > 1e-4 ? v : null;
};
const section = (e) => {
  const inner = e.od - 2 * e.wall, I = Math.PI * (e.od ** 4 - inner ** 4) / 64;
  return { Z: 2 * I / e.od, A: Math.PI * (e.od ** 2 - inner ** 2) / 4 };
};
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const spread = (values) => {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? { count: s.length, min: s[0], median: quantile(s, 0.5), p95: quantile(s, 0.95), max: s.at(-1) } : { count: 0 };
};

/** What the input declares at each node that carries a SIF record: a type, entered factors, a branch node. */
export function declarations(inputText) {
  const model = kids(parseXml(inputText), "PIPINGMODEL")[0], out = new Map();
  for (const x of kids(model, "PIPINGELEMENT")) for (const s of kids(x, "SIF")) {
    const node = number(s, "NODE");
    if (node === null) continue;
    out.set(node, {
      typed: number(s, "TYPE") !== null,
      entered: ["SIF_IN", "SIF_OUT", "SIF_TORSION", "SIF_AXIAL", "STRESSINDEX_Iin", "STRESSINDEX_Iout"].some((k) => number(s, k) !== null),
      branchNode: number(s, "BRANCHNODE") !== null,
    });
  }
  return out;
}

/** Torsion and axial stress per element end, which tee-evidence does not read. */
export function readStressParts(outputText) {
  const model = kids(parseXml(outputText), "PIPINGMODEL")[0], out = new Map();
  for (const r of kids(model, "STRESS_REPORT")) {
    if (out.has(r.attrs.LOADCASE)) continue;
    out.set(r.attrs.LOADCASE, kids(r, "ELEMENT").map((x) => {
      const pa = PSI / Number(x.attrs.STRESS_CNVCON);
      const two = (name) => ["FROM", "TO"].map((k) => Number(kids(x, name)[0]?.attrs[k]) * pa);
      return { from: Number(x.attrs.FROM_NODE), to: Number(x.attrs.TO_NODE), torsion: two("TORSION_STRESS"), axial: two("AXIAL_STRESS") };
    }));
  }
  return out;
}

/**
 * Expansion cases with the actions and rotations of the cases they combine. The exports print only
 * stresses for an expansion case, and its label names the combination, for example `L5=L2-L4`.
 */
export function expansionStates(cases, parts = new Map()) {
  const byNumber = new Map(cases.map((c) => [Number(/CASE\s+(\d+)/.exec(c.label)?.[1]), c]));
  const resolve = (n, depth = 0) => {
    const c = byNumber.get(n);
    if (!c || depth > 4) return null;
    if (c.rotations && c.actions) return { ...c, printed: 1 };
    const m = /L\d+\s*=\s*L(\d+)\s*-\s*L(\d+)\s*$/.exec(c.label);
    const [a, b] = m ? [resolve(Number(m[1]), depth + 1), resolve(Number(m[2]), depth + 1)] : [];
    return a && b ? difference(a, b) : null;
  };
  return cases.filter((c) => c.kind === "EXP" && c.stresses).flatMap((c) => {
    const base = resolve(Number(/CASE\s+(\d+)/.exec(c.label)?.[1]));
    return base ? [{ ...base, kind: "EXP", stresses: c.stresses, parts: parts.get(c.label) ?? null }] : [];
  });
}

const record = (rows, e) => {
  const found = (rows ?? []).filter((r) => (r.from === e.from && r.to === e.to) || (r.from === e.to && r.to === e.from));
  return found.length === 1 ? [found[0], found[0].from === e.from] : null;
};

/** Printed stress over the stress that unit factors give from the same case's end actions. */
export function factors(leg, node, state) {
  const e = leg.element, s = record(state.stresses, e), p = record(state.parts, e);
  if (!s) return null;
  const end = (e.from === node) === s[1] ? 0 : 1, r = resultants(leg, node, state), { Z } = section(e);
  const bare = Math.hypot(r.inPlane, r.outPlane) / Z, twist = Math.abs(r.torsion) / (2 * Z);
  const pEnd = p && ((e.from === node) === p[1] ? 0 : 1);
  return {
    printed: [s[0].inPlane[end], s[0].outPlane[end]],
    // Below 0.1 MPa the printed digits no longer resolve a factor.
    bending: bare > 1e5 ? s[0].bending[end] / bare : null,
    torsion: p && twist > 1e5 ? Math.abs(p[0].torsion[pEnd]) / twist : null,
    bareMpa: bare / 1e6,
  };
}

/** The three printed end actions must balance at one point, or a link or load is hidden there. */
export function balance(tee, state) {
  let F = [0, 0, 0], M = [0, 0, 0], scaleF = 0, scaleM = 0;
  for (const { element: e } of tee.legs) {
    const row = record(state.actions, e);
    if (!row) return null;
    const end = (e.from === tee.node) === row[1] ? 0 : 1;
    F = add(F, row[0].forces[end]); M = add(M, row[0].moments[end]);
    scaleF = Math.max(scaleF, norm(row[0].forces[end])); scaleM = Math.max(scaleM, norm(row[0].moments[end]));
  }
  return { force: scaleF ? norm(F) / scaleF : null, moment: scaleM ? norm(M) / scaleM : null };
}

/**
 * Plain pipes that the input alone marks as ordinary: no junction at either end, and every neighbour a
 * plain pipe of the same section. The choice never looks at an output value.
 */
export function controlPipes(elements) {
  const at = new Map();
  for (const e of elements) for (const n of [e.from, e.to]) at.set(n, [...(at.get(n) ?? []), e]);
  return elements.filter((e) => e.plain && [e.from, e.to].every((n) => {
    const here = at.get(n);
    return here.length <= 2 && here.every((x) => x.plain && x.od === e.od && x.wall === e.wall);
  }));
}

const closes = (elements, e, state, length) => {
  let c;
  try { c = length === undefined ? closure(elements, e, state) : closure(elements, e, state, length); } catch { return null; }
  if (!(norm(c.predicted) > 100 * c.rounding)) return null;
  return { relative: norm(c.residual) / norm(c.predicted), noise: 2 * c.rounding / norm(c.predicted), k: norm(c.residual) * c.EI / (norm(c.mean) * e.od), c };
};

/** One expansion state: the target junctions against null and positive controls of the same state. */
export function assess(input, declared, state) {
  const { elements } = input, joints = tees(elements), nodes = new Set(joints.map((t) => t.node));
  const plain = controlPipes(elements);
  const nullClosure = plain.map((e) => closes(elements, e, state)).filter(Boolean);
  const band = spread(nullClosure.map((c) => c.relative));
  const nullFactor = plain.flatMap((e) => {
    // Any plane pair gives the same resultant on a straight pipe.
    const leg = { element: e, axis: e.delta.map((v) => v / norm(e.delta)) }, s = record(state.stresses, e), a = record(state.actions, e);
    if (!s || !a) return [];
    return [0, 1].flatMap((end) => {
      const M = a[0].moments[end], along = M.reduce((q, v, i) => q + v * leg.axis[i], 0);
      const bare = Math.sqrt(Math.max(0, norm(M) ** 2 - along ** 2)) / section(e).Z;
      return bare > 1e5 ? [s[0].bending[a[1] === s[1] ? end : 1 - end] / bare] : [];
    });
  });
  const describe = (t) => {
    const d = declared.get(t.node);
    const stub = surfaceStub(elements, t, state);
    const legs = t.legs.map((leg) => {
      const e = leg.element, f = factors(leg, t.node, state);
      let c = e.plain ? closes(elements, e, state) : null;
      if (leg.role === "branch" && stub?.element && e.plain) c = closes(elements, stub.element, state, stub.length);
      const far = e.from === t.node ? e.to : e.from;
      return {
        role: leg.role, factor: f, closure: c && { relative: c.relative, noise: c.noise, k: c.k },
        // A residual shared with another junction cannot be assigned to this one.
        shared: nodes.has(far),
      };
    });
    return { declaredType: Boolean(d?.typed), enteredFactors: Boolean(d?.entered), stub: stub === null ? "absent" : stub === "unresolved" ? stub : "present", balance: balance(t, state), legs };
  };
  const all = joints.map(describe);
  return {
    nullControls: { pipes: plain.length, closure: band, bendingFactor: spread(nullFactor) },
    positiveControls: all.filter((j) => j.declaredType),
    targets: all.filter((j) => !j.declaredType),
  };
}

/**
 * Verdict per target over all states. `plain` needs every measurable leg end to print unit factors that
 * its stress confirms, no stub, balanced actions and closures inside the null band. A closure band is
 * usable only below 1%. Anything unmeasured stays unmeasured.
 */
export function verdict(assessments, tolerance = 2e-3) {
  const count = assessments[0]?.targets.length ?? 0;
  return Array.from({ length: count }, (_, i) => {
    const rows = assessments.map((a) => ({ j: a.targets[i], band: a.nullControls.closure }));
    const legs = rows.flatMap((r) => r.j.legs.map((leg) => ({ ...leg, band: r.band })));
    const measured = legs.filter((l) => l.factor?.bending != null);
    const offUnit = measured.filter((l) => Math.abs(l.factor.bending - 1) > tolerance || l.factor.printed.some((v) => Math.abs(v - 1) > 1e-6));
    const twists = legs.filter((l) => l.factor?.torsion != null);
    const usable = (b) => b.count >= 5 && b.p95 < 0.01;
    const closed = legs.filter((l) => l.closure && usable(l.band));
    // The band is twice the worst ordinary pipe, plus what the printed digits cannot resolve.
    const open = closed.filter((l) => l.closure.relative > 2 * l.band.max + l.closure.noise);
    const stubs = rows.filter((r) => r.j.stub !== "absent").length;
    const unbalanced = rows.filter((r) => !r.j.balance || r.j.balance.moment > 1e-3 || r.j.balance.force > 1e-3).length;
    return {
      target: i + 1, states: rows.length,
      factors: { legEnds: legs.length, measured: measured.length, offUnit: offUnit.length, worstDeviation: Math.max(0, ...measured.map((l) => Math.abs(l.factor.bending - 1))), torsionMeasured: twists.length, worstTorsionDeviation: Math.max(0, ...twists.map((l) => Math.abs(l.factor.torsion - 1))) },
      flexibility: { measured: closed.length, outsideBand: open.length, shared: closed.filter((l) => l.shared).length, worstRelative: Math.max(0, ...closed.map((l) => l.closure.relative)), worstK: Math.max(0, ...closed.map((l) => l.closure.k)) },
      statesWithStub: stubs, statesUnbalanced: unbalanced,
      stressFactors: !measured.length ? "unmeasured" : offUnit.length ? "not unit" : "unit",
      joint: !closed.length ? "unmeasured" : open.length ? "flexible" : "rigid within band",
      offset: stubs ? "present or unresolved" : unbalanced ? "unbalanced" : "absent",
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [inputText, outputText] = process.argv.slice(2, 4).map((p) => readFileSync(p, "utf8"));
    const input = readInput(inputText), declared = declarations(inputText);
    const states = expansionStates(readOutput(outputText), readStressParts(outputText));
    if (!states.length) throw Error("No usable cases.");
    const runs = states.map((s) => assess(input, declared, s));
    const positives = runs.flatMap((r) => r.positiveControls);
    const legs = positives.flatMap((j) => j.legs);
    console.log(JSON.stringify({
      schema: "caesar-junction-control/1", signOff: false, states: states.length,
      nullControls: runs.map((r) => r.nullControls),
      positiveControls: {
        junctionStates: positives.length,
        withStub: positives.filter((j) => j.stub === "present").length,
        legEndsAboveUnit: legs.filter((l) => l.factor?.bending > 1.002).length,
        legEndsMeasured: legs.filter((l) => l.factor?.bending != null).length,
        bendingFactor: spread(legs.map((l) => l.factor?.bending).filter((v) => v != null)),
        closures: spread(legs.filter((l) => l.closure).map((l) => l.closure.relative)),
      },
      targets: verdict(runs),
    }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(5)) : v), 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node junction-control.mjs <CAESAR input XML> <CAESAR output XML>. The pair could not be read.");
    process.exitCode = 1;
  }
}
