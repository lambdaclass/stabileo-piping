import { strainerDeclaration, type Strainer } from "./strainer.ts";
import { pumpDeclaration, pumpDrawing, type PumpDeclaration } from "./pump-declaration.ts";
import { lineSpec, drawingRegisters, type LineSpec } from "./line-spec.ts";
import { checkStopRates } from "./line-stop-input.ts";
import { normalizeStressTargets, projectStressData, pruneStressData } from "./stress-data.ts";

export type Vec3 = [number, number, number];

export const STANDARD_DNS = [
  25, 40, 50, 65, 80, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 600,
] as const;

export const STANDARD_SCHEDULES = ["10S", "30", "40", "STD", "80", "XS", "160"] as const;

export interface FluidProperties {
  densityKgM3: number;
  dynamicViscosityPaS: number;
  vaporPressurePa: number;
  specificHeatJKgK?: number;
}

export interface Fluid extends FluidProperties {
  name: string;
  propertyModel?: FluidModel;
}

export type FluidModel =
  | { kind: "water" | "dodecane" | "dieselNo2" | "ethyleneGlycol50" }
  | { kind: "seawater"; salinityGKg: number }
  | { kind: "deadCrudeOil"; apiGravity: number; vaporPressure: { temperatureC: number; vaporPressurePa: number }[] }
  | { kind: "table"; points: (FluidProperties & { temperatureC: number })[] };

export type Fitting =
  | { kind: "elbow90" | "elbow45"; radiusRatio: number }
  | { kind: "transition"; fromDiameterM: number; toDiameterM: number; includedAngleDeg?: number }
  | { kind: "teeRun" | "teeBranch" | "entranceSharp" | "entranceBorda" | "exit"
      | "gateValve" | "gateValveReduced" | "globeValve" | "checkValveSwing" | "ballValve" | "butterflyValve" };

export interface TabulatedPumpCurve {
  points: { flowM3S: number; headM: number; efficiency: number; npshRequiredM: number }[];
  speedRatio?: number;
  impellerDiameterRatio?: number;
  npshRequiredFactor?: number;
}

export interface EdgeHydraulicData {
  temperatureC?: number;
  pressureAbsPa?: number;
  fittings?: Fitting[];
  pumpCurve?: TabulatedPumpCurve;
}

export interface HydraulicCatalogs {
  fluids: { id: string; name: string; model: FluidModel | null; temperatureC: number; pressureAbsPa: number }[];
  fittings: { name: string; fitting: Fitting }[];
  pumps: { id: string; name: string; illustrative: boolean; curve: TabulatedPumpCurve }[];
}

export interface FluidEvaluation {
  properties: FluidProperties;
  warnings: string[];
}

export type HydraulicNodeKind =
  | { kind: "junction"; demandM3S: number }
  | { kind: "reservoir"; totalHeadM: number }
  | { kind: "tank"; levelM: number; diameterM: number };

export type SupportKind =
  | { kind: "free" }
  | { kind: "anchor" }
  | { kind: "rest"; friction?: number }
  | { kind: "guide"; clearanceM?: number; friction?: number }
  | { kind: "lineStop"; clearanceM?: number; friction?: number }
  | { kind: "spring"; rateKnM: number; coldLoadKn?: number }
  | { kind: "flexible"; kTransKnM: Vec3; kRotKnmRad: Vec3 };

export interface PipingNode {
  id: number;
  name?: string;
  position: Vec3;
  hydraulic: HydraulicNodeKind;
  support: SupportKind;
  imposedDisplacementM?: Vec3;
  externalLoadKn?: [number, number, number, number, number, number];
}

export function formatLoadComponents(load: PipingNode["externalLoadKn"]): string[] {
  const names = ["FX", "FY", "FZ", "MX", "MY", "MZ"];
  return (load ?? []).flatMap((value, axis) => {
    if (!Number.isFinite(value) || value === 0) return [];
    const magnitude = Math.abs(value) < 0.01 ? value.toExponential(1)
      : value.toLocaleString("en-US", { maximumFractionDigits: 2, useGrouping: false });
    return [`${names[axis]} ${value > 0 ? "+" : ""}${magnitude} ${axis < 3 ? "kN" : "kN·m"}`];
  });
}

export interface PumpCurve {
  shutoffHeadM: number;
  designFlowM3S: number;
  designHeadM: number;
  npshRequiredM: number;
}

export type EdgeKind =
  | {
      kind: "pipe";
      dn: number;
      schedule: string;
      roughnessM: number;
      minorLossK?: number;
      bendRadiusM?: number;
      insulationThicknessM?: number;
      insulationDensityKgM3?: number;
    }
  | {
      kind: "pump";
      curve: PumpCurve;
      dn: number;
      schedule: string;
      suctionDn?: number;
      dischargeDn?: number;
    }
  | {
      kind: "valve";
      dn: number;
      schedule: string;
      minorLossK: number;
      open?: boolean;
      massKg?: number;
      /** Process-plant behaviour; absent = plain open/closed valve with loss K. */
      control?: ValveControl;
    };

export type ValveType = "throttle" | "prv" | "psv" | "fcv" | "check";
export type ValveCharacteristic = "linear" | "equalPercentage" | "quickOpening";
export type ValveFlowCoeff = { cv: number } | { kv: number };

/** Mirrors piping_ir::ValveControl (camelCase on the wire). */
export interface ValveControl {
  type: ValveType;
  /** Rated (fully open) Cv (US gpm at 1 psi) or Kv (m³/h at 1 bar). */
  flowCoeff?: ValveFlowCoeff;
  /** Relative travel 0..1 of a throttle valve. */
  opening?: number;
  characteristic?: ValveCharacteristic;
  rangeability?: number;
  /** PRV downstream / PSV upstream setpoint, Pa gauge. */
  setpointPa?: number;
  /** FCV flow setpoint, m³/s. */
  setpointM3S?: number;
  fl?: number;
  ff?: number;
}

export type ValveStatus = "open" | "active" | "closed";

export interface ValveEdgeResult {
  valveType: ValveType;
  status: ValveStatus;
  dpPa?: number;
  setpointPa?: number;
  controlledPressurePa?: number;
  controlResidualPa?: number;
  setpointM3S?: number;
  controlResidualM3S?: number;
  equivalentCv?: number;
  choked?: boolean;
  statusChanges?: number;
}

export interface PipingEdge {
  verticalPump?: PumpDeclaration;
  pumpDrawing?: "doubleSuction";
  strainer?: Strainer;
  lineSpec?: LineSpec;
  id: number;
  name?: string;
  from: number;
  to: number;
  kind: EdgeKind;
  material: string;
  hydraulicData?: EdgeHydraulicData;
}

export interface OperatingCondition {
  id: string;
  name: string;
  temperatureC: number;
  pressurePa: number;
  cycles?: number;
}

export interface ObstacleBox {
  id: string;
  name: string;
  min: Vec3;
  max: Vec3;
  marginM?: number;
}

export interface MaterialSpec {
  name: string;
  grade: string;
  eAmbientMpa: number;
  nu: number;
  densityKgM3: number;
  alphaPerC: number;
  scMpa: number;
  shMpa: number;
  syMpa: number;
  /** Seamless or welded pipe (Table A-1M line and Table 302.3.5 W); absent when not recorded. */
  productForm?: "seamless" | "welded";
}

/** As-entered section of an edge (mirrors piping_ir::StressSection; imported models only). */
export interface StressSectionData {
  odM: number;
  wallM: number;
  /** As-entered wall allowance c (m), from a CAESAR II import. */
  corrosionAllowanceM?: number;
  fluidDensityKgM3?: number;
  /** Present on a CAESAR II rigid element; 0 is a weightless construction element. */
  rigidMassKg?: number;
  insulationThicknessM?: number;
  insulationDensityKgM3?: number;
  bendArc?: { radiusM: number; normal: Vec3; angleRad?: number };
  bendFlangedEnds?: number;
  bendFlexibilityFactor?: number;
}

/** ASME B31J-2017 Table 1-1 branch connection (mirrors piping_ir::BranchType). */
const branchTypes = [
  "weldingTee", "reinforcedTee", "fabricatedTee", "extrudedOutlet", "contourInsert", "weldedOnFitting",
] as const;
export type BranchType = typeof branchTypes[number];
/** Constant-SIF joint at a node (mirrors piping_ir::PipeJoint). */
export type PipeJointType = "doubleWeldedSlipOnFlange" | "lapJointFlange" | "threaded";

/**
 * Optional structural data of an imported model (mirrors piping_ir::StressModelData). The web app
 * reads it for drawing only; the keys are edge or node ids as strings.
 */
export interface StressModelData {
  inlineComponents?: Record<string, {kind: "flange" | "inline"; massKg: number}>;
  ciiReducerMidpoints?: number[];
  sections?: Record<string, StressSectionData>;
  branches?: Record<string, BranchType>;
  pendingBranchSifs?: Record<string, BranchType>;
  joints?: Record<string, PipeJointType>;
  /** Miter bends by the edge carrying the bend radius (B31.3 §304.2.3); the radius is R1. */
  miterBends?: Record<string, { joints: number }>;
  /** Snubbers by node: held along `direction` in the occasional and dynamic solves only. */
  snubbers?: Record<string, { direction: Vec3; stiffnessKnM?: number }[]>;
  lineStopStiffnessKnM?: Record<string, number>;
  bilinearStops?: Record<string, { dof: number; yieldLoad: number | null; secondStiffness: number }[]>;
  cases?: Record<string, {
    edges?: Record<string, { pressurePa: number; temperatureC: number; thermalStrain?: number }>;
    loads?: Record<string, number[]>;
    movements?: Record<string, (number | null)[]>;
    frictionMultiplier?: number;
  }>;
  /** Wall allowance c of the line (m); a section's own value takes precedence. */
  corrosionAllowanceM?: number;
  [key: string]: unknown;
}

export interface PipingNetwork {
  /** Project drawing data carried by the workbench alongside the calculation model. */
  linePlans?: import("./line-plan.ts").LinePlan[];
  plantEquipment?: unknown[];
  pipingClasses?: unknown[];
  version: number;
  name: string;
  installTemperatureC: number;
  fluid: Fluid;
  materials: Record<string, MaterialSpec>;
  conditions: OperatingCondition[];
  nodes: PipingNode[];
  edges: PipingEdge[];
  obstacles: ObstacleBox[];
  /** Stress-model data (sections, branches, joints, cases), drawn by the 3D view and sent
   *  back to the solver unchanged. */
  stressData?: StressModelData;
}

export interface CoupledConstraints {
  maxStressRatio: number;
  maxVelocityMS: number;
  minPressurePa: number;
  minClearanceM: number;
  requireNpshPositive: boolean;
  hydraulicOptions?: {
    useFluidProperties?: boolean;
    conditionId?: string;
    edgeTemperaturesC?: Record<number, number>;
    includeLossDetails?: boolean;
  };
}

export const DEFAULT_CONSTRAINTS: CoupledConstraints = {
  maxStressRatio: 0.9,
  maxVelocityMS: 3.0,
  minPressurePa: 0.0,
  minClearanceM: 0.05,
  requireNpshPositive: true,
};

export interface NodeHydraulicResult {
  nodeId: number;
  totalHeadM: number;
  elevationM?: number;
  pressureHeadM?: number;
  pressurePa: number;
  demandM3S: number;
}

export interface EdgeHydraulicResult {
  edgeId: number;
  flowM3S: number;
  velocityMS: number;
  /** Signed nodal reference head change, including elevation correction. */
  headLossM?: number;
  isolationDpPa?: number;
  parabolicPump?: { closed: boolean; headM?: number };
  reynolds?: number;
  frictionFactor?: number;
  minorLossHeadM?: number;
  minorLossK?: number;
  fluidState?: { temperatureC: number; pressureAbsPa: number; properties: FluidProperties };
  npshAvailableM?: number;
  npshMarginM?: number;
  valve?: ValveEdgeResult;
  pump?: PumpOperatingPoint;
}

export interface PumpOperatingPoint {
  flowM3S: number;
  headM?: number;
  efficiency?: number;
  bepFlowM3S: number;
  bepPercent?: number;
  npshAvailableM: number;
  npshRequiredM?: number;
  npshMarginM?: number;
  closed: boolean;
  outsideRatedFlow: boolean;
}

export interface PumpNpshResult {
  edgeId: number;
  name?: string;
  headGainM?: number;
  flowM3S?: number;
  efficiency?: number;
  bepPercent?: number;
  npshAvailableM: number;
  npshRequiredM?: number;
  marginM?: number;
  cavitating: boolean;
  closed?: boolean;
}

export interface HydraulicCertificate {
  reported?: boolean;
  certified: boolean;
  maxMassResidual: number;
  maxEnergyResidual: number;
  globalMassBalanceErrorM3S?: number;
  solverBackend?: string;
  tolMass: number;
  tolEnergy: number;
  iterations?: number;
  leanTheorem?: string;
}

export interface HydraulicsResult {
  referenceFluid?: EdgeHydraulicResult["fluidState"];
  convergenceReported?: boolean;
  converged: boolean;
  iterations?: number;
  nodes: NodeHydraulicResult[];
  edges: EdgeHydraulicResult[];
  pumps: PumpNpshResult[];
  certificate: HydraulicCertificate;
  warnings: string[];
}

export interface ElementStressResult {
  edgeId: number;
  nodeId?: number;
  label?: string;
  slMpa?: number;
  shMpa?: number;
  seMpa?: number;
  saMpa?: number;
  sustainedRatio?: number;
  expansionRatio?: number;
  governingRatio: number;
  pressureThicknessOk: boolean;
  flexibilityFactorK: number;
  sifInPlane: number;
  sifOutPlane: number;
  pass: boolean;
  /** Within the material's Table A-1M temperature limits (absent in older bundles). */
  temperatureWithinLimits?: boolean;
  /** With several conditions: the two states whose difference gives `seMpa`. */
  seRange?: ExpansionRange;
  /** Support state of the sustained case that gives `slMpa`, when a support changes state. */
  slSupportState?: SustainedSupportState;
  /** Sustained state subtracted in the range that gives `seMpa`, when a support changes state. */
  seSupportState?: SustainedSupportState;
  /** With several conditions: equivalent cycles N of B31.3 eq. (1d) behind `saMpa`, when the smaller ranges raise it. */
  seEquivalentCycles?: number;
  /** S_L credited in `saMpa` by B31.3 eq. (1b), at the point where S_E governs. */
  saSustained?: AllowableSustained;
  /** B31.3 §304.1.3 / VIII-1 UG-28(c) check under negative gauge pressure. */
  externalPressure?: ExternalPressureCheck;
}

