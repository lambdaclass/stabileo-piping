import { nozzleBendNote, reviewedPumpCase } from "./nozzle-schedule.ts";
import { pipeLosses } from "./pipe-loss.ts";
import { beamCases } from "./pump-seat-beam.ts";
import { bearingSites, bearingLayouts, seatLoads, type Bearing } from "./pump-rack.ts";
import type { RouteRack } from "./bypass-rack.ts";
import { DEFAULT_CONSTRAINTS } from "./types.ts";
import { pipeSpans } from "./bypass-pipe-clearance.ts";
import { relocate, type Fabrication } from "./equipment-move.ts";
import { summarizeSize } from "./pipe-study.ts";
import type { VisualCatalog } from "./catalog.ts";
import type { PipingNetwork, PipingBundle, Vec3 } from "./types.ts";

export interface Search {
  pumps: number[];
  travel: Vec3;
  minInletDn: number;
  minStraightM: number;
  elbowUsd: number;
  rests?: { friction: number; extraUsd: number; maxGapM?: number };
}
export type Pattern = Fabrication & { offset: Vec3; restFraction?: number; members?: number[] };
export type Objective = "beam" | "balanced" | "expansion" | "nozzle" | "loss" | "cost";

export function patterns(s: Search): Pattern[] {
  if (!s.pumps.length || s.pumps.length > 8 || new Set(s.pumps).size !== s.pumps.length)
    throw Error("Select one to eight distinct pumps.");
  if (
    s.travel.length !== 3 ||
    !s.travel.every(Number.isFinite) ||
    Math.hypot(...s.travel) < 0.001 ||
    ![s.minInletDn, s.minStraightM, s.elbowUsd].every((v) => Number.isFinite(v) && v >= 0)
  )
    throw Error("Enter travel of at least 1 mm and nonnegative limits and prices.");
  if (s.rests && ![s.rests.friction, s.rests.extraUsd].every((v) => Number.isFinite(v) && v >= 0))
    throw Error("Enter nonnegative rest friction and installation allowance.");
  const gap = s.rests?.maxGapM;
  if (gap !== undefined && (!Number.isFinite(gap) || gap < DEFAULT_CONSTRAINTS.minClearanceM))
    throw Error("Maximum beam gap must allow the minimum pipe clearance.");
  const plans: Pattern[] = [];
  for (const scale of [0.5, 0.75, 1])
    for (const angle of [45, 90] as const)
      for (const inletFraction of [0.5, 0.6, 0.7])
        for (const outletFraction of s.rests ? [0.2, 0.35, 0.5, 0.65] : [0.35, 0.5, 0.65]) {
          const plan = {
            offset: s.travel.map((x) => x * scale) as Vec3,
            angle,
            inletFraction,
            outletFraction,
          };
          plans.push(plan);
          if (s.rests && gap === undefined)
            for (const restFraction of [1 / 3, 1 / 2, 2 / 3]) plans.push({ ...plan, restFraction });
        }
  return plans;
}

// Work away from the port until the first branch. A common header valve
// cannot isolate a single pump. Catalogue families describe layout only.
function valveTrain(net: PipingNetwork, port: number, pump: number, catalog?: VisualCatalog) {
  const valves: string[] = [];
  const seen = new Set([pump]);
  let node = port;
  for (;;) {
    const links = net.edges.filter((e) => e.from === node || e.to === node);
    const next = links.filter((e) => !seen.has(e.id));
    if (links.length !== 2 || next.length !== 1 || next[0].kind.kind === "pump") break;
    const edge = next[0];
    if (edge.kind.kind === "valve")
      valves.push(
        edge.kind.control?.type === "check"
          ? "check"
          : (catalog?.valves.find((v) => v.edge === edge.id)?.family ?? "unclassified"),
      );
    seen.add(edge.id);
    node = edge.to === node ? edge.from : edge.to;
  }
  return valves;
}

