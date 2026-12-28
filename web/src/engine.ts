import { meshEvidence } from "./surge-mesh.ts";
import { readModalDiagnostics } from "./surge-diagnostics.ts";
import { recordingEvidence } from "./surge-recording.ts";
import { checkSupportComparison, supportHistories } from "./surge-support.ts";
import { checkRecord, holdUnlinked } from "./calculation-record.ts";
import { calculationNetwork } from "./pump-declaration.ts";
import { verifyStopRates, verifySheetRates } from "./line-stop-input.ts";
import { projectStressData, verifySupportInputs } from "./stress-data.ts";
import { restoreLineSpecs, restoreLoopLine, restoreSupportLines } from "./line-spec.ts";
import { readWarning, warningText } from "./import-warnings.ts";
import type { ReducerCandidate } from "./reducer-review.ts";
import { parseHydrotest, parseOccasional } from "./load-cases.ts";
import { checkUniqueProjectKeys } from "./project-json.ts";
import initWasm, * as wasmApi from "./wasm/piping_wasm.js";
import {
  DEFAULT_CONSTRAINTS,
  checkPendingBranches,
  normalizeBundle,
  readProjectBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  type CoupledConstraints,
  type EdgeKind,
  type FluidEvaluation,
  type FluidModel,
  type HydraulicCatalogs,
  type HydraulicNodeKind,
  type HydrotestResult,
  type MaterialSpec,
  type McpToolManifest,
  type OccasionalStressResult,
  type PipingBundle,
  type PipingNetwork,
  type RouteBuildRequest,
  type RouteResult,
  type SupportKind,
  type StabileoExport,
  type StabileoExportOptions,
  type SupportLoadEnvelope,
  type SupportLoadSheet,
  type Vec3,
} from "./types.ts";

export type EngineMode = "wasm" | "static";

export interface TimedBundleResult {
  bundle: PipingBundle;
  solveMs: number;
}

export interface OptimizeResult extends TimedBundleResult {
  trials: number;
  improved: boolean;
  summary: string;
}

export interface PlaceSupportsResult extends TimedBundleResult {
  addedSupports: number;
}

/** An occasional case of the support load sheet, given by a result already computed. */
export interface SheetOccasionalInput {
  kind: "wind" | "seismic" | "other";
  result: OccasionalStressResult;
}

export interface ImportOptions {
  /** CAESAR II XML input: read ASME B16.9 Table 11 reducer lengths as reducers. */
  inferB169Reducers?: boolean;
  reducerElements?: [number, number][];
  ciiName?: string;
}

export interface ImportSolveResult extends TimedBundleResult {
  format: string;
  warnings: string[];
  /** Import warning codes, in the order of `warnings` (e.g. `ciiXmlReducerCandidates`). */
  warningCodes: string[];
  reducerCandidates?: ReducerCandidate[];
  solveError?: string;
  summary: Record<string, unknown>;
}

export interface RouteBuildResponse extends TimedBundleResult {
  route: RouteResult;
}

interface WasmEnvelope {
  status?: string;
  data?: unknown;
  message?: string;
  details?: unknown;
}

