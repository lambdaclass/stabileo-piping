import type { Issue, PipingBundle, PipingNetwork, SelectionTarget } from "./types.ts";

const pumpWarning = /API 610 check failed for pump ['"](.+?)['"]\s*\(ratio\s+([\d.eE+-]+)/i;
// Structured issues from the Rust evaluation: "pump 'PUMP_A' fails API 610 nozzle loads (ratio 200.870, ...)".
const pumpIssue = /pump ['"](.+?)['"] fails API 610 nozzle loads\s*\(ratio\s+([\d.eE+-]+)/i;

export function collectIssues({ evaluation, importWarnings }: PipingBundle): Issue[] {
  const issues = [...(evaluation.issues ?? legacyIssues(evaluation))];
  if (!evaluation.feasible && !issues.some((issue) => issue.severity === "fail")) {
    issues.push({ severity: "fail", source: "Evaluation", message: "Solver reported an infeasible design." });
  }
  for (const message of importWarnings ?? []) {
    issues.push({ severity: "warn", source: "Import", message });
  }
  return issues;
}

function legacyIssues({ violations, stress, hydraulics }: PipingBundle["evaluation"]): Issue[] {
  const issues: Issue[] = [];
  const checkedPumps = new Set<string>();
  for (const check of stress.pumpChecks ?? []) {
    if ((check.annexF ?? 0) <= 1 && check.passed !== false) continue;
    const ratio = (check.annexF ?? 0) > 1 ? check.annexF : check.ratio ?? check.annexF;
    const message = ratio === undefined ? `API 610 ${check.label} failed` : `API 610 ${check.label} ×${ratio.toFixed(1)}`;
    issues.push({ severity: "fail", source: "API 610", message, edgeId: check.edgeId });
    checkedPumps.add(check.label.toLowerCase());
  }
  for (const message of violations) {
    issues.push({ severity: "fail", source: "Evaluation", message });
  }
  for (const message of stress.warnings) {
    // Older solvers report the same API 610 failure in both fields.
    const pump = message.match(pumpWarning);
    if (pump && checkedPumps.has(pump[1].toLowerCase())) continue;
    const severity = /fail|exceed/i.test(message) ? "fail" : /held|not converge|undecided/i.test(message) ? "warn" : "info";
    issues.push({ severity, source: "Stress", message });
  }
  for (const message of hydraulics.warnings) {
    issues.push({ severity: "warn", source: "Hydraulics", message });
  }
  return issues;
}

export function issueReason({ message }: Issue): string {
  const pump = message.match(pumpWarning) ?? message.match(pumpIssue);
  if (pump) return `API 610 ${pump[1]} ×${Number(pump[2]).toFixed(1)}`;
  return message;
}

export function issueTarget(issue: Issue, network: PipingNetwork): SelectionTarget {
  const { message } = issue;
  if (issue.edgeId != null && network.edges.some((edge) => edge.id === issue.edgeId)) {
    return { kind: "edge", id: issue.edgeId };
  }
  if (issue.nodeId != null && network.nodes.some((node) => node.id === issue.nodeId)) {
    return { kind: "node", id: issue.nodeId };
  }
  const edgeRef = message.match(/\b(?:edge|pipe)\s*#?\s*(\d+)\b|\bE(\d+)\b/i);
  const edgeId = Number(edgeRef?.[1] ?? edgeRef?.[2]);
  const nodeId = Number(message.match(/\bnode\s*#?\s*(\d+)\b/i)?.[1]);
  if (network.nodes.some((node) => node.id === nodeId)) return { kind: "node", id: nodeId };
  if (network.edges.some((edge) => edge.id === edgeId)) return { kind: "edge", id: edgeId };

  const names = new Set(message.toLowerCase().match(/[\p{L}\p{N}_.-]+/gu)?.map((name) => name.replace(/[.]+$/, "")));
  const edge = network.edges.find(({ name }) => name && names.has(name.toLowerCase()));
  if (edge) return { kind: "edge", id: edge.id };
  const node = network.nodes.find(({ name }) => name && names.has(name.toLowerCase()));
  if (node) return { kind: "node", id: node.id };

  // Imported tags can contain spaces. Match those as complete names too.
  const text = message.toLowerCase();
  const multiwordEdge = network.edges.find(({ name }) => name?.includes(" ") && text.includes(name.toLowerCase()));
  if (multiwordEdge) return { kind: "edge", id: multiwordEdge.id };
  const multiwordNode = network.nodes.find(({ name }) => name?.includes(" ") && text.includes(name.toLowerCase()));
  return multiwordNode ? { kind: "node", id: multiwordNode.id } : null;
}