export function inspectPump(net: PipingNetwork, id: number, catalog?: VisualCatalog) {
  const unit = net.edges.find((e) => e.id === id);
  if (!unit || unit.kind.kind !== "pump") throw Error("Expected pump E" + id + ".");
  const incoming = valveTrain(net, unit.from, id, catalog),
    outgoing = valveTrain(net, unit.to, id, catalog);
  const isolation = (v: string) => ["gate", "ball", "butterfly"].includes(v);
  const check = outgoing.indexOf("check");
  const notes: string[] = [];
  if (!incoming.some(isolation)) notes.push("Verify individual suction isolation.");
  if (check < 0) notes.push("Verify discharge check valve.");
  if (!outgoing.some((v, i) => isolation(v) && i > check))
    notes.push("Verify discharge isolation downstream of the check valve.");
  if (
    !["body", "motor"].every((part) =>
      catalog?.envelopes.some((e) => e.anchor === "edge" && e.id === id && e.part === part),
    )
  )
    notes.push("Motor and casing bounds unconfirmed.");
  if (net.obstacles.some((o) => o.id.startsWith("ACCESS-E" + id + "-")))
    notes.push("Existing access reservations stay fixed. Recheck removal space at the new position.");
  else notes.push("Verify maintenance and motor removal space.");
  return { pump: id, incoming, outgoing, notes };
}

export interface TrialRest {
  pump: number;
  node: number;
  position: Vec3;
  bearing?: Bearing;
}

// Work on the new horizontal leg between the two inlet elbows. Its downstream
// half keeps the elbow, radius and loss exactly once. The original K lives on
// the first leg and does not move. Fractions always start on the header side.
function splitSuction(
  network: PipingNetwork,
  pump: number,
  ids: number[],
  fraction: number,
  friction: number,
): TrialRest {
  if (!(fraction > 0 && fraction < 1) || !Number.isFinite(friction) || friction < 0)
    throw Error("Invalid sliding rest inputs.");
  if (ids.length !== 3) throw Error("No suction offset for a rest.");
  const edge = network.edges.find((e) => e.id === ids[1])!;
  if (edge.kind.kind !== "pipe" || edge.strainer) throw Error("Rest needs a pipe without a strainer.");
  const a = network.nodes.find((n) => n.id === edge.from)!.position;
  const b = network.nodes.find((n) => n.id === edge.to)!.position;
  if (Math.abs(a[2] - b[2]) > 1e-8) throw Error("Rest needs a horizontal offset.");
  const port = network.edges.find((e) => e.id === pump)!.from;
  const forward = network.edges.find((e) => e.id === ids[2])!.to === port;
  const f = forward ? fraction : 1 - fraction;
  const position = a.map((x, i) => x + (b[i] - x) * f) as Vec3;
  if (network.nodes.some((n) => Math.hypot(...position.map((x, i) => x - n.position[i])) <= 1e-6))
    throw Error("Rest would coincide with an existing node.");
  const node = Math.max(...network.nodes.map((n) => n.id)) + 1;
  const id = Math.max(...network.edges.map((e) => e.id)) + 1;
  if (Math.max(node, id) > 0xffffffff) throw Error("No available IDs for a rest.");
  network.nodes.push({
    id: node,
    position,
    support: { kind: "rest", friction },
    hydraulic: { kind: "junction", demandM3S: 0 },
  });
  network.edges.push({ ...structuredClone(edge), id, from: node });
  edge.to = node;
  delete edge.kind.bendRadiusM;
  if (edge.hydraulicData) {
    edge.hydraulicData = { ...edge.hydraulicData };
    delete edge.hydraulicData.fittings;
    if (!Object.keys(edge.hydraulicData).length) delete edge.hydraulicData;
  }
  ids.splice(2, 0, id);
  return { pump, node, position };
}

// Discover real stations on the unsplit trial. A selected layout is always
// checked against the current rack again in route(), including on preview.
export function beamPatterns(
  net: PipingNetwork,
  s: Search,
  p: Pattern,
  catalog?: VisualCatalog,
  rack?: RouteRack,
): Pattern[] {
  const gap = s.rests?.maxGapM;
  if (gap === undefined) return [p];
  const trial = route(net, { ...s, rests: undefined }, p, catalog);
  const choices = s.pumps.map((id) => {
    const inlet = trial.legs.find((l) => l.pump === id && l.side === "inlet");
    const run = trial.routes.find((r) => inlet && r.ids.includes(inlet.edge));
    if (!run) throw Error("Missing suction run on E" + id + ".");
    return bearingSites(trial.network, id, run.ids, run.turn, s.minStraightM, rack, gap);
  });
  return bearingLayouts(choices).map((members) => ({ ...p, members }));
}

