import { seatSites, type RouteRack, type SeatSite } from "./bypass-rack.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { DEFAULT_CONSTRAINTS, type PipingBundle, type PipingNetwork, type Vec3 } from "./types.ts";
import type { TrialRest } from "./pump-routing.ts";

export const MAX_BEARING_LAYOUTS = 8;
export type Bearing = SeatSite & { fraction: number };

// Middle leg between the two suction bends, measured from the header even
// when the pipe runs from the nozzle. Retain both the trim and the clear spool.
export function bearingSites(
  network: PipingNetwork,
  pump: number,
  ids: number[],
  turn: number,
  minimumM: number,
  rack: RouteRack | undefined,
  maxGapM: number,
): Bearing[] {
  if (!rack) throw Error("Show a placed rack before requiring beams.");
  if (rack.omitted) throw Error("Rack geometry is incomplete. Check all member sections.");
  if (ids.length !== 3) throw Error("No suction offset for a beam.");
  const edge = network.edges.find((e) => e.id === ids[1])!;
  if (edge.kind.kind !== "pipe") throw Error("Expected a pipe for the suction seat.");
  const port = network.edges.find((e) => e.id === pump)!.from;
  const forward = network.edges.find((e) => e.id === ids[2])!.to === port;
  const position = (id: number) => network.nodes.find((n) => n.id === id)!.position;
  const a = position(forward ? edge.from : edge.to),
    b = position(forward ? edge.to : edge.from);
  if (Math.abs(a[2] - b[2]) > 1e-8 || (Math.abs(a[0] - b[0]) > 1e-8 && Math.abs(a[1] - b[1]) > 1e-8))
    throw Error("Beam seating needs a horizontal X or Y suction offset.");
  const diameter = exactPipeOdM(edge.kind.dn);
  if (!diameter) throw Error("Unknown suction pipe OD on E" + edge.id + ".");
  const radius = diameter / 2 + (edge.kind.insulationThicknessM ?? 0);
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  // relocate creates two equal turns here. route checks the split again
  // against the actual trimmed spans before a trial can reach the solver.
  const trim = edge.kind.bendRadiusM! * Math.tan((turn * Math.PI) / 360);
  const limit = trim + Math.max(0, minimumM - radius);
  const end: Vec3 = b.map((x, i) => (Math.abs(a[i] - x) < 1e-8 ? a[i] : x)) as Vec3;
  return seatSites(a, end, limit, limit, radius, rack, maxGapM)
    .filter((site) => {
      if (!Number.isFinite(site.gapM) || site.gapM < DEFAULT_CONSTRAINTS.minClearanceM) return false;
      // A beam above this candidate or another piece of steel can interrupt
      // the vertical bearing line. This is not a shoe footprint check.
      const x = site.axis === 0 ? site.coordinateM : a[0];
      const y = site.axis === 1 ? site.coordinateM : a[1];
      return !rack.boxes.some(
        (box) =>
          box.id !== "rack-" + site.member &&
          box.min[0] <= x &&
          x <= box.max[0] &&
          box.min[1] <= y &&
          y <= box.max[1] &&
          box.min[2] < a[2] - radius &&
          box.max[2] > site.topM,
      );
    })
    .map((site) => ({ ...site, fraction: site.alongM / length }));
}

// Distribute a bounded sample over the Cartesian product of pump seats.
// Do not materialise the product for large frames or groups of pumps.
export function bearingLayouts(choices: Bearing[][]) {
  if (!choices.length || choices.some((c) => !c.length))
    throw Error("No qualifying beam under every suction offset.");
  const total = choices.reduce((n, c) => n * c.length, 1);
  if (!Number.isSafeInteger(total)) throw Error("Too many seat combinations. Select fewer pumps.");
  const count = Math.min(total, MAX_BEARING_LAYOUTS);
  return Array.from({ length: count }, (_, i) => {
    let index = Math.round((total - 1) * (i / Math.max(count - 1, 1)));
    return choices.map((pool) => {
      const id = pool[index % pool.length].member;
      index = Math.floor(index / pool.length);
      return id;
    });
  });
}

// Keep each condition and basis together. Never transfer an independently
// enveloped component, or substitute the governing case for missing data.
export function seatLoads(bundle: PipingBundle, rests: TrialRest[]) {
  const {
    network,
    evaluation: { stress },
  } = bundle;
  const ids = network.conditions.length ? network.conditions.map((c) => c.id) : ["DEFAULT"];
  if (new Set(ids).size !== ids.length) throw Error("Ambiguous load conditions.");
  const sets = stress.conditionReactions?.length
    ? stress.conditionReactions
    : ids.length === 1
      ? [{ conditionId: ids[0], reactions: stress.reactions }]
      : [];
  return ids.flatMap((conditionId) => {
    const matches = sets.filter((s) => s.conditionId === conditionId);
    if (matches.length !== 1) throw Error("Missing or ambiguous reactions for " + conditionId + ".");
    return rests.map(({ node, bearing }) => {
      const rows = matches[0].reactions.filter((r) => r.nodeId === node);
      if (!bearing || rows.length !== 1) throw Error("Missing or ambiguous beam reaction at N" + node + ".");
      const onBeam = (force: Vec3) => {
        if (!Array.isArray(force) || force.length !== 3 || !force.every(Number.isFinite))
          throw Error("Invalid reaction at N" + node + ".");
        return force.map((f) => -f) as Vec3;
      };
      const r = rows[0];
      return {
        node,
        member: bearing.member,
        conditionId,
        opeForceKn: onBeam(r.opeForceKn),
        susForceKn: onBeam(r.susForceKn),
        ...(r.susHeldForceKn ? { susHeldForceKn: onBeam(r.susHeldForceKn) } : {}),
      };
    });
  });
}
