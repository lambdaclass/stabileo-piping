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
}
export type Pattern = Fabrication & { offset: Vec3 };
export type Objective = "balanced" | "expansion" | "nozzle" | "loss" | "cost";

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
  const plans: Pattern[] = [];
  for (const scale of [0.5, 0.75, 1])
    for (const angle of [45, 90] as const)
      for (const inletFraction of [0.5, 0.6, 0.7])
        for (const outletFraction of [0.35, 0.5, 0.65])
          plans.push({ offset: s.travel.map((x) => x * scale) as Vec3, angle, inletFraction, outletFraction });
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

export function route(net: PipingNetwork, s: Search, p: Pattern, catalog?: VisualCatalog) {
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
    const spans = pipeSpans(network, result.affected, 0, () => 0);
    for (const run of result.routes) {
      const chain = run.ids.map((e) => result.affected.find((a) => a.id === e)!);
      const inlet = chain.some((e) => [e.from, e.to].includes(unit.from));
      const port = inlet ? unit.from : unit.to;
      for (const edge of chain) {
        const [a, b] = spans.find((h) => h.bendNode === undefined && h.edge.id === edge.id)!.points;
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
  }
  const elbows = routes.reduce((n, r) => n + r.ids.length - 1, 0);
  return { network, affected, contacts, ports, restraints, routes, access: [], legs, elbows };
}

export function connections(net: PipingNetwork, pumps: number[]) {
  return pumps.map((id) => {
    const e = net.edges.find((e) => e.id === id)!;
    return net.edges
      .filter((l) => l.id !== id && [l.from, l.to].some((n) => n === e.from || n === e.to))
      .map((l) => l.id);
  });
}
export function readings(bundle: PipingBundle, pumps: number[], extraUsd: number, paths: number[][]) {
  const { stress, hydraulics } = bundle.evaluation;
  const summary = summarizeSize(bundle);
  if (summary.status === "unavailable") throw Error("Network did not converge.");
  const selected = pumps.map((id) => stress.pumpChecks?.find((c) => c.edgeId === id));
  const cases = selected.flatMap((c, i) => (c?.cases ?? []).map((k) => ({ ...k, pump: pumps[i] })));
  const missing =
    selected.some((c) => !c?.cases?.length) || cases.some((c) => c.passed == null || c.table5 == null);
  const decision = cases.some((c) => c.passed === false)
    ? "Fail"
    : missing
      ? "Not evaluated"
      : cases.some((c) => c.requiresPurchaserApproval)
        ? "Purchaser approval required"
        : "Table 5";
  const nozzle = missing ? undefined : Math.max(...cases.map((c) => c.table5!));
  const duty = pumps.map((id) => hydraulics.edges.find((e) => e.edgeId === id));
  const flows = duty.map((e) => e?.flowM3S);
  const margins = duty.map((e) => e?.pump?.npshMarginM ?? e?.npshMarginM);
  const npsh = margins.every(Number.isFinite) ? Math.min(...(margins as number[])) : undefined;
  const head = paths.map((ids) =>
    ids.reduce((h, id) => h + Math.abs(hydraulics.edges.find((e) => e.edgeId === id)?.headLossM ?? NaN), 0),
  );
  const loss = head.every(Number.isFinite) ? Math.max(...(head as number[])) : undefined;
  const cost = summary.cost == null ? undefined : summary.cost + extraUsd;
  const expansion = stress.maxSeRatio;
  const peak = summary.ratio;
  const reasons: string[] = [];

  if (missing || decision === "Fail") reasons.push("API 610 · " + decision);
  if (npsh == null || npsh <= 0) reasons.push("Check NPSH margin.");
  if (duty.some((e) => !e || e.pump?.closed || e.pump?.outsideRatedFlow || !(e.flowM3S > 0)))
    reasons.push("Check pump duty.");
  if (![loss, peak, cost, expansion, nozzle].every(Number.isFinite)) reasons.push("Incomplete comparison.");
  const dutyNeedsReview = reasons.length > 0;
  if (summary.status !== "pass") reasons.push("Network verdict · " + summary.status);
  return {
    cases,
    decision,
    nozzle,
    flows,
    npsh,
    loss,
    cost,
    expansion,
    peak,
    reasons,
    verdict: summary.status,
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
};
const keys = ["expansion", "nozzle", "loss", "cost"] as const;

// The same eligibility order applies to each view. Min-max scaling avoids
// adding unlike units. A constant objective contributes no preference.
export function rank(rows: Option[], by: Objective) {
  const tier = (m: Metrics) =>
    (m.verdict === "pass" ? 0 : m.verdict === "incomplete" ? 3 : 6) +
    (m.dutyNeedsReview ? 2 : m.decision === "Purchaser approval required" ? 1 : 0);
  const score = new Map<Option, number>();
  for (const t of new Set(rows.map((r) => tier(r.metrics)))) {
    const group = rows.filter((r) => tier(r.metrics) === t);
    for (const key of keys) {
      if (by !== "balanced" && by !== key) continue;
      // A few ulps of hydraulic noise must never count as a full objective.
      const value = (r: Option) => Number(r.metrics[key]?.toFixed(key === "cost" ? 2 : 8));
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
      tier(a.metrics) - tier(b.metrics) ||
      score.get(a)! - score.get(b)! ||
      Math.abs(a.pattern.outletFraction - 0.5) - Math.abs(b.pattern.outletFraction - 0.5),
  );
}