export function route(net: PipingNetwork, s: Search, p: Pattern, catalog?: VisualCatalog, rack?: RouteRack) {
  const gap = s.rests?.maxGapM;
  if (
    gap !== undefined
      ? !Number.isFinite(gap) || p.members?.length !== s.pumps.length || p.restFraction !== undefined
      : p.members !== undefined
  )
    throw Error("Expected one beam per pump for a rack layout.");
  let network = net;
  const affected: PipingNetwork["edges"] = [];
  const ports = new Set<number>(),
    contacts = new Set<number>();
  const routes: ReturnType<typeof relocate>["routes"] = [];
  const restraints: string[] = [];
  const legs: {
    pump: number;
    side: string;
    edge: number;
    dn: number;
    straightM: number;
    nozzle: boolean;
    angle: number;
  }[] = [];
  for (const id of s.pumps) {
    const unit = network.edges.find((e) => e.id === id);
    if (!unit || unit.kind.kind !== "pump") throw Error("Missing pump E" + id + ".");
    const links = network.edges.filter(
      (e) => e.id !== id && [e.from, e.to].some((n) => n === unit.from || n === unit.to),
    );
    if (links.length !== 2 || links.some((e) => affected.some((a) => a.id === e.id)))
      throw Error("Each pump needs two independent connecting pipes.");
    if (
      [unit.kind.suctionDn, unit.kind.dischargeDn].some((d) => d != null && d !== unit.kind.dn) ||
      links.some((e) => e.kind.dn !== unit.kind.dn)
    )
      throw Error("Resolve changes of nozzle size separately.");
    if (links.some((e) => e.hydraulicData?.fittings?.length))
      throw Error("Locate existing hydraulic fittings before splitting these runs.");
    if (
      links.some(
        (e) =>
          catalog?.lines.some((l) => l.edge === e.id) ||
          catalog?.reducers.some((r) => r.edge === e.id) ||
          catalog?.envelopes.some((v) => v.anchor === "edge" && v.id === e.id),
      )
    )
      throw Error("Review catalogue assignments on the connecting pipes first.");
    const result = relocate(network, id, p.offset, 0.0015 * unit.kind.dn, p);
    network = result.network;
    result.contacts.forEach((n) => contacts.add(n));
    result.ports.forEach((n) => ports.add(n));
    affected.push(...result.affected);
    restraints.push(...result.restraints);
    routes.push(...result.routes);
  }
  const elbows = routes.reduce((n, r) => n + r.ids.length - 1, 0);
  const rests: TrialRest[] = [];
  const chains = routes.map((run) => {
    const source = net.edges.find((e) => e.id === run.source)!;
    const pump = net.edges.find(
      (e) => s.pumps.includes(e.id) && [source.from, source.to].some((n) => e.from === n || e.to === n),
    )!;
    const inlet = [source.from, source.to].includes(pump.from);
    if (inlet && (p.restFraction !== undefined || gap !== undefined)) {
      if (!s.rests) throw Error("Enable sliding rest search first.");
      let bearing: Bearing | undefined;
      if (gap !== undefined) {
        const member = p.members![s.pumps.indexOf(pump.id)];
        bearing = bearingSites(network, pump.id, run.ids, run.turn, s.minStraightM, rack, gap).find(
          (b) => b.member === member,
        );
        if (!bearing) throw Error("M" + member + " does not bear the suction offset of E" + pump.id + ".");
      }
      const rest = splitSuction(network, pump.id, run.ids, bearing?.fraction ?? p.restFraction!, s.rests.friction);
      if (bearing) rest.bearing = bearing;
      rests.push(rest);
      contacts.add(rest.node);
    }
    return { run, id: pump.id, inlet, port: inlet ? pump.from : pump.to };
  });
  if (gap !== undefined && rests.length !== s.pumps.length) throw Error("Missing suction seats.");
  // relocate clones the entire network per pump. Resolve all references on
  // the final network before checking lengths, or earlier splits go stale.
  const byId = new Map(network.edges.map((e) => [e.id, e]));
  const changed = [...s.pumps, ...routes.flatMap((r) => r.ids)].map((id) => byId.get(id)!);
  const spans = pipeSpans(network, changed, 0, () => 0);
  const arcs = new Set(spans.map((span) => span.bendNode));
  for (const { run, id, inlet, port } of chains) {
    const chain = run.ids.map((e) => byId.get(e)!);
    if (chain.some((e) => e.kind.kind === "pipe" && e.kind.bendRadiusM && !arcs.has(e.to)))
      throw Error("Rest or route would remove an elbow.");
    for (const edge of chain) {
      const span = spans.find((h) => h.bendNode === undefined && h.edge.id === edge.id);
      if (!span) throw Error("Missing straight span on E" + edge.id + " after elbow trimming.");
      const [a, b] = span.points;
      const straightM = a.distanceTo(b),
        nozzle = [edge.from, edge.to].includes(port);
      if (straightM + 1e-9 < s.minStraightM) throw Error("Straight spool too short after elbow trims.");
      if (inlet && nozzle && straightM + 1e-9 < (s.minInletDn * edge.kind.dn) / 1000)
        throw Error("Suction straight below project target.");
      legs.push({
        pump: id,
        side: inlet ? "inlet" : "outlet",
        edge: edge.id,
        dn: edge.kind.dn,
        straightM,
        nozzle,
        angle: run.turn,
      });
    }
  }
  return { network, affected: changed, contacts, ports, restraints, routes, access: [], legs, elbows, rests };
}

