import { isReviewSource, type EvaluationResult, type Issue } from "./types.ts";

export function ignoredBendReview(nodes: readonly number[] = []): string {
  if (!nodes.length) return "";
  const ids = nodes.map(id => "N" + id).join(", ");
  return `Ignored bend ${nodes.length === 1 ? "radius" : "radii"} at ${ids}. Review the straight-corner model and recalculate.`;
}

// Report the coupled decision. A case ratio, a linear error certificate and
// a project design check answer different questions.
export function designSummary(evaluation: EvaluationResult) {
  const { stress, designVerdict, issues = [] } = evaluation;
  const failures = issues.filter(i => i.severity === "fail");
  const check = failures.find(i => i.source === "stress" && i.stressLimitCheck)?.stressLimitCheck;
  const reasons: string[] = [];
  const upper = stress.certificate?.maxRatioUpperBound;
  if (check && stress.converged && !evaluation.evidenceIncomplete) {
    const { limit, basis } = check;
    const bound = basis === "upperBound";
    const value = bound ? upper : stress.maxRatio;
    // Missing or inconsistent saved data never supplies a quantitative reason.
    if (value !== undefined && Number.isFinite(value) && value > limit &&
        (!bound || (stress.certificate.linearCertified && stress.maxRatio <= value))) {
      const percent = (n: number, decimals: number) => (n * 100).toFixed(decimals) + "%";
      // A verdict must never read "90.0% exceeds 90.0%".
      const digits = [1, 2, 3, 4, 6, 9].find(d => percent(value, d) !== percent(limit, d));
      const fmt = (n: number) => digits === undefined ? String(n * 100) + "%" : percent(n,digits);
      const boundText = digits === undefined ? fmt(value)
        : (Math.ceil(value * 10 ** (digits + 2)) / 10 ** digits).toFixed(digits) + "%";
      reasons.push(bound
        ? `Envelope estimate ${fmt(stress.maxRatio)}. Numerical upper bound ${boundText} exceeds the ${fmt(limit)} design limit. Compliance is unconfirmed.`
        : `Stress envelope ${fmt(value)} exceeds the ${fmt(limit)} design limit.`);
    }
  }
  const explained = reasons.length > 0;
  const spans = evaluation.longSpanEdges?.length;
  if (spans && failures.some(i => i.source === "supports"))
    reasons.push(`Support span exceeded on ${spans} ${spans === 1 ? "run" : "runs"}.`);
  if (failures.some(i => i.source === "range")) reasons.push("Review the operating range.");
  if (failures.some(i => i.source === "npsh")) reasons.push("Required NPSH margin unavailable. Check the pump operating point.");
  if (stress.ignoredBendNodes?.length) reasons.push(ignoredBendReview(stress.ignoredBendNodes));
  const other = new Set(failures.filter(i => !isReviewSource(i.source) &&
    !(i.source === "supports" && spans) && !(i.source === "stress" && i.stressLimitCheck && explained)).map(i => i.source));
  if (other.size) reasons.push(`Failed checks · ${[...other].join(", ")}.`);
  const label = `Design ${(designVerdict ?? "incomplete").toUpperCase()}`;
  return { label, reason: reasons.join(" "), check, text: [label, ...reasons].join(" · ") };
}

/** Only collapse a terminal, fully identified list. Keep the original for
 * copying. Older exports and free-form messages can lack a structured list. */
export function runList(issue: Issue, runs: Set<number>) {
  if (issue.nodeId != null || issue.edgeId != null || issue.source === "range") return;
  const parts = issue.message.split(": ");
  if (parts.length < 2) return;
  const tail = parts.pop()!;
  if (!/^E\d+(?:, E\d+)+\.$/.test(tail)) return;
  const ids = tail.slice(0,-1).split(", ").map(id => Number(id.slice(1)));
  if (ids.length < 2 || new Set(ids).size !== ids.length || ids.some(id => !runs.has(id))) return;
  if (issue.edgeIds && (ids.length !== issue.edgeIds.length || ids.some((id,k) => id !== issue.edgeIds![k]))) return;
  return { ids, title: parts.join(": ") };
}
