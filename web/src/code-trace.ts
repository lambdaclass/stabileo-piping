import { ignoredBendEvidence } from "./types.ts";
import type { AllowableSustained, SustainedSupportState, CoupledConstraints, ElementStressResult, Issue, PipingNetwork, TemperatureMap } from "./types.ts";

// The references and row decisions come from piping-api::clauses::element_checks.
// Keep nullable quantities, repeated pressure rows and the audit's separate scope.
export interface TraceCheck {
  edgeId: number;
  element: string;
  check: "wallThickness" | "sustained" | "expansion";
  code: { equation: string; formula: string; clause: string; citation: string; verified: boolean };
  computed: number | null;
  allowable: number | null;
  unit: string;
  ratio: number | null;
  pass: boolean | null;
  incompleteReason?: "range" | "range and SIF" | "ignored bend" | "ignored bend and SIF"
    | "range and ignored bend" | "range, ignored bend and SIF";
  loadCase: string;
  supportState?: string;
  sif?: [number, number];
  sifSource?: string;
}

export interface StressEnd {
  elementId: number;
  solverNodeId: number;
  start: boolean;
  conditionId: string;
  frictionlessRepeat: boolean;
  subtractConditionId?: string;
  subtractFrictionlessRepeat?: boolean;
  axialKn: number;
  momentsKnm: [number, number, number];
  pressureThrustKn?: number;
  areaM2: number;
  sectionModulusM3: number;
  indices: [number, number, number, number];
  inPlaneYz?: [number, number];
  stressScale: number;
}

interface TraceEdge {
  slSupportState?: SustainedSupportState;
  seSupportState?: SustainedSupportState;
  slInstalledMpa?: number;
  saSustained?: AllowableSustained;
  slEnd?: StressEnd;
  seEnd?: StressEnd;
  seRange?: { fromCondition?: string | null; toCondition: string };
  edgeId: number;
  slMpa: number;
  shMpa: number;
  seMpa: number;
  saMpa: number;
  governingRatio: number;
  pressureThicknessOk: boolean;
  temperatureWithinLimits: boolean;
  flexibilityFactorK: number;
  sifSource?: { kind: string; branchType?: string | null };
}
export interface TraceData {
  elementChecks: TraceCheck[];
  evaluation: {
    stress: {
      converged: boolean;
      passed: boolean;
      edges: TraceEdge[];
      warnings: string[];
      solverDiagnostics?: { cases: string[]; code: string; severity: string; message: string }[];
      unverifiedSifNodes?: number[];
      ignoredBendNodes?: number[];
      directionalTeeNodes?: number[];
      certificate: {note: string};
    };
    issues: Issue[];
    temperatureMaps?: TemperatureMap[];
  };
}

export function traceState(row: TraceCheck) {
  if (row.pass === false) return "Fail";
  if (row.incompleteReason || row.pass !== true || ![row.computed, row.allowable, row.ratio].every(Number.isFinite)) return "Incomplete";
  return "Pass";
}

function validEnd(end: StressEnd, conditions: Set<string>, sustained: boolean, range?: TraceEdge["seRange"]) {
  const vector = (v: number[], n: number) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  if (!Number.isSafeInteger(end.elementId) || !Number.isSafeInteger(end.solverNodeId) ||
      typeof end.start !== "boolean" || typeof end.frictionlessRepeat !== "boolean" ||
      !conditions.has(end.conditionId) || !Number.isFinite(end.axialKn) ||
      !vector(end.momentsKnm, 3) || !vector(end.indices, 4) ||
      (end.inPlaneYz !== undefined && !vector(end.inPlaneYz, 2)) ||
      ![end.stressScale, end.areaM2, end.sectionModulusM3].every(v => Number.isFinite(v) && v > 0))
    return false;
  const single = end.subtractConditionId === undefined && end.subtractFrictionlessRepeat === undefined;
  if (sustained) return single && Number.isFinite(end.pressureThrustKn);
  if (end.pressureThrustKn !== undefined) return false;
  if (range?.fromCondition == null) return single && (!range || range.toCondition === end.conditionId);
  return range.fromCondition === end.conditionId && range.toCondition === end.subtractConditionId &&
    conditions.has(range.toCondition) && typeof end.subtractFrictionlessRepeat === "boolean";
}