function unwrapEnvelope(rawJson: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from WASM solver: ${msg}`);
  }
  return unwrapResponse(parsed);
}

/** One sentence per network validation error (piping_ir::ValidationError), or null if unknown. */
export function describeValidationError(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const e = error as Record<string, unknown>;
  const ids = (v: unknown, p: string) => (Array.isArray(v) ? v.map((x) => `${p}${x}`) : []);
  switch (e.kind) {
    case "invalidSupportOverride":
    case "invalidOperatingCase": return typeof e.message === "string" ? e.message : null;
    case "duplicateNodeId": return `Point N${e.node_id} is defined twice.`;
    case "duplicateEdgeId": return `Run E${e.edge_id} is defined twice.`;
    case "nonFiniteNodePosition": return `Point N${e.node_id} has an invalid position.`;
    case "unknownNodeRef": return `Run E${e.edge_id} refers to point N${e.node_id}, which does not exist.`;
    case "selfLoopEdge": return `Run E${e.edge_id} starts and ends at the same point N${e.node_id}.`;
    case "zeroLengthEdge": return `Run E${e.edge_id} has zero length.`;
    case "unknownPipeSize": return `Run E${e.edge_id}: DN${e.dn} Sch ${e.schedule} is not in the pipe catalog.`;
    case "unknownMaterial": return `Run E${e.edge_id}: material "${e.material}" is not defined in the model.`;
    case "invalidFluidProperty": return `The fluid property ${e.field} is not valid.`;
    case "invalidRoughness": return `Run E${e.edge_id} has an invalid roughness.`;
    case "invalidPumpCurve": return `Pump E${e.edge_id} has an invalid curve.`;
    case "invalidEdgeHydraulicData": return `Run E${e.edge_id}: ${e.message}`;
    case "noFixedHeadNode": return "No point has a fixed head (reservoir or tank), so the hydraulics have no pressure reference.";
    case "noStructuralSupport": return "The line has no support or anchor.";
    case "disconnectedGraph": {
      const list = ids(e.unreachable_nodes, "N");
      const shown = list.length > 6 ? `${list.slice(0, 6).join(", ")} and ${list.length - 6} more` : list.join(", ");
      return `${list.length === 1 ? "Point" : "Points"} ${shown} ${list.length === 1 ? "is" : "are"} not connected to the rest of the line.`;
    }
    case "emptyNetwork": return "The model has no runs.";
    default: return null;
  }
}

function unwrapResponse(parsed: unknown): unknown {
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const env = parsed as WasmEnvelope;
    if (env.status === "ok") {
      return env.data;
    }
    if (env.status === "error") {
      const errors = Array.isArray(env.details) ? env.details :
        (env.details as {validationErrors?: unknown} | undefined)?.validationErrors;
      const sentences = Array.isArray(errors) ? errors.map(describeValidationError) : [];
      if (sentences.length && sentences.every((s): s is string => s !== null)) {
        throw new Error(`The model is not valid. ${sentences.join(" ")}`);
      }
      const details =
        env.details !== undefined ? ` (${JSON.stringify(env.details).slice(0, 240)})` : "";
      throw new Error(`${env.message ?? "Solver error"}${details}`);
    }
  }
  return parsed;
}

/** Every design search and its final evaluation use the same operating fluid.
 * A caller can explicitly request a different basis for a separate study. */
function operatingConstraints(network: unknown, partial?: Partial<CoupledConstraints>): CoupledConstraints {
  const fluid = (network as Partial<PipingNetwork> | undefined)?.fluid;
  return {
    ...DEFAULT_CONSTRAINTS, ...partial,
    hydraulicOptions: {
      ...partial?.hydraulicOptions,
      useFluidProperties: partial?.hydraulicOptions?.useFluidProperties ?? (fluid?.propertyModel != null),
      includeLossDetails: partial?.hydraulicOptions?.includeLossDetails ?? true,
    },
  };
}

// The variant fields in these tagged Rust enums use snake_case on the wire.
function wasmHydraulic(hydraulic: HydraulicNodeKind) {
  switch (hydraulic.kind) {
    case "junction": return { kind: hydraulic.kind, demand_m3_s: hydraulic.demandM3S };
    case "reservoir": return { kind: hydraulic.kind, total_head_m: hydraulic.totalHeadM };
    case "tank": return { kind: hydraulic.kind, level_m: hydraulic.levelM, diameter_m: hydraulic.diameterM };
  }
}

function wasmSupport(support: SupportKind) {
  switch (support.kind) {
    case "guide":
    case "lineStop":
      return { kind: support.kind, clearance_m: support.clearanceM ?? 0, friction: support.friction ?? 0 };
    case "spring":
      return { kind: support.kind, rate_kn_m: support.rateKnM, cold_load_kn: support.coldLoadKn };
    case "flexible":
      return { kind: support.kind, k_trans_kn_m: support.kTransKnM, k_rot_knm_rad: support.kRotKnmRad };
    case "rest":
      return { kind: support.kind, friction: support.friction ?? 0 };
    default:
      return support;
  }
}

function wasmEdge(edge: EdgeKind) {
  switch (edge.kind) {
    case "pipe": {
      const { roughnessM, minorLossK, bendRadiusM, insulationThicknessM, insulationDensityKgM3, ...rest } = edge;
      return {
        ...rest,
        roughness_m: roughnessM,
        minor_loss_k: minorLossK,
        bend_radius_m: bendRadiusM,
        insulation_thickness_m: insulationThicknessM,
        insulation_density_kg_m3: insulationDensityKgM3,
      };
    }
    case "valve": {
      const { minorLossK, massKg, ...rest } = edge;
      return { ...rest, minor_loss_k: minorLossK, mass_kg: massKg };
    }
    case "pump": {
      const { suctionDn, dischargeDn, ...rest } = edge;
      return { ...rest, suction_dn: suctionDn, discharge_dn: dischargeDn };
    }
    default:
      return edge;
  }
}

export function toProjectNetwork(network: PipingNetwork) {
  return {
    ...network,
    nodes: network.nodes.map((node) => ({
      ...node,
      hydraulic: wasmHydraulic(node.hydraulic),
      support: wasmSupport(node.support),
    })),
    edges: network.edges.map((edge) => ({ ...edge, kind: wasmEdge(edge.kind) })),
  };
}

export function toWasmNetwork(network: PipingNetwork) {
  const wire = toProjectNetwork(network);
  return calculationNetwork(wire) as typeof wire;
}

type ImportDocument = Partial<PipingBundle> & {
  data?: Partial<PipingBundle>;
  reportInfo?: unknown;
  command?: string;
  conditionId?: string;
};

function withoutResults<T extends { evaluation?: unknown; report?: unknown }>(source: T) {
  const { evaluation: _evaluation, report: _report, ...rest } = source;
  return rest;
}

// Only the live engine ignores previous results. The preview, source notes
// and drawing restoration must still see the original project.
export function liveImport(content: string) {
  if (!content.trimStart().startsWith("{")) return { input: undefined, wire: content };
  const input = JSON.parse(content) as ImportDocument;
  const nodes = input.network?.nodes;
  // Older browser exports kept the viewer's camelCase fields inside tagged
  // node kinds. Detect those before removing any evaluation.
  const legacy = input.evaluation && Array.isArray(nodes) && nodes.some(node => {
    const hydraulic = node?.hydraulic;
    return hydraulic && typeof hydraulic === "object" &&
      ("demandM3S" in hydraulic || "totalHeadM" in hydraulic || "levelM" in hydraulic);
  });
  if (legacy) {
    checkUniqueProjectKeys(content);
    const network = toWasmNetwork(readProjectBundle(input).network);
    return {input, wire: JSON.stringify({network, command:input.command, importFormat:input.importFormat})};
  }

  const wrapped = !input.network && input.data?.network;
  const source = wrapped ? input.data! : input;
  const net = source.network ?? source;
  projectStressData(net);
  const calculation = calculationNetwork(net);
  const hasResults = "evaluation" in input || "report" in input ||
    (wrapped && ("evaluation" in source || "report" in source));
  // Serializing arbitrary JSON can change integer tokens, overflow to null
  // or collapse duplicate keys. Optimize only an exact workbench encoding.
  const compact = hasResults && JSON.stringify(input, null, content.startsWith("{\n  ") ? 2 : 0) === content;
  if (!compact && calculation === net) return {input, wire: content};
  // A byte-identical round trip already rules out duplicate fields. Rust
  // receives original pairs on the unchanged wire path above.
  if (!compact) checkUniqueProjectKeys(content);
  const document = source.network ? {...source, network: calculation} : calculation as ImportDocument;
  const body = compact ? withoutResults(document) : document;
  const wire = wrapped ? {...(compact ? withoutResults(input) : input), data: body} : body;
  return {input, wire: JSON.stringify(wire)};
}

type ReadSource = (project: Readonly<ImportDocument>) => void;

// Keep only inputs needed after the live solve. The previous evaluation and
// report can be released before the solver produces their replacements.
function liveInputs(content: string, readSource?: ReadSource) {
  const { input, wire } = liveImport(content);
  if (input) readSource?.(input);
  return {
    wire,
    source: input?.network ?? input?.data?.network ?? (input && withoutResults(input)),
    importFormat: input?.importFormat, command: input?.command, conditionId: input?.conditionId,
  };
}

export interface SupportChange {
  nodeId: number;
  from: { kind: string };
  to: { kind: string };
  phase: "repair" | "prune";
  costDeltaUsd: number;
}

export interface OptimizeSupportsResult {
  bundle: PipingBundle;
  changes: SupportChange[];
  initialSupportCostUsd: number;
  finalSupportCostUsd: number;
  evaluations: number;
  solveMs: number;
}

export interface ExactSupportsResult {
  bundle: PipingBundle;
  supported: number[];
  candidates: number[];
  supportCostUsd: number;
  optimal: boolean;
  nodesExplored: number;
  predictedMaxSlRatio: number;
  notes: string[];
  solveMs: number;
}

export type SurgeEventInput =
  | { kind: "valveClosure"; edgeId: number; closureTimeS: number; exponent?: number; startTimeS?: number }
  | {
      kind: "pumpTrip";
      edgeId: number;
      startTimeS?: number;
      inertia?: { inertiaKgM2: number; speedRpm: number; efficiency?: number; shutoffTorqueRatio?: number };
    };

type CirsocSiteInput = { zone: number; soil: string };

type FlangeAllowables = { flangeMpa: number; neckMpa: number; boltMpa: number; modulusMpa: number };

type FlangeDesignInput = {
  designPressureMpa: number;
  geometry: {
    flangeType: string; outsideDiameterMm: number; boreMm: number; boltCircleMm: number;
    thicknessMm: number; hubSmallMm: number; hubLargeMm: number; hubLengthMm: number;
  };
  bolts: { count: number; diameterMm: number; holeDiameterMm: number; rootAreaPerBoltMm2: number; checkSpacing: boolean };
  gasket: {
    contactIdMm: number; contactOdMm: number; tableBasis: string;
    factors: { kind: string; m?: number; yMpa?: number };
    facing: { kind: string; nubbinWidthMm?: number; basicWidthMm?: number };
  };
  operating: FlangeAllowables;
  seating: FlangeAllowables;
  pcc1?: {
    gasketAreaMm2: number; gasketIdMm: number; gasketTargetMpa: number; gasketMinSeatingMpa: number;
    gasketMinOperatingMpa: number; gasketMaxMpa: number; gasketMaxRotationDeg: number;
    boltMinMpa: number; boltMaxMpa: number; flangeLimitMpa: number; flangeRotationAtLimitDeg: number;
    gasketRetainedFraction?: number; nutFactor?: number; assemblyStressMpa?: number;
    flangeYield?: { assemblyMpa: number; operatingMpa: number };
  };
};

/** A radial nozzle on a cylindrical vessel at a network node (`checkVesselNozzles`, SI units). */
export interface VesselNozzleInput {
  nodeId: number;
  name: string;
  vesselOdM: number;
  vesselWallM: number;
  vesselAxis: Vec3;
  nozzleOdM: number;
  nozzleWallM?: number;
  nozzleLengthM: number;
  allowableMpa: number;
  designPressurePa?: number;
  operatingPressurePa?: number;
}

export type CommandRequest =
  | { command: "generateBom" | "exportPcf" | "exportCii" | "auditStress" | "screenFlexibilityEq16" }
  | { command: "renderIsometricSvg"; includeStressRatios: boolean }
  | { command: "solveModal"; options: { numModes: number } }
  | { command: "solveWindAsce7"; spec: { speedMS: number; exposure: string; direction: string } }
  | { command: "solveSeismicAsce7"; spec: { sds: number; roofHeightM: number }; directionXy: [number, number] }
  | { command: "solveCirsocSeismic"; directionXy: [number, number]; spec: {
      site: CirsocSiteInput; group: string; structureHeightM: number; referenceZM: number;
      highImportance: boolean; vertical: string;
    } }
  | { command: "solveCirsocWind"; spec: {
      city?: string; speedMS?: number; riskCategory: string; exposure: string; direction: string;
      groundZM: number; surface: string;
    } }
  | { command: "solveCirsocResponseSpectrum"; modalOptions: { numModes: number }; site: CirsocSiteInput; directionXy: [number, number];
      combinationRule: string; occasionalCheck?: boolean; kFactor?: number }
  | { command: "solveSlugOccasional"; spec: { velocity: { mode: "uniform"; velocity_m_s: number }; dlf: number } }
  | { command: "solveResponseSpectrum"; modalOptions: { numModes: number }; spectrum: {
      points?: { periodS: number; saG: number }[]; direction: Vec3; combinationRule: string;
    } }
  | { command: "solveThermal"; options: { ambientTemperatureC: number; windSpeedMS: number; maxTouchTemperatureC: number } }
  | { command: "checkFlangeDesign"; input: FlangeDesignInput; location?: { edgeId: number; nodeId: number } }
  | { command: "checkFlangeLeakage"; flangeClass: string; materialGroup: "group1_1"; temperatureC: number;
      designPressurePa: number; gasketDiameterM: number; axialForceKn: number; bendingMomentKnm: number }
  | { command: "checkBranchTee"; spec: { nodeId: number; type: string };
      run: { od: number; wall: number }; branch: { od: number; wall: number } }
  | { command: "checkVesselNozzles"; applyFlexibility: boolean; nozzles: VesselNozzleInput[] }
  | { command: "designSpringHangers"; hangerNodes: number[]; maxVariability: number }
  | { command: "relievePumpNozzles"; maxRests: number }
  | { command: "analyzeMultiphase"; path: number[]; inletPressurePa: number;
      rates: { kind: "mass"; liquidKgS: number; gasKgS: number };
      fluid: Record<string, unknown>; options: { model: string } }
  | { command: "sizeExpansionLoop"; edgeId: number; side: Vec3 }
  | { command: "evaluateExpansionJoints"; caseId: string; pressurePa: number; specs: {
      id: number; nodeI: number; nodeJ: number; kind: string; effectiveAreaM2: number;
      kAxialKnM: number; kLateralKnM: number; kAngularKnmRad: number;
    }[] };

export type NetworkCommand = CommandRequest["command"];

export function networkCommandPayload(network: PipingNetwork, request: CommandRequest): Record<string, unknown> {
  const { command } = request;
  if (command === "relievePumpNozzles" || command === "sizeExpansionLoop")
    return { ...request, network: toWasmNetwork(network), constraints: operatingConstraints(network) };
  return command === "checkFlangeLeakage" || command === "checkBranchTee"
    || (command === "checkFlangeDesign" && !request.location)
    ? request
    : { ...request, network: toWasmNetwork(network) };
}

export class PipingEngine {
  public ready = false;
  public mode: EngineMode = "static";
  public version = "static";
  public lastSolveMs = 0;

  private initError: string | null = null;

  public get lastInitError(): string | null {
    return this.initError;
  }

  public async init(): Promise<{ mode: EngineMode; version: string }> {
    if (this.ready) {
      return { mode: this.mode, version: this.version };
    }
    try {
      await initWasm();
      this.version = typeof wasmApi.version === "function" ? wasmApi.version() : "0.1.0";
      this.mode = "wasm";
      this.ready = true;
      this.initError = null;
    } catch (err) {
      this.mode = "static";
      this.version = "preview";
      this.ready = true;
      this.initError = err instanceof Error ? err.message : String(err);
    }
    return { mode: this.mode, version: this.version };
  }

  private assertWasm(action: string): void {
    if (this.mode !== "wasm") {
      throw new Error(
        `${action} requires the live Rust WASM engine. Build it with "npm run build:wasm".`,
      );
    }
  }

  public structuralPreview(text: string): import("./structure.ts").StructuralPreview {
    this.assertWasm("Structural reference");
    return unwrapEnvelope(wasmApi.structural_preview_json(text)) as import("./structure.ts").StructuralPreview;
  }

  public async loadExample(
    name: "pump-to-vessel" | "loop-network",
  ): Promise<TimedBundleResult> {
    const t0 = performance.now();
    if (this.mode !== "wasm") {
      this.lastSolveMs = performance.now() - t0;
      return { bundle: structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE), solveMs: this.lastSolveMs };
    }
    const data = unwrapEnvelope(wasmApi.load_example_bundle_json(name));
    const bundle = normalizeBundle(data);
    bundle.solvedBy = {engine:this.version, kind:"example"};
    this.lastSolveMs = performance.now() - t0;
    return { bundle, solveMs: this.lastSolveMs };
  }

  /** Recalculate inputs without trusting results in a save. An imported
   * structural draft must be validated before it can enter edit history. */
  public async evaluateStored(
    network: PipingNetwork,
    importFormat?: string,
    editing = false,
  ): Promise<TimedBundleResult & {solveError?: string}> {
    if (importFormat) {
      const draft = await this.importText(JSON.stringify({network:toProjectNetwork(network), importFormat}));
      if (!editing || draft.solveError) return draft;
    }
    return this.evaluate(network);
  }

  public async evaluate(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<TimedBundleResult> {
    return this.evaluateWireNetwork(toProjectNetwork(network), constraints);
  }

  public async evaluateWireNetwork(
    network: unknown,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<TimedBundleResult> {
    this.assertWasm("Live network evaluation");
    const t0 = performance.now();
    const netJson = JSON.stringify(calculationNetwork(network));
    const consJson = JSON.stringify(operatingConstraints(network, constraints));
    const data = unwrapEnvelope(wasmApi.evaluate_network_json(netJson, consJson));
    const bundle = normalizeBundle(data);
    bundle.solvedBy = {engine:this.version, kind:"evaluate", constraints:JSON.parse(consJson)};
    verifyStopRates(network,bundle.network);
    verifySupportInputs(network, bundle.network);
    checkPendingBranches(network,bundle.network);
    restoreLineSpecs(network, bundle.network);
    this.lastSolveMs = performance.now() - t0;
    return { bundle, solveMs: this.lastSolveMs };
  }

  public async importText(content: string, options: ImportOptions = {}, readSource?: ReadSource): Promise<ImportSolveResult> {
    const t0 = performance.now();
    if (this.mode !== "wasm") {
      const parsed: unknown = JSON.parse(content);
      // A draft contains inputs only. Normalization would otherwise synthesize empty results.
      const saved = parsed as { evaluation?: unknown; result?: unknown } | null;
      if (!saved?.evaluation && !saved?.result) {
        throw new Error("This file has no saved results. Open it with the live WASM engine to calculate them.");
      }
      checkUniqueProjectKeys(content);
      const linked = await checkRecord(parsed as Record<string, unknown>);
      const bundle = readProjectBundle(parsed);
      if (linked) {
        for (const id of Object.keys(bundle.network.stressData?.pendingBranchSifs ?? {})) {
          if (!bundle.evaluation.stress.unverifiedSifNodes.includes(Number(id)))
            throw Error("Saved results omit the pending branch SIF at N" + id + ". Recalculate with the live engine.");
        }
        const source = (parsed as PipingBundle).solvedBy;
        // Older searches could save an intact result with constant properties
        // even when the project specified a temperature-dependent model.
        if (bundle.network.fluid.propertyModel && !(source && "constraints" in source &&
            source.constraints?.hydraulicOptions?.useFluidProperties === true)) {
          throw Error("Cannot confirm use of the selected fluid model. Reopen with the live WASM engine to recalculate.");
        }
        bundle.solvedBy = source;
      } else holdUnlinked(bundle);
      readSource?.(parsed as ImportDocument);
      this.lastSolveMs = performance.now() - t0;
      return {
        bundle,
        format: "json",
        warnings: ["Loaded in static preview mode (WASM unavailable)."],
        warningCodes: ["staticPreview"],
        summary: { format: "json" },
        solveMs: this.lastSolveMs,
      };
    }
    const {wire, source, importFormat, command, conditionId} = liveInputs(content, readSource);
    const response: WasmEnvelope = JSON.parse(
      wasmApi.import_text_and_solve_with_options_json(wire, JSON.stringify({
        ...options, workbenchHydraulics: true,
      })),
    );
    // The engine only sets this marker after validating topology and dimensions.
    // Never treat parse/validation errors or a user-supplied evaluation as a valid solve.
    const details = response.details as {
      validatedGeometry?: boolean; format?: string; warnings?: unknown[]; validationErrors?: {kind: string}[];
    } | undefined;
    const validated = response.status === "error" && details?.validatedGeometry === true;
    const draftFormat = validated && details.format === "json" ? importFormat : details?.format;
    const review = validated && (draftFormat === "stress" || draftFormat === "cii" || draftFormat === "pcf");
    // A disconnected CII fails hydraulic validation before the solver runs.
    // Keep the rejection and the current project, but show the affected run.
    const records = Array.isArray(details?.warnings) ? details.warnings.map(readWarning) : [];
    const problem = response.status === "error" && details?.format === "cii" &&
      records.find(w => w.code === "ciiInvalidDimensions" || w.code === "ciiFreeRotation");
    if (problem && !review && details?.validationErrors?.length === 1 &&
        details.validationErrors[0].kind === "disconnectedGraph") {
      throw new Error(warningText(problem) + " Hydraulic analysis requires one connected network.");
    }
    const raw = review ? details : unwrapResponse(response);
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const initial = normalizeBundle(raw);
    verifyStopRates(source, initial.network);
    verifySupportInputs(source, initial.network);
    checkPendingBranches(source, initial.network);
    restoreLineSpecs(source, initial.network);
    let bundle = initial;
    if (!review) {
      const applied = rec.workbenchHydraulics as CoupledConstraints["hydraulicOptions"];
      if (applied?.includeLossDetails && applied.useFluidProperties === (initial.network.fluid.propertyModel != null)) {
        bundle.solvedBy = {engine:this.version, kind:"import", constraints:{hydraulicOptions:applied}};
      } else {
        // An older WASM build may silently ignore the new option. Do not use
        // a result obtained without the requested properties.
        bundle = (await this.evaluate(initial.network)).bundle;
      }
    }
    if (command === "compareWeldingTees" && conditionId !== undefined) {
      if (bundle.network.conditions.filter(c => c.id === conditionId).length !== 1) {
        throw new Error("The tee comparison requires a unique conditionId from this model.");
      }
      bundle.teeConditionId = conditionId;
    }
    // Import warnings arrive as `{ code, message, line? }` records.
    const rawWarnings = Array.isArray(rec.warnings) ? rec.warnings : [];
    const warningsWithLocation = review ? records : rawWarnings.map(readWarning);
    const reducerCandidates = rawWarnings.find(w => w?.code === "ciiXmlReducerCandidates")?.reducerCandidates;
    const warnings = warningsWithLocation.map(warningText);
    const warningCodes = warningsWithLocation.map((w) => w.code);
    const format = review ? draftFormat : typeof rec.format === "string" ? rec.format : "unknown";
    const summary =
      rec.summary && typeof rec.summary === "object"
        ? (rec.summary as Record<string, unknown>)
        : {};
    bundle.importFormat = format;
    bundle.importWarnings = warnings;
    if (warningsWithLocation.length) bundle.importWarningRecords = warningsWithLocation;
    this.lastSolveMs = performance.now() - t0;
    // Lead with the original CII endpoints. Solver node numbers may include
    // generated reducer stations or a long list of possible mechanism DOFs.
    const reason = response.message || "Coupled solve failed";
    return { bundle, format, warnings, warningCodes, summary, solveMs: this.lastSolveMs,
      reducerCandidates, solveError: review ? (problem ? warningText(problem) + " " + reason : reason) : undefined };
  }

  public async optimizeDiameters(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<OptimizeResult> {
    this.assertWasm("Diameter optimization");
    const t0 = performance.now();
    const cons = operatingConstraints(network, constraints);
    const cmd = JSON.stringify({
      command: "optimizeDiameters",
      network: toWasmNetwork(network),
      constraints: cons,
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const optBundle = normalizeBundle(raw);
    // Refresh full bundle + Markdown report from the optimized network
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(toWasmNetwork(optBundle.network)), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    bundle.solvedBy = {engine:this.version, kind:"evaluate", constraints:structuredClone(cons)};
    verifyStopRates(network,bundle.network);
    verifySupportInputs(network, bundle.network);
    checkPendingBranches(network,bundle.network);
    restoreLineSpecs(network, bundle.network);
    this.lastSolveMs = performance.now() - t0;
    return {
      bundle,
      trials: typeof rec.trials === "number" ? rec.trials : 0,
      improved: typeof rec.improved === "boolean" ? rec.improved : false,
      summary: typeof rec.summary === "string" ? rec.summary : "Diameter optimization complete.",
      solveMs: this.lastSolveMs,
    };
  }

  public async placeSupports(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<PlaceSupportsResult> {
    this.assertWasm("Automatic support placement");
    const t0 = performance.now();
    const cmd = JSON.stringify({
      command: "placeSupports",
      network: toWasmNetwork(network),
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const addedSupports = typeof rec.addedSupports === "number" ? rec.addedSupports : 0;
    const updatedNetwork = rec.network as PipingNetwork;
    const cons = operatingConstraints(network, constraints);
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(updatedNetwork), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    bundle.solvedBy = {engine:this.version, kind:"evaluate", constraints:structuredClone(cons)};
    verifySupportInputs(network, bundle.network);
    checkPendingBranches(network, bundle.network);
    restoreSupportLines(network, bundle.network);
    this.lastSolveMs = performance.now() - t0;
    return { bundle, addedSupports, solveMs: this.lastSolveMs };
  }

  /** Support layout local search: repair failures, then prune supports that cost money. */
  public async optimizeSupports(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<OptimizeSupportsResult> {
    this.assertWasm("Support optimization");
    const t0 = performance.now();
    const cons = operatingConstraints(network, constraints);
    const cmd = JSON.stringify({
      command: "optimizeSupports",
      network: toWasmNetwork(network),
      constraints: cons,
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const num = (key: string) => (typeof rec[key] === "number" ? (rec[key] as number) : 0);
    const changes = Array.isArray(rec.changes) ? (rec.changes as SupportChange[]) : [];
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(rec.network), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    bundle.solvedBy = {engine:this.version, kind:"evaluate", constraints:structuredClone(cons)};
    verifySupportInputs(network, bundle.network);
    checkPendingBranches(network, bundle.network);
    restoreSupportLines(network, bundle.network);
    this.lastSolveMs = performance.now() - t0;
    return {
      bundle,
      changes,
      initialSupportCostUsd: num("initialSupportCostUsd"),
      finalSupportCostUsd: num("finalSupportCostUsd"),
      evaluations: num("evaluations"),
      solveMs: this.lastSolveMs,
    };
  }

  /** Proven-optimal rests for the linear sustained case (mixed-integer SOCP). */
  public async optimizeSupportsExact(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<ExactSupportsResult> {
    this.assertWasm("Exact support optimization");
    const t0 = performance.now();
    const cons = operatingConstraints(network, constraints);
    const cmd = JSON.stringify({ command: "optimizeSupportsExact", network: toWasmNetwork(network), constraints: cons });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const ids = (key: string) => (Array.isArray(rec[key]) ? (rec[key] as number[]) : []);
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(rec.network), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    bundle.solvedBy = {engine:this.version, kind:"evaluate", constraints:structuredClone(cons)};
    verifySupportInputs(network, bundle.network);
    checkPendingBranches(network, bundle.network);
    restoreSupportLines(network, bundle.network);
    this.lastSolveMs = performance.now() - t0;
    return {
      bundle,
      supported: ids("supported"),
      candidates: ids("candidates"),
      supportCostUsd: typeof rec.supportCostUsd === "number" ? rec.supportCostUsd : 0,
      optimal: rec.optimal === true,
      nodesExplored: typeof rec.nodesExplored === "number" ? rec.nodesExplored : 0,
      predictedMaxSlRatio: typeof rec.predictedMaxSlRatio === "number" ? rec.predictedMaxSlRatio : 0,
      notes: Array.isArray(rec.notes) ? (rec.notes as string[]) : [],
      solveMs: this.lastSolveMs,
    };
  }

  public async sizeExpansionLoop(
    network: PipingNetwork,
    edgeId: number,
    side: Vec3,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<OptimizeResult> {
    this.assertWasm("Expansion loop sizing");
    const t0 = performance.now();
    const cons = operatingConstraints(network, constraints);
    const cmd = JSON.stringify({
      command: "sizeExpansionLoop",
      network: toWasmNetwork(network),
      edgeId,
      side,
      constraints: cons,
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const loopBundle = normalizeBundle(raw);
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(toWasmNetwork(loopBundle.network)), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    bundle.solvedBy = {engine:this.version, kind:"evaluate", constraints:structuredClone(cons)};
    verifyStopRates(network,bundle.network);
    verifySupportInputs(network, bundle.network);
    checkPendingBranches(network,bundle.network);
    restoreLineSpecs(network, bundle.network);
    restoreLoopLine(network, bundle.network, edgeId);
    this.lastSolveMs = performance.now() - t0;
    return {
      bundle,
      trials: typeof rec.trials === "number" ? rec.trials : 0,
      improved: typeof rec.improved === "boolean" ? rec.improved : false,
      summary: typeof rec.summary === "string" ? rec.summary : rec.improved === true ? "Expansion loop inserted." : "No improved loop was returned.",
      solveMs: this.lastSolveMs,
    };
  }

  public async routeAndBuild(req: RouteBuildRequest): Promise<RouteBuildResponse> {
    this.assertWasm("3D orthogonal pipe auto-routing");
    const t0 = performance.now();
    const raw = unwrapEnvelope(wasmApi.route_and_build_network_json(JSON.stringify(req)));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const bundle = normalizeBundle(raw);
    bundle.solvedBy = {engine:this.version, kind:"route"};
    const rRaw = (rec.route && typeof rec.route === "object" ? rec.route : {}) as Record<
      string,
      unknown
    >;
    const route: RouteResult = {
      waypoints: Array.isArray(rRaw.waypoints) ? (rRaw.waypoints as Vec3[]) : [],
      totalLengthM: typeof rRaw.totalLengthM === "number" ? rRaw.totalLengthM : 0,
      bendCount: typeof rRaw.bendCount === "number" ? rRaw.bendCount : 0,
      minClearanceM: typeof rRaw.minClearanceM === "number" ? rRaw.minClearanceM : 0,
      nodesExpanded: typeof rRaw.nodesExpanded === "number" ? rRaw.nodesExpanded : 0,
    };
    this.lastSolveMs = performance.now() - t0;
    return { bundle, route, solveMs: this.lastSolveMs };
  }

  public async solveOccasional(
    network: PipingNetwork,
    accelG: Vec3,
    caseName = "Seismic 0.3g +X",
    kFactor = 1.33,
  ): Promise<{ result: OccasionalStressResult; solveMs: number }> {
    this.assertWasm("ASME B31.3 §302.3.6 occasional analysis");
    const t0 = performance.now();
    const cmd = JSON.stringify({
      command: "solveOccasional",
      network: toWasmNetwork(network),
      conditionIndex: 0,
      loadCase: {
        name: caseName,
        accelerationG: accelG,
        kFactor,
      },
    });
    const result = parseOccasional(unwrapEnvelope(wasmApi.execute_command_json(cmd)), caseName, kFactor);
    if (!result) throw new Error("Missing occasional stress results.");
    this.lastSolveMs = performance.now() - t0;
    return { result, solveMs: this.lastSolveMs };
  }

  public async solveHydrotest(
    network: PipingNetwork,
    testPressurePa?: number,
  ): Promise<{ result: HydrotestResult; solveMs: number }> {
    this.assertWasm("ASME B31.3 §345 hydrotest check");
    const t0 = performance.now();
    const payload: Record<string, unknown> = {
      command: "solveHydrotest",
      network: toWasmNetwork(network),
    };
    if (typeof testPressurePa === "number" && Number.isFinite(testPressurePa)) {
      payload.testPressurePa = testPressurePa;
    }
    const raw = unwrapEnvelope(wasmApi.execute_command_json(JSON.stringify(payload))) as Record<
      string,
      unknown
    >;
    const solveMs = performance.now() - t0;
    this.lastSolveMs = solveMs;
    return { result: parseHydrotest(raw, network), solveMs };
  }

  /**
   * Support loads by category (Do, De, Dt, Af, Ff, ...) of one operating condition. Occasional
   * results already computed (wind, seismic) become its W and E columns.
   */
  public async supportLoadSheet(
    network: PipingNetwork,
    conditionIndex = 0,
    occasional: SheetOccasionalInput[] = [],
  ): Promise<SupportLoadSheet> {
    this.assertWasm("Support load sheet");
    const cmd = JSON.stringify({
      command: "supportLoadSheet",
      network: toWasmNetwork(network),
      conditionIndex,
      sheetOptions: { occasional },
    });
    const sheet = unwrapEnvelope(wasmApi.execute_command_json(cmd)) as SupportLoadSheet;
    verifySheetRates(network, sheet);
    return sheet;
  }

  /** Stabileo model code of a computed sheet, placed and attached to a structural model. No solve. */
  public async exportStabileoLoads(sheet: SupportLoadSheet, options: StabileoExportOptions): Promise<StabileoExport> {
    this.assertWasm("Stabileo export");
    const cmd = JSON.stringify({ command: "exportStabileoLoads", sheet, options });
    return unwrapEnvelope(wasmApi.execute_command_json(cmd)) as StabileoExport;
  }

  /** The Markdown calculation report as a standalone printable HTML page. No solve. */
  public reportHtml(title: string, markdown: string): string {
    this.assertWasm("HTML report");
    return wasmApi.report_markdown_to_html(title, markdown);
  }

  /** Envelope of computed sheets of several operating conditions of one network. No solve. */
  public async supportLoadEnvelope(sheets: SupportLoadSheet[]): Promise<SupportLoadEnvelope> {
    this.assertWasm("Support load envelope");
    const cmd = JSON.stringify({ command: "supportLoadEnvelope", sheets });
    return unwrapEnvelope(wasmApi.execute_command_json(cmd)) as SupportLoadEnvelope;
  }

  public memberDiagram(network: PipingNetwork, conditionId: string, edgeId: number): Promise<unknown> {
    return this.runCommand({ command: "memberDiagram", network: toWasmNetwork(network), conditionId, edgeId });
  }

  public async runNetworkCommand(network: PipingNetwork, request: CommandRequest): Promise<unknown> {
    return this.runCommand(networkCommandPayload(network, request));
  }

  /** Water hammer transient (method of characteristics) from the steady hydraulic state. */
  public async analyzeSurge(
    network: PipingNetwork,
    event: SurgeEventInput,
    options: Record<string, unknown> = {},
    stress?: { dynamicLoadFactor?: number; conditionIndex?: number; computeDlf?: boolean; damping?: number; modes?: number;
      timeHistory?: boolean; recordProbeMotion?: boolean; recordSupportHistory?: boolean; dampers?: { nodeId: number; axis: number[]; dampingNsM: number; deadbandMS: number }[] },
  ): Promise<unknown> {
    const freeze = network.fluid.propertyModel != null;
    if (freeze !== (options.freezeLiquid === true))
      throw Error("Review the liquid state before running water hammer.");
    const condition = network.conditions[0];
    const data = await this.runCommand({ command: "analyzeSurge", network: toWasmNetwork(network), event, options, stress,
      ...(freeze ? { hydraulicOptions: { useFluidProperties: true } } : {}) });
    if (freeze) {
      const state = (data as {frozenLiquid?: {temperatureC: number; pressureAbsPa: number}}).frozenLiquid;
      if (!state || state.temperatureC !== (condition?.temperatureC ?? network.installTemperatureC)
        || state.pressureAbsPa !== (condition?.pressurePa ?? 0) + 101325)
        throw Error("The engine did not confirm the selected liquid state. Reload the current engine and repeat the event.");
    }
    // All workbench histories, including the refined grid and modal repeats,
    // cross this boundary before a support verdict can be shown or exported.
    const history = (data as {structuralHistory?: Record<string, unknown>}).structuralHistory;
    if (history) {
      readModalDiagnostics(history.modalDiagnostics);
      meshEvidence(history, network.edges);
      recordingEvidence(data as Record<string,unknown>, history, options.historyNodes, stress);
      checkSupportComparison(history, supportHistories(history,
        Array.isArray(options.historyNodes) ? options.historyNodes : []));
    }
    return data;
  }

  public async checkPipelineCode(
    network: PipingNetwork,
    pipeline: Record<string, unknown>,
    occasional: Record<string, unknown>[] = [],
  ): Promise<unknown> {
    return this.runCommand({
      command: "checkPipelineCode",
      network: toWasmNetwork(network),
      pipeline,
      ...(occasional.length ? { occasional } : {}),
    });
  }

  private async runCommand(payload: object): Promise<unknown> {
    const result = await this.executeRawCommand(JSON.stringify(payload));
    return unwrapResponse(result.raw);
  }

  public async hydraulicCatalogs(): Promise<HydraulicCatalogs> {
    return await this.runCommand({ command: "hydraulicCatalogs" }) as HydraulicCatalogs;
  }

  public async lookupValve(valveType: string, pressureClass: number, dn: number): Promise<{ lengthM: number; massKg?: number | null }> {
    return await this.runCommand({ command: "lookupValve", valveType, pressureClass, dn }) as { lengthM: number; massKg?: number | null };
  }

  public async materialCatalog(): Promise<{ key: string; spec: MaterialSpec }[]> {
    const data = await this.runCommand({ command: "materialCatalog" }) as { materials: { key: string; spec: MaterialSpec }[] };
    return data.materials;
  }

  public async evaluateFluid(model: FluidModel, temperatureC: number, pressureAbsPa: number): Promise<FluidEvaluation> {
    return await this.runCommand({ command: "evaluateFluidProperties", model, temperatureC, pressureAbsPa }) as FluidEvaluation;
  }

  public async describeTools(): Promise<McpToolManifest> {
    this.assertWasm("MCP tool discovery");
    const raw = unwrapEnvelope(wasmApi.describe_tools_json()) as Record<string, unknown>;
    return {
      schemaVersion: typeof raw.schemaVersion === "string" ? raw.schemaVersion : "1.1",
      protocol: typeof raw.protocol === "string" ? raw.protocol : "mcp-compatible",
      server: typeof raw.server === "string" ? raw.server : "stabileo-piping-v2",
      tools: Array.isArray(raw.tools) ? (raw.tools as McpToolManifest["tools"]) : [],
    };
  }

  public async executeRawCommand(
    rawJson: string,
  ): Promise<{ raw: unknown; data: unknown; status: string; solveMs: number }> {
    this.assertWasm("MCP command execution");
    const t0 = performance.now();
    const outStr = wasmApi.execute_command_json(rawJson);
    const solveMs = performance.now() - t0;
    this.lastSolveMs = solveMs;
    const raw = JSON.parse(outStr) as WasmEnvelope;
    return {
      raw,
      data: raw.status === "ok" ? raw.data : raw,
      status: raw.status ?? "ok",
      solveMs,
    };
  }
}

export const engine = new PipingEngine();
