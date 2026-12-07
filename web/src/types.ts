export type Vec3 = [number, number, number];

export interface Fluid {
  name: string;
  densityKgM3: number;
  dynamicViscosityPaS: number;
  vaporPressurePa: number;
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
  | { kind: "spring"; rateKnM: number }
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
    }
  | {
      kind: "valve";
      dn: number;
      schedule: string;
      minorLossK: number;
      open?: boolean;
      massKg?: number;
    };

export interface PipingEdge {
  id: number;
  name?: string;
  from: number;
  to: number;
  kind: EdgeKind;
  material: string;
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
}

export interface PipingNetwork {
  version: number;
  name: string;
  installTemperatureC: number;
  fluid: Fluid;
  materials: Record<string, MaterialSpec>;
  conditions: OperatingCondition[];
  nodes: PipingNode[];
  edges: PipingEdge[];
  obstacles: ObstacleBox[];
}

export interface NodeHydraulicResult {
  nodeId: number;
  totalHeadM: number;
  pressurePa: number;
  demandM3S: number;
}

export interface EdgeHydraulicResult {
  edgeId: number;
  flowM3S: number;
  velocityMS: number;
  headLossM: number;
  reynolds?: number;
  frictionFactor?: number;
}

export interface PumpNpshResult {
  edgeId: number;
  name?: string;
  headGainM: number;
  npshAvailableM: number;
  npshRequiredM: number;
  marginM: number;
  cavitating: boolean;
}

export interface HydraulicCertificate {
  certified: boolean;
  maxMassResidual: number;
  maxEnergyResidual: number;
  tolMass: number;
  tolEnergy: number;
  iterations?: number;
  leanTheorem?: string;
}

export interface HydraulicsResult {
  converged: boolean;
  nodes: NodeHydraulicResult[];
  edges: EdgeHydraulicResult[];
  pumps: PumpNpshResult[];
  certificate: HydraulicCertificate;
}

export interface ElementStressResult {
  edgeId: number;
  nodeId?: number;
  label?: string;
  slMpa: number;
  shMpa: number;
  seMpa: number;
  saMpa: number;
  sustainedRatio: number;
  expansionRatio: number;
  governingRatio: number;
  pass: boolean;
}

export interface LinearFemCertificate {
  certified: boolean;
  residualNorm: number;
  coercivityAlpha: number;
  errorBound: number;
  relativeErrorBound?: number;
  leanTheorem?: string;
  reason?: string;
}

export interface StressResult {
  conditionId?: string;
  pass: boolean;
  maxRatio: number;
  elements: ElementStressResult[];
  certificate: LinearFemCertificate;
}

export interface EvaluationResult {
  hydraulics: HydraulicsResult;
  stress: StressResult;
  overallPass?: boolean;
}

