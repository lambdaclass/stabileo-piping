import { baseResultWarning } from "./load-cases.ts";
import { reactionBasis, sifReview, supportTypeLabel, type Cell, type ReportTable } from "./reports.ts";
import type { PipingNode } from "./types.ts";
import { comparisonDialog, duplicateKeys, type Results, type Comparison } from "./comparison-dialog.ts";

function label(node: PipingNode) {
  return [`N${node.id}`, node.name, supportTypeLabel(node.support)].filter(Boolean).join(" · ");
}

/** Read signed case results directly. Support load sheets and envelopes
 * use a different basis and cannot fill gaps in these readings. */
export function supportComparison({ bundle, set, units, preview }: Results, node: PipingNode): ReportTable {
  const duplicates = duplicateKeys(set);
  const { evaluation } = bundle;
  const review = [baseResultWarning(evaluation), sifReview(evaluation.stress.unverifiedSifNodes)].filter(Boolean).join(" ");
  const axes = ["X", "Y", "Z"];
  return {
    title: `${bundle.network.name} · ${label(node)} · All cases`,
    caption: [
      preview ? "Saved preview." : "",
      "Load exerted by the support on the pipe. Global axes, Z up. — means unavailable.",
      review, set.actionNote,
    ].filter(Boolean).join(" "),
    columns: ["Case", "Combination", ...axes.map(a => units.head("F" + a, "force")),
      ...axes.map(a => units.head("M" + a, "moment")), "Basis and review"],
    numeric: [2, 3, 4, 5, 6, 7],
    rows: set.cases.map(lc => {
      const readings = lc.reactions?.filter(r => r.nodeId === node.id) ?? [];
      const r = readings[0];
      const missing = evaluation.unlinkedPreview ? "Saved results are not linked to this model."
        : duplicates.has(lc.key) ? "Ambiguous load case."
        : readings.length > 1 ? "Duplicate reactions for this support."
        : !r ? lc.reactionsNA || "No reaction reported for this support."
        : [r.forceKn, r.momentKnm].some(v => v?.length !== 3 || !v.every(Number.isFinite))
          ? "Incomplete reaction components." : "";
      const first: Cell = { text: lc.name + " " + lc.type };
      if (!missing) first.caseTarget = { id: node.id, caseKey: lc.key, caseName: lc.name, report: "restraints" };
      const values = missing ? Array<string>(6).fill("—")
        : [...r.forceKn.map(v => units.fmt("force", v)), ...r.momentKnm.map(v => units.fmt("moment", v))];
      const basis = [
        lc.verified !== true && "Unverified load case.",
        missing, lc.type === "OPE" && lc.conditionId ? lc.conditionId : lc.description,
        reactionBasis(lc),
      ].filter(Boolean).join(" ");
      const note: Cell = { text: basis };
      if (lc.verified !== true || missing) note.tone = "warn";
      return [first, { text: lc.combo }, ...values.map(text => ({ text })), note];
    }),
  };
}

export function compareSupportCases(source: Comparison) {
  const reported = new Set<number>();
  for (const c of source.set.cases) for (const r of c.reactions ?? []) reported.add(r.nodeId);
  const nodes = source.bundle.network.nodes.filter(n => n.support.kind !== "free" || reported.has(n.id));
  comparisonDialog(source, "support", nodes, label, supportComparison);
}