export function connections(net: PipingNetwork, pumps: number[]) {
  return pumps.map((id) => {
    const e = net.edges.find((e) => e.id === id)!;
    return net.edges
      .filter((l) => l.id !== id && [l.from, l.to].some((n) => n === e.from || n === e.to))
      .map((l) => l.id);
  });
}
export function readings(
  bundle: PipingBundle,
  pumps: number[],
  extraUsd: number,
  paths: number[][],
  rests: TrialRest[] = [],
  rack?: RouteRack,
) {
  const { stress, hydraulics } = bundle.evaluation;
  const summary = summarizeSize(bundle);
  if (summary.status === "unavailable") throw Error("Network did not converge.");
  const ignored = stress.ignoredBendNodes;
  const geometryNote = nozzleBendNote(ignored);
  const verdict = geometryNote && summary.status === "pass" ? "incomplete" : summary.status;
  const selected = pumps.map((id) => stress.pumpChecks?.find((c) => c.edgeId === id));
  const cases = selected.flatMap((c, i) =>
    (c?.cases ?? []).map(k => ({ ...reviewedPumpCase(k, ignored), pump: pumps[i] })));
  const missing = selected.some(c => !c?.cases?.length) ||
    cases.some(c => (c.passed == null && !c.geometryHeld) || !Number.isFinite(c.table5));
  const decision = selected.some((p) => p?.passed === false) || cases.some((c) => c.passed === false)
    ? "Fail"
    : missing
      ? "Not evaluated"
      : geometryNote
        ? "Incomplete"
        : cases.some((c) => c.requiresPurchaserApproval)
          ? "Purchaser approval required"
          : "Table 5";
  const nozzle = missing ? undefined : Math.max(...cases.map((c) => c.table5!));
  const duty = pumps.map((id) => hydraulics.edges.find((e) => e.edgeId === id));
  const flows = duty.map((e) => e?.flowM3S);
  const margins = duty.map((e) => e?.pump?.npshMarginM ?? e?.npshMarginM);
  const npsh = margins.every(Number.isFinite) ? Math.min(...(margins as number[])) : undefined;
  const localLoss = pipeLosses(bundle);
  const head = paths.map((ids) => {
    if (ids.length < 2 || new Set(ids).size !== ids.length) return NaN;
    return ids.reduce((h, id) => h + Math.abs(localLoss(id) ?? NaN), 0);
  });
  const loss = head.length && head.length === pumps.length && head.every(Number.isFinite)
    ? Math.max(...head) : undefined;
  const cost = summary.cost == null ? undefined : summary.cost + extraUsd;
  const expansion = stress.maxSeRatio;
  const peak = summary.ratio;
  const reasons: string[] = [];

  if (geometryNote) reasons.push(geometryNote);
  if (missing || decision === "Fail") reasons.push("API 610 · " + decision);
  if (npsh == null || npsh <= 0) reasons.push("Check NPSH margin.");
  if (duty.some((e) => !e || e.pump?.closed || e.pump?.outsideRatedFlow || !(e.flowM3S > 0)))
    reasons.push("Check pump duty.");
  if (![loss, peak, cost, expansion, nozzle].every(Number.isFinite)) reasons.push("Incomplete comparison.");
  const dutyNeedsReview = reasons.length > 0;
  if (verdict !== "pass") reasons.push("Network verdict · " + verdict);
  const loads = rests.some((r) => r.bearing) ? seatLoads(bundle, rests) : undefined;
  const spans = loads && rack ? beamCases(rack.beams, rests, loads) : undefined;
  const primary = spans?.filter((c) => c.key !== "susHeldForceKn");
  const beam =
    primary?.length && primary.every((c) => c.span) ? Math.max(...primary.map((c) => c.span!.peakKnm)) : undefined;
  return {
    ...(loads ? { seatLoads: loads, beamCases: spans, beam } : {}),
    cases,
    ...(ignored?.length ? { ignoredBendNodes: ignored } : {}),
    decision,
    nozzle,
    flows,
    npsh,
    loss,
    cost,
    expansion,
    peak,
    reasons,
    verdict,
    dutyNeedsReview,
    notes: [...summary.review, ...summary.issues.map((i) => i.message)],
    spans: bundle.evaluation.longSpanEdges,
  };
}
export type Metrics = ReturnType<typeof readings>;
export type Option = {
  pattern: Pattern;
  metrics: Metrics;
  elbows: number;
  inlet: number;
  removal: { pump: number; directions?: string[] }[];
  warnings: string[];
  rests: TrialRest[];
  frictionless?: Metrics;
};
export function zeroFriction(net: PipingNetwork) {
  const copy = structuredClone(net);
  for (const { support } of copy.nodes) {
    if (support.kind === "guide" || support.kind === "lineStop" || support.kind === "rest") support.friction = 0;
  }
  return copy;
}