/** Maximum allowable external working pressure of a pipe under vacuum (UG-28(c)). */
export interface ExternalPressureCheck {
  chart: string;
  externalKpa: number;
  allowableKpa: number;
  factorA: number;
  factorBMpa: number;
  pass: boolean;
}

function asExternalPressure(x: unknown): ExternalPressureCheck | undefined {
  if (x === null || typeof x !== "object") return undefined;
  const r = asRec(x);
  return {
    chart: asOptStr(r.chart) ?? "",
    externalKpa: pickNum(r, ["externalKpa", "external_kpa"]),
    allowableKpa: pickNum(r, ["allowableKpa", "allowable_kpa"]),
    factorA: pickNum(r, ["factorA", "factor_a"]),
    factorBMpa: pickNum(r, ["factorBMpa", "factor_b_mpa"]),
    pass: pickBool(r, ["pass"], false),
  };
}

/** The S_L of eq. (1b): the largest over every condition and support state at that point. */
export interface AllowableSustained {
  slMpa: number;
  conditionId: string;
  supportState?: SustainedSupportState;
}

function asAllowableSustained(x: unknown): AllowableSustained | undefined {
  if (x === null || typeof x !== "object") return undefined;
  const r = asRec(x);
  const slMpa = asOptNum(r.slMpa ?? r.sl_mpa);
  const conditionId = asStr(r.conditionId ?? r.condition_id, "");
  if (slMpa === undefined || !conditionId) return undefined;
  return {
    slMpa, conditionId,
    supportState: asSupportState(r.supportState ?? r.support_state),
  };
}

/** Support scenario of a sustained case (B31.3 Appendix S, Table S302.6.2). */
export type SustainedSupportState = "installed" | "operating";

export interface ExpansionRange {
  /** Undefined is the installed state. */
  fromCondition?: string;
  toCondition: string;
}

export interface ConditionReactions {
  conditionId: string;
  reactions: SupportReactionResult[];
}

/** B31.3 edge stresses of one operating condition on its own (before the envelope). */
export interface ConditionStresses {
  conditionId: string;
  edges: ElementStressResult[];
}

export interface RangeEdgeStress {
  pressureChange?: { fromPa: number; toPa: number; sharedHydraulicPa?: number };
  edgeId: number;
  seMpa: number;
  saMpa: number;
  seRatio: number;
  seSupportState?: SustainedSupportState;
  saSustained?: AllowableSustained;
}

/** Displacement stress range of every edge between two operating conditions. */
export interface ConditionRangeStresses {
  evidenceIncomplete?: boolean;
  verified?: boolean;
  fromCondition: string;
  toCondition: string;
  edges: RangeEdgeStress[];
}

export interface SupportReactionResult {
  nodeId: number;
  /** Sustained reactions of the installed support state (CAESAR II's sustained case). */
  susForceKn: Vec3;
  susMomentKnm: Vec3;
  /**
   * Sustained reactions with the operating support state held, only where a support changes
   * state between installation and operation and they differ from the installed ones.
   */
  susHeldForceKn?: Vec3;
  susHeldMomentKnm?: Vec3;
  opeForceKn: Vec3;
  opeMomentKnm: Vec3;
  reactionModulusRatio: number;
}

/** Displacement of one point in global axes (Z up). */
export interface NodalDisplacement {
  /** [dx, dy, dz], m. */
  translationM: Vec3;
  /** [rx, ry, rz] about the global axes, rad. */
  rotationRad: Vec3;
}

export type BendPoint = "near" | "mid" | "far";

export interface NodeDisplacementResult {
  /** Network node; for a bend point, the bend's corner node. */
  nodeId: number;
  /** Set for the three points that stand in for a bend corner (which is not a frame node). */
  bendPoint?: BendPoint;
  /** Undeformed position in the network's coordinates, m. */
  positionM: Vec3;
  /** Installed sustained state. */
  sus: NodalDisplacement;
  ope: NodalDisplacement;
  /** OPE - SUS. */
  exp: NodalDisplacement;
  /** Sustained state with the operating support state held, only where it differs. */
  susHeld?: NodalDisplacement;
  /** OPE - susHeld. */
  expHeld?: NodalDisplacement;
}

export interface ConditionDisplacements {
  conditionId: string;
  displacements: NodeDisplacementResult[];
}

export interface LinearFemCertificate {
  reported?: boolean;
  certified: boolean;
  linearCertified: boolean;
  absDispBoundM?: number;
  relDispBound?: number;
  /** Certified upper bound on the governing B31.3 ratio (solver round-off only). */
  maxRatioUpperBound?: number;
  note?: string;
  residualNorm?: number;
  coercivityAlpha?: number;
  errorBound?: number;
  relativeErrorBound?: number;
  leanTheorem?: string;
  reason?: string;
}

/** API 610 uses pump axes and N, N·m (not the kN, kN·m of support reactions). */
export type PumpComponent = "fx" | "fy" | "fz" | "mx" | "my" | "mz";
export type PumpLoads = Partial<Record<PumpComponent | "fr" | "mr", number>>;

export interface PumpNozzleCheck {
  axisGlobal?: Vec3;
  name: string;
  dn?: number;
  face?: string;
  position?: Vec3;
  applied?: PumpLoads;
  table?: PumpLoads;
  componentRatios?: Partial<Record<PumpComponent, number>>;
  table5?: number;
  twice?: number;
  interaction?: number;
  table5Passed?: boolean;
  annexFPassed?: boolean;
  diagnostics?: string[];
}

export interface PumpCase {
  conditionId: string;
  operating: boolean;
  supportBasis: "held" | "installed" | "common";
  frictionlessRepeat: boolean;
  table5?: number | null;
  annexF?: number | null;
  basis: "table5" | "annexF";
  passed?: boolean | null;
  requiresPurchaserApproval: boolean;
}

function isPumpCase(value: unknown): value is PumpCase {
  const c = asRec(value);
  return typeof c.conditionId === "string" && typeof c.operating === "boolean"
    && ["held","installed","common"].includes(String(c.supportBasis))
    && typeof c.frictionlessRepeat === "boolean" && typeof c.requiresPurchaserApproval === "boolean"
    && (c.basis === "table5" || c.basis === "annexF") && (c.passed == null || typeof c.passed === "boolean")
    && [c.table5,c.annexF].every(n => n == null || (typeof n === "number" && Number.isFinite(n) && n >= 0));
}

export interface PumpCheck {
  cases?: PumpCase[];
  centerM?: Vec3;
  shaftAxis?: Vec3;
  centerInferred?: boolean;
  shaftInferred?: boolean;
  label: string;
  edgeId?: number;
  conditionId?: string;
  nozzles?: PumpNozzleCheck[];
  centre?: PumpLoads;
  frca?: number;
  myca?: number;
  mrca?: number;
  table5?: number;
  annexF?: number;
  basis?: "table5" | "annexF";
  ratio?: number;
  passed?: boolean;
  requiresPurchaserApproval?: boolean;
  diagnostics?: string[];
}

export interface NozzleLoad {
  nodeId: number;
  pumpEdgeId?: number;
  operating: boolean;
  basis: "common" | "held" | "installed";
  load: Record<PumpComponent, number>;
}
export interface NozzleLoadSet {
  conditionId: string;
  frictionlessRepeat: boolean;
  splitSupportState: boolean;
  converged: boolean;
  initialStiffnessOnly: boolean;
  loads: NozzleLoad[];
}

function isNozzleSet(value: unknown): value is NozzleLoadSet {
  const set = asRec(value);
  return typeof set.conditionId === "string" && typeof set.frictionlessRepeat === "boolean"
    && typeof set.splitSupportState === "boolean" && typeof set.converged === "boolean" && typeof set.initialStiffnessOnly === "boolean"
    && Array.isArray(set.loads) && set.loads.every(item => {
      const row = asRec(item);
      return Number.isSafeInteger(row.nodeId) && (row.pumpEdgeId === undefined || Number.isSafeInteger(row.pumpEdgeId))
        && typeof row.operating === "boolean" && ["common", "held", "installed"].includes(String(row.basis))
        && ["fx", "fy", "fz", "mx", "my", "mz"].every(k => Number.isFinite(asRec(row.load)[k]));
    });
}

export interface StressResult {
  convergenceReported?: boolean;
  passReported?: boolean;
  nozzleLoadSets?: NozzleLoadSet[];
  /** Nodes whose automatic junction factors cannot be validated by the engine. */
  unverifiedSifNodes: number[];
  /** Declared radii compiled as straight corners. Separate from junction SIF evidence. */
  ignoredBendNodes?: number[];
  conditionId?: string;
  converged: boolean;
  pass: boolean;
  maxSlRatio: number;
  maxSeRatio: number;
  maxRatio: number;
  maxDisplacementM: number;
  usedNonlinearContact: boolean;
  elements: ElementStressResult[];
  reactions: SupportReactionResult[];
  certificate: LinearFemCertificate;
  warnings: string[];
  pumpChecks?: PumpCheck[];
  /** With several conditions, the one whose reactions and displacements are reported. */
  governingConditionId?: string;
  /** Nodal displacements (governing condition with several). Absent in older bundles. */
  displacements?: NodeDisplacementResult[];
  /** Nodal displacements of each operating condition, with several. */
  conditionDisplacements?: ConditionDisplacements[];
  /** Support reactions of each operating condition, with several. */
  conditionReactions?: ConditionReactions[];
  /** Edge stresses of each operating condition on its own, with several. */
  conditionStresses?: ConditionStresses[];
  /** Displacement stress ranges between pairs of operating conditions, with several. */
  conditionRanges?: ConditionRangeStresses[];
}

export interface ClearanceReport {
  collisionCount: number;
  minClearanceM: number;
  collidingEdges: [number, string][];
}

export interface Issue {
  stressLimitCheck?: {basis: "estimate" | "upperBound"; limit: number};
  edgeIds?: number[];
  severity: "fail" | "warn" | "info";
  source: string;
  message: string;
  nodeId?: number | null;
  edgeId?: number | null;
}

export interface TemperatureMap {
  conditionId: string;
  converged: boolean;
  certified: boolean;
  edges: {edgeId:number; meanFluidC:number; stressTemperatureC?:number; outerSurfaceC:number; stagnant:boolean}[];
}

export interface EvaluationResult {
  unlinkedPreview?: boolean;
  requireNpshPositive?: boolean;
  evidenceIncomplete?: boolean;
  temperatureMaps?: TemperatureMap[];
  feasible: boolean;
  designVerdict: "pass" | "incomplete" | "fail";
  overallPass: boolean;
  hydraulics: HydraulicsResult;
  stress: StressResult;
  clearance: ClearanceReport;
  longSpanEdges: number[];
  maxVelocityMS: number;
  minPressurePa: number;
  estimatedCostUsd: number;
  violations: string[];
  issues?: Issue[];
}

export interface PipingBundle {
  solvedBy?: import("./calculation-record.ts").SolveSource;
  network: PipingNetwork;
  evaluation: EvaluationResult;
  report?: string;
  importFormat?: string;
  importWarnings?: string[];
  importWarningRecords?: import("./import-warnings.ts").ImportWarning[];
  teeConditionId?: string;
}

export interface OccasionalEdgeResult {
  edgeId: number;
  slMpa: number;
  sOccMpa: number;
  totalStressMpa: number;
  allowableMpa: number;
  ratio: number;
  passed: boolean;
}

export interface OccasionalReactionResult {
  nodeId: number;
  susForceKn: Vec3;
  susMomentKnm: Vec3;
  occForceKn: Vec3;
  occMomentKnm: Vec3;
  combinedForceKn: Vec3;
  combinedMomentKnm: Vec3;
}

export interface OccasionalStressResult {
  provenance?: CodeProvenance;
  caseName: string;
  kFactor: number;
  passed: boolean;
  /** False if the case has unresolved stress factors or other verification issues. */
  verified?: boolean;
  unverifiedSifNodes?: number[];
  ignoredBendNodes?: number[];
  governingRatio: number;
  maxDisplacementM: number;
  maxOccDisplacementM: number;
  edges: OccasionalEdgeResult[];
  signedReactions?: boolean;
  reactions?: OccasionalReactionResult[];
  warnings: string[];
  networkFingerprint?: string;
}

export interface HydrotestEdgeResult {
  edgeId: number;
  /** Separate from the pressure-only hoop check. Absent on older results. */
  longitudinalVerified?: boolean;
  slHydroMpa: number;
  slAllowableMpa: number;
  slRatio: number;
  hoopMpa: number;
  hoopAllowableMpa: number;
  hoopRatio: number;
  governingRatio: number;
  passed: boolean;
}

export interface HydrotestResult {
  provenance?: CodeProvenance;
  verified?: boolean;
  ignoredBendNodes?: number[];
  unverifiedSifNodes?: number[];
  testPressurePa: number;
  recommendedPressureUsed?: boolean;
  passed: boolean;
  maxSlRatio: number;
  maxHoopRatio: number;
  governingRatio: number;
  maxDisplacementM: number;
  edges: HydrotestEdgeResult[];
  reactions?: { nodeId: number; forceKn: Vec3; momentKnm: Vec3 }[];
  warnings: string[];
}

export interface RouteBuildRequest {
  name: string;
  start: Vec3;
  end: Vec3;
  dn: number;
  schedule: string;
  preferredElevationZ?: number | null;
  minClearanceM: number;
  bendPenaltyM: number;
  obstacles: ObstacleBox[];
  temperatureC: number;
  pressurePa: number;
  reservoirHeadM: number;
  demandM3S: number;
  autoPlaceSupports: boolean;
}

