import { screenLimits, screenRule, stressBasis, stressQuantity, stressReview } from "./commercial-ends.ts";
import type { ComparisonCase, Report } from "./commercial-benchmark.ts";

function empty() {
  return {
    ends: 0,
    complete: 0,
    within: 0,
    flagged: 0,
    force: 0,
    moment: 0,
    stress: 0,
    rigid: 0,
    otherMissing: 0,
    pending: 0,
  };
}
type Totals = ReturnType<typeof empty>;

function byCase(c: ComparisonCase, index: number) {
  const counts = empty();
  const missing = new Map<string, number>();
  let peak: number | null = null;
  for (const x of stressReview(c)) {
    counts.ends++;
    if (c.pendingBranchSifs?.[x.node]) counts.pending++;
    if (!x.screen) {
      missing.set(x.reason, 1 + (missing.get(x.reason) ?? 0));
      if (x.unreportedRigid) counts.rigid++;
      else counts.otherMissing++;
      continue;
    }
    counts.complete++;
    const { ratio, ratios } = x.screen;
    peak = Math.max(peak ?? 0, ratio);
    if (ratio > 1) counts.flagged++;
    else counts.within++;
    for (const key of ["force", "moment", "stress"] as const) if (ratios[key] > 1) counts[key]++;
  }
  return { index, basis: stressBasis(c), counts, peak, missing: Object.fromEntries(missing) };
}

export function screenReport(r: Pick<Report, "cases">) {
  const totals = empty();
  const cases = r.cases.flatMap((c, i) => (stressQuantity(c) ? [byCase(c, i)] : []));
  for (const { counts } of cases)
    for (const field of Object.keys(totals) as (keyof Totals)[]) totals[field] += counts[field];
  return {
    version: "end-screen/1",
    status: "hold",
    verdict: null,
    signOff: false,
    rule: screenRule,
    limits: screenLimits,
    totals,
    cases,
  };
}