export function buildTrace(network: PipingNetwork, data: TraceData, version: string,
  networkSha256: string, constraints: CoupledConstraints) {
  const { stress, issues, temperatureMaps } = data.evaluation;
  if (!stress.converged) throw Error("Stress did not converge. Code evidence withheld.");
  const bends = ignoredBendEvidence(network, stress.ignoredBendNodes, stress.warnings, issues);
  if (bends.damaged) throw Error("Invalid ignored bend evidence. Recalculate before tracing.");
  const ignored = new Set(bends.nodes);
  const ids = new Set(network.edges.map(e => e.id));
  const conditions = new Set(network.conditions.map(c => c.id));
  if (conditions.size !== network.conditions.length || network.conditions.some(c => !c.id.trim()))
    throw Error("Missing or ambiguous condition ID.");
  if (!conditions.size) conditions.add("DEFAULT");
  const results = new Map(stress.edges.map(e => [e.edgeId, e]));
  if (ids.size !== network.edges.length || results.size !== stress.edges.length || stress.edges.some(e => !ids.has(e.edgeId)))
    throw Error("Unknown or repeated edge ID in code evidence.");
  const byEdge = new Map<number, TraceCheck[]>();
  for (const row of data.elementChecks) {
    // An expanded report can also include independent load cases. Keep those
    // out of the coupled trace and its static geometry holds.
    if (["hydrotestLongitudinal", "hydrotestHoop", "occasional"].includes(row.check)) continue;
    if (!results.has(row.edgeId)) throw Error("Check without a matching stress result.");
    if (!byEdge.has(row.edgeId)) byEdge.set(row.edgeId, []);
    const list = byEdge.get(row.edgeId)!;
    if (row.check !== "wallThickness" && list.some(other => row.check === other.check))
      throw Error("Ambiguous stress check on E" + row.edgeId + ".");
    list.push(row);
  }
  const edges = network.edges.map(edge => {
    const result = results.get(edge.id);
    let checks = byEdge.get(edge.id) ?? [];
    if (ignored.size) {
      // Older reports may have returned passing rows beside the compiler warning.
      checks = checks.map((row): TraceCheck => {
        if (row.pass === false || row.incompleteReason?.includes("ignored bend")) return row;
        const range = row.incompleteReason?.includes("range");
        const sif = row.incompleteReason?.includes("SIF") || (!range && row.pass == null && !!row.sif);
        return { ...row, pass: null, incompleteReason: range
          ? (sif ? "range, ignored bend and SIF" : "range and ignored bend")
          : (sif ? "ignored bend and SIF" : "ignored bend") };
      });
    }
    // Older engines have no member-end evidence. Reject malformed evidence when present.
    if (result?.slEnd && !validEnd(result.slEnd, conditions, true))
      throw Error("Invalid sustained member-end evidence on E" + edge.id + ".");
    if (result?.seEnd && !validEnd(result.seEnd, conditions, false, result.seRange))
      throw Error("Invalid expansion member-end evidence on E" + edge.id + ".");
    const missing = ["wallThickness", "sustained", "expansion"].filter(check => !checks.some(row => row.check === check));
    const cases = network.conditions.map(c => {
      const maps = temperatureMaps?.filter(m => m.conditionId === c.id) ?? [];
      const temps = maps.length === 1 ? maps[0].edges.filter(e => e.edgeId === edge.id) : [];
      return {id: c.id, pressurePa: c.pressurePa, temperatureC: c.temperatureC, cycles: c.cycles,
        stressTemperatureC: temps.length === 1 ? temps[0].stressTemperatureC : undefined};
    });
    return {edgeId: edge.id, name: edge.name, from: edge.from, to: edge.to, material: edge.material,
      dn: edge.kind.dn, schedule: edge.kind.schedule, cases, result, checks, missing};
  });
  // Keep the engine's envelope order for tied ratios. Never pick by rounded values.
  edges.sort((a,b) => (b.result?.governingRatio ?? -1) - (a.result?.governingRatio ?? -1));
  return {
    format: "piping-code-trace/1", source: "generateReport.elementChecks", version,
    networkSha256, networkName: network.name, constraints,
    scope: "Coupled wall, sustained and expansion checks. Row verdicts only. Citation verification applies to the reference. No sign-off, occasional or hydrotest review.",
    limits: "Local actions apply only to the indicated solver end. Expansion actions are signed differences. Declared pressures may differ from coupled pressures.",
    stressPassed: stress.passed && !ignored.size, ignoredBendNodes: bends.nodes,
    certificate: stress.certificate, unverifiedSifNodes: stress.unverifiedSifNodes ?? [],
    directionalTeeNodes: stress.directionalTeeNodes ?? [],
    warnings: stress.warnings, solverDiagnostics: stress.solverDiagnostics ?? [], issues, edges,
  };
}
export type CodeTrace = ReturnType<typeof buildTrace>;

/** Screen against a different solve (for example a saved result with custom constraints). */
export function matchesActive(trace: CodeTrace, active: ElementStressResult[], bends: readonly number[] = []) {
  if (bends.length !== trace.ignoredBendNodes.length || bends.some((n, i) => n !== trace.ignoredBendNodes[i])) return false;
  const results = new Map(active.map(row => [row.edgeId, row]));
  if (results.size !== active.length || results.size !== trace.edges.filter(e => e.result).length) return false;
  return trace.edges.every(({result,edgeId}) => {
    const row = results.get(edgeId);
    if (!result || !row) return !row && !result;
    return result.pressureThicknessOk === row.pressureThicknessOk &&
      result.temperatureWithinLimits === row.temperatureWithinLimits &&
      (["slMpa","shMpa","seMpa","saMpa","governingRatio"] as const).every(k =>
        row[k] !== undefined && Number.isFinite(result[k]) && Math.abs(row[k] - result[k]) <= 1e-9 * Math.max(1, Math.abs(result[k])));
  });
}