export interface RouteResult {
  waypoints: Vec3[];
  totalLengthM: number;
  bendCount: number;
  minClearanceM: number;
  nodesExpanded: number;
}

export interface CodeProvenance {
  standard: string;
  edition: string;
  clause: string;
  scope: string;
  exclusions: string[];
}

export interface McpToolDefinition {
  name: string;
  description: string;
  provenance?: CodeProvenance;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolManifest {
  schemaVersion: string;
  protocol: string;
  server: string;
  tools: McpToolDefinition[];
}

export type ColorMode = "stress" | "velocity" | "head";

export type SelectionTarget =
  | { kind: "edge"; id: number }
  | { kind: "node"; id: number }
  | { kind: "obstacle"; id: string }
  | null;

type Rec = Record<string, unknown>;

function asRec(v: unknown): Rec {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {};
}

function asNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asOptNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asStr(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asOptStr(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function asStrArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function asVec3(v: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (Array.isArray(v) && v.length >= 3) {
    return [asNum(v[0], fallback[0]), asNum(v[1], fallback[1]), asNum(v[2], fallback[2])];
  }
  return fallback;
}

function asOptVec3(v: unknown): Vec3 | undefined {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [v[0], v[1], v[2]] : undefined;
}

function asOptNodalDisplacement(v: unknown): NodalDisplacement | undefined {
  const r = asRec(v);
  const t = asOptVec3(r.translationM ?? r.translation_m);
  const rot = asOptVec3(r.rotationRad ?? r.rotation_rad);
  return t && rot ? { translationM: t, rotationRad: rot } : undefined;
}

// Match check.rs::report_points. A deformed shape needs one complete row per
// node, or all three stations in place of the node at a trimmed bend.
function asNodeDisplacements(v: unknown, network: PipingNetwork): NodeDisplacementResult[] | undefined {
  if (!Array.isArray(v) || !v.length) return undefined;
  const stations = new Map(network.nodes.map(n => [n.id, new Set<BendPoint | undefined>()]));
  if (stations.size !== network.nodes.length) return undefined;
  const rows: NodeDisplacementResult[] = [];
  for (const entry of v) {
    const r = asRec(entry);
    const nodeId = asOptNum(r.nodeId ?? r.node_id);
    if (nodeId === undefined) return undefined;
    const seen = stations.get(nodeId);
    const bendPoint = r.bendPoint ?? r.bend_point ?? undefined;
    if (bendPoint !== undefined && bendPoint !== "near" && bendPoint !== "mid" && bendPoint !== "far") return undefined;
    if (!seen || seen.has(bendPoint)) return undefined;
    seen.add(bendPoint);
    const positionM = asOptVec3(r.positionM ?? r.position_m);
    const sus = asOptNodalDisplacement(r.sus);
    const ope = asOptNodalDisplacement(r.ope);
    const exp = asOptNodalDisplacement(r.exp);
    if (!positionM || !sus || !ope || !exp) return undefined;
    const sh = r.susHeld ?? r.sus_held, eh = r.expHeld ?? r.exp_held;
    const susHeld = asOptNodalDisplacement(sh), expHeld = asOptNodalDisplacement(eh);
    if ((sh != null || eh != null) && (!susHeld || !expHeld)) return undefined;
    rows.push({nodeId, bendPoint, positionM, sus, ope, exp, susHeld, expHeld});
  }
  for (const points of stations.values()) {
    if (points.size !== (points.has(undefined) ? 1 : 3)) return undefined;
  }
  return rows;
}

function asVec6(v: unknown): [number, number, number, number, number, number] | undefined {
  if (Array.isArray(v) && v.length >= 6) {
    return [
      asNum(v[0]),
      asNum(v[1]),
      asNum(v[2]),
      asNum(v[3]),
      asNum(v[4]),
      asNum(v[5]),
    ];
  }
  return undefined;
}

function pickNum(r: Rec, keys: string[], fallback = 0): number {
  for (const k of keys) {
    if (typeof r[k] === "number" && Number.isFinite(r[k] as number)) {
      return r[k] as number;
    }
  }
  return fallback;
}

function pickOptNum(r: Rec, keys: string[]): number | undefined {
  for (const k of keys) {
    if (typeof r[k] === "number" && Number.isFinite(r[k] as number)) {
      return r[k] as number;
    }
  }
  return undefined;
}

function reportedBool(r: Rec, keys: string[]): boolean | undefined {
  for (const k of keys) {
    if (typeof r[k] === "boolean") return r[k] as boolean;
  }
  return undefined;
}

function pickBool(r: Rec, keys: string[], fallback = false): boolean {
  return reportedBool(r, keys) ?? fallback;
}

function optionalBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function pumpLoads(raw: unknown): PumpLoads | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const loads = asRec(raw);
  return {
    fx: asOptNum(loads.fx), fy: asOptNum(loads.fy), fz: asOptNum(loads.fz), fr: asOptNum(loads.fr),
    mx: asOptNum(loads.mx), my: asOptNum(loads.my), mz: asOptNum(loads.mz), mr: asOptNum(loads.mr),
  };
}

function normalizePumpCheck(raw: unknown): PumpCheck {
  const check = asRec(raw);
  const vector = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? asVec3(v) : undefined;
  return {
    cases: Array.isArray(check.cases) && check.cases.every(isPumpCase) ? check.cases : undefined,
    centerM: vector(check.centerM ?? check.center_m),
    shaftAxis: vector(check.shaftAxis ?? check.shaft_axis),
    centerInferred: optionalBool(check.centerInferred ?? check.center_inferred),
    shaftInferred: optionalBool(check.shaftInferred ?? check.shaft_inferred),
    label: asStr(check.label ?? check.name, "Pump"),
    edgeId: pickOptNum(check, ["edgeId", "edge_id"]),
    conditionId: asOptStr(check.conditionId ?? check.condition_id),
    nozzles: Array.isArray(check.nozzles) ? check.nozzles.map((entry) => {
      const n = asRec(entry);
      return {
        axisGlobal: vector(n.axisGlobal ?? n.axis_global),
        name: asStr(n.name, "Nozzle"), dn: asOptNum(n.dn), face: asOptStr(n.face),
        position: Array.isArray(n.position) && n.position.length === 3 && n.position.every(Number.isFinite)
          ? asVec3(n.position) : undefined,
        applied: pumpLoads(n.applied), table: pumpLoads(n.table),
        componentRatios: pumpLoads(n.componentRatios ?? n.component_ratios),
        table5: asOptNum(n.table5), twice: asOptNum(n.twice), interaction: asOptNum(n.interaction),
        table5Passed: optionalBool(n.table5Passed ?? n.table5_passed),
        annexFPassed: optionalBool(n.annexFPassed ?? n.annex_f_passed),
        diagnostics: asStrArray(n.diagnostics),
      };
    }) : undefined,
    centre: pumpLoads(check.centre),
    frca: asOptNum(check.frca), myca: asOptNum(check.myca), mrca: asOptNum(check.mrca),
    table5: asOptNum(check.table5), annexF: pickOptNum(check, ["annexF", "annex_f"]),
    basis: check.basis === "table5" || check.basis === "annexF" ? check.basis : undefined,
    ratio: asOptNum(check.ratio),
    passed: optionalBool(check.passed ?? check.pass ?? check.ok),
    requiresPurchaserApproval: optionalBool(check.requiresPurchaserApproval ?? check.requires_purchaser_approval),
    diagnostics: asStrArray(check.diagnostics),
  };
}

function normalizeHydraulicNode(raw: unknown): HydraulicNodeKind {
  const r = asRec(raw);
  const kind = asStr(r.kind, "junction").toLowerCase();
  if (kind === "reservoir") {
    return { kind: "reservoir", totalHeadM: pickNum(r, ["totalHeadM", "total_head_m", "headM"]) };
  }
  if (kind === "tank") {
    return {
      kind: "tank",
      levelM: pickNum(r, ["levelM", "level_m"]),
      diameterM: pickNum(r, ["diameterM", "diameter_m"], 2.0),
    };
  }
  return { kind: "junction", demandM3S: pickNum(r, ["demandM3S", "demand_m3_s", "demand"]) };
}

function normalizeSupport(raw: unknown): SupportKind {
  if (typeof raw === "string") {
    const k = raw.toLowerCase();
    if (k === "anchor") return { kind: "anchor" };
    if (k === "rest") return { kind: "rest", friction: 0 };
    if (k === "guide") return { kind: "guide", clearanceM: 0, friction: 0 };
    if (k === "linestop" || k === "line_stop") return { kind: "lineStop", clearanceM: 0, friction: 0 };
    return { kind: "free" };
  }
  const r = asRec(raw);
  const kind = asStr(r.kind, "free");
  switch (kind) {
    case "anchor":
      return { kind: "anchor" };
    case "rest":
      return { kind: "rest", friction: pickNum(r, ["friction"], 0) };
    case "guide":
      return {
        kind: "guide",
        clearanceM: pickNum(r, ["clearanceM", "clearance_m"], 0),
        friction: pickNum(r, ["friction"], 0),
      };
    case "lineStop":
    case "line_stop":
      return {
        kind: "lineStop",
        clearanceM: pickNum(r, ["clearanceM", "clearance_m"], 0),
        friction: pickNum(r, ["friction"], 0),
      };
    case "spring":
      return {
        kind: "spring",
        rateKnM: pickNum(r, ["rateKnM", "rate_kn_m"], 100),
        coldLoadKn: pickOptNum(r, ["coldLoadKn", "cold_load_kn"]),
      };
    case "flexible":
      return {
        kind: "flexible",
        kTransKnM: asVec3(r.kTransKnM ?? r.k_trans_kn_m),
        kRotKnmRad: asVec3(r.kRotKnmRad ?? r.k_rot_knm_rad),
      };
    default:
      return { kind: "free" };
  }
}

const VALVE_TYPES: readonly ValveType[] = ["throttle", "prv", "psv", "fcv", "check"];
const VALVE_CHARACTERISTICS: readonly ValveCharacteristic[] = ["linear", "equalPercentage", "quickOpening"];

function normalizeValveControl(raw: unknown): { control: ValveControl } | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const r = asRec(raw);
  const type = VALVE_TYPES.find((t) => t === r.type);
  if (!type) return undefined;
  const coeff = asRec(r.flowCoeff);
  const cv = asOptNum(coeff.cv);
  const kv = asOptNum(coeff.kv);
  const characteristic = VALVE_CHARACTERISTICS.find((c) => c === r.characteristic);
  const control: ValveControl = { type };
  if (cv !== undefined) control.flowCoeff = { cv };
  else if (kv !== undefined) control.flowCoeff = { kv };
  const opt = (key: keyof ValveControl & string) => asOptNum(r[key]);
  const opening = opt("opening");
  if (opening !== undefined) control.opening = opening;
  if (characteristic) control.characteristic = characteristic;
  const rangeability = opt("rangeability");
  if (rangeability !== undefined) control.rangeability = rangeability;
  const setpointPa = opt("setpointPa");
  if (setpointPa !== undefined) control.setpointPa = setpointPa;
  const setpointM3S = opt("setpointM3S");
  if (setpointM3S !== undefined) control.setpointM3S = setpointM3S;
  const fl = opt("fl");
  if (fl !== undefined) control.fl = fl;
  const ff = opt("ff");
  if (ff !== undefined) control.ff = ff;
  return { control };
}

function fluidState(raw: unknown): EdgeHydraulicResult["fluidState"] {
  const r = asRec(raw);
  const props = asRec(r.properties);
  const temperatureC = asOptNum(r.temperatureC), pressureAbsPa = asOptNum(r.pressureAbsPa);
  const densityKgM3 = asOptNum(props.densityKgM3), dynamicViscosityPaS = asOptNum(props.dynamicViscosityPaS);
  const vaporPressurePa = asOptNum(props.vaporPressurePa);
  if (temperatureC === undefined || pressureAbsPa === undefined || pressureAbsPa <= 0 ||
      densityKgM3 === undefined || densityKgM3 <= 0 || dynamicViscosityPaS === undefined ||
      dynamicViscosityPaS <= 0 || vaporPressurePa === undefined || vaporPressurePa < 0) return undefined;
  return { temperatureC, pressureAbsPa, properties: {
    densityKgM3, dynamicViscosityPaS, vaporPressurePa,
    specificHeatJKgK: asOptNum(props.specificHeatJKgK),
  } };
}

function parabolicPoint(raw: unknown): EdgeHydraulicResult["parabolicPump"] {
  const p = asRec(raw);
  if (typeof p.closed !== "boolean") return undefined;
  return { closed: p.closed, headM: p.closed ? undefined : asOptNum(p.headM) };
}

function normalizePumpPoint(raw: unknown): PumpOperatingPoint | undefined {
  const p = asRec(raw);
  // Incomplete saved data must not supply zero available head or a shutoff exemption.
  const npshAvailableM = asOptNum(p.npshAvailableM);
  if (typeof p.bepFlowM3S !== "number" || npshAvailableM === undefined) return undefined;
  return {
    flowM3S: asNum(p.flowM3S), headM: asOptNum(p.headM), efficiency: asOptNum(p.efficiency),
    bepFlowM3S: p.bepFlowM3S, bepPercent: asOptNum(p.bepPercent), closed: p.closed === true,
    npshAvailableM, npshRequiredM: asOptNum(p.npshRequiredM),
    npshMarginM: asOptNum(p.npshMarginM), outsideRatedFlow: p.outsideRatedFlow === true,
  };
}

function normalizeValveResult(raw: unknown): ValveEdgeResult | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const r = asRec(raw);
  const valveType = VALVE_TYPES.find((t) => t === r.valveType);
  const status = (["open", "active", "closed"] as const).find((s) => s === r.status);
  if (!valveType || !status) return undefined;
  return {
    valveType,
    status,
    dpPa: asOptNum(r.dpPa),
    setpointPa: asOptNum(r.setpointPa),
    controlledPressurePa: asOptNum(r.controlledPressurePa),
    controlResidualPa: asOptNum(r.controlResidualPa),
    setpointM3S: asOptNum(r.setpointM3S),
    controlResidualM3S: asOptNum(r.controlResidualM3S),
    equivalentCv: asOptNum(r.equivalentCv),
    choked: typeof r.choked === "boolean" ? r.choked : undefined,
    statusChanges: asOptNum(r.statusChanges),
  };
}

