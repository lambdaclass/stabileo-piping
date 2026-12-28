// Finds where contact first fails in a two-slope solve, and what kind of failure it is.
// It reads an input model only. No engine tolerance, load or stiffness is adjusted to obtain an answer.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { command, moves, variant } from "./diagnose.mjs";

const YIELD_TOL = 1e-8; // same band as the engine's stop check
const norm = (v) => Math.hypot(...v);

/** What the engine says about the operating contact solve. The final check is separate from the iteration. */
export function contactReport(warnings) {
  const own = (warnings ?? []).filter((w) => !/^(\S+: )?SUS\b/.test(w));
  const found = own.map((w) => /gap\(s\) \[([\d, ]+)\] violate .*normal ([\d.e+-]+) kN, friction ([\d.e+-]+) kN/.exec(w)).find(Boolean);
  const iteration = own.some((w) => /did not reach tolerance/.test(w));
  return {
    failure: iteration ? "iteration" : found ? "final check" : null,
    gaps: found ? found[1].split(",").map(Number) : [],
    normalKn: found ? Number(found[2]) : 0,
    frictionKn: found ? Number(found[3]) : 0,
    searchCutShort: own.some((w) => /equilibria was cut short/.test(w)),
  };
}

/** The two-slope stops of a condition that starts from zero, as the engine reads them. */
function readStops(net) {
  return Object.entries(net.stressData?.bilinearStops ?? {}).flatMap(([node, rows]) => rows.map((r) => {
    const id = Number(node), support = net.nodes.find((n) => n.id === id).support;
    const rigid = net.stressData.fixedDofs?.[node]?.[r.dof] ?? false;
    const k = [...support.k_trans_kn_m, ...support.k_rot_knm_rad][r.dof];
    const knee = rigid ? 0 : r.yieldLoad / k;
    return { id, dof: r.dof, fy: r.yieldLoad, k2: r.secondStiffness, rigid, k1: k, knee, slider: rigid ? r.yieldLoad : (k - r.secondStiffness) * knee };
  }));
}

/** A plain linear-stop model of one branch: each released stop becomes K2 plus its constant slider force. */
export function branchNetwork(network, conditionId, stops, branches) {
  const net = structuredClone(network);
  delete net.stressData.bilinearStops;
  const loads = (net.stressData.cases[conditionId].loads ??= {});
  stops.forEach((s, i) => {
    if (!branches[i]) return;
    const support = net.nodes.find((n) => n.id === s.id).support;
    (s.dof < 3 ? support.k_trans_kn_m : support.k_rot_knm_rad)[s.dof % 3] = s.k2;
    if (net.stressData.fixedDofs?.[s.id]) net.stressData.fixedDofs[s.id][s.dof] = false;
    (loads[s.id] ??= [0, 0, 0, 0, 0, 0])[s.dof] -= branches[i] * s.slider;
  });
  return net;
}

const run = (net) => command({ command: "solveStress", network: net, options: {}, bilinearBackbone: false });

function nextBranches(result, stops, branches) {
  return stops.map((s, i) => {
    const d = result.displacements.find((x) => x.nodeId === s.id).ope;
    const travel = [...d.translationM, ...d.rotationRad][s.dof], b = branches[i];
    if (b) return b * travel >= s.knee * (1 - YIELD_TOL) ? b : 0;
    if (!s.rigid) return Math.abs(travel) > s.knee * (1 + YIELD_TOL) ? Math.sign(travel) : 0;
    const r = result.reactions.find((x) => x.nodeId === s.id);
    const load = -[...r.opeForceKn, ...r.opeMomentKnm][s.dof];
    return Math.abs(load) > s.fy * (1 + YIELD_TOL) ? Math.sign(load) : 0;
  });
}

/** Replays the engine's stop iteration one contact solve at a time and stops at the first contact failure. */
export function trace(network, conditionId, options = {}) {
  const base = variant(network, conditionId, options), stops = readStops(base);
  let branches = stops.map(() => 0);
  const seen = new Set(), passes = [];
  for (let pass = 1; pass <= 4 * stops.length + 8; pass++) {
    const net = branchNetwork(base, conditionId, stops, branches), result = run(net), contact = contactReport(result.warnings);
    passes.push({ pass, released: branches.filter(Boolean).length, ...contact });
    if (contact.failure) return { outcome: "contact failed", passes, net, result };
    if (!result.converged) return { outcome: "not converged", passes, net, result };
    const next = nextBranches(result, stops, branches);
    if (String(next) === String(branches)) return { outcome: "settled", passes, net, result };
    seen.add(String(branches));
    // The engine then tries single changes. This replay does not.
    if (seen.has(String(next))) return { outcome: "branch repeated", passes, net, result };
    branches = next;
  }
  return { outcome: "pass limit", passes };
}

