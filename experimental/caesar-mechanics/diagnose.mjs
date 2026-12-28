// Aggregate diagnostic of stop law, imposed movement and friction.
// It reads an input model only. Reference output is never opened, so nothing can be fitted.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as wasm from "../../web/src/wasm/piping_wasm.js";

wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });

export function command(request) {
  const r = JSON.parse(wasm.execute_command_json(JSON.stringify(request)));
  if (r.status !== "ok") throw Error(r.message ?? "Engine command failed.");
  return r.data;
}

const DEG = 180 / Math.PI;
const norm = (v) => Math.hypot(...v);
const sub = (a, b) => a.map((v, i) => v - b[i]);

/** Length error of a rigid link that a linear solve turns by `rad`. */
export const linearStretch = (rad) => Math.hypot(1, rad) - 1;

/** One condition, with its movements scaled and friction optionally removed. The input is untouched. */
export function variant(network, conditionId, { movement = 1, friction = true } = {}) {
  const net = structuredClone(network);
  net.conditions = net.conditions.filter((c) => c.id === conditionId);
  if (net.conditions.length !== 1) throw Error("Expected one matching condition.");
  const data = (net.stressData ??= {});
  const entry = data.cases?.[conditionId] ?? {};
  data.cases = { [conditionId]: entry }; // the engine rejects rows of absent conditions
  // A null axis stays free and a prescribed axis stays held, whatever the scale.
  for (const row of Object.values(entry.movements ?? {}))
    row.forEach((v, i) => { if (v !== null) row[i] = v * movement; });
  for (const n of net.nodes)
    if (n.imposedDisplacementM) n.imposedDisplacementM = n.imposedDisplacementM.map((v) => v * movement);
  if (!friction) entry.frictionMultiplier = 0;
  return net;
}

export function measure(network, result) {
  // A node can own several stations (bend tangents, tee sides). Pair the closest ones.
  const at = new Map();
  for (const d of result.displacements)
    if (d.nodeId != null) at.set(d.nodeId, [...(at.get(d.nodeId) ?? []), d]);
  let chord = 0, bending = 0;
  for (const e of network.edges) {
    let a, b, gap = Infinity;
    for (const p of at.get(e.from) ?? []) for (const q of at.get(e.to) ?? []) {
      const d = norm(sub(q.positionM, p.positionM));
      if (d < gap) [a, b, gap] = [p, q, d];
    }
    if (!a) continue;
    const x = sub(b.positionM, a.positionM), length = norm(x);
    if (!length) continue;
    const moved = sub(b.ope.translationM, a.ope.translationM).map((v, i) => v + x[i]);
    const projected = moved.reduce((s, v, i) => s + v * x[i], 0) / length;
    chord = Math.max(chord, (norm(moved) - projected) / length);
    bending = Math.max(bending, norm(sub(b.ope.rotationRad, a.ope.rotationRad)));
  }
  const screens = (result.bilinearScreens ?? []).filter((s) => !s.frictionlessRepeat);
  const rotation = Math.max(0, ...result.displacements.map((d) => norm(d.ope.rotationRad)));
  return {
    translationMm: 1e3 * Math.max(0, ...result.displacements.map((d) => norm(d.ope.translationM))),
    rotationDeg: rotation * DEG,
    edgeRotationDeg: bending * DEG,
    chordPercent: 100 * chord,
    linearStretchPercent: 100 * linearStretch(rotation),
    stops: screens.length,
    stopsAtYield: screens.filter((s) => s.atOrAboveYield).length,
    maxForceOverYield: Math.max(0, ...screens.map((s) => Math.max(s.sustained ?? 0, s.operating ?? 0) / s.yieldLoad).filter(Number.isFinite)),
    converged: result.converged,
  };
}

// Engine messages name nodes. Only a category leaves this module.
const category = (message) =>
  /unknown|invalid|references/i.test(message) ? "invalid input" : /cycle/i.test(message) ? "branch cycle" : /settle|contact/i.test(message) ? "contact not settled"
    : /other|ambigu/i.test(message) ? "ambiguous contact" : /singular|ill-condition|unstable|mechanism/i.test(message) ? "singular or ill-conditioned"
      : "refused";

