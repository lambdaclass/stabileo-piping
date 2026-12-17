import type { PipingNetwork } from "./types.ts";

export interface StressScenario {
  holdMovements: boolean;
  frictionless: boolean;
}

export function hasMovement(network: PipingNetwork): boolean {
  return network.nodes.some(n => n.imposedDisplacementM?.some(Boolean)) ||
    Object.values(network.stressData?.cases ?? {}).some(c =>
      Object.values(c.movements ?? {}).some(values => values.some(Boolean)));
}

/** Review variants are disposable. Preserve prescribed zeros and every free axis. */
export function stressScenario(network: PipingNetwork, options: StressScenario): PipingNetwork {
  const copy = structuredClone(network);
  if (options.holdMovements) {
    for (const node of copy.nodes) {
      if (node.imposedDisplacementM) node.imposedDisplacementM = [0, 0, 0];
    }
    for (const c of Object.values(copy.stressData?.cases ?? {})) {
      for (const values of Object.values(c.movements ?? {})) {
        values.forEach((v, i) => { if (v != null) values[i] = 0; });
      }
    }
  }
  if (options.frictionless) {
    const data = copy.stressData ??= {};
    const cases = data.cases ??= {};
    for (const {id} of copy.conditions) {
      const original = Object.hasOwn(cases, id) ? cases[id] : {};
      Object.defineProperty(cases, id, {value: {...original, frictionMultiplier: 0},
        enumerable: true, configurable: true, writable: true});
    }
  }
  return copy;
}