/** The contact faces of the given gaps in one solve, without node numbers or positions. */
export function faces(net, gapIds, contact, result) {
  const sheet = command({ command: "supportLoadSheet", network: net, conditionIndex: 0 });
  return sheet.supports.flatMap((s) => (s.gaps ?? []).filter((g) => gapIds.includes(g.gapId)).map((g) => {
    const o = g.operating, friction = norm(o.frictionKn), mu = g.frictionCoefficient ?? 0;
    const moved = result.displacements.filter((d) => d.nodeId === s.nodeId).map((d) => 1e3 * norm(d.ope.translationM));
    // The engine's documented limit, without its stiffness term, which only governs soft faces.
    const limitKn = 1e-6 * Math.max(1, o.normalKn);
    return {
      gap: g.gapId, face: Math.abs(g.normal[2]) > 0.99 ? "vertical bearing" : Math.abs(g.normal[2]) < 0.01 ? "side stop" : "inclined",
      frictionAxes: g.frictionAxes?.length ?? 0, status: o.status, normalKn: o.normalKn, frictionKn: friction,
      frictionUse: mu && o.normalKn > 0 ? friction / (mu * o.normalKn) : null,
      nodeMovementMm: Math.max(0, ...moved), limitKn,
      // The engine gives one maximum for the whole model, so it belongs to a face only when that face is alone.
      residualOverLimit: gapIds.length === 1 ? Math.max(contact.normalKn, contact.frictionKn) / limitKn : null,
    };
  }));
}

/** Scales every wall thickness, or the material modulus when the model has no explicit sections. */
export function withStiffness(network, factor) {
  const net = structuredClone(network);
  const walls = Object.values(net.stressData?.sections ?? {}).filter((s) => s.wallM);
  if (walls.length) for (const s of walls) s.wallM *= factor;
  else for (const m of Object.values(net.materials)) m.eAmbientMpa *= factor;
  return net;
}

/**
 * Repeats a failed solve with stiffness, then movement, changed by one part per billion.
 * In exact arithmetic the residual would barely change. A large change means amplified rounding.
 * A run that converges here is evidence about the refusal, never a result to use.
 */
export function jitter(net, conditionId, changes = [-1e-9, -1e-10, 1e-10, 1e-9]) {
  const row = (input, relative, changed) => {
    const { failure, gaps, frictionKn } = contactReport(run(changed).warnings);
    return { input, relative, failure, gaps, frictionKn };
  };
  return [
    ...changes.map((c) => row("stiffness", c, withStiffness(net, 1 + c))),
    ...(moves(net, conditionId) ? changes.map((c) => row("movement", c, variant(net, conditionId, { movement: 1 + c }))) : []),
  ];
}

/** The engine's own load path, which carries slip and stop history between steps. */
export function path(network, conditionId, stepsPerLeg, options = {}) {
  try {
    const r = command({ command: "reviewLoadPath", network: variant(network, conditionId, options), conditionId, stepsPerLeg, cycles: 1 });
    return { stepsPerLeg, outcome: "completed", steps: r.steps.length };
  } catch (e) {
    const m = /step (\d+), factor ([\d.]+): .*contact failed to settle at gaps \[([\d, ]*)\]/.exec(String(e.message));
    return m ? { stepsPerLeg, outcome: "contact failed", step: Number(m[1]), factor: Number(m[2]), gaps: m[3].split(",").filter(Boolean).map(Number) }
      : { stepsPerLeg, outcome: "refused" };
  }
}

/** Scales the friction multiplier of a condition. The input is untouched. */
export function withFriction(network, conditionId, factor) {
  const net = structuredClone(network), entry = ((net.stressData ??= {}).cases ??= {})[conditionId] ??= {};
  entry.frictionMultiplier = (entry.frictionMultiplier ?? 1) * factor;
  return net;
}

export function review(network, conditionId, { movement = 1, steps = [1, 8, 32], friction = [0.5, 0.9, 1.1] } = {}) {
  const first = trace(network, conditionId, { movement }), last = first.passes.at(-1);
  const failed = first.outcome === "contact failed";
  return {
    movement, outcome: first.outcome, passes: first.passes,
    faces: failed ? faces(first.net, last.gaps, last, first.result) : [],
    jitter: failed ? jitter(first.net, conditionId) : [],
    friction: friction.map((factor) => {
      const t = trace(withFriction(network, conditionId, factor), conditionId, { movement });
      return { factor, outcome: t.outcome, ...t.passes.at(-1) };
    }),
    loadPath: steps.map((n) => path(network, conditionId, n, { movement })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const text = readFileSync(process.argv[2], "utf8");
    const network = text.trimStart().startsWith("{") ? (JSON.parse(text).network ?? JSON.parse(text))
      : command({ command: "importCaesarXml", content: text }).network;
    const condition = Number(process.argv[3] ?? 1), movement = Number(process.argv[4] ?? 1);
    const round = (_, v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v);
    console.log(JSON.stringify({ schema: "caesar-contact/1", signOff: false, condition, ...review(network, network.conditions[condition - 1].id, { movement }) }, round, 1));
  } catch {
    // The message could hold a private path or identifier.
    console.error("Usage: node contact-trace.mjs <CAESAR input XML or network JSON> [condition number] [movement factor]. The study could not run.");
    process.exitCode = 1;
  }
}
