import { designSummary } from "./design-check.ts";
import { baseResultWarning } from "./load-cases.ts";
import { elementReview, type Cell } from "./reports.ts";
import { modelReference } from "./model-reference.ts";
import { comparisonDialog, duplicateKeys, type Comparison, type ComparisonTable, type Results } from "./comparison-dialog.ts";
import type { PipingEdge } from "./types.ts";

export function elementLabel(edge: PipingEdge) {
  return [`E${edge.id}`, `N${edge.from} → N${edge.to}`, edge.name].filter(Boolean).join(" · ");
}

const percent = (ratio: number) => (100 * ratio).toFixed(1);
const valid = (ratio?: number): ratio is number => typeof ratio === "number" && ratio >= 0 && Number.isFinite(100 * ratio);

function envelope({ bundle, units }: Results, id: number) {
  const { stress, unlinkedPreview } = bundle.evaluation;
  const rows = stress.elements.filter(e => e.edgeId === id);
  const e = rows[0];
  if (unlinkedPreview || rows.length !== 1 || !valid(e.sustainedRatio) || !valid(e.expansionRatio))
    return "Unavailable";
  const exp = e.expansionRatio > e.sustainedRatio;
  const range = e.seRange;
  const allowable = exp ? e.saMpa : e.shMpa;
  return [
    `${percent(Math.max(e.expansionRatio, e.sustainedRatio))}% ${exp ? "EXP" : "SUS"}`,
    exp && range && `${range.fromCondition || "installed"} → ${range.toCondition}`,
    allowable !== undefined && allowable > 0 && `${exp ? "S_A" : "S_h"} ${units.fmt("stress", allowable)} ${units.label("stress")}`,
    exp && e.seEquivalentCycles !== undefined && `${e.seEquivalentCycles} equivalent cycles`,
    !e.pressureThicknessOk && "Wall thickness failed",
    e.temperatureWithinLimits === false && "Material temperature outside limits",
  ].filter(Boolean).join(" · ");
}

/** The static envelope may use a different allowable after cycle adjustment.
 * Compare supplied ratios at full precision. This is a reading aid, never a verdict. */
export function elementComparison(source: Results, edge: PipingEdge): ComparisonTable {
  const { bundle, set, units, preview } = source;
  const { evaluation } = bundle;
  const duplicates = duplicateKeys(set);
  const readings = set.cases.map(lc => {
    const list = lc.stresses?.filter(s => s.edgeId === edge.id) ?? [];
    const missing = evaluation.unlinkedPreview ? "Saved results are not linked to this model."
      : duplicates.has(lc.key) ? "Ambiguous load case."
      : list.length > 1 ? "Duplicate stresses for this element."
      : !list.length ? lc.stressNA || "No stress reported for this element." : "";
    const s = missing ? undefined : list[0];
    const ratio = valid(s?.ratio) ? s.ratio : undefined;
    const stress = Number.isFinite(s?.stressMpa) ? s?.stressMpa : undefined;
    const limit = s?.allowableMpa !== undefined && Number.isFinite(s.allowableMpa) && s.allowableMpa > 0
      ? s.allowableMpa : undefined;
    return { lc, s, missing, ratio, stress, limit };
  });
  const max = readings.reduce((peak, r) => Math.max(peak, r.ratio ?? -1), -1);
  const leaders = readings.filter(r => r.ratio === max);
  const count = readings.filter(r => r.ratio !== undefined).length;
  const additional = set.cases.some(lc => lc.type === "OCC" || lc.type === "HYD");
  return {
    title: `${bundle.network.name} · ${elementLabel(edge)} · All cases`,
    highlights: [
      { label: "Highest case ratio", keys: leaders.map(r => r.lc.key), tone: max > 1 ? "fail" : undefined,
        value: count ? `${percent(max)}% · ${leaders.map(r => r.lc.name + " " + r.lc.type).join(", ")}` : "Unavailable" },
      { label: "Static envelope", value: envelope(source, edge.id) },
      { label: additional ? "Base design" : preview ? "Saved model" : "Whole model", value: designSummary(evaluation).text,
        tone: evaluation.designVerdict === "fail" ? "fail" : evaluation.designVerdict === "pass" ? undefined : "warn" },
    ],
    caption: [
      preview && "Saved preview.",
      additional && "Review occasional and hydrotest checks separately from the base design.",
      `${count} of ${readings.length} cases report a ratio. — means unavailable or not applicable.`,
      baseResultWarning(evaluation), set.actionNote,
    ].filter(Boolean).join(" "),
    columns: ["Case", "Combination", units.head("Code stress", "stress"), units.head("Allowable", "stress"),
      "Ratio %", "Basis and review"],
    numeric: [2, 3, 4],
    rows: readings.map(({ lc, s, missing, ratio, stress, limit }) => {
      const first: Cell = { text: lc.name + " " + lc.type };
      if (s && ratio !== undefined) first.caseTarget = { id: edge.id, caseKey: lc.key, caseName: lc.name, report: "elements" };
      const over = (ratio !== undefined && ratio > 1) || (stress !== undefined && limit !== undefined && stress > limit);
      const incomplete = s && (stress === undefined || limit === undefined || ratio === undefined);
      const review = elementReview(lc, edge, evaluation.stress);
      const note: Cell = { text: [
        over && "Over allowable.", ratio === max && "Highest case ratio.",
        incomplete && "Incomplete reading.", lc.verified !== true && "Unverified load case.",
        missing, lc.conditionId, s && lc.codeCheck, s?.note, s && review,
      ].filter(Boolean).join(" ") };
      if (over) note.tone = "fail";
      else if (incomplete || lc.verified !== true || review || (missing && !lc.stressStatus)) note.tone = "warn";
      const use: Cell = { text: ratio !== undefined ? percent(ratio) : "—" };
      if (over) use.tone = "fail";
      return [first, { text: lc.combo }, { text: units.fmt("stress", stress) },
        { text: units.fmt("stress", limit) }, use, note];
    }),
  };
}

export function compareElementCases(source: Comparison) {
  comparisonDialog(source, "element", source.bundle.network.edges, elementLabel, elementComparison, query => {
    const ref = modelReference(query);
    const tag = query.toLowerCase();
    return edge => ref ? ref.matches({ edgeId: edge.id, from: edge.from, to: edge.to })
      : (edge.name ?? "").toLowerCase().includes(tag);
  });
}
