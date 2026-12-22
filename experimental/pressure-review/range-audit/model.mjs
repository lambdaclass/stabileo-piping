// Audit model, and access to the WASM build already on disk. Nothing is rebuilt.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { initSync, execute_command_json } from "../../../web/src/wasm/piping_wasm.js";
import { weight } from "./reference.mjs";

const wasm = readFileSync(new URL("../../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url));
export const wasmSha256 = createHash("sha256").update(wasm).digest("hex");
initSync({ module: wasm });

export function run(request) {
  const reply = JSON.parse(execute_command_json(JSON.stringify(request)));
  if (reply.status !== "ok") throw new Error(reply.message ?? reply.error ?? JSON.stringify(reply));
  return reply.data;
}

export const RUNS = [{ length: 1.2, schedule: "40" }, { length: 2.0, schedule: "80" }, { length: 1.8, schedule: "120" }];
export const INSTALL_C = 20;
// A deliberately viscous fluid keeps the flow laminar and separates the run pressures.
export const FLOW = { head: 80, density: 1000, viscosity: 10, flow: 0.005 };

// TRIM raises E1 and lowers E3 in the proportion that leaves the anchor force alone.
export const TRIM_E3 = 1e5;
export const TRIM_E1 = 1e6 + (1e6 - TRIM_E3) * weight(RUNS[2]) / weight(RUNS[0]);

export const CONDITIONS = [
  ["BASE", 1e6, 60],
  ["HOT", 1e6, 100],
  ["BOOST", 3e6, 60],
  ["LOCAL", 1e6, 60],
  ["TRIM", 1e6, 60],
  ["LAYER", 4e6, 60],
].map(([id, pressurePa, temperatureC]) => ({ id, name: id, pressurePa, temperatureC, cycles: 1000 }));

export const OPTIONS = {
  enableBourdon: true,
  edgePressuresPaByCondition: { TRIM: { 1: TRIM_E1, 3: TRIM_E3 }, LAYER: { 1: 6e5 } },
};

/** The effective pressures for OPTIONS, worked out by hand from the inputs above. */
export const HAND = {
  BASE: [1e6, 1e6, 1e6],
  HOT: [1e6, 1e6, 1e6],
  BOOST: [3e6, 3e6, 3e6],
  LOCAL: [1e6, 2.5e6, 1e6],
  TRIM: [TRIM_E1, 1e6, TRIM_E3],
  LAYER: [6e5, 2.2e6, 5e6],
};

export function network(ids = CONDITIONS.map((c) => c.id), flow = FLOW.flow) {
  let x = 0;
  const xs = [0, ...RUNS.map((r) => (x += r.length))];
  const edge = (pressurePa) => ({ temperatureC: 60, pressurePa });
  const cases = { LOCAL: { edges: { 2: edge(2.5e6) } }, LAYER: { edges: { 1: edge(2e6), 2: edge(2.2e6), 3: edge(5e6) } } };
  return {
    version: 1,
    name: "Pressure range audit",
    installTemperatureC: INSTALL_C,
    fluid: { name: "Viscous reference", densityKgM3: FLOW.density, dynamicViscosityPaS: FLOW.viscosity, vaporPressurePa: 0 },
    materials: {
      steel: {
        name: "Constant-property steel", grade: "custom", eAmbientMpa: 200000, nu: 0.3, densityKgM3: 7850,
        alphaPerC: 1.2e-5, scMpa: 138, shMpa: 138, syMpa: 241,
      },
    },
    conditions: ids.map((id) => structuredClone(CONDITIONS.find((c) => c.id === id))),
    nodes: xs.map((position, i) => ({
      id: i + 1,
      position: [position, 0, 0],
      support: { kind: i === 0 || i === RUNS.length ? "anchor" : "free" },
      hydraulic: i ? { kind: "junction", demand_m3_s: i === RUNS.length ? flow : 0 } : { kind: "reservoir", total_head_m: FLOW.head },
    })),
    edges: RUNS.map((r, i) => ({
      id: i + 1, from: i + 1, to: i + 2, material: "steel",
      kind: {
        kind: "pipe", dn: 150, schedule: r.schedule, roughness_m: 4.5e-5, minor_loss_k: 0,
        bend_radius_m: null, insulation_thickness_m: 0, insulation_density_kg_m3: 0,
      },
    })),
    obstacles: [],
    stressData: { cases: Object.fromEntries(Object.entries(cases).filter(([id]) => ids.includes(id))) },
  };
}

/** Coupled constraints with the condition temperatures kept, as the closed form requires. */
export const coupled = (stressOptions, rest = {}) => ({ coupleThermalProfile: false, stressOptions, ...rest });

/** Differences between reported ranges and the independent rows. Empty means agreement. */
export function rangeErrors(ranges, expected, tolerancePa = 0) {
  const errors = [];
  const close = (a, b) => Math.abs(a - b) <= tolerancePa;
  if (ranges.length !== expected.length) errors.push(`${ranges.length} pairs, expected ${expected.length}`);
  expected.forEach((want, k) => {
    const got = ranges[k];
    const name = `${want.from}→${want.to}`;
    if (got?.fromCondition !== want.from || got?.toCondition !== want.to) return errors.push(`${name}: missing or out of order`);
    if (got.verified !== (want.rows.length === 0)) errors.push(`${name}: verified ${got.verified}`);
    for (const { edgeId, pressureChange: p } of got.edges) {
      const row = want.rows.find((r) => r.edgeId === edgeId);
      if (!row !== !p) errors.push(`${name} E${edgeId}: ${p ? "unexpected" : "missing"} row`);
      if (!row || !p) continue;
      if (!close(p.fromPa, row.from) || !close(p.toPa, row.to)) errors.push(`${name} E${edgeId}: ${p.fromPa} to ${p.toPa}, expected ${row.from} to ${row.to}`);
      if ((p.sharedHydraulicPa === undefined) !== (row.shared === undefined)) errors.push(`${name} E${edgeId}: wrong basis`);
      else if (row.shared !== undefined && !close(p.sharedHydraulicPa, row.shared)) errors.push(`${name} E${edgeId}: shared ${p.sharedHydraulicPa}, expected ${row.shared}`);
    }
    if (got.edges.length !== RUNS.length) errors.push(`${name}: ${got.edges.length} runs listed`);
  });
  return errors;
}
