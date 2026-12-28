// Each direction gets a new pipe solve. Keep the raw increments separate
// from operating actions, including the shares outside the steel model.
import { execute_command_json } from "../../web/src/wasm/piping_wasm.js";
import { normalizeBundle } from "../../web/src/types.ts";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { stationNetwork } from "./assess.mjs";

export const directions = { "+X": [1, 0], "-X": [-1, 0], "+Y": [0, 1], "-Y": [0, -1] };
export function lateralTrials(settings, supports) {
  const { windSpeedMS, steelWindKPa, accelerationG } = settings;
  if (
    Object.keys(settings).length !== 3 ||
    ![windSpeedMS, steelWindKPa, accelerationG].every((v) => Number.isFinite(v) && v > 0)
  )
    throw Error("Invalid lateral settings");
  const network = toWasmNetwork(normalizeBundle(stationNetwork()).network);
  const trials = [];
  for (const action of ["Wind", "Inertia"])
    for (const [direction, [x, y]] of Object.entries(directions)) {
      const command =
        action === "Wind"
          ? { command: "solveWindAsce7", spec: { speedMS: windSpeedMS, exposure: "C", direction } }
          : {
              command: "solveOccasional",
              loadCase: {
                name: "Inertia " + direction,
                accelerationG: [x * accelerationG, y * accelerationG, 0],
                nodalForcesN: [],
              },
            };
      const { data, message } = JSON.parse(
        execute_command_json(JSON.stringify({ ...command, network, conditionIndex: 0 })),
      );
      if (!data?.verified || data.reactions.length !== supports.length)
        throw Error(message ?? "Unverified occasional reactions");
      const rows = new Map(data.reactions.map((r) => [r.nodeId, r]));
      const delta = {},
        combined = {},
        tension = [],
        openLoaded = [];
      for (const s of supports) {
        const r = rows.get(s.node);
        if (!r || r.occForceKn.length !== 3 || r.occMomentKnm.length !== 3)
          throw Error("Incomplete occasional reactions");
        const change = [...r.occForceKn, ...r.occMomentKnm].map((v) => -v);
        if (!change.every(Number.isFinite)) throw Error("Invalid occasional reaction");
        delta[s.node] = change;
        const loads = s.loads.OPE.map((v, i) => v + change[i]);
        combined[s.node] = loads;
        if (s.type === "rest" || s.type === "guide") {
          if (loads[2] > 1e-6) tension.push(s.node);
          if (Math.abs(s.loads.OPE[2]) < 1e-8 && Math.abs(change[2]) > 1e-6) openLoaded.push(s.node);
        }
      }
      trials.push({
        action,
        direction,
        command,
        delta,
        combined,
        tension,
        openLoaded,
        warnings: data.warnings,
        status: "hold",
        basis: "OPE plus linear bilateral pipe increment. Contact and friction require reanalysis.",
      });
    }
  return trials;
}

// Source-member resultant in kN. Wind is a specified net pressure on
// the broad rectangular silhouette. No end area or shielding is counted.
export function steelActions(frame, trial, settings, density) {
  const [dx, dy] = directions[trial.direction];
  const out = {};
  for (const m of Object.values(frame.elements)) {
    const a = frame.nodes[m.nodeI],
      b = frame.nodes[m.nodeJ],
      shape = frame.preview.sections[m.sectionId];
    const x = b.x - a.x,
      y = b.y - a.y,
      z = b.z - a.z;
    const length = Math.hypot(x, y, z);
    const width = z === 0 ? shape.h : x === 0 && y === 0 ? (dx ? shape.b : shape.h) : Math.max(shape.b, shape.h);
    const force =
      trial.action === "Wind"
        ? settings.steelWindKPa * width * Math.hypot(dy * x - dx * y, z)
        : (settings.accelerationG * density * frame.sections[m.sectionId].a * length * 9.80665) / 1000;
    if (!Number.isFinite(force) || !(length > 0)) throw Error("Invalid steel lateral load");
    out[m.id] = {
      length,
      centre: [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2],
      action: [dx * force, dy * force, 0, 0, 0, 0],
    };
  }
  return out;
}

// Transform the global horizontal line load to each element's local axes.
// Equilibrium is checked against the original uncut members at mid-length.
export function lateralLoads(split, actions) {
  return Object.values(split.elements).map((m) => {
    const a = split.nodes[m.nodeI],
      b = split.nodes[m.nodeJ],
      row = actions[split.origin[m.id]];
    const x = b.x - a.x,
      y = b.y - a.y,
      z = b.z - a.z,
      L = Math.hypot(x, y, z),
      h = Math.hypot(x, y);
    const [fx, fy] = row.action.map((v) => v / row.length);
    const [yx, yy] = h === 0 ? [m.localYx, m.localYy] : [-y / h, x / h];
    const qx = (fx * x + fy * y) / L,
      qy = fx * yx + fy * yy,
      qz = ((fy * yx - fx * yy) * z) / L;
    if (![qx, qy, qz].every(Number.isFinite)) throw Error("Unresolved member orientation");
    return { type: "distributed", data: { elementId: m.id, qXI: qx, qXJ: qx, qYI: qy, qYJ: qy, qZI: qz, qZJ: qz } };
  });
}
