// Closed-form reference. This file imports nothing from the product.
//
// Straight horizontal line, both ends anchored, three runs in series with
// different metal areas. Axial and bending responses are uncoupled, so the axial
// anchor force follows from one compatibility equation.
//
// Lamé, closed ends: axial stress p·Ai/As, hoop + radial stress 2·p·Ai/As at every
// radius. The free axial strain is therefore (1 − 2ν)·p·Ai/(E·As).
// With N the axial force in excess of the end thrust, zero total elongation gives
//   Σ L·(N/(E·As) + εT + εp) = 0.
// N is common to all runs even when the pressures or bores differ at a joint. The
// jump in wall force there balances the pressure on the joint.
//
// Units: m, Pa, N, °C. Reactions are returned in kN, positive along +X, on the pipe.

export const G = 9.80665;
// ASME B36.10M DN 150 dimensions, typed in here from the 2004 edition, not read from the catalog.
export const OD = 0.1683;
export const WALL = { 40: 0.00711, 80: 0.01097, 120: 0.01427 };
export const STEEL = { E: 200e9, nu: 0.3, alpha: 1.2e-5 };

export function section(schedule) {
  const bore = OD - 2 * WALL[schedule];
  const inner = Math.PI * bore ** 2 / 4;
  return { bore, inner, metal: Math.PI * OD ** 2 / 4 - inner };
}

/** runs: [{length, schedule}], pressures: Pa per run, deltaT: °C above installation. */
export function line(runs, pressures, deltaT) {
  const { E, nu, alpha } = STEEL;
  const s = runs.map((r) => section(r.schedule));
  const flexibility = runs.reduce((sum, r, i) => sum + r.length / (E * s[i].metal), 0);
  const solve = (strain) => {
    const N = -runs.reduce((sum, r, i) => sum + r.length * strain[i], 0) / flexibility;
    let x = 0;
    const motion = runs.map((r, i) => (x += r.length * (N / (E * s[i].metal) + strain[i])));
    return { N, motion: motion.slice(0, -1) };
  };
  const pressure = solve(pressures.map((p, i) => (1 - 2 * nu) * p * s[i].inner / (E * s[i].metal)));
  const thermal = solve(runs.map(() => alpha * deltaT));
  return {
    susKn: -pressure.N / 1e3,
    opeKn: -(pressure.N + thermal.N) / 1e3,
    susMotion: pressure.motion,
    opeMotion: pressure.motion.map((v, i) => v + thermal.motion[i]),
    // Axial displacement stress per run, sustained part removed.
    thermalStressMpa: s.map((a) => thermal.N / a.metal / 1e6),
  };
}

/** Pressure-force weight of one run: ΔR = (1 − 2ν)·Σ w·Δp / Σ(L/As). */
export const weight = (r) => r.length * section(r.schedule).inner / section(r.schedule).metal;

/** Mean gauge pressure per run for laminar flow from a reservoir (Hagen–Poiseuille). */
export function laminarMeans(runs, { head, density, viscosity, flow }) {
  let p = density * G * head;
  return runs.map((r) => {
    const { bore } = section(r.schedule);
    const reynolds = 4 * density * flow / (Math.PI * bore * viscosity);
    if (flow && (reynolds < 1 || reynolds > 2000)) throw new Error("outside the laminar reference: Re " + reynolds);
    const drop = 128 * viscosity * r.length * flow / (Math.PI * bore ** 4);
    p -= drop;
    return p + drop / 2;
  });
}

/**
 * Pressures by run for one condition, from the request alone.
 * Documented order: condition override, common override, hydraulic default (coupled
 * solves only), per-case edge data, nominal pressure of the condition.
 * `applied` enters the stress solve. `declared` ignores the hydraulic default.
 */
export function pressures(network, condition, options = {}, shared) {
  return network.edges.map(({ id }, i) => {
    const own = options.edgePressuresPaByCondition?.[condition.id]?.[id];
    const common = options.edgePressuresPa?.[id];
    const declared = own ?? network.stressData?.cases?.[condition.id]?.edges?.[id]?.pressurePa ?? condition.pressurePa;
    const explicit = own ?? common;
    return {
      applied: explicit ?? shared?.[i] ?? declared,
      declared,
      // Only runs without a common override can inherit the hydraulic value.
      shared: common === undefined ? shared?.[i] : undefined,
    };
  });
}

/** Expected pairs in network order, with the rows that must appear and their signs. */
export function expectedPairs(network, options, shared) {
  const values = network.conditions.map((c) => pressures(network, c, options, shared));
  const pairs = [];
  for (let a = 0; a < values.length; a++) {
    for (let b = a + 1; b < values.length; b++) {
      const rows = network.edges.flatMap(({ id }, i) => {
        const [p, q] = [values[a][i], values[b][i]];
        if (p.applied !== q.applied) return [{ edgeId: id, basis: "Applied", from: p.applied, to: q.applied }];
        if (p.shared !== undefined && p.declared !== q.declared)
          return [{ edgeId: id, basis: "Masked", from: p.declared, to: q.declared, shared: p.shared }];
        return [];
      });
      pairs.push({ from: network.conditions[a].id, to: network.conditions[b].id, rows });
    }
  }
  return pairs;
}
