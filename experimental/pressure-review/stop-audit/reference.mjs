// Independent reference for a pipe that reaches a gapped line stop.
// Uses only the inputs and bar theory. It never reads a result from the engine.
//
//   anchor ---- L1 ---- stop (gap g on both faces) ---- L2 ---- free end
//
// The closed-end (Lamé) free strain is e = (1 - 2 nu) p Ai / (E As) + alpha dT. With N the axial
// support force at the stop on the pipe, positive along the run, the stop moves
//   u = e L1 + N / ka,   ka = E As / L1.
// Each contact state fixes N or u. All three states are solved and exactly one must satisfy its
// own inequality. The part past the stop carries no support force, so the free end moves u + e L2.
//
// Two stops are considered. `rigid` holds the pipe at the gap. `spring` is the contact stiffness
// documented in docs/KNOWN_ISSUES.md, 10^4 * 3 E I / L^3, with L the distance to the nearest support.
//
// Units: m, Pa, N, °C. Forces are returned in kN, on the pipe.
import { G, OD, STEEL, section } from "../range-audit/reference.mjs";

export const documentedStop = (schedule, distance) => {
  const { bore } = section(schedule);
  const inertia = Math.PI * (OD ** 4 - bore ** 4) / 64;
  return Math.min(Math.max(1e4 * 3 * STEEL.E * inertia / distance ** 3, 1e7), 1e13);
};

export const freeStrain = (schedule, pressure, deltaT) => {
  const { inner, metal } = section(schedule);
  return (1 - 2 * STEEL.nu) * pressure * inner / (STEEL.E * metal) + STEEL.alpha * deltaT;
};

/** direction: +1 when the run leaves the anchor along +X, -1 along -X. */
export function stopLine({ schedule, L1, L2, gap }, pressure, deltaT, stopStiffness = Infinity, direction = 1) {
  const { metal } = section(schedule);
  const ka = STEEL.E * metal / L1;
  const strain = freeStrain(schedule, pressure, deltaT);
  const free = strain * L1;
  const compliance = 1 / ka + 1 / stopStiffness;
  const states = [
    { state: "open", N: 0, valid: Math.abs(free) < gap },
    { state: "far", N: -(free - gap) / compliance },
    { state: "near", N: -(free + gap) / compliance },
  ];
  states[1].valid = states[1].N < 0; // The far face can only push back towards the anchor.
  states[2].valid = states[2].N > 0;
  const found = states.filter((s) => s.valid);
  if (found.length !== 1) throw new Error(`${found.length} admissible contact states`);
  const [{ state, N }] = found;
  const u = free + N / ka;
  return {
    state,
    stopKn: direction * N / 1e3 || 0,
    anchorKn: -direction * N / 1e3 || 0,
    stopMotion: direction * u,
    tipMotion: direction * (u + strain * L2),
    axialMpa: -N / metal / 1e6, // compression from the support force, between anchor and stop
  };
}

/** Pressure at which the free pipe first touches the far (+1) or leaves the near (-1) face. */
export function touchPressure({ schedule, L1, gap }, deltaT, face) {
  const perPascal = freeStrain(schedule, 1, 0);
  return (face * gap / L1 - STEEL.alpha * deltaT) / perPascal;
}

/** Vertical reactions of a cantilever with an overhang, propped on the documented stop spring. */
export function vertical({ schedule, L1, L2 }, fluidDensity, steelDensity) {
  const { inner, metal } = section(schedule);
  const w = G * (steelDensity * metal + fluidDensity * inner) / 1e3;
  const rigid = w * (3 * L1 / 8 + L2 + 3 * L2 ** 2 / (4 * L1));
  const stop = rigid / (1 + 1e-4); // 3EI/L^3 over 10^4 times 3EI/L^3
  return { stop, anchor: w * (L1 + L2) - stop };
}

/** Fraction of the rigid-stop reaction lost to the documented stiffness, for any load in contact. */
export function lostShare(schedule, L1, distance = L1) {
  const ka = STEEL.E * section(schedule).metal / L1;
  return ka / (ka + documentedStop(schedule, distance));
}
