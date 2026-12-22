import { boundaryInventory, checkSupportSheets } from './import-boundaries.ts';
import { toWasmNetwork } from './engine.ts';
import type { PipingNetwork, SupportKind, SupportLoadSheet } from './types.ts';

export const trialKinds = { anchor: 'Anchor', rest: 'Rest', guide: 'Guide', lineStop: 'Line stop' } as const;
export type Addition = { nodeId: number; kind: keyof typeof trialKinds };
export type TrialInputs = { A: Addition[]; B: Addition[] };
export const trialScope =
  'Hypothetical additions only. New rests, guides and stops have zero friction and zero clearance. Existing supports stay unchanged. Confirm every restraint against the installation.';

export function trialNetwork(net: PipingNetwork, changes: Addition[]): PipingNetwork {
  const additions = new Map<number, SupportKind>();
  for (const { nodeId, kind } of changes) {
    if (!Object.hasOwn(trialKinds, kind) || additions.has(nodeId))
      throw Error('Invalid or repeated restraint at N' + nodeId);
    const support: SupportKind =
      kind === 'anchor' ? { kind } : kind === 'rest' ? { kind, friction: 0 } : { kind, friction: 0, clearanceM: 0 };
    additions.set(nodeId, support);
  }
  const nodes = net.nodes.map((n) => {
    const support = additions.get(n.id);
    if (!support) return n;
    if (n.support.kind !== 'free') throw Error('N' + n.id + ' already has a restraint.');
    additions.delete(n.id);
    return { ...n, support };
  });
  if (additions.size) throw Error('Unknown trial node.');
  return { ...net, nodes };
}

export function referenceLoads(sheet: SupportLoadSheet) {
  if (sheet.units?.force !== 'kN' || sheet.units.moment !== 'kN·m') throw Error('Unexpected load sheet units.');
  return (['SUS', 'OPE'] as const).map((id) => {
    const k = sheet.cases.findIndex((c) => c.id === id && c.reference);
    if (k < 0 || sheet.cases.filter((c) => c.id === id).length !== 1)
      throw Error('Missing or ambiguous ' + id + ' total.');
    const rows = sheet.supports.map((p) => {
      const load = p.loads[k];
      if (!Array.isArray(load) || load.length !== 6 || !load.every(Number.isFinite))
        throw Error('Invalid ' + id + ' loads at N' + p.nodeId);
      return {
        nodeId: p.nodeId,
        load,
        seat: p.verticalSeat?.[id === 'SUS' ? 'sustained' : 'operating'],
        forceKn: Math.hypot(load[0], load[1], load[2]),
        momentKnm: Math.hypot(load[3], load[4], load[5]),
      };
    });
    const force = rows.reduce((a, b) => (a.forceKn >= b.forceKn ? a : b));
    const moment = rows.reduce((a, b) => (a.momentKnm >= b.momentKnm ? a : b));
    return {
      id,
      rows,
      peakForce: { nodeId: force.nodeId, kn: force.forceKn },
      peakMoment: { nodeId: moment.nodeId, knm: moment.momentKnm },
    };
  });
}

export function compareRestraints(net: PipingNetwork, inputs: TrialInputs, execute: (request: string) => string) {
  const labels = (['Current', 'A', 'B'] as const).filter((label) => label === 'Current' || inputs[label].length);
  if (labels.length === 1) throw Error('Choose at least one new restraint.');
  const layouts = labels.map((label) => {
    const additions = label === 'Current' ? [] : inputs[label];
    const network = trialNetwork(net, additions);
    const modes = boundaryInventory(network, []).circuits.map(({ first, modes }) => ({ first, modes }));
    const checks = checkSupportSheets(toWasmNetwork(network), execute, referenceLoads);
    return { label, additions, modes, checks };
  });
  return {
    scope: trialScope,
    components:
      'Pipe on support, global Fx Fy Fz (kN), Mx My Mz (kN·m). Separate peak resultants for each reference case. No design verdict.',
    layouts,
  };
}
export type TrialReport = ReturnType<typeof compareRestraints>;