export function installedAllowance(s: Search, elbows: number, rests: number) {
  const extra = elbows * s.elbowUsd + rests * (s.rests?.extraUsd ?? 0);
  if (!Number.isFinite(extra) || extra < 0) throw Error("Check installation allowances.");
  return extra;
}

const keys = ["expansion", "nozzle", "loss", "cost"] as const;

// The same eligibility order applies to each view. Min-max scaling avoids
// adding unlike units. A constant objective contributes no preference.
export function rank(rows: Option[], by: Objective) {
  const grade = (m: Metrics) =>
    (m.verdict === "pass" ? 0 : m.verdict === "incomplete" ? 3 : 6) +
    (m.dutyNeedsReview ? 2 : m.decision === "Purchaser approval required" ? 1 : 0);
  // A favourable as-modelled trial cannot hide a failed zero-friction repeat.
  const tier = (r: Option) => Math.max(grade(r.metrics), r.frictionless ? grade(r.frictionless) : 0);
  const score = new Map<Option, number>();
  for (const t of new Set(rows.map(tier))) {
    const group = rows.filter((r) => tier(r) === t);
    for (const key of by === "beam" ? (["beam"] as const) : keys) {
      if (by !== "balanced" && by !== key) continue;
      // A few ulps of hydraulic noise must never count as a full objective.
      const value = (r: Option) => {
        const base = r.metrics[key];
        const both = r.frictionless && (key === "nozzle" || key === "expansion" || key === "beam");
        const v = both ? Math.max(base ?? NaN, r.frictionless![key] ?? NaN) : base;
        return Number(v?.toFixed(key === "cost" ? 2 : 8));
      };
      const values = group.map(value).filter((x): x is number => x != null && Number.isFinite(x));
      const low = Math.min(...values),
        span = Math.max(...values) - low;
      for (const r of group) {
        const v = value(r);
        score.set(
          r,
          (score.get(r) ?? 0) + (v == null || !Number.isFinite(v) ? Infinity : span ? (v - low) / span : 0),
        );
      }
    }
  }
  return [...rows].sort(
    (a, b) =>
      tier(a) - tier(b) ||
      score.get(a)! - score.get(b)! ||
      Math.abs(a.pattern.outletFraction - 0.5) - Math.abs(b.pattern.outletFraction - 0.5),
  );
}