function normalizeEdgeKind(raw: unknown): EdgeKind {
  const r = asRec(raw);
  const kind = asStr(r.kind, "pipe").toLowerCase();
  if (kind === "pump") {
    const c = asRec(r.curve);
    return {
      kind: "pump",
      dn: pickNum(r, ["dn"], 150),
      schedule: asStr(r.schedule, "40"),
      suctionDn: pickOptNum(r, ["suctionDn", "suction_dn"]),
      dischargeDn: pickOptNum(r, ["dischargeDn", "discharge_dn"]),
      curve: {
        shutoffHeadM: pickNum(c, ["shutoffHeadM", "shutoff_head_m"], 50),
        designFlowM3S: pickNum(c, ["designFlowM3S", "design_flow_m3_s"], 0.05),
        designHeadM: pickNum(c, ["designHeadM", "design_head_m"], 40),
        npshRequiredM: pickNum(c, ["npshRequiredM", "npsh_required_m"], 3),
      },
    };
  }
  if (kind === "valve") {
    return {
      kind: "valve",
      dn: pickNum(r, ["dn"], 150),
      schedule: asStr(r.schedule, "40"),
      minorLossK: pickNum(r, ["minorLossK", "minor_loss_k"], 2.0),
      open: pickBool(r, ["open"], true),
      massKg: pickNum(r, ["massKg", "mass_kg"], 0),
      ...(normalizeValveControl(r.control) ?? {}),
    };
  }
  const bendRadiusM = pickOptNum(r, ["bendRadiusM", "bend_radius_m"]);
  return {
    kind: "pipe",
    dn: pickNum(r, ["dn"], 150),
    schedule: asStr(r.schedule, "40"),
    roughnessM: pickNum(r, ["roughnessM", "roughness_m"], 4.5e-5),
    minorLossK: pickNum(r, ["minorLossK", "minor_loss_k"], 0),
    ...(bendRadiusM !== undefined ? { bendRadiusM } : {}),
    insulationThicknessM: pickNum(r, ["insulationThicknessM", "insulation_thickness_m"], 0),
    insulationDensityKgM3: pickNum(r, ["insulationDensityKgM3", "insulation_density_kg_m3"], 0),
  };
}

function asSupportState(v: unknown): SustainedSupportState | undefined {
  return v === "installed" || v === "operating" ? v : undefined;
}

/** Saved pairs are solver results. Never backfill a missing stress or pressure with zero. */
function rangeEdge(value: unknown): RangeEdgeStress | undefined {
  const e = asRec(value);
  const edgeId = asOptNum(e.edgeId ?? e.edge_id);
  const seMpa = asOptNum(e.seMpa ?? e.se_mpa);
  const saMpa = asOptNum(e.saMpa ?? e.sa_mpa);
  const seRatio = asOptNum(e.seRatio ?? e.se_ratio);
  if (edgeId === undefined || seMpa === undefined || seMpa < 0 || saMpa === undefined ||
      saMpa <= 0 || seRatio === undefined || seRatio < 0) return undefined;

  const raw = e.pressureChange ?? e.pressure_change;
  let pressureChange: RangeEdgeStress["pressureChange"];
  if (raw != null) {
    const p = asRec(raw);
    const fromPa = asOptNum(p.fromPa ?? p.from_pa);
    const toPa = asOptNum(p.toPa ?? p.to_pa);
    const shared = p.sharedHydraulicPa ?? p.shared_hydraulic_pa;
    const sharedHydraulicPa = asOptNum(shared);
    if (fromPa === undefined || toPa === undefined || fromPa === toPa ||
        (shared !== undefined && sharedHydraulicPa === undefined) || p.sharedHydraulicPa === null) return undefined;
    pressureChange = {fromPa, toPa, sharedHydraulicPa};
  }
  const state = e.seSupportState ?? e.se_support_state;
  const seSupportState = asSupportState(state);
  const credit = e.saSustained ?? e.sa_sustained;
  const saSustained = asAllowableSustained(credit);
  const sourceState = asRec(credit).supportState ?? asRec(credit).support_state;
  if ((state != null && !seSupportState) || (credit != null && !saSustained) ||
      (sourceState != null && !saSustained?.supportState)) return undefined;
  return {edgeId, seMpa, saMpa, seRatio, seSupportState, saSustained, pressureChange};
}

function normalizeElementStress(el: unknown, edgeId: number): ElementStressResult {
  const r = asRec(el);
  const slMpa = pickOptNum(r, ["slMpa", "sl_mpa", "sustainedMpa"]);
  const shMpa = pickOptNum(r, ["shMpa", "sh_mpa", "allowableSustainedMpa"]);
  const seMpa = pickOptNum(r, ["seMpa", "se_mpa", "expansionMpa"]);
  const saMpa = pickOptNum(r, ["saMpa", "sa_mpa", "allowableExpansionMpa"]);
  const sustainedRatio = pickOptNum(r, ["slRatio", "sustainedRatio", "sl_ratio", "sustained_ratio"]);
  const expansionRatio = pickOptNum(r, ["seRatio", "expansionRatio", "se_ratio", "expansion_ratio"]);
  const governingRatio = pickNum(
    r,
    ["governingRatio", "governing_ratio", "ratio", "maxRatio", "max_ratio"],
    Math.max(sustainedRatio ?? 0, expansionRatio ?? 0),
  );
  const pressureThicknessOk = pickBool(r, ["pressureThicknessOk", "pressure_thickness_ok"], true);
  const rangeRaw = asRec(r.seRange ?? r.se_range);
  const toCondition = asOptStr(rangeRaw.toCondition ?? rangeRaw.to_condition);
  const temperatureWithinLimits = r.temperatureWithinLimits ?? r.temperature_within_limits;
  return {
    edgeId,
    nodeId: asOptNum(r.nodeId),
    label: typeof r.label === "string" ? r.label : undefined,
    slMpa,
    shMpa,
    seMpa,
    saMpa,
    sustainedRatio,
    expansionRatio,
    governingRatio,
    pressureThicknessOk,
    flexibilityFactorK: pickNum(r, ["flexibilityFactorK", "flexibility_factor_k"], 1.0),
    sifInPlane: pickNum(r, ["sifInPlane", "sif_in_plane"], 1.0),
    sifOutPlane: pickNum(r, ["sifOutPlane", "sif_out_plane"], 1.0),
    pass: temperatureWithinLimits !== false && pressureThicknessOk && governingRatio <= 1.0
      && pickBool(r, ["pass", "passed", "ok"], true),
    ...(typeof temperatureWithinLimits === "boolean" ? { temperatureWithinLimits } : {}),
    ...(toCondition !== undefined
      ? { seRange: { fromCondition: asOptStr(rangeRaw.fromCondition ?? rangeRaw.from_condition), toCondition } }
      : {}),
    slSupportState: asSupportState(r.slSupportState ?? r.sl_support_state),
    seSupportState: asSupportState(r.seSupportState ?? r.se_support_state),
    seEquivalentCycles: asOptNum(r.seEquivalentCycles ?? r.se_equivalent_cycles),
    saSustained: asAllowableSustained(r.saSustained ?? r.sa_sustained),
    externalPressure: asExternalPressure(r.externalPressure ?? r.external_pressure),
  };
}

// Check raw spring rows before unusable histories are discarded. A damaged
// spring reading must never verify travel or FZ.
// Older packages may omit a whole table. Such a table stays unavailable.
function incompleteSpringReadings(network: PipingNetwork, stress: Rec): boolean {
  const ids = new Set(network.nodes.filter(n => n.support.kind === "spring").map(n => n.id));
  if (!ids.size) return false;
  const vector = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  const motion = (value: unknown) => {
    const d = asRec(value);
    return vector(d.translationM ?? d.translation_m) && vector(d.rotationRad ?? d.rotation_rad);
  };
  const damaged = (rows: unknown, complete: (r: Rec) => boolean) => asArray(rows).some(value => {
    const r = asRec(value);
    return ids.has(pickNum(r, ["nodeId", "node_id"])) && !complete(r);
  });
  const badMotion = (r: Rec) => damaged(r.displacements, d => motion(d.sus) && motion(d.ope) && motion(d.exp));
  const badForce = (r: Rec) => damaged(r.reactions, f =>
    vector(f.susForceKn ?? f.sus_force_kn) && vector(f.opeForceKn ?? f.ope_force_kn));
  return badMotion(stress) || badForce(stress)
    || asArray(stress.conditionDisplacements ?? stress.condition_displacements).some(v => badMotion(asRec(v)))
    || asArray(stress.conditionReactions ?? stress.condition_reactions).some(v => badForce(asRec(v)));
}

// The compiler reports one row per non-free node, ordered by ID rather
// than by input sequence. An open support still has a real, often zero row.
function reactionTable(value: unknown, supports: ReadonlySet<number>): SupportReactionResult[] | undefined {
  if (!Array.isArray(value) || value.length !== supports.size) return undefined;
  const pending = new Set(supports);
  const rows: SupportReactionResult[] = [];
  for (const rx of value) {
    const r = asRec(rx);
    const nodeId = asOptNum(r.nodeId ?? r.node_id);
    if (nodeId === undefined || !pending.delete(nodeId)) return undefined;
    const susForceKn = asOptVec3(r.susForceKn ?? r.sus_force_kn);
    const susMomentKnm = asOptVec3(r.susMomentKnm ?? r.sus_moment_knm);
    const opeForceKn = asOptVec3(r.opeForceKn ?? r.ope_force_kn);
    const opeMomentKnm = asOptVec3(r.opeMomentKnm ?? r.ope_moment_knm);
    if (!susForceKn || !susMomentKnm || !opeForceKn || !opeMomentKnm) return undefined;
    const force = r.susHeldForceKn ?? r.sus_held_force_kn;
    const moment = r.susHeldMomentKnm ?? r.sus_held_moment_knm;
    const susHeldForceKn = asOptVec3(force);
    const susHeldMomentKnm = asOptVec3(moment);
    if ((force != null || moment != null) && (!susHeldForceKn || !susHeldMomentKnm)) return undefined;
    rows.push({
      nodeId, susForceKn, susMomentKnm, opeForceKn, opeMomentKnm, susHeldForceKn, susHeldMomentKnm,
      reactionModulusRatio: pickNum(r, ["reactionModulusRatio", "reaction_modulus_ratio"], 1.0),
    });
  }
  return rows;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** An unresolved fitting is calculation evidence. Losing it on import
 * would turn a structural draft into a different model on the next solve. */
export function checkPendingBranches(input: unknown, network: PipingNetwork): void {
  const wire = asRec(input);
  const data = asRec(wire.stressData ?? wire.stress_data);
  const pending = data.pendingBranchSifs;
  if (pending === undefined) return;
  if (!pending || typeof pending !== "object" || Array.isArray(pending))
    throw Error("Expected a branch SIF map keyed by node.");
  const ids = new Set(network.nodes.map(node => String(node.id)));
  for (const [id, type] of Object.entries(pending)) {
    if (!ids.has(id)) throw Error("Unresolved branch SIF refers to missing node N" + id + ". Check the original model.");
    if (!branchTypes.some(t => t === type) || network.stressData?.pendingBranchSifs?.[id] !== type)
      throw Error("Cannot retain the unresolved branch SIF at N" + id + ". Check the fitting type and engine version.");
  }
}

/**
 * Normalizes a JSON bundle emitted by `piping-wasm`, `piping-api`, or `piping-cli`
 * into a strongly typed `PipingBundle`, faithfully preserving every Rust solver field.
 */
// User files and returned projects can take the compatibility path before
// Rust sees them. Reject missing inputs here, before the display fallbacks in
// normalizeBundle can turn them into new calculation inputs.
export function readProjectBundle(raw: unknown): PipingBundle {
  const root = asRec(raw);
  const net = asRec(root.network ?? root);
  function required(row: Rec, label: string, field: string, alias: string, quantity: string) {
    const values = [field, alias].filter(k => Object.hasOwn(row, k)).map(k => row[k]);
    if (!values.length || values.some(v => !Number.isFinite(v)))
      throw Error(label + " · Missing or invalid " + quantity + " (" + field + "). Check the original project.");
    if (values[0] !== values.at(-1))
      throw Error(label + " has conflicting " + field + " and " + alias + " values.");
    return values[0] as number;
  }
  if (!Array.isArray(net.nodes) || !Array.isArray(net.edges) || !Array.isArray(net.conditions))
    throw Error("The project needs nodes, edges and an operating conditions list.");
  required(net, "Project", "installTemperatureC", "install_temperature_c", "installation temperature in °C");
  const fluid = asRec(net.fluid);
  if (required(fluid, "Fluid", "densityKgM3", "density_kg_m3", "density in kg/m³") <= 0 ||
      required(fluid, "Fluid", "dynamicViscosityPaS", "dynamic_viscosity_pa_s", "dynamic viscosity in Pa·s") <= 0)
    throw Error("Fluid density and dynamic viscosity must be positive.");
  required(fluid, "Fluid", "vaporPressurePa", "vapor_pressure_pa", "absolute vapour pressure in Pa");
  const seen = new Set<string>();
  for (const [index, entry] of net.conditions.entries()) {
    const c = asRec(entry);
    const label = "Condition " + (index + 1);
    if (typeof c.id !== "string" || seen.has(c.id))
      throw Error(label + " needs a unique text ID.");
    seen.add(c.id);
    required(c, label, "temperatureC", "temperature_c", "temperature in °C");
    required(c, label, "pressurePa", "pressure_pa", "gauge pressure in Pa");
    // Only actual absence requests OperatingCondition's default of 7,000.
    if (Object.hasOwn(c, "cycles") && (!Number.isSafeInteger(c.cycles) || Number(c.cycles) < 0))
      throw Error(label + " has invalid cycles. Supply a nonnegative whole number or omit the field.");
  }
  return normalizeBundle(raw);
}

/** These findings block approval without establishing that a numerical limit was exceeded. */
export function isReviewSource(source: string): boolean {
  return source === "range" || source === "npsh" || source === "ignoredBend";
}

/** Older engines only retained the compiler warning. Never infer a bend from the
 * pipe radius alone — the compiler can also have modelled it successfully. */
export function ignoredBendEvidence(network: PipingNetwork, raw: unknown, warnings: readonly string[],
  issues: readonly Issue[] = []) {
  const ids = new Set<number>();
  let damaged = raw !== undefined && !Array.isArray(raw);
  let known: Set<number> | undefined;
  function add(id: unknown) {
    known ??= new Set(network.nodes.map(n => n.id));
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0 || !known.has(id)) damaged = true;
    else ids.add(id);
  }
  if (Array.isArray(raw)) raw.forEach((id, i) => {
    if (i && id <= raw[i-1]) damaged = true;
    add(id);
  });
  function legacy(warning: string) {
    const match = /^Node (\d+): .*bend radius/i.exec(warning);
    if (match && /ignored|falling back/i.test(warning)) add(Number(match[1]));
  }
  warnings.forEach(legacy);
  for (const issue of issues) {
    if (issue.source === "ignoredBend") add(issue.nodeId);
    else if (issue.source === "stress" && issue.severity === "warn") legacy(issue.message);
  }
  return { nodes: [...ids].sort((a,b) => a-b), damaged };
}