export function solve(network, conditionId, { bilinear = false, ...change } = {}) {
  const net = variant(network, conditionId, change);
  try {
    const result = command({ command: "solveStress", network: net, options: {}, bilinearBackbone: bilinear });
    return { metrics: measure(net, result), result };
  } catch (e) {
    return { refused: category(String(e.message)) };
  }
}

/** Largest vector change between two solves of the same stations, in mm and degrees. */
export function change(a, b) {
  if (!a.result || !b.result) return null;
  const p = a.result.displacements, q = b.result.displacements;
  if (p.length !== q.length) throw Error("The solves have different stations.");
  let mm = 0, deg = 0;
  p.forEach((d, i) => {
    const o = q[i];
    if (d.nodeId !== o.nodeId || norm(sub(d.positionM, o.positionM)) > 1e-9) throw Error("The solves have different stations.");
    mm = Math.max(mm, 1e3 * norm(sub(d.ope.translationM, o.ope.translationM)));
    deg = Math.max(deg, DEG * norm(sub(d.ope.rotationRad, o.ope.rotationRad)));
  });
  return { translationMm: mm, rotationDeg: deg, bothConverged: a.result.converged && b.result.converged };
}

/** Whether the condition prescribes any nonzero movement. A case row overrides the node default. */
export function moves(network, conditionId) {
  const rows = network.stressData?.cases?.[conditionId]?.movements ?? {};
  return Object.values(rows).flat().some((v) => v)
    || network.nodes.some((n) => !rows[n.id]?.some((v) => v !== null) && n.imposedDisplacementM?.some((v) => v));
}

/** All eight combinations, plus the effect of each factor with the other two held. */
export function factorial(network, conditionId) {
  const runs = {};
  const key = (b, m, f) => `${b ? "K1-K2" : "K1"}/${m ? "movement" : "held"}/${f ? "friction" : "frictionless"}`;
  const moving = moves(network, conditionId);
  // Without movement, "held" is the same input as "movement" and is not solved twice.
  for (const b of [false, true]) for (const m of [1, 0]) for (const f of [true, false])
    runs[key(b, m, f)] = m || moving ? solve(network, conditionId, { bilinear: b, movement: m, friction: f }) : runs[key(b, 1, f)];
  const effects = {};
  for (const x of [true, false]) for (const y of [true, false]) {
    effects[`stop law | ${key(false, x, y).slice(3)}`] = change(runs[key(false, x, y)], runs[key(true, x, y)]);
    effects[`movement | ${x ? "K1-K2" : "K1"}, ${y ? "friction" : "frictionless"}`] = change(runs[key(x, true, y)], runs[key(x, false, y)]);
    effects[`friction | ${x ? "K1-K2" : "K1"}, ${y ? "movement" : "held"}`] = change(runs[key(x, y, true)], runs[key(x, y, false)]);
  }
  return { runs: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.metrics ?? { refused: r.refused }])), effects };
}

/** Independent solves at fractions of the movement. This is not a load history. */
export const ladder = (network, conditionId, { bilinear, friction }, fractions = [0.01, 0.05, 0.1, 0.25, 0.5]) =>
  fractions.map((fraction) => {
    const r = solve(network, conditionId, { bilinear, friction, movement: fraction });
    return { fraction, ...(r.metrics ?? { refused: r.refused }) };
  });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const text = readFileSync(process.argv[2], "utf8");
    const network = text.trimStart().startsWith("{")
      ? (JSON.parse(text).network ?? JSON.parse(text))
      : command({ command: "importCaesarXml", content: text }).network;
    const only = process.argv[3] ? Number(process.argv[3]) : null;
    const conditions = network.conditions.flatMap((c, i) => only && only !== i + 1 ? [] : [{
      condition: i + 1, prescribedMovement: moves(network, c.id), ...factorial(network, c.id),
      ladder: moves(network, c.id) ? {
        friction: ladder(network, c.id, { bilinear: true, friction: true }),
        frictionless: ladder(network, c.id, { bilinear: true, friction: false }),
      } : null,
    }]);
    const round = (_, v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v);
    console.log(JSON.stringify({ schema: "caesar-mechanics/1", signOff: false, conditions }, round, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node diagnose.mjs <CAESAR input XML or network JSON> [condition number]. The model could not be read.");
    process.exitCode = 1;
  }
}
