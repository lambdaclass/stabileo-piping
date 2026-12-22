// Model for the line-stop audit. Runs the WASM build already on disk through range-audit/model.mjs.
import { documentedStop, stopLine } from "./reference.mjs";
import { STEEL, expectedPairs } from "../range-audit/reference.mjs";
export { run, wasmSha256 } from "../range-audit/model.mjs";

export const LINE = { schedule: "40", L1: 6, L2: 2, gap: 2.5e-4 };
export const INSTALL_C = 20;
export const WATER = 1000;
export const STEEL_DENSITY = 7850;
export const HEAD = 80;

// [id, gauge pressure Pa, °C]
export const CONDITIONS = [
  ["LOW", 1e6, 20],
  ["HIGH", 8e6, 20],
  ["COOL", 1e6, 12],
  ["COOLHI", 8e6, 12],
  ["HOT", 1e6, 30],
  ["HOTHI", 8e6, 30],
];
export const IDS = CONDITIONS.map(([id]) => id);

export function network(ids = IDS, { line = LINE, direction = 1, extraRestAt } = {}) {
  const { schedule, L1, L2, gap } = line;
  const free = { kind: "free" };
  const points = [
    [0, { kind: "anchor" }],
    ...(extraRestAt ? [[extraRestAt, { kind: "rest", friction: 0 }]] : []),
    [L1, { kind: "lineStop", clearance_m: gap, friction: 0 }],
    ...(L2 ? [[L1 + L2, free]] : []),
  ];
  return {
    version: 1,
    name: "Pressure and gapped line stop",
    installTemperatureC: INSTALL_C,
    fluid: { name: "Water", densityKgM3: WATER, dynamicViscosityPaS: 0.001, vaporPressurePa: 0 },
    materials: {
      steel: {
        name: "Constant-property steel", grade: "custom", eAmbientMpa: STEEL.E / 1e6, nu: STEEL.nu,
        densityKgM3: STEEL_DENSITY, alphaPerC: STEEL.alpha, scMpa: 138, shMpa: 138, syMpa: 241,
      },
    },
    conditions: ids.map((id) => {
      const [, pressurePa, temperatureC] = CONDITIONS.find(([c]) => c === id);
      return { id, name: id, pressurePa, temperatureC, cycles: 1000 };
    }),
    nodes: points.map(([x, support], i) => ({
      id: i + 1, position: [direction * x, 0, 0], support,
      hydraulic: i ? { kind: "junction", demand_m3_s: 0 } : { kind: "reservoir", total_head_m: HEAD },
    })),
    edges: points.slice(1).map((_, i) => ({
      id: i + 1, from: i + 1, to: i + 2, material: "steel",
      kind: {
        kind: "pipe", dn: 150, schedule, roughness_m: 4.5e-5, minor_loss_k: 0, bend_radius_m: null,
        insulation_thickness_m: 0, insulation_density_kg_m3: 0,
      },
    })),
    obstacles: [],
    stressData: { cases: {} },
  };
}

export const stopNode = (net) => net.nodes.find((n) => n.support.kind === "lineStop").id;

/** Signed axial results of one condition, with the installed sustained state alongside. */
export function engineLine(stress, net, id) {
  // A model with one condition reports its rows at the top level only.
  const at = (rows) => rows?.find((r) => r.conditionId === id) ?? stress;
  if (stress.conditionReactions?.length && at(stress.conditionReactions) === stress) throw new Error("no results for " + id);
  const reaction = (node) => at(stress.conditionReactions).reactions.find((r) => r.nodeId === node);
  const motion = (node) => at(stress.conditionDisplacements).displacements.find((d) => d.nodeId === node);
  const stop = stopNode(net);
  const part = (key) => ({
    stopKn: reaction(stop)[key + "ForceKn"][0],
    anchorKn: reaction(1)[key + "ForceKn"][0],
    stopMotion: motion(stop)[key].translationM[0],
    tipMotion: motion(net.nodes.at(-1).id)[key].translationM[0],
  });
  return { ope: part("ope"), sus: part("sus"), stopUpKn: reaction(stop).opeForceKn[2], anchorUpKn: reaction(1).opeForceKn[2] };
}

/** Reference for a condition: operating, and sustained (pressure and weight without temperature). */
export function expectedLine(id, { line = LINE, direction = 1, stiffness = documentedStop(line.schedule, line.L1), pressure } = {}) {
  const [, p, t] = CONDITIONS.find(([c]) => c === id);
  const solve = (deltaT) => stopLine(line, pressure ?? p, deltaT, stiffness, direction);
  return { ope: solve(t - INSTALL_C), sus: solve(0) };
}

/** Expected pressure rows by pair, and the two axial stress ranges between anchor and stop. */
export function expectedRanges(net, options, shared) {
  const line = Object.fromEntries(net.conditions.map(({ id }) => [id, expectedLine(id, { pressure: shared?.[0] })]));
  return expectedPairs(net, options, shared).map((pair) => {
    const [a, b] = [line[pair.from], line[pair.to]];
    const part = (x) => x.ope.axialMpa - x.sus.axialMpa;
    return {
      ...pair,
      reportedMpa: Math.abs(part(a) - part(b)), // each sustained state subtracted, as the engine documents
      operatingMpa: Math.abs(a.ope.axialMpa - b.ope.axialMpa), // operating state against operating state
    };
  });
}

/** Differences in order, hold, signed pressures, basis or S_E. Empty means agreement. */
export function rangeErrors(ranges, expected, tolerancePa = 0) {
  const errors = [];
  if (ranges.length !== expected.length) errors.push(`${ranges.length} pairs, expected ${expected.length}`);
  expected.forEach((want, k) => {
    const got = ranges[k];
    const name = `${want.from} to ${want.to}`;
    if (got?.fromCondition !== want.from || got?.toCondition !== want.to) return errors.push(`${name}: missing or out of order`);
    if (got.verified !== (want.rows.length === 0)) errors.push(`${name}: verified ${got.verified}`);
    if (got.edges.length !== 2) errors.push(`${name}: ${got.edges.length} runs listed`);
    for (const { edgeId, pressureChange: p, seMpa } of got.edges) {
      const stress = edgeId === 1 ? want.reportedMpa : 0;
      if (!(Math.abs(seMpa - stress) <= 1e-6)) errors.push(`${name} E${edgeId}: S_E ${seMpa}, expected ${stress}`);
      const row = want.rows.find((r) => r.edgeId === edgeId);
      if (!row !== !p) errors.push(`${name} E${edgeId}: ${p ? "unexpected" : "missing"} pressure row`);
      if (!row || !p) continue;
      for (const [key, value] of [["fromPa", row.from], ["toPa", row.to], ["sharedHydraulicPa", row.shared]])
        if (p[key] !== value && !(Math.abs(p[key] - value) <= tolerancePa)) errors.push(`${name} E${edgeId}: ${key} ${p[key]}, expected ${value}`);
    }
  });
  return errors;
}

export const KN = 1e-6;
export const M = 1e-11;

/** Differences beyond the tolerances. Empty means agreement. */
export function lineErrors(actual, expected) {
  const errors = [];
  for (const load of ["ope", "sus"])
    for (const [key, tolerance] of [["stopKn", KN], ["anchorKn", KN], ["stopMotion", M], ["tipMotion", M]]) {
      const [a, b] = [actual[load][key], expected[load][key]];
      if (!(Math.abs(a - b) <= tolerance)) errors.push(`${load} ${key}: ${a}, expected ${b}`);
    }
  return errors;
}