export interface PipingBundle {
  network: PipingNetwork;
  evaluation: EvaluationResult;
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

function asStr(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asBool(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function asVec3(v: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (Array.isArray(v) && v.length >= 3) {
    return [asNum(v[0], fallback[0]), asNum(v[1], fallback[1]), asNum(v[2], fallback[2])];
  }
  return fallback;
}

function pickNum(r: Rec, keys: string[], fallback = 0): number {
  for (const k of keys) {
    if (typeof r[k] === "number" && Number.isFinite(r[k] as number)) {
      return r[k] as number;
    }
  }
  return fallback;
}

function pickBool(r: Rec, keys: string[], fallback = false): boolean {
  for (const k of keys) {
    if (typeof r[k] === "boolean") {
      return r[k] as boolean;
    }
  }
  return fallback;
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
    if (k === "rest") return { kind: "rest" };
    if (k === "guide") return { kind: "guide" };
    if (k === "linestop" || k === "line_stop") return { kind: "lineStop" };
    return { kind: "free" };
  }
  const r = asRec(raw);
  const kind = asStr(r.kind, "free");
  switch (kind) {
    case "anchor":
      return { kind: "anchor" };
    case "rest":
      return { kind: "rest", friction: pickNum(r, ["friction"]) };
    case "guide":
      return {
        kind: "guide",
        clearanceM: pickNum(r, ["clearanceM", "clearance_m"]),
        friction: pickNum(r, ["friction"]),
      };
    case "lineStop":
    case "line_stop":
      return {
        kind: "lineStop",
        clearanceM: pickNum(r, ["clearanceM", "clearance_m"]),
        friction: pickNum(r, ["friction"]),
      };
    case "spring":
      return { kind: "spring", rateKnM: pickNum(r, ["rateKnM", "rate_kn_m"]) };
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

function normalizeEdgeKind(raw: unknown): EdgeKind {
  const r = asRec(raw);
  const kind = asStr(r.kind, "pipe").toLowerCase();
  if (kind === "pump") {
    const c = asRec(r.curve);
    return {
      kind: "pump",
      dn: pickNum(r, ["dn"], 150),
      schedule: asStr(r.schedule, "40"),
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
    };
  }
  return {
    kind: "pipe",
    dn: pickNum(r, ["dn"], 150),
    schedule: asStr(r.schedule, "40"),
    roughnessM: pickNum(r, ["roughnessM", "roughness_m"], 4.5e-5),
    minorLossK: pickNum(r, ["minorLossK", "minor_loss_k"], 0),
    bendRadiusM: typeof r.bendRadiusM === "number" ? r.bendRadiusM : undefined,
    insulationThicknessM: pickNum(r, ["insulationThicknessM", "insulation_thickness_m"], 0),
    insulationDensityKgM3: pickNum(r, ["insulationDensityKgM3", "insulation_density_kg_m3"], 0),
  };
}

/**
 * Normalizes a JSON bundle emitted by `piping-cli` (or uploaded by a user)
 * into a strongly typed `PipingBundle`.
 */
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
    name: asStr(netRaw.name, "Uploaded Piping Network"),
    installTemperatureC: pickNum(netRaw, ["installTemperatureC", "install_temperature_c"], 21),
    fluid: {
      name: asStr(fluidRaw.name, "Process Fluid"),
      densityKgM3: pickNum(fluidRaw, ["densityKgM3", "density_kg_m3"], 998.2),
      dynamicViscosityPaS: pickNum(fluidRaw, ["dynamicViscosityPaS", "dynamic_viscosity_pa_s"], 1.002e-3),
      vaporPressurePa: pickNum(fluidRaw, ["vaporPressurePa", "vapor_pressure_pa"], 2338),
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
      return {
        id: pickNum(nr, ["id"], idx + 1),
        name: typeof nr.name === "string" ? nr.name : undefined,
        position: asVec3(nr.position),
        hydraulic: normalizeHydraulicNode(nr.hydraulic),
        support: normalizeSupport(nr.support),
        imposedDisplacementM: Array.isArray(nr.imposedDisplacementM)
          ? asVec3(nr.imposedDisplacementM)
          : undefined,
      };
    }),
    edges: edgesRaw.map((e, idx) => {
      const er = asRec(e);
      return {
        id: pickNum(er, ["id"], idx + 1),
        name: typeof er.name === "string" ? er.name : undefined,
        from: pickNum(er, ["from"], 1),
        to: pickNum(er, ["to"], 2),
        kind: normalizeEdgeKind(er.kind),
        material: asStr(er.material, "a106"),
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
    ["maxMassResidual", "maxMassResidualM3S", "max_mass_residual", "max_mass_residual_m3_s"],
    0,
  );
  const maxEnergyResidual = pickNum(
    hydCertRaw,
    ["maxEnergyResidual", "maxEnergyResidualM", "max_energy_residual", "max_energy_residual_m"],
    0,
  );
  const hydCertified = pickBool(
    hydCertRaw,
    ["certified", "accepted", "passed", "ok"],
    maxMassResidual <= tolMass && maxEnergyResidual <= tolEnergy,
  );

  // Build pump NPSH entries either from explicit `hydraulics.pumps` or from `hydraulics.edges` with `npshMarginM`
  const derivedPumps: PumpNpshResult[] = hydPumpsRaw.map((p) => {
    const pr = asRec(p);
    const npsha = pickNum(pr, ["npshAvailableM", "npsh_available_m", "npshaM", "npsha"]);
    const npshr = pickNum(pr, ["npshRequiredM", "npsh_required_m", "npshrM", "npshr"]);
    const margin = pickNum(pr, ["marginM", "npshMarginM", "margin_m", "npsh_margin_m"], npsha - npshr);
    return {
      edgeId: pickNum(pr, ["edgeId", "edge_id", "id"]),
      name: typeof pr.name === "string" ? pr.name : undefined,
      headGainM: pickNum(pr, ["headGainM", "head_gain_m", "headM"]),
      npshAvailableM: npsha,
      npshRequiredM: npshr,
      marginM: margin,
      cavitating: pickBool(pr, ["cavitating"], margin < 0),
    };
  });

  if (derivedPumps.length === 0) {
    for (const rawEdge of hydEdgesRaw) {
      const er = asRec(rawEdge);
      const edgeId = pickNum(er, ["edgeId", "edge_id", "id"]);
      const netEdge = network.edges.find((e) => e.id === edgeId);
      const hasNpsh =
        typeof er.npshMarginM === "number" ||
        typeof er.npsh_margin_m === "number" ||
        netEdge?.kind.kind === "pump";
      if (!hasNpsh) continue;
      const npshr =
        netEdge?.kind.kind === "pump"
          ? netEdge.kind.curve.npshRequiredM
          : pickNum(er, ["npshRequiredM", "npsh_required_m"], 0);
      const margin = pickNum(er, ["npshMarginM", "npsh_margin_m", "marginM"], 0);
      const npsha = pickNum(er, ["npshAvailableM", "npsh_available_m"], npshr + margin);
      const headLoss = pickNum(er, ["headLossM", "head_loss_m"], 0);
      derivedPumps.push({
        edgeId,
        name: netEdge?.name ?? `Pump #${edgeId}`,
        headGainM: pickNum(er, ["pumpHeadM", "headGainM"], headLoss < 0 ? -headLoss : 0),
        npshAvailableM: npsha,
        npshRequiredM: npshr,
        marginM: margin,
        cavitating: margin < 0,
      });
    }
  }

  const hydraulics: HydraulicsResult = {
    converged: pickBool(hydRaw, ["converged"], true),
    nodes: hydNodesRaw.map((n, idx) => {
      const nr = asRec(n);
      const nodeId = pickNum(nr, ["nodeId", "node_id", "id"], network.nodes[idx]?.id ?? idx + 1);
      return {
        nodeId,
        totalHeadM: pickNum(nr, ["totalHeadM", "total_head_m", "headM", "head_m"]),
        pressurePa: pickNum(nr, ["pressurePa", "pressure_pa"], pickNum(nr, ["pressureBar"], 0) * 1e5),
        demandM3S: pickNum(nr, ["demandM3S", "demand_m3_s", "demand"]),
      };
    }),
    edges: hydEdgesRaw.map((e, idx) => {
      const er = asRec(e);
      return {
        edgeId: pickNum(er, ["edgeId", "edge_id", "id"], network.edges[idx]?.id ?? idx + 1),
        flowM3S: pickNum(er, ["flowM3S", "flow_m3_s", "flow"]),
        velocityMS: pickNum(er, ["velocityMS", "velocity_m_s", "velocity"]),
        headLossM: pickNum(er, ["headLossM", "head_loss_m", "headLoss"]),
        reynolds: typeof er.reynolds === "number" ? er.reynolds : undefined,
        frictionFactor: typeof er.frictionFactor === "number" ? er.frictionFactor : undefined,
      };
    }),
    pumps: derivedPumps,
    certificate: {
      certified: hydCertified,
      maxMassResidual,
      maxEnergyResidual,
      tolMass,
      tolEnergy,
      iterations: typeof hydCertRaw.iterations === "number" ? hydCertRaw.iterations : undefined,
      leanTheorem: asStr(
        hydCertRaw.leanTheorem ?? hydCertRaw.lean_theorem,
        "PipingVerify.cert_sound_mass_and_energy",
      ),
    },
  };

  // Stress
  const stressRaw = asRec(evalRaw.stress ?? evalRaw.b313 ?? evalRaw.structural);
  const stressElemsRaw = Array.isArray(stressRaw.elements)
    ? stressRaw.elements
    : Array.isArray(stressRaw.edges)
      ? stressRaw.edges
      : Array.isArray(stressRaw.checks)
        ? stressRaw.checks
        : [];
  const femCertRaw = asRec(
    stressRaw.certificate ??
      stressRaw.femCertificate ??
      stressRaw.linearCertificate ??
      evalRaw.femCertificate ??
      evalRaw.linearFemCertificate,
  );

  const elements: ElementStressResult[] = stressElemsRaw.map((el, idx) => {
    const r = asRec(el);
    const slMpa = pickNum(r, ["slMpa", "sl_mpa", "sustainedMpa"]);
    const shMpa = pickNum(r, ["shMpa", "sh_mpa", "allowableSustainedMpa"], 138);
    const seMpa = pickNum(r, ["seMpa", "se_mpa", "expansionMpa"]);
    const saMpa = pickNum(r, ["saMpa", "sa_mpa", "allowableExpansionMpa"], 207);
    const sustainedRatio = pickNum(
      r,
      ["sustainedRatio", "sustained_ratio", "slRatio", "sl_ratio"],
      shMpa > 0 ? slMpa / shMpa : 0,
    );
    const expansionRatio = pickNum(
      r,
      ["expansionRatio", "expansion_ratio", "seRatio", "se_ratio"],
      saMpa > 0 ? seMpa / saMpa : 0,
    );
    const governingRatio = pickNum(
      r,
      ["governingRatio", "governing_ratio", "ratio", "maxRatio", "max_ratio"],
      Math.max(sustainedRatio, expansionRatio),
    );
    return {
      edgeId: pickNum(r, ["edgeId", "edge_id", "id"], network.edges[idx]?.id ?? idx + 1),
      nodeId: typeof r.nodeId === "number" ? r.nodeId : undefined,
      label: typeof r.label === "string" ? r.label : undefined,
      slMpa,
      shMpa,
      seMpa,
      saMpa,
      sustainedRatio,
      expansionRatio,
      governingRatio,
      pass: pickBool(r, ["pass", "passed", "ok"], governingRatio <= 1.0),
    };
  });

  const maxRatio = pickNum(
    stressRaw,
    ["maxRatio", "max_ratio", "governingRatio"],
    elements.reduce((m, e) => Math.max(m, e.governingRatio), 0),
  );

  const residualNorm = pickNum(femCertRaw, ["residualNorm", "residual_norm", "maxResidual"], 0);
  const coercivityAlpha = pickNum(femCertRaw, ["coercivityAlpha", "coercivity_alpha", "sigma", "alpha"], 1);
  const errorBound = pickNum(
    femCertRaw,
    ["errorBound", "error_bound", "displacementBound"],
    coercivityAlpha > 0 ? residualNorm / coercivityAlpha : 0,
  );

  const stress: StressResult = {
    conditionId: asStr(stressRaw.conditionId ?? stressRaw.condition_id, network.conditions[0]?.id ?? "OPE1"),
    pass: pickBool(stressRaw, ["pass", "passed", "ok"], maxRatio <= 1.0),
    maxRatio,
    elements,
    certificate: {
      certified: pickBool(femCertRaw, ["certified", "accepted", "passed", "ok"], true),
      residualNorm,
      coercivityAlpha,
      errorBound,
      relativeErrorBound:
        typeof femCertRaw.relativeErrorBound === "number"
          ? femCertRaw.relativeErrorBound
          : undefined,
      leanTheorem: asStr(
        femCertRaw.leanTheorem ?? femCertRaw.lean_theorem,
        "Certify.certified_error_bound / PipingVerify.linear_error_bound",
      ),
      reason: typeof femCertRaw.reason === "string" ? femCertRaw.reason : undefined,
    },
  };

  return {
    network,
    evaluation: {
      hydraulics,
      stress,
      overallPass: asBool(
        evalRaw.overallPass ?? evalRaw.feasible,
        hydraulics.converged &&
          hydraulics.certificate.certified &&
          stress.pass &&
          stress.certificate.certified &&
          hydraulics.pumps.every((p) => !p.cavitating),
      ),
    },
  };
}

/**
 * Built-in `pump-to-vessel` sample dataset so the viewer renders immediately out-of-the-box.
 * DN150 Sch 40 ASTM A106 Gr. B hot-water transfer line (150 C, 15 bar g) with an elevated
 * pipe-rack U-loop routed around two structural/equipment obstacle envelopes.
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
    overallPass: true,
    hydraulics: {
      converged: true,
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
        { edgeId: 2, flowM3S: 0.0532, velocityMS: 2.85, headLossM: -46.64, reynolds: 2.21e6 },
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
        tolMass: 1e-9,
        tolEnergy: 1e-7,
        iterations: 7,
        leanTheorem: "PipingVerify.cert_sound_mass_and_energy",
      },
    },
    stress: {
      conditionId: "OPE1",
      pass: true,
      maxRatio: 0.78,
      elements: [
        { edgeId: 1, label: "L-101 Suction", slMpa: 28.4, shMpa: 138, seMpa: 34.2, saMpa: 207, sustainedRatio: 0.21, expansionRatio: 0.17, governingRatio: 0.21, pass: true },
        { edgeId: 2, label: "P-101 Pump", slMpa: 31.0, shMpa: 138, seMpa: 41.5, saMpa: 207, sustainedRatio: 0.22, expansionRatio: 0.20, governingRatio: 0.22, pass: true },
        { edgeId: 3, label: "XV-101 Valve", slMpa: 36.8, shMpa: 138, seMpa: 64.0, saMpa: 207, sustainedRatio: 0.27, expansionRatio: 0.31, governingRatio: 0.31, pass: true },
        { edgeId: 4, label: "L-102 Riser", slMpa: 48.2, shMpa: 138, seMpa: 132.4, saMpa: 207, sustainedRatio: 0.35, expansionRatio: 0.64, governingRatio: 0.64, pass: true },
        { edgeId: 5, label: "L-103 Header W", slMpa: 44.5, shMpa: 138, seMpa: 118.0, saMpa: 207, sustainedRatio: 0.32, expansionRatio: 0.57, governingRatio: 0.57, pass: true },
        { edgeId: 6, label: "L-104 Loop Leg W", slMpa: 46.1, shMpa: 138, seMpa: 161.5, saMpa: 207, sustainedRatio: 0.33, expansionRatio: 0.78, governingRatio: 0.78, pass: true },
        { edgeId: 7, label: "L-105 Loop Crown", slMpa: 42.0, shMpa: 138, seMpa: 109.7, saMpa: 207, sustainedRatio: 0.30, expansionRatio: 0.53, governingRatio: 0.53, pass: true },
        { edgeId: 8, label: "L-106 Loop Leg E", slMpa: 45.8, shMpa: 138, seMpa: 155.3, saMpa: 207, sustainedRatio: 0.33, expansionRatio: 0.75, governingRatio: 0.75, pass: true },
        { edgeId: 9, label: "L-107 Header E", slMpa: 41.2, shMpa: 138, seMpa: 91.1, saMpa: 207, sustainedRatio: 0.30, expansionRatio: 0.44, governingRatio: 0.44, pass: true },
        { edgeId: 10, label: "L-108 Vessel Drop", slMpa: 52.6, shMpa: 138, seMpa: 147.0, saMpa: 207, sustainedRatio: 0.38, expansionRatio: 0.71, governingRatio: 0.71, pass: true },
      ],
      certificate: {
        certified: true,
        residualNorm: 2.74e-12,
        coercivityAlpha: 148.5,
        errorBound: 1.85e-14,
        relativeErrorBound: 6.1e-12,
        leanTheorem: "Certify.certified_error_bound / PipingVerify.linear_error_bound",
      },
    },
  },
};
