import { collectIssues } from "./issues.ts";
import { commonConditions, compareResults } from "./revision-results.ts";
import type { PipingNetwork, PipingBundle, Issue } from "./types.ts";

export type Size = { dn?: number; schedule: string };
export type StudyRequest = { network: PipingNetwork; ids: number[]; dn?: number };
type Lookup = (dn: number, schedule: string) => number | undefined;

export function studyPipes(net: PipingNetwork, ids: number[]) {
  const selected = new Set(ids);
  const pipes = net.edges.filter(e => selected.has(e.id));
  if (!ids.length || ids.length !== selected.size || pipes.length !== ids.length ||
      new Set(pipes.map(e => e.id)).size !== ids.length || pipes.some(e => e.kind.kind !== "pipe"))
    throw Error("Select existing pipes only, once each.");
  if (pipes.some(e => e.strainer)) throw Error("Remove the strainer before changing pipe size or route.");
  const locked = pipes.filter(e => net.stressData?.inlineComponents?.[e.id] || Object.hasOwn(net.stressData?.sections ?? {}, e.id));
  if (locked.length) throw Error("Imported sections are locked. Remove " + locked.map(e => "E" + e.id).join(", ") + " from the selection.");
  return pipes;
}

/** Changing a DN never inserts a transition, changes a nozzle or rescales a bend. */
export function resizePipes(net: PipingNetwork, ids: number[], size: Size, lookup: Lookup) {
  const network = structuredClone(net);
  const pipes = studyPipes(network, ids);
  const resized = new Set<number>();
  const changed: number[] = [];
  const review = new Set<string>();
  for (const edge of pipes) {
    const kind = edge.kind;
    const dn = size.dn ?? kind.dn;
    const area = Number.isInteger(dn) && dn > 0 && dn <= 0xffff_ffff ? lookup(dn, size.schedule) : undefined;
    if (!area || !Number.isFinite(area) || area < 0)
      throw Error("No exact catalogue section for DN" + dn + " Sch " + size.schedule + " on E" + edge.id + ".");
    if (kind.dn === dn && kind.schedule === size.schedule) continue;
    changed.push(edge.id);
    if (kind.dn !== dn) {
      resized.add(edge.from);
      resized.add(edge.to);
      if (kind.kind === "pipe" && kind.bendRadiusM) review.add("E" + edge.id + " bend radius retained");
    }
    kind.dn = dn;
    kind.schedule = size.schedule;
  }
  const selected = new Set(ids);
  for (const edge of network.edges) {
    if (selected.has(edge.id)) continue;
    for (const node of [edge.from, edge.to]) {
      if (resized.has(node)) review.add("N" + node + " connects to " + edge.kind.kind + " E" + edge.id);
    }
  }
  return { network, changed, review: [...review] };
}

type Peak = { condition: string; item: string; change: number };
export function reactionChange(before: PipingBundle, after: PipingBundle, metric: "force" | "moment") {
  // Compare vectors at the same support and condition, never envelope magnitudes.
  let peak: Peak | undefined;
  const conditions = commonConditions(before.network, after.network);
  if (conditions.length !== before.network.conditions.length || conditions.length !== after.network.conditions.length)
    throw Error("Operating conditions differ.");
  for (const condition of conditions) {
    const rows = compareResults(before, after, metric, condition, "distance");
    if (!rows.length || rows.some(r => r.delta === undefined)) throw Error("Incomplete reaction pairs for " + condition + ".");
    const top = rows[0];
    if (!peak || top.delta! > peak.change) peak = { condition, item: top.item, change: top.delta! };
  }
  return peak;
}

export interface StudyRow {
  size?: Size;
  changed: number[];
  review: string[];
  status: "pass" | "fail" | "incomplete" | "unavailable";
  error?: string;
  cost?: number;
  ratio?: number;
  velocity?: number;
  force?: Peak;
  moment?: Peak;
  issues: Issue[];
  networkSha256?: string;
}

export function summarizeSize(bundle: PipingBundle, baseline?: PipingBundle): StudyRow {
  const { stress, hydraulics, estimatedCostUsd, maxVelocityMS, designVerdict, feasible } = bundle.evaluation;
  const issues = collectIssues(bundle);
  const converged = stress.converged && hydraulics.converged;
  const status = !converged ? "unavailable" : designVerdict;
  const review: string[] = [];
  if (!converged) review.push("Solve did not converge");
  if (stress.unverifiedSifNodes.length)
    review.push("Unverified junction factors at " + stress.unverifiedSifNodes.map(n => "N" + n).join(", "));
  const row: StudyRow = { status, changed: [], review, issues };
  if (Number.isFinite(estimatedCostUsd)) row.cost = estimatedCostUsd;
  if (stress.converged && Number.isFinite(stress.maxRatio)) row.ratio = stress.maxRatio;
  if (hydraulics.converged && Number.isFinite(maxVelocityMS)) row.velocity = maxVelocityMS;
  if (row.status === "pass" && (!feasible || !stress.pass || stress.unverifiedSifNodes.length ||
      issues.some(i => i.severity === "fail") || row.ratio === undefined || row.velocity === undefined))
    row.status = "incomplete";
  if (baseline && converged) {
    try {
      row.force = reactionChange(baseline, bundle, "force");
      row.moment = reactionChange(baseline, bundle, "moment");
      if (!row.force || !row.moment) review.push("No paired operating reactions.");
    } catch (error) { review.push(String(error)); }
  }
  return row;
}

/** Gross metal area of the recorded annulus, before any corrosion deduction. */
export function sectionReview(net: PipingNetwork, id: number, lookup: Lookup) {
  const edge = net.edges.find(e => e.id === id);
  const section = net.stressData?.sections?.[id];
  if (!edge || !section) return;
  const { odM, wallM, rigidMassKg } = section;
  const isRigid = rigidMassKg != null;
  const valid = Number.isFinite(odM) && Number.isFinite(wallM) && odM > 2 * wallM && wallM > 0;
  const area = !isRigid && valid ? Math.PI * wallM * (odM - wallM) : undefined;
  const ref = area && edge.kind.kind === "pipe" ? lookup(edge.kind.dn, edge.kind.schedule) : undefined;
  const delta = ref && ref > 0 && Number.isFinite(ref) && area ? 100 * (area / ref - 1) : undefined;
  return { odM, wallM, rigidMassKg, delta, corrosion: section.corrosionAllowanceM ?? net.stressData?.corrosionAllowanceM };
}
