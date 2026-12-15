/** What a proposed support layout changes against the current one, before it is applied. */
import { collectIssues } from "./issues.ts";
import type { Issue, PipingBundle, PipingNetwork } from "./types.ts";

export interface PreviewRow {
  label: string;
  before: string;
  after: string;
  /** The value rises by enough to read; every row is better when lower. */
  worse: boolean;
}

export interface SupportPreview {
  /** Points that gain, lose or change their support. */
  added: number[];
  removed: number[];
  changed: number[];
  rows: PreviewRow[];
  /** Failures of the proposed layout that the current one does not have. */
  newFailures: Issue[];
  resolvedFailures: number;
}

const supported = (net: PipingNetwork) =>
  new Map(net.nodes.filter((n) => n.support.kind !== "free").map((n) => [n.id, n.support]));

/** A failure without its numbers: the same check at the same place with another ratio is not new. */
const failureKey = (i: Issue) => [i.source, i.edgeId ?? "", i.nodeId ?? "", i.message.replace(/[\d.,]+/g, "#")].join("|");

export function previewSupports(current: PipingBundle, proposed: PipingBundle): SupportPreview {
  const [a, b] = [supported(current.network), supported(proposed.network)];
  const ids = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y);
  const fails = (bundle: PipingBundle) => collectIssues(bundle).filter((i) => i.severity === "fail");
  const [failsA, failsB] = [fails(current), fails(proposed)];
  const [keysA, keysB] = [new Set(failsA.map(failureKey)), new Set(failsB.map(failureKey))];

  const row = (label: string, value: (b: PipingBundle) => number, text: (v: number) => string): PreviewRow => {
    const [x, y] = [value(current), value(proposed)];
    const [before, after] = [text(x), text(y)];
    return { label, before, after, worse: y > x && before !== after };
  };
  const pct = (v: number) => `${(v * 100).toFixed(1)} %`;
  const count = (v: number) => String(v);
  const pumpRatio = (bundle: PipingBundle) =>
    Math.max(0, ...(bundle.evaluation.stress.pumpChecks ?? []).map((c) => c.annexF ?? c.ratio ?? 0));
  const rows = [
    row("Estimated cost (USD)", (x) => x.evaluation.estimatedCostUsd, (v) => Math.round(v).toLocaleString("en-US")),
    row("Failed checks", (x) => fails(x).length, count),
    row("Sustained stress S_L / S_h", (x) => x.evaluation.stress.maxSlRatio, pct),
    row("Displacement range S_E / S_A", (x) => x.evaluation.stress.maxSeRatio, pct),
    row("Largest displacement (mm)", (x) => x.evaluation.stress.maxDisplacementM * 1000, (v) => v.toFixed(1)),
    row("Runs over the suggested span", (x) => x.evaluation.longSpanEdges.length, count),
  ];
  if (pumpRatio(current) > 0 || pumpRatio(proposed) > 0) {
    rows.push(row("API 610 nozzle loads, worst ratio", pumpRatio, (v) => v.toFixed(2)));
  }
  return {
    added: ids.filter((id) => !a.has(id)),
    removed: ids.filter((id) => !b.has(id)),
    changed: ids.filter((id) => a.has(id) && b.has(id) && JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id))),
    rows,
    newFailures: failsB.filter((i) => !keysA.has(failureKey(i))),
    resolvedFailures: failsA.filter((i) => !keysB.has(failureKey(i))).length,
  };
}
