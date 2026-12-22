import { restraintModes, modeScope } from './restraint-modes.ts';
import type { PipingNetwork, SupportLoadSheet } from './types.ts';
import type { toWasmNetwork } from './engine.ts';
import type { ImportWarning } from './import-warnings.ts';

// Review hints only. Short spools and parallel runs can both be intentional.
function inspectSpans(network: PipingNetwork, nodes: Map<number, PipingNetwork['nodes'][number]>) {
  const pairs = new Map<string, { from: number; to: number; lengthMm: number; edges: number[] }>();
  for (const e of network.edges) {
    if (e.kind?.kind !== 'pipe') continue;
    const from = Math.min(e.from, e.to),
      to = Math.max(e.from, e.to);
    const key = from + '-' + to;
    const existing = pairs.get(key);
    if (existing) {
      existing.edges.push(e.id);
      continue;
    }
    const a = nodes.get(from)!.position,
      b = nodes.get(to)!.position;
    const lengthMm = 1000 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    pairs.set(key, { from, to, lengthMm, edges: [e.id] });
  }
  const shortLimitMm = 10;
  const rows = [...pairs.values()].filter((r) => r.edges.length > 1 || r.lengthMm <= shortLimitMm + 1e-7);
  rows.sort((a, b) => b.edges.length - a.edges.length || a.lengthMm - b.lengthMm || a.from - b.from || a.to - b.to);
  return { shortLimitMm, rows };
}

// Connectivity is by pipe edges. Node links, stiffness and active contact
// can affect stability across these groups. Only the solver tests the system.
export function boundaryInventory(network: PipingNetwork, warnings: ImportWarning[]) {
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  const links = new Map(network.nodes.map((n) => [n.id, [] as number[]]));
  if (byId.size !== network.nodes.length) throw Error('Duplicate node IDs prevent a boundary review.');
  for (const e of network.edges) {
    if (!links.has(e.from) || !links.has(e.to)) throw Error('Missing endpoint on E' + e.id);
    links.get(e.from)!.push(e.to);
    links.get(e.to)!.push(e.from);
  }
  const unseen = new Set(byId.keys());
  const circuits = [];
  for (const first of unseen) {
    const ids = [first];
    unseen.delete(first);
    for (const id of ids) for (const next of links.get(id)!) if (unseen.delete(next)) ids.push(next);
    const points = ids.map((id) => byId.get(id)!);
    const rows = points.flatMap((n) => {
      const degree = links.get(n.id)!.length;
      const support = n.support?.kind ?? 'free';
      const head = n.hydraulic.kind === 'reservoir' || n.hydraulic.kind === 'tank' ? n.hydraulic.kind : null;
      if (degree > 1 && support === 'free' && !head) return [];
      return [{ id: n.id, tag: n.name, positionM: n.position, degree, support, head }];
    });
    circuits.push({
      first,
      points: ids.length,
      rows,
      modes: restraintModes(points, links, byId, network.stressData),
    });
  }
  const assumptions = warnings.filter(
    (w) =>
      ['assumedSupport', 'assumedHydraulicBoundary'].includes(w.code) ||
      (!w.code && /assigned default (anchor|reservoir)\b/i.test(w.message)),
  );
  return {
    scope:
      'Current pipe connections and restraints. Original boundary assumptions may have been edited. No stability or design verdict.',
    modeScope,
    spanReview: inspectSpans(network, byId),
    assumptions,
    circuits,
  };
}

export type BoundaryInventory = ReturnType<typeof boundaryInventory>;
type RequestNetwork = ReturnType<typeof toWasmNetwork>;
// Preserve the full solver text. A failed solve alone cannot identify a mechanism.
function diagnosis(issue: string) {
  const lift =
    /Independent frictionless SUS check: no compression-only equilibrium\. A rigid motion lifts (N\d+(?:, N\d+)*) while/.exec(
      issue,
    );
  if (lift)
    return {
      kind: 'seatBalance' as const,
      nodes: lift[1].split(', ').map((n) => Number(n.slice(1))),
      message:
        'Weight cannot balance without friction. A possible rigid motion lifts ' +
        lift[1] +
        '. Check support directions, tie-ins and hold-downs against the installation.',
    };
  if (issue.includes('constraint reduction cancels stiffness contributions'))
    return {
      kind: 'constraintRounding' as const,
      message:
        'Stability unresolved. Rounding during constraint reduction obscures the remaining stiffness. Review connection constraints and stiffness contrasts.',
    };
  const k = /scaled condition number ([0-9.eE+-]+),/.exec(issue)?.[1];
  if (k && Number.isFinite(Number(k)))
    return {
      kind: 'conditioning' as const,
      message:
        'Stability unresolved (scaled condition number ' +
        k +
        '). Check short spans, releases and stiffness contrasts before changing supports.',
    };
}
const recovered = {
  kind: 'relativeTee' as const,
  message:
    'Recovered using relative tee translations. Joint stiffness and restraints are unchanged. This retry has no accuracy certificate.',
};

interface BoundaryCheck<T> {
  diagnosis?: ReturnType<typeof diagnosis> | typeof recovered;
  conditionId: string;
  issue: string | null;
  failedCase?: string;
  supports?: number;
  warnings?: string[];
  totals?: T;
}
export function checkSupportSheets<T = never>(
  network: RequestNetwork,
  execute: (request: string) => string,
  read?: (sheet: SupportLoadSheet) => T,
): BoundaryCheck<T>[] {
  const ids = network.conditions.length ? network.conditions.map((c) => c.id) : ['DEFAULT'];
  if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length)
    throw Error('Resolve missing or duplicate condition IDs first.');
  return ids.map((conditionId, conditionIndex) => {
    const reply = JSON.parse(
      execute(
        JSON.stringify({ command: 'supportLoadSheet', network, conditionIndex, sheetOptions: { occasional: [] } }),
      ),
    );
    const s: SupportLoadSheet = reply.data;
    if (reply.status !== 'ok') {
      const issue = String(reply.message || 'Load sheet unavailable.');
      const failedCase = /^(SUS|OPE|Do|De|Dt)(?: \([^)]+\))?(?=:)/.exec(issue)?.[0];
      return { conditionId, issue, failedCase, diagnosis: diagnosis(issue) };
    }
    if (s.conditionId !== conditionId) throw Error('The load sheet belongs to a different condition.');
    const issue = !s.converged
      ? 'Support contact did not converge.'
      : s.initialStiffnessOnly
        ? 'Initial stiffness only.'
        : s.transferIssue || (!s.supports.length ? 'No support rows.' : null);
    return {
      conditionId,
      issue,
      supports: s.supports.length,
      warnings: s.warnings,
      ...(!issue && s.warnings?.some((w) => w.includes('Recovered with relative tee translations'))
        ? { diagnosis: recovered }
        : {}),
      ...(read && !issue ? { totals: read(s) } : {}),
    };
  });
}
export type BoundaryChecks = ReturnType<typeof checkSupportSheets>;