export function normalizeBundle(raw: unknown): PipingBundle {
  const root = asRec(raw);
  const netRaw = asRec(root.network ?? root);
  const evalRaw = asRec(root.evaluation ?? root.result ?? {});

  const fluidRaw = asRec(netRaw.fluid);
  const nodesRaw = Array.isArray(netRaw.nodes) ? netRaw.nodes : [];
  const edgesRaw = Array.isArray(netRaw.edges) ? netRaw.edges : [];
  const obstaclesRaw = Array.isArray(netRaw.obstacles) ? netRaw.obstacles : [];
  const condsRaw = Array.isArray(netRaw.conditions) ? netRaw.conditions : [];

  const network: PipingNetwork = {
    version: pickNum(netRaw, ["version"], 1),
    name: asStr(netRaw.name, "Piping Network"),
    installTemperatureC: pickNum(netRaw, ["installTemperatureC", "install_temperature_c"], 21),
    fluid: {
      name: asStr(fluidRaw.name, "Process Fluid"),
      densityKgM3: pickNum(fluidRaw, ["densityKgM3", "density_kg_m3"], 998.2),
      dynamicViscosityPaS: pickNum(
        fluidRaw,
        ["dynamicViscosityPaS", "dynamic_viscosity_pa_s"],
        1.002e-3,
      ),
      vaporPressurePa: pickNum(fluidRaw, ["vaporPressurePa", "vapor_pressure_pa"], 2338),
      specificHeatJKgK: asOptNum(fluidRaw.specificHeatJKgK),
      propertyModel: fluidRaw.propertyModel && typeof fluidRaw.propertyModel === "object"
        ? fluidRaw.propertyModel as FluidModel : undefined,
    },
    materials: (asRec(netRaw.materials) as Record<string, MaterialSpec>) ?? {},
    conditions: condsRaw.map((c, idx) => {
      const cr = asRec(c);
      return {
        id: asStr(cr.id, `OPE${idx + 1}`),
        name: asStr(cr.name, "Operating"),
        temperatureC: pickNum(cr, ["temperatureC", "temperature_c"], 150),
        pressurePa: pickNum(cr, ["pressurePa", "pressure_pa"], 1_000_000),
        cycles: pickNum(cr, ["cycles"], 7000),
      };
    }),
    nodes: nodesRaw.map((n, idx) => {
      const nr = asRec(n);
      const imposed = Array.isArray(nr.imposedDisplacementM ?? nr.imposed_displacement_m)
        ? asVec3(nr.imposedDisplacementM ?? nr.imposed_displacement_m)
        : undefined;
      const extLoad = asVec6(nr.externalLoadKn ?? nr.external_load_kn);
      return {
        id: pickNum(nr, ["id"], idx + 1),
        ...(typeof nr.name === "string" ? { name: nr.name } : {}),
        position: asVec3(nr.position),
        hydraulic: normalizeHydraulicNode(nr.hydraulic),
        support: normalizeSupport(nr.support),
        ...(imposed ? { imposedDisplacementM: imposed } : {}),
        ...(extLoad ? { externalLoadKn: extLoad } : {}),
      };
    }),
    edges: edgesRaw.map((e, idx) => {
      const er = asRec(e);
      const kind = normalizeEdgeKind(er.kind);
      if (er.strainer !== undefined && kind.kind !== "pipe") throw Error("A strainer requires a straight pipe.");
      if (er.pumpDrawing !== undefined && kind.kind !== "pump") throw Error("Pump drawing on a non-pump edge.");
      if (er.verticalPump !== undefined && kind.kind !== "pump") throw Error("Vertical declaration on a non-pump edge.");
      return {
        id: pickNum(er, ["id"], idx + 1),
        ...(typeof er.name === "string" ? { name: er.name } : {}),
        from: pickNum(er, ["from"], 1),
        to: pickNum(er, ["to"], 2),
        kind,
        material: asStr(er.material, "a106"),
        hydraulicData: er.hydraulicData && typeof er.hydraulicData === "object"
          ? er.hydraulicData as EdgeHydraulicData : undefined,
        ...(er.strainer !== undefined ? {strainer: strainerDeclaration(er.strainer)} : {}),
        ...(er.verticalPump !== undefined ? { verticalPump: pumpDeclaration(er.verticalPump) } : {}),
        ...(er.pumpDrawing !== undefined ? {pumpDrawing: pumpDrawing(er.pumpDrawing,er.verticalPump)} : {}),
        ...(er.lineSpec != null ? { lineSpec: lineSpec(er.lineSpec) } : {}),
      };
    }),
    obstacles: obstaclesRaw.map((o, idx) => {
      const or = asRec(o);
      return {
        id: asStr(or.id, `OBS-${idx + 1}`),
        name: asStr(or.name, `Obstacle ${idx + 1}`),
        min: asVec3(or.min),
        max: asVec3(or.max),
        marginM: pickNum(or, ["marginM", "margin_m"], 0),
      };
    }),
  };
  // A saved calculation from an older engine may have used only the
  // lower edge ID. The discarded bend properties cannot be recovered.
  const bendsByNode = new Map<number, number>();
  for (const edge of network.edges) {
    if (edge.kind.kind !== "pipe" || (edge.kind.bendRadiusM ?? 0) <= 0) continue;
    const prior = bendsByNode.get(edge.to);
    if (prior !== undefined) {
      throw Error(`N${edge.to}: E${prior} and E${edge.id} both declare a bend. Keep the radius and bend properties on one incoming pipe only.`);
    }
    bendsByNode.set(edge.to, edge.id);
  }
  const stressDataRaw = projectStressData(netRaw);
  if (stressDataRaw && typeof stressDataRaw === "object" && !Array.isArray(stressDataRaw)) {
    // Files saved before runs were pruned on deletion can carry data of runs and points that
    // are gone, which the next run or point given the same id would take.
    network.stressData = structuredClone(stressDataRaw) as StressModelData;
  }
  const constraints = asRec(asRec(root.solvedBy).constraints);
  normalizeStressTargets(network, asRec(constraints.stressOptions).flangedBendEnds);
  if (network.stressData) {
    // Inline masses only exist in new files. Never silently discard a stale load.
    const spans = network.stressData.inlineComponents;
    if (spans !== undefined) {
      if (!spans || typeof spans !== "object" || Array.isArray(spans)) throw Error("Invalid inline component map.");
      const runs = new Map(network.edges.map(e => [String(e.id), e]));
      for (const [id, span] of Object.entries(spans)) {
        const edge = runs.get(id);
        if (!edge || edge.kind.kind !== "pipe" || edge.kind.bendRadiusM != null || network.stressData.sections?.[id]
            || !span || !["flange", "inline"].includes(span.kind) || !Number.isFinite(span.massKg) || span.massKg <= 0)
          throw Error("Invalid inline component or missing straight run E" + id + ". Check the dry mass and section.");
      }
    }
    checkStopRates(network);
    checkPendingBranches(netRaw, network);
    pruneStressData(network);
  }
  // Keep the same JSON field order as live solver results for revision fingerprints.
  Object.assign(network, drawingRegisters(netRaw));

  if (network.nodes.length === 0) {
    throw new Error("Invalid bundle: network.nodes is empty or missing.");
  }

  // Hydraulics
  const hydRaw = asRec(evalRaw.hydraulics ?? evalRaw.hydraulic);
  const hydNodesRaw = Array.isArray(hydRaw.nodes)
    ? hydRaw.nodes
    : Array.isArray(hydRaw.nodeResults)
      ? hydRaw.nodeResults
      : [];
  const hydEdgesRaw = Array.isArray(hydRaw.edges)
    ? hydRaw.edges
    : Array.isArray(hydRaw.edgeResults)
      ? hydRaw.edgeResults
      : [];
  const hydPumpsRaw = Array.isArray(hydRaw.pumps)
    ? hydRaw.pumps
    : Array.isArray(hydRaw.pumpChecks)
      ? hydRaw.pumpChecks
      : [];
  const hydCertRaw = asRec(hydRaw.certificate ?? evalRaw.hydraulicCertificate);

  const tolMass = pickNum(hydCertRaw, ["tolMass", "tolMassM3S", "tol_mass", "tol_mass_m3_s"], 1e-8);
  const tolEnergy = pickNum(hydCertRaw, ["tolEnergy", "tolEnergyM", "tol_energy", "tol_energy_m"], 1e-6);
  const maxMassResidual = pickNum(
    hydCertRaw,
    ["maxMassResidualM3S", "maxMassResidual", "max_mass_residual_m3_s", "max_mass_residual"],
    0,
  );
  const maxEnergyResidual = pickNum(
    hydCertRaw,
    ["maxEnergyResidualM", "maxEnergyResidual", "max_energy_residual_m", "max_energy_residual"],
    0,
  );
  const globalMassBalanceErrorM3S = pickOptNum(hydCertRaw, [
    "globalMassBalanceErrorM3S",
    "global_mass_balance_error_m3_s",
  ]);
  const solverBackend =
    typeof hydCertRaw.solverBackend === "string"
      ? hydCertRaw.solverBackend
      : typeof hydCertRaw.solver_backend === "string"
        ? hydCertRaw.solver_backend
        : undefined;
  const hydIterations = pickOptNum(hydRaw, ["iterations"]) ?? pickOptNum(hydCertRaw, ["iterations"]);
  // An absent residual normalizes to zero for display. It is never evidence
  // of convergence or a balance certificate, even after another save/load.
  const hydConverged = hydRaw.convergenceReported === false ? undefined : optionalBool(hydRaw.converged);
  const hydCertified = hydCertRaw.reported === false ? undefined :
    reportedBool(hydCertRaw, ["certified", "accepted", "passed", "ok"]);

  // Even a line without pumps has a hydraulic row per run. Index once
  // for both result formats. Keep the first match as in saved previews.
  const edgeById = new Map<number, PipingEdge>();
  if (hydEdgesRaw.length) {
    for (const edge of network.edges) {
      if (!edgeById.has(edge.id)) edgeById.set(edge.id, edge);
    }
  }
  const derivedPumps: PumpNpshResult[] = hydEdgesRaw.flatMap((rawEdge) => {
    const er = asRec(rawEdge);
    const point = normalizePumpPoint(er.pump);
    if (!point) return [];
    const edgeId = pickNum(er, ["edgeId", "edge_id", "id"]);
    const edge = edgeById.get(edgeId);
    return [{
      edgeId,
      name: edge?.name ?? `Pump #${edgeId}`,
      headGainM: point.headM,
      flowM3S: point.flowM3S,
      efficiency: point.efficiency,
      bepPercent: point.bepPercent,
      npshAvailableM: point.npshAvailableM,
      npshRequiredM: point.npshRequiredM,
      marginM: point.npshMarginM,
      cavitating: (point.npshMarginM ?? 0) < 0,
      closed: point.closed,
    }];
  });
  const tabulatedIds = new Set(derivedPumps.map((p) => p.edgeId));
  // Never fill a missing operating point with the pump's inactive parabolic curve
  // or with a second, summarized copy of a saved result.
  const curvePumps = network.edges.filter(e => e.kind.kind === "pump" && e.hydraulicData?.pumpCurve);
  for (const edge of curvePumps) tabulatedIds.add(edge.id);
  // Current edge records carry the developed curve head. A saved summary
  // can predate it, and the net reference head includes elevation and fittings.
  const parabolicIds = new Set(hydEdgesRaw.flatMap(raw => {
    const r = asRec(raw);
    return r.parabolicPump === undefined ? [] : [pickNum(r, ["edgeId", "edge_id", "id"])];
  }));
  const explicitIds = new Set<number>();
  for (const p of hydPumpsRaw) {
    const pr = asRec(p);
    const edgeId = pickNum(pr, ["edgeId", "edge_id", "id"]);
    if (tabulatedIds.has(edgeId) || parabolicIds.has(edgeId)) continue;
    explicitIds.add(edgeId);
    const npsha = pickNum(pr, ["npshAvailableM", "npsh_available_m", "npshaM", "npsha"]);
    const npshr = pickNum(pr, ["npshRequiredM", "npsh_required_m", "npshrM", "npshr"]);
    const margin = pickNum(pr, ["marginM", "npshMarginM", "margin_m", "npsh_margin_m"], npsha - npshr);
    derivedPumps.push({
      edgeId, name: asOptStr(pr.name),
      headGainM: pickOptNum(pr, ["headGainM", "head_gain_m", "headM"]),
      flowM3S: pickOptNum(pr, ["flowM3S", "flow_m3_s"]),
      npshAvailableM: npsha, npshRequiredM: npshr, marginM: margin,
      cavitating: pickBool(pr, ["cavitating"], margin < 0),
    });
  }
  for (const rawEdge of hydEdgesRaw) {
    const er = asRec(rawEdge);
    const edgeId = pickNum(er, ["edgeId", "edge_id", "id"]);
    if (tabulatedIds.has(edgeId) || explicitIds.has(edgeId)) continue;
    const edge = edgeById.get(edgeId);
    const npsha = pickOptNum(er, ["npshAvailableM", "npsh_available_m"]);
    if (edge?.kind.kind !== "pump" && npsha === undefined) continue;
    const point = parabolicPoint(er.parabolicPump);
    const npshr = edge?.kind.kind === "pump" ? edge.kind.curve.npshRequiredM : 0;
    const margin = pickOptNum(er, ["npshMarginM", "npsh_margin_m"]) ?? (npsha ?? npshr) - npshr;
    derivedPumps.push({
      edgeId, name: edge?.name ?? `Pump #${edgeId}`,
      headGainM: point?.headM, closed: point?.closed,
      flowM3S: pickOptNum(er, ["flowM3S", "flow_m3_s", "flow"]),
      npshAvailableM: npsha ?? npshr + margin, npshRequiredM: npshr, marginM: margin,
      cavitating: margin < 0,
    });
  }

  const hydraulics: HydraulicsResult = {
    referenceFluid: fluidState(hydRaw.referenceFluid),
    converged: hydConverged === true,
    ...(hydConverged === undefined ? {convergenceReported:false} : {}),
    iterations: hydIterations,
    nodes: hydNodesRaw.map((n, idx) => {
      const nr = asRec(n);
      const nodeId = pickNum(nr, ["nodeId", "node_id", "id"], network.nodes[idx]?.id ?? idx + 1);
      return {
        nodeId,
        totalHeadM: pickNum(nr, ["totalHeadM", "total_head_m", "headM", "head_m"]),
        elevationM: pickOptNum(nr, ["elevationM", "elevation_m"]),
        pressureHeadM: pickOptNum(nr, ["pressureHeadM", "pressure_head_m"]),
        pressurePa: pickNum(nr, ["pressurePa", "pressure_pa"], pickNum(nr, ["pressureBar"], 0) * 1e5),
        demandM3S: pickNum(nr, ["netOutflowM3S", "net_outflow_m3_s", "demandM3S", "demand_m3_s", "demand"]),
      };
    }),
    edges: hydEdgesRaw.map((e, idx) => {
      const er = asRec(e);
      const edgeId = pickNum(er, ["edgeId", "edge_id", "id"], network.edges[idx]?.id ?? idx + 1);
      const velocityMS = pickNum(er, ["velocityMS", "velocity_m_s", "velocity"]);
      return {
        edgeId,
        flowM3S: pickNum(er, ["flowM3S", "flow_m3_s", "flow"]),
        velocityMS,
        headLossM: pickOptNum(er, ["headLossM", "head_loss_m", "headLoss"]),
        reynolds: asOptNum(er.reynolds),
        frictionFactor: pickOptNum(er, ["frictionFactor", "friction_factor"]),
        // Manual K alone cannot recover fitting losses or the state of a shut link.
        minorLossHeadM: pickOptNum(er, ["minorLossHeadM", "minor_loss_head_m"]),
        minorLossK: asOptNum(er.minorLossK),
        fluidState: fluidState(er.fluidState),
        isolationDpPa: asOptNum(er.isolationDpPa),
        parabolicPump: parabolicPoint(er.parabolicPump),
        pump: normalizePumpPoint(er.pump),
        npshAvailableM: pickOptNum(er, ["npshAvailableM", "npsh_available_m"]),
        npshMarginM: pickOptNum(er, ["npshMarginM", "npsh_margin_m"]),
        valve: normalizeValveResult(er.valve),
      };
    }),
    pumps: derivedPumps,
    certificate: {
      certified: hydCertified === true,
      ...(hydCertified === undefined ? {reported:false} : {}),
      maxMassResidual,
      maxEnergyResidual,
      globalMassBalanceErrorM3S,
      solverBackend,
      tolMass,
      tolEnergy,
      iterations: hydIterations,
      leanTheorem: asOptStr(hydCertRaw.leanTheorem ?? hydCertRaw.lean_theorem),
    },
    warnings: asStrArray(hydRaw.warnings),
  };

  // Stress (maps Rust `StressResult` directly + legacy bundles)
  const stressRaw = asRec(evalRaw.stress ?? evalRaw.b313 ?? evalRaw.structural);
  const stressElemsRaw = Array.isArray(stressRaw.edges)
    ? stressRaw.edges
    : Array.isArray(stressRaw.elements)
      ? stressRaw.elements
      : Array.isArray(stressRaw.checks)
        ? stressRaw.checks
        : [];
  const supports = new Set(network.nodes.filter(n => n.support.kind !== "free").map(n => n.id));
  const femCertRaw = asRec(
    stressRaw.certificate ??
      stressRaw.femCertificate ??
      stressRaw.linearCertificate ??
      evalRaw.femCertificate ??
      evalRaw.linearFemCertificate,
  );

  // A saved table may be sorted differently from the model. Never assign a
  // reading to an element by position. Keep independent failures on the model.
  let elementFailure = false, incompleteElements = false;
  function elementRows(rows: unknown[]) {
    const result: ElementStressResult[] = [];
    for (const row of rows) {
      const id = pickOptNum(asRec(row), ["edgeId", "edge_id", "id"]);
      const e = normalizeElementStress(row, id ?? NaN);
      const { slMpa, shMpa, seMpa, saMpa, sustainedRatio, expansionRatio } = e;
      if (id === undefined || slMpa === undefined || shMpa === undefined || shMpa <= 0 ||
          seMpa === undefined || seMpa < 0 || saMpa === undefined || saMpa <= 0 ||
          sustainedRatio === undefined || sustainedRatio < 0 || expansionRatio === undefined || expansionRatio < 0)
        incompleteElements = true;
      if (Math.max(sustainedRatio ?? 0, expansionRatio ?? 0, e.governingRatio) > 1 ||
          (shMpa !== undefined && shMpa > 0 && slMpa !== undefined && slMpa > shMpa) ||
          (saMpa !== undefined && saMpa > 0 && seMpa !== undefined && seMpa > saMpa) ||
          !e.pressureThicknessOk || e.temperatureWithinLimits === false) elementFailure = true;
      if (id !== undefined) result.push(e);
    }
    return result;
  }
  const elements = elementRows(stressElemsRaw);
  const reactions = reactionTable(stressRaw.reactions, supports) ?? [];
  // Legacy files may lack an entire table. Never pad a partial one.
  const damagedSummary = !reactions.length && stressRaw.reactions != null &&
    (!Array.isArray(stressRaw.reactions) || stressRaw.reactions.length > 0);

  const maxSlRatio = pickNum(
    stressRaw,
    ["maxSlRatio", "max_sl_ratio"],
    elements.reduce((m, e) => Math.max(m, e.sustainedRatio ?? 0), 0),
  );
  const maxSeRatio = pickNum(
    stressRaw,
    ["maxSeRatio", "max_se_ratio"],
    elements.reduce((m, e) => Math.max(m, e.expansionRatio ?? 0), 0),
  );
  const maxRatio = pickNum(
    stressRaw,
    ["maxRatio", "max_ratio", "governingRatio"],
    elements.reduce((m, e) => Math.max(m, e.governingRatio), 0),
  );
  const maxDisplacementM = pickNum(stressRaw, ["maxDisplacementM", "max_displacement_m"], 0);
  const usedNonlinearContact = pickBool(
    stressRaw,
    ["usedNonlinearContact", "used_nonlinear_contact"],
    false,
  );

  const femCertified = femCertRaw.reported === false ? undefined :
    reportedBool(femCertRaw, ["linearCertified", "linear_certified", "certified", "accepted", "passed", "ok"]);
  const linearCertified = femCertified === true;
  const absDispBoundM = pickOptNum(femCertRaw, [
    "absDispBoundM",
    "abs_disp_bound_m",
    "errorBound",
    "error_bound",
    "displacementBound",
  ]);
  const relDispBound = pickOptNum(femCertRaw, [
    "relDispBound",
    "rel_disp_bound",
    "relativeErrorBound",
    "relative_error_bound",
  ]);
  const maxRatioUpperBound = pickOptNum(femCertRaw, [
    "maxRatioUpperBound",
    "max_ratio_upper_bound",
  ]);
  const residualNorm = pickOptNum(femCertRaw, ["residualNorm", "residual_norm", "maxResidual"]);
  const coercivityAlpha = pickOptNum(femCertRaw, ["coercivityAlpha", "coercivity_alpha", "alpha"]);
  const certNote =
    typeof femCertRaw.note === "string"
      ? femCertRaw.note
      : typeof femCertRaw.reason === "string"
        ? femCertRaw.reason
        : undefined;

  const stressPassed = stressRaw.passReported === false ? undefined : reportedBool(stressRaw, ["passed", "pass", "ok"]);
  const stressConverged = stressRaw.convergenceReported === false ? undefined : optionalBool(stressRaw.converged);

  function completeRuns(rows: { edgeId: number }[]): boolean {
    const unchecked = new Set(network.edges.map(e => e.id));
    return rows.length > 0 && rows.length === unchecked.size && rows.every(e => unchecked.delete(e.edgeId));
  }

  const stress: StressResult = {
    nozzleLoadSets: Array.isArray(stressRaw.nozzleLoadSets) && stressRaw.nozzleLoadSets.every(isNozzleSet)
      ? stressRaw.nozzleLoadSets : undefined,
    conditionId: asStr(
      stressRaw.conditionId ?? stressRaw.condition_id,
      network.conditions[0]?.id ?? "OPE1",
    ),
    converged: stressConverged === true,
    ...(stressConverged === undefined ? {convergenceReported:false} : {}),
    pass: stressPassed === true && stressConverged === true,
    ...(stressPassed === undefined ? {passReported:false} : {}),
    unverifiedSifNodes: Array.isArray(stressRaw.unverifiedSifNodes)
      ? stressRaw.unverifiedSifNodes.filter((id): id is number => Number.isSafeInteger(id)) : [],
    maxSlRatio,
    maxSeRatio,
    maxRatio,
    maxDisplacementM,
    usedNonlinearContact,
    elements,
    reactions,
    certificate: {
      certified: linearCertified,
      ...(femCertified === undefined ? {reported:false} : {}),
      linearCertified,
      absDispBoundM,
      relDispBound,
      maxRatioUpperBound,
      note: certNote,
      residualNorm,
      coercivityAlpha,
      errorBound: absDispBoundM,
      relativeErrorBound: relDispBound,
      leanTheorem: asOptStr(femCertRaw.leanTheorem ?? femCertRaw.lean_theorem),
      reason: certNote,
    },
    warnings: asStrArray(stressRaw.warnings),
    pumpChecks: Array.isArray(stressRaw.pumpChecks ?? stressRaw.pump_checks)
      ? ((stressRaw.pumpChecks ?? stressRaw.pump_checks) as unknown[]).map(normalizePumpCheck)
      : undefined,
    governingConditionId: asOptStr(stressRaw.governingConditionId ?? stressRaw.governing_condition_id),
    displacements: asNodeDisplacements(stressRaw.displacements, network),
    conditionDisplacements: Array.isArray(stressRaw.conditionDisplacements ?? stressRaw.condition_displacements)
      ? ((stressRaw.conditionDisplacements ?? stressRaw.condition_displacements) as unknown[]).map((entry) => {
          const c = asRec(entry);
          return {
            conditionId: asStr(c.conditionId ?? c.condition_id, ""),
            displacements: asNodeDisplacements(c.displacements, network) ?? [],
          };
        })
      : undefined,
    conditionReactions: asArray(stressRaw.conditionReactions ?? stressRaw.condition_reactions).map((entry) => {
      const c = asRec(entry);
      return {
        conditionId: asStr(c.conditionId ?? c.condition_id, ""),
        reactions: reactionTable(c.reactions, supports) ?? [],
      };
    }),
    conditionStresses: asArray(stressRaw.conditionStresses ?? stressRaw.condition_stresses).map((entry) => {
      const c = asRec(entry);
      return {
        conditionId: asStr(c.conditionId ?? c.condition_id, ""),
        edges: elementRows(asArray(c.edges)),
      };
    }),
    conditionRanges: asArray(stressRaw.conditionRanges ?? stressRaw.condition_ranges).map((entry) => {
      const c = asRec(entry);
      const raw = asArray(c.edges);
      const edges = raw.flatMap(value => {
        const row = rangeEdge(value);
        return row ? [row] : [];
      });
      const incomplete = c.evidenceIncomplete === true || !completeRuns(edges) || raw.length !== edges.length
        || edges.some(e => e.seRatio !== e.seMpa / e.saMpa);
      return {
        ...(incomplete ? {evidenceIncomplete:true} : {}),
        verified: c.verified === true && !incomplete && !edges.some(e => e.pressureChange),
        fromCondition: asStr(c.fromCondition ?? c.from_condition, ""),
        toCondition: asStr(c.toCondition ?? c.to_condition, ""),
        edges,
      };
    }),
  };

  // Clearance
  const clrRaw = asRec(evalRaw.clearance);
  const collidingRaw = Array.isArray(clrRaw.collidingEdges ?? clrRaw.colliding_edges)
    ? ((clrRaw.collidingEdges ?? clrRaw.colliding_edges) as unknown[])
    : [];
  const collidingEdges: [number, string][] = collidingRaw
    .filter((entry): entry is [unknown, unknown] => Array.isArray(entry) && entry.length >= 2)
    .map(([eid, desc]) => [asNum(eid), asStr(desc)]);

  const clearance: ClearanceReport = {
    collisionCount: pickNum(clrRaw, ["collisionCount", "collision_count"], collidingEdges.length),
    minClearanceM: pickNum(clrRaw, ["minClearanceM", "min_clearance_m"], 1000.0),
    collidingEdges,
  };

  const longSpanRaw = evalRaw.longSpanEdges ?? evalRaw.long_span_edges;
  const longSpanEdges: number[] = Array.isArray(longSpanRaw)
    ? longSpanRaw.filter((x): x is number => typeof x === "number")
    : [];

  const maxVelocityMS = pickNum(
    evalRaw,
    ["maxVelocityMS", "max_velocity_m_s"],
    hydraulics.edges.reduce((m, e) => Math.max(m, Math.abs(e.velocityMS)), 0),
  );
  const minPressurePa = pickNum(
    evalRaw,
    ["minPressurePa", "min_pressure_pa"],
    hydraulics.nodes.length > 0
      ? hydraulics.nodes.reduce((m, n) => Math.min(m, n.pressurePa), Infinity)
      : 0,
  );
  const estimatedCostUsd = pickNum(evalRaw, ["estimatedCostUsd", "estimated_cost_usd"], 0);
  const violations = asStrArray(evalRaw.violations);
  let issues = Array.isArray(evalRaw.issues)
    ? evalRaw.issues.flatMap((entry): Issue[] => {
        const { severity, source, message, nodeId, edgeId, stressLimitCheck, edgeIds } = asRec(entry);
        const { basis, limit } = asRec(stressLimitCheck);
        if ((severity !== "fail" && severity !== "warn" && severity !== "info") ||
            typeof message !== "string" || !message.trim()) return [];
        return [{
          severity,
          source: asStr(source, "Evaluation"),
          ...(source === "stress" && (basis === "estimate" || basis === "upperBound") &&
            typeof limit === "number" && Number.isFinite(limit) && limit >= 0 ? { stressLimitCheck: { basis, limit } } : {}),
          ...(Array.isArray(edgeIds) && edgeIds.length && edgeIds.every(Number.isSafeInteger)
            ? { edgeIds: [...edgeIds] } : {}),
          message,
          nodeId: asOptNum(nodeId) ?? null,
          edgeId: asOptNum(edgeId) ?? null,
        }];
      })
    : undefined;

  // Older records did not say whether a margin was required. Use the project
  // default unless the evaluation records an explicit waiver.
  const requireNpshPositive = evalRaw.requireNpshPositive !== false;
  const cavitation = requireNpshPositive && hydraulics.pumps.some(p => p.cavitating);
  let missingPumpEvidence = false;
  if (requireNpshPositive && curvePumps.length) {
    const points = new Map<number, PumpOperatingPoint | undefined>();
    for (const e of hydraulics.edges) points.set(e.edgeId, points.has(e.edgeId) ? undefined : e.pump);
    for (const { id } of curvePumps) {
      const point = points.get(id);
      if (point && (point.closed || (point.npshMarginM !== undefined && point.npshRequiredM !== undefined && point.npshRequiredM >= 0))) continue;
      if (issues?.some(i => i.edgeId === id && i.source === "npsh" && i.severity === "fail")) continue;
      missingPumpEvidence = true;
      const message = `E${id}: saved pump operating data do not establish the required NPSH margin. Recalculate before review.`;
      violations.push(message);
      (issues ??= []).push({ severity: "fail", source: "npsh", message, edgeId: id });
    }
  }

  const defaultFeasible =
    hydraulics.converged &&
    hydraulics.certificate.certified &&
    stress.converged &&
    stress.pass &&
    clearance.collisionCount === 0 &&
    violations.length === 0 &&
    !cavitation;

  const reportedFeasible = pickBool(evalRaw, ["feasible", "overallPass", "overall_pass"], defaultFeasible);
  // Older saves may have a PASS without any evidence for one or more condition pairs.
  const ranges = stress.conditionRanges ?? [];
  const order = new Map(network.conditions.map((condition, i) => [condition.id, i]));
  const seen = new Set<string>();
  const needsReview = order.size !== network.conditions.length || ranges.length !== network.conditions.length * (network.conditions.length - 1) / 2 ||
    ranges.some(r => {
      const a = order.get(r.fromCondition), b = order.get(r.toCondition);
      const key = a + ":" + b;
      if (!r.verified || !r.edges.length || a === undefined || b === undefined || a >= b || seen.has(key)) return true;
      seen.add(key);
      return false;
    });
  const legacyHold = reportedFeasible && needsReview;
  if (legacyHold) {
    stress.pass = false;
    const message = "Operating range verification is missing or inconsistent. Recalculate this model before review.";
    violations.push(message);
    (issues ??= []).push({ severity: "fail", source: "range", message });
  }

  const bends = ignoredBendEvidence(network, stressRaw.ignoredBendNodes, stress.warnings, issues);
  let legacyBend = false;
  if (bends.nodes.length) {
    stress.ignoredBendNodes = bends.nodes;
    stress.pass = false;
    const held = new Set(issues?.filter(i => i.source === "ignoredBend" && i.severity === "fail").map(i => i.nodeId));
    for (const nodeId of bends.nodes) {
      if (held.has(nodeId)) continue;
      legacyBend = true;
      const message = `N${nodeId} was solved as a straight corner. Review the ignored bend radius and recalculate.`;
      issues ??= violations.map(message => ({severity: "fail", source: "Evaluation", message}));
      violations.push(message);
      issues.push({severity: "fail", source: "ignoredBend", nodeId, message});
    }
  }

  // The linear round-off bound is separate from solver convergence. In
  // particular, contact can converge without a linear certificate.
  const perCondition = stress.conditionStresses ?? [];
  const conditionGap = network.conditions.length === 1 ? stress.conditionId !== network.conditions[0].id :
    network.conditions.length > 1 && (perCondition.length !== order.size ||
    new Set(perCondition.map(c => c.conditionId)).size !== order.size || perCondition.some(c => !order.has(c.conditionId)));
  const incompleteRows = incompleteElements || bends.damaged || damagedSummary || conditionGap || ranges.some(r => r.evidenceIncomplete) ||
    incompleteSpringReadings(network, stressRaw) || !completeRuns(elements) ||
    perCondition.some(c => !completeRuns(c.edges));
  const missing = evalRaw.evidenceIncomplete === true || hydConverged === undefined || hydCertified === undefined ||
    stressConverged === undefined || stressPassed === undefined || incompleteRows;
  const blockers = issues?.filter(i => i.severity === "fail") ?? [];
  // A stale envelope must never override a reported overload in a constituent case.
  const caseOverload = elementFailure || ranges.some(r => r.edges.some(e => e.seRatio > 1 || e.seMpa > e.saMpa));
  const stressFailure = caseOverload || stressConverged === false || stress.maxRatio > 1 ||
    (stress.pumpChecks ?? []).some(p => p.passed !== true &&
      !(bends.nodes.length && p.edgeId != null && issues?.some(i =>
        i.source === "api610" && i.edgeId === p.edgeId && i.severity === "warn")));
  if (stressFailure || incompleteRows) stress.pass = false;
  const numericalFailure = hydConverged === false || hydCertified === false || stressFailure ||
    clearance.collisionCount > 0 || cavitation;
  const reviewOnly = !numericalFailure && blockers.length > 0 && blockers.length === violations.length &&
    blockers.every((i, k) => isReviewSource(i.source) && i.message === violations[k]);
  const feasible = reportedFeasible && !missing && !numericalFailure && stress.pass &&
    !violations.length && !blockers.length;
  // Preserve independent failures when a legacy file is missing evidence.
  // A normalized hold carries feasible=false and pass=false on re-opening.
  const previousHold = evalRaw.evidenceIncomplete === true && evalRaw.designVerdict === "incomplete";
  const missingOnly = missing && !numericalFailure && !blockers.length && !violations.length &&
    (previousHold || (evalRaw.feasible !== false && stressPassed !== false));
  if (missing) {
    const message = "Saved results are incomplete. Recalculate before using stresses or reactions.";
    if (!issues?.some(i => i.source === "evidence" && i.message === message)) {
      (issues ??= []).push({ severity: "warn", source: "evidence", message });
    }
  }
  const motions = stress.conditionDisplacements ?? [];
  const missingMotion = (stressRaw.displacements != null && !stress.displacements) ||
    motions.some(c => !c.displacements.length) || new Set(motions.map(c => c.conditionId)).size !== motions.length;
  const sets = stress.conditionReactions ?? [];
  const damagedReactions = supports.size > 0 && sets.length > 0 && (sets.length !== order.size ||
    new Set(sets.map(c => c.conditionId)).size !== sets.length || sets.some(c => !c.reactions.length || !order.has(c.conditionId)));
  const stale = damagedReactions || missingMotion || legacyHold || legacyBend || missingPumpEvidence || missing || (reportedFeasible && !feasible);
  const report = !stale && typeof root.report === "string" ? root.report : undefined;
  const importFormat = typeof root.format === "string" ? root.format : undefined;
  const importWarnings = Array.isArray(root.warnings) ? asStrArray(root.warnings) : undefined;

  return {
    network,
    evaluation: {
      feasible,
      requireNpshPositive,
      ...(missing ? {evidenceIncomplete:true} : {}),
      temperatureMaps: asArray(evalRaw.temperatureMaps).flatMap(entry => {
        const c = asRec(entry);
        if (typeof c.conditionId !== "string") return [];
        const edges = asArray(c.edges).flatMap(row => {
          const e = asRec(row);
          if (typeof e.edgeId !== "number" || typeof e.meanFluidC !== "number" || typeof e.outerSurfaceC !== "number") return [];
          return [{edgeId:e.edgeId,meanFluidC:e.meanFluidC,stressTemperatureC:typeof e.stressTemperatureC==="number"?e.stressTemperatureC:undefined,outerSurfaceC:e.outerSurfaceC,stagnant:e.stagnant===true}];
        });
        return [{conditionId:c.conditionId, converged:c.converged===true, certified:c.certified===true, edges}];
      }),
      designVerdict: !feasible ? (reviewOnly || missingOnly ? "incomplete" : "fail") : stress.unverifiedSifNodes.length ? "incomplete" : "pass",
      overallPass: feasible && !stress.unverifiedSifNodes.length,
      hydraulics,
      stress,
      clearance,
      longSpanEdges,
      maxVelocityMS,
      minPressurePa: Number.isFinite(minPressurePa) ? minPressurePa : 0,
      estimatedCostUsd,
      violations,
      issues,
    },
    ...(report !== undefined ? { report } : {}),
    ...(importFormat !== undefined ? { importFormat } : {}),
    ...(importWarnings && importWarnings.length > 0 ? { importWarnings } : {}),
  };
}

