import { strainerFrame } from "./strainer.ts";
import type { Issue, PipingBundle, PipingNetwork, SelectionTarget } from "./types.ts";

const pumpWarning = /API 610 check failed for pump ['"](.+?)['"]\s*\(ratio\s+([\d.eE+-]+)/i;
export function collectIssues({ network, evaluation, importFormat, importWarnings }: PipingBundle): Issue[] {
  const issues = [...(evaluation.issues ?? legacyIssues(evaluation))];
  if (!evaluation.feasible && !issues.some((issue) => issue.severity === "fail")) {
    issues.push({ severity: "fail", source: "Evaluation", message: "Solver reported an infeasible design." });
  }
  for (const edge of network?.edges ?? []) {
    if (!edge.strainer) continue;
    let message = "Drawing only. Review extraction space and account separately for pressure loss and weight.";
    try { strainerFrame(network, edge, edge.strainer); }
    catch (error) { message = "Strainer hidden. " + (error instanceof Error ? error.message : "Check its dimensions."); }
    issues.push({severity:"warn", source:"Strainer", edgeId:edge.id, message:"E"+edge.id+" · "+message});
  }
  return issues.concat(importIssues({importFormat, importWarnings}));
}

export function importIssues({importFormat, importWarnings}: Pick<PipingBundle, "importFormat" | "importWarnings">): Issue[] {
  const issues: Issue[] = [];
  const format = importFormat && /^(pcf|cii|xml|json)$/i.test(importFormat) ? importFormat.toUpperCase() : "file";
  for (const message of importWarnings ?? []) {
    issues.push({ severity: "warn", source: "Import", message: `Original ${format} import: ${message}` });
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

export function checkModelInputs(network: PipingNetwork): Issue[] {
  const issues: Issue[] = [];
  const warn = (message: string, target: Pick<Issue, "nodeId" | "edgeId"> = {}) => {
    issues.push({ severity: "warn", source: "Input check", message, ...target });
  };
  const points = new Map(network.nodes.map((node) => [node.id, node]));
  const connected = new Set<number>();
  const edgeIds = new Set<number>();
  if (points.size !== network.nodes.length) warn("Some point numbers are duplicated.");
  if (!network.edges.length) warn("The line has no runs.");
  if (!network.conditions.length) warn("The line has no operating conditions.");
  for (const edge of network.edges) {
    const from = points.get(edge.from);
    const to = points.get(edge.to);
    const target = { edgeId: edge.id };
    if (edgeIds.has(edge.id)) warn(`Run E${edge.id} is duplicated.`, target);
    edgeIds.add(edge.id);
    if (!from || !to) {
      warn(`Run E${edge.id} references a missing point.`, target);
    } else {
      connected.add(from.id);
      connected.add(to.id);
      if (from.position.every((value, axis) => value === to.position[axis])) {
        warn(`Run E${edge.id} has zero length.`, target);
      }
    }
    if (!Number.isFinite(edge.kind.dn) || edge.kind.dn <= 0) warn(`Run E${edge.id} has an invalid DN.`, target);
    if (!Object.hasOwn(network.materials, edge.material)) warn(`Run E${edge.id} references a missing material.`, target);
  }
  for (const node of network.nodes) {
    if (!connected.has(node.id)) warn(`Point N${node.id} is disconnected.`, { nodeId: node.id });
  }
  for (const obstacle of network.obstacles) {
    if (obstacle.min.some((min, axis) => min >= obstacle.max[axis])) warn(`Obstacle ${obstacle.name} has invalid bounds.`);
  }
  return issues;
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

/** Structural links do not connect fluid domains. Do not invent a pressure reference. */
export function missingHeadIssues(network: PipingNetwork): Issue[] {
  const links = new Map(network.nodes.map(n => [n.id, [] as number[]]));
  for (const edge of network.edges) {
    links.get(edge.from)?.push(edge.to);
    links.get(edge.to)?.push(edge.from);
  }
  const heads = new Set(network.nodes.filter(n => n.hydraulic.kind === "tank" || n.hydraulic.kind === "reservoir").map(n => n.id));
  const pending = new Set(links.keys());
  const issues: Issue[] = [];
  for (const nodeId of pending) {
    const queue = [nodeId];
    pending.delete(nodeId);
    for (const id of queue) {
      for (const next of links.get(id) ?? []) if (pending.delete(next)) queue.push(next);
    }
    if (!queue.some(id => heads.has(id))) {
      issues.push({ severity: "fail", source: "Hydraulics", nodeId,
        message: `No reservoir or tank in the circuit containing N${nodeId} (${queue.length} points). Check the connections and specify a pressure reference.` });
    }
  }
  return issues;
}