/**
 * Built-in `pump-to-vessel` static preview fallback bundle when WASM is unavailable.
 */
export const SAMPLE_PUMP_TO_VESSEL_BUNDLE: PipingBundle = {
  network: {
    version: 1,
    name: "pump-to-vessel — DN150 Sch 40 Hot Water Transfer (150 °C)",
    installTemperatureC: 21.0,
    fluid: {
      name: "Water 150C",
      densityKgM3: 917.0,
      dynamicViscosityPaS: 1.825e-4,
      vaporPressurePa: 475_800.0,
    },
    materials: {
      a106: {
        name: "ASTM A106 Gr. B",
        grade: "a106GrB",
        eAmbientMpa: 202_300,
        nu: 0.3,
        densityKgM3: 7850,
        alphaPerC: 1.21e-5,
        scMpa: 138,
        shMpa: 138,
        syMpa: 241,
      },
    },
    conditions: [
      {
        id: "OPE1",
        name: "Normal Operating (150 °C / 15 bar g)",
        temperatureC: 150.0,
        pressurePa: 1_500_000.0,
        cycles: 7000,
      },
    ],
    nodes: [
      {
        id: 1,
        name: "TK-101 Suction",
        position: [0.0, 0.0, 1.5],
        hydraulic: { kind: "reservoir", totalHeadM: 64.0 },
        support: { kind: "anchor" },
      },
      {
        id: 2,
        name: "P-101 In",
        position: [3.0, 0.0, 1.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "rest", friction: 0.3 },
      },
      {
        id: 3,
        name: "P-101 Out",
        position: [4.2, 0.0, 1.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "anchor" },
      },
      {
        id: 4,
        name: "XV-101 Out",
        position: [5.4, 0.0, 1.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "guide", clearanceM: 0.003, friction: 0.25 },
      },
      {
        id: 5,
        name: "Rack Riser Top",
        position: [5.4, 0.0, 5.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "spring", rateKnM: 120.0 },
      },
      {
        id: 6,
        name: "Loop Entry",
        position: [9.0, 0.0, 5.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "guide", clearanceM: 0.003, friction: 0.3 },
      },
      {
        id: 7,
        name: "Loop NW",
        position: [9.0, 3.8, 5.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "rest", friction: 0.3 },
      },
      {
        id: 8,
        name: "Loop NE",
        position: [13.8, 3.8, 5.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "rest", friction: 0.3 },
      },
      {
        id: 9,
        name: "Loop Exit",
        position: [13.8, 0.0, 5.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "guide", clearanceM: 0.003, friction: 0.3 },
      },
      {
        id: 10,
        name: "Vessel Drop Top",
        position: [18.0, 0.0, 5.5],
        hydraulic: { kind: "junction", demandM3S: 0.0 },
        support: { kind: "lineStop", clearanceM: 0.0, friction: 0.25 },
      },
      {
        id: 11,
        name: "V-201 Nozzle",
        position: [18.0, 0.0, 3.4],
        hydraulic: { kind: "reservoir", totalHeadM: 103.5 },
        support: { kind: "anchor" },
      },
    ],
    edges: [
      {
        id: 1,
        name: "L-101 Suction",
        from: 1,
        to: 2,
        material: "a106",
        kind: { kind: "pipe", dn: 200, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.5 },
      },
      {
        id: 2,
        name: "P-101 Pump",
        from: 2,
        to: 3,
        material: "a106",
        kind: {
          kind: "pump",
          dn: 150,
          schedule: "40",
          curve: { shutoffHeadM: 56.0, designFlowM3S: 0.055, designHeadM: 46.0, npshRequiredM: 3.4 },
        },
      },
      {
        id: 3,
        name: "XV-101 Check/Ctrl",
        from: 3,
        to: 4,
        material: "a106",
        kind: { kind: "valve", dn: 150, schedule: "40", minorLossK: 3.2, open: true, massKg: 68 },
      },
      {
        id: 4,
        name: "L-102 Riser",
        from: 4,
        to: 5,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.6, bendRadiusM: 0.252 },
      },
      {
        id: 5,
        name: "L-103 Header W",
        from: 5,
        to: 6,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.3, bendRadiusM: 0.252 },
      },
      {
        id: 6,
        name: "L-104 Loop Leg W",
        from: 6,
        to: 7,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.3, bendRadiusM: 0.252 },
      },
      {
        id: 7,
        name: "L-105 Loop Crown",
        from: 7,
        to: 8,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.3, bendRadiusM: 0.252 },
      },
      {
        id: 8,
        name: "L-106 Loop Leg E",
        from: 8,
        to: 9,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.3, bendRadiusM: 0.252 },
      },
      {
        id: 9,
        name: "L-107 Header E",
        from: 9,
        to: 10,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.3, bendRadiusM: 0.252 },
      },
      {
        id: 10,
        name: "L-108 Vessel Drop",
        from: 10,
        to: 11,
        material: "a106",
        kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, minorLossK: 0.8, bendRadiusM: 0.252 },
      },
    ],
    obstacles: [
      {
        id: "OBS-HX201",
        name: "E-201 Shell & Tube Exchanger Envelope",
        min: [9.8, -1.2, 0.0],
        max: [13.0, 2.2, 4.4],
        marginM: 0.3,
      },
      {
        id: "OBS-COL04",
        name: "Pipe Rack Steel Bent B-04",
        min: [6.5, -1.0, 0.0],
        max: [7.4, 2.6, 5.1],
        marginM: 0.2,
      },
    ],
  },
  evaluation: {
    feasible: true,
    designVerdict: "pass",
    overallPass: true,
    clearance: {
      collisionCount: 0,
      minClearanceM: 0.72,
      collidingEdges: [],
    },
    longSpanEdges: [],
    maxVelocityMS: 2.85,
    minPressurePa: 560_270,
    estimatedCostUsd: 8940,
    violations: [],
    hydraulics: {
      converged: true,
      iterations: 7,
      warnings: [],
      nodes: [
        { nodeId: 1, totalHeadM: 64.0, pressurePa: 562_250, demandM3S: -0.0532 },
        { nodeId: 2, totalHeadM: 63.78, pressurePa: 560_270, demandM3S: 0.0 },
        { nodeId: 3, totalHeadM: 110.42, pressurePa: 979_840, demandM3S: 0.0 },
        { nodeId: 4, totalHeadM: 109.04, pressurePa: 967_420, demandM3S: 0.0 },
        { nodeId: 5, totalHeadM: 108.16, pressurePa: 923_520, demandM3S: 0.0 },
        { nodeId: 6, totalHeadM: 107.48, pressurePa: 917_400, demandM3S: 0.0 },
        { nodeId: 7, totalHeadM: 106.76, pressurePa: 910_920, demandM3S: 0.0 },
        { nodeId: 8, totalHeadM: 105.91, pressurePa: 903_280, demandM3S: 0.0 },
        { nodeId: 9, totalHeadM: 105.19, pressurePa: 896_800, demandM3S: 0.0 },
        { nodeId: 10, totalHeadM: 104.42, pressurePa: 889_880, demandM3S: 0.0 },
        { nodeId: 11, totalHeadM: 103.5, pressurePa: 900_480, demandM3S: 0.0532 },
      ],
      edges: [
        { edgeId: 1, flowM3S: 0.0532, velocityMS: 1.65, headLossM: 0.22, reynolds: 1.68e6, frictionFactor: 0.0147 },
        { edgeId: 2, flowM3S: 0.0532, velocityMS: 2.85, headLossM: -46.64, reynolds: 2.21e6, npshAvailableM: 9.39, npshMarginM: 5.99 },
        { edgeId: 3, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 1.38, reynolds: 2.21e6 },
        { edgeId: 4, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.88, reynolds: 2.21e6, frictionFactor: 0.0155 },
        { edgeId: 5, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.68, reynolds: 2.21e6, frictionFactor: 0.0155 },
        { edgeId: 6, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.72, reynolds: 2.21e6, frictionFactor: 0.0155 },
        { edgeId: 7, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.85, reynolds: 2.21e6, frictionFactor: 0.0155 },
        { edgeId: 8, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.72, reynolds: 2.21e6, frictionFactor: 0.0155 },
        { edgeId: 9, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.77, reynolds: 2.21e6, frictionFactor: 0.0155 },
        { edgeId: 10, flowM3S: 0.0532, velocityMS: 2.85, headLossM: 0.92, reynolds: 2.21e6, frictionFactor: 0.0155 },
      ],
      pumps: [
        {
          edgeId: 2,
          name: "P-101 Pump",
          headGainM: 46.64,
          npshAvailableM: 9.39,
          npshRequiredM: 3.4,
          marginM: 5.99,
          cavitating: false,
        },
      ],
      certificate: {
        certified: true,
        maxMassResidual: 1.39e-14,
        maxEnergyResidual: 4.26e-12,
        globalMassBalanceErrorM3S: 2.1e-15,
        solverBackend: "static_preview",
        tolMass: 1e-8,
        tolEnergy: 1e-6,
        iterations: 7,
      },
    },
    stress: {
      unverifiedSifNodes: [],
      conditionId: "OPE1",
      converged: true,
      pass: true,
      maxSlRatio: 0.38,
      maxSeRatio: 0.78,
      maxRatio: 0.78,
      maxDisplacementM: 0.014,
      usedNonlinearContact: true,
      warnings: [],
      elements: [
        { edgeId: 1, label: "L-101 Suction", slMpa: 28.4, shMpa: 138, seMpa: 34.2, saMpa: 207, sustainedRatio: 0.21, expansionRatio: 0.17, governingRatio: 0.21, pressureThicknessOk: true, flexibilityFactorK: 1.0, sifInPlane: 1.0, sifOutPlane: 1.0, pass: true },
        { edgeId: 2, label: "P-101 Pump", slMpa: 31.0, shMpa: 138, seMpa: 41.5, saMpa: 207, sustainedRatio: 0.22, expansionRatio: 0.20, governingRatio: 0.22, pressureThicknessOk: true, flexibilityFactorK: 1.0, sifInPlane: 1.0, sifOutPlane: 1.0, pass: true },
        { edgeId: 3, label: "XV-101 Valve", slMpa: 36.8, shMpa: 138, seMpa: 64.0, saMpa: 207, sustainedRatio: 0.27, expansionRatio: 0.31, governingRatio: 0.31, pressureThicknessOk: true, flexibilityFactorK: 1.0, sifInPlane: 1.0, sifOutPlane: 1.0, pass: true },
        { edgeId: 4, label: "L-102 Riser", slMpa: 48.2, shMpa: 138, seMpa: 132.4, saMpa: 207, sustainedRatio: 0.35, expansionRatio: 0.64, governingRatio: 0.64, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
        { edgeId: 5, label: "L-103 Header W", slMpa: 44.5, shMpa: 138, seMpa: 118.0, saMpa: 207, sustainedRatio: 0.32, expansionRatio: 0.57, governingRatio: 0.57, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
        { edgeId: 6, label: "L-104 Loop Leg W", slMpa: 46.1, shMpa: 138, seMpa: 161.5, saMpa: 207, sustainedRatio: 0.33, expansionRatio: 0.78, governingRatio: 0.78, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
        { edgeId: 7, label: "L-105 Loop Crown", slMpa: 42.0, shMpa: 138, seMpa: 109.7, saMpa: 207, sustainedRatio: 0.30, expansionRatio: 0.53, governingRatio: 0.53, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
        { edgeId: 8, label: "L-106 Loop Leg E", slMpa: 45.8, shMpa: 138, seMpa: 155.3, saMpa: 207, sustainedRatio: 0.33, expansionRatio: 0.75, governingRatio: 0.75, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
        { edgeId: 9, label: "L-107 Header E", slMpa: 41.2, shMpa: 138, seMpa: 91.1, saMpa: 207, sustainedRatio: 0.30, expansionRatio: 0.44, governingRatio: 0.44, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
        { edgeId: 10, label: "L-108 Vessel Drop", slMpa: 52.6, shMpa: 138, seMpa: 147.0, saMpa: 207, sustainedRatio: 0.38, expansionRatio: 0.71, governingRatio: 0.71, pressureThicknessOk: true, flexibilityFactorK: 5.91, sifInPlane: 2.34, sifOutPlane: 1.95, pass: true },
      ],
      reactions: [
        { nodeId: 1, susForceKn: [0.2, 0.0, 2.4], susMomentKnm: [0.0, 0.8, 0.0], opeForceKn: [-4.1, 1.2, 2.6], opeMomentKnm: [0.4, 2.1, -1.1], reactionModulusRatio: 0.961 },
        { nodeId: 3, susForceKn: [-0.2, 0.0, 3.1], susMomentKnm: [0.0, -0.5, 0.0], opeForceKn: [5.4, -1.6, 3.4], opeMomentKnm: [-0.5, -1.9, 1.8], reactionModulusRatio: 0.961 },
        { nodeId: 11, susForceKn: [0.0, 0.0, 2.9], susMomentKnm: [0.0, 0.6, 0.0], opeForceKn: [-1.3, 0.4, 3.1], opeMomentKnm: [0.2, 1.5, -0.7], reactionModulusRatio: 0.961 },
      ],
      certificate: {
        certified: true,
        linearCertified: true,
        absDispBoundM: 1.85e-14,
        relDispBound: 6.1e-12,
        note: "Static preview bundle (enable WASM for live solving).",
      },
    },
  },
  report: "# Static Preview\n\nBuild the Rust WASM module (`npm run build:wasm`) to generate live Markdown engineering calculation reports.",
};

/** One load case (column) of a support load sheet (`supportLoadSheet` command). */
export interface SupportSheetCase {
  /** `Do`, `De`, `Dt`, `So`, `Af`, `Ff`, `W1`, `E1`, `Occ1`, `OPE`, `SUS`. */
  id: string;
  category: string;
  name: string;
  /** How the case was computed. */
  method: string;
  /** Reference total (OPE, SUS), not a category to add. */
  reference: boolean;
  /** Stabileo ActionCategory of the exported case. */
  actionCategory?: string;
}

export interface SupportSheetGapForces {
  status: string;
  /** Compression positive, kN. */
  normalKn: number;
  frictionKn: [number, number];
  unsettled: boolean;
}

export interface SupportSheetGap {
  gapId: number;
  normal: Vec3;
  frictionAxes?: Vec3[];
  frictionCoefficient?: number;
  operating: SupportSheetGapForces;
  sustained: SupportSheetGapForces;
}

export interface SupportSheetRow {
  verticalSeat?: {
    gapId?: number;
    operating: "open" | "closed" | "unknown";
    sustained: "open" | "closed" | "unknown";
    operatingOpeningM?: number;
    sustainedOpeningM?: number;
  };
  nodeId: number;
  tag: string;
  supportType: string;
  frictionCoefficient?: number;
  positionM: Vec3;
  /** [Fx, Fy, Fz, Mx, My, Mz] per case (kN, kN·m), exerted by the pipe on the support. */
  loads: [number, number, number, number, number, number][];
  operatingReactionFactor: number;
  lineStopStiffnessKnM?: number;
  closureResidual: number;
  gaps?: SupportSheetGap[];
}

/** Support loads by category for structural design (`piping-support-loads/2`). */
export interface SupportLoadSheet {
  schema: string;
  networkName: string;
  conditionId: string;
  conditionName: string;
  axes: { verticalAxis: string; up: Vec3; description: string };
  units: Record<string, string>;
  signConvention: string;
  cases: SupportSheetCase[];
  supports: SupportSheetRow[];
  nonlinearSupports: boolean;
  superposable: boolean;
  converged: boolean;
  testDensityKgM3: number;
  notes: string[];
  warnings: string[];
  /** The loads as Stabileo model code (`stabileo-model 1`). */
  stabileoFragment?: string;
  transferIssue?: string;
  initialStiffnessOnly: boolean;
}

/** Support loads enveloped over the sheets of several operating conditions (`supportLoadEnvelope`). */
export interface SupportLoadEnvelope {
  schema: string;
  networkName: string;
  conditions: string[];
  conditionNames: string[];
  cases: { id: string; name: string; reference: boolean; conditions: number[] }[];
  supports: {
    nodeId: number;
    tag: string;
    supportType: string;
    /** Per case, `[Fx, Fy, Fz, Mx, My, Mz]`, by the pipe on the support. */
    max: number[][];
    min: number[][];
    /** Per case and component, index into `conditions`. */
    maxCondition: number[][];
    minCondition: number[][];
  }[];
  notes: string[];
}

/** Placement of the piping supports in the structural model: p' = Rz(θ)·(p − origin) + translation. */
export interface StabileoPlacement {
  originM?: Vec3;
  /** Rotation about global Z (up), degrees, counter-clockwise seen from above. */
  rotationZDeg?: number;
  /** dx, dy, dz (m). */
  translationM?: Vec3;
}

export interface StabileoExportOptions {
  placement?: StabileoPlacement;
  /** The structural model as Stabileo model code (`stabileo-model 1`). */
  structuralModel?: string;
  /** Attachment distance, m (default 0.005). */
  toleranceM?: number;
}

/** What a support was attached to in the structural model. */
export type StabileoTarget =
  | { kind: "free" }
  | { kind: "node"; modelNodeId: number; distanceM: number }
  | { kind: "member"; memberId: number; nodeI: number; nodeJ: number; aM: number; lengthM: number; fraction: number; distanceM: number }
  | { kind: "unmatched"; nearestM?: number };

export interface StabileoSupportPlacement {
  nodeId: number;
  tag: string;
  supportType: string;
  plantPositionM: Vec3;
  positionM: Vec3;
  target: StabileoTarget;
}

/** Result of `exportStabileoLoads`. */
export interface StabileoExport {
  /** Model code to paste in place into the Stabileo model. */
  fragment: string;
  /** The structural model's code with the loads appended (only with a structural model). */
  mergedModel?: string;
  placement: StabileoPlacement;
  toleranceM: number;
  supports: StabileoSupportPlacement[];
  notes: string[];
  warnings: string[];
}
