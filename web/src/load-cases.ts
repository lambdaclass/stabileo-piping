import { unlinkedWarning } from "./calculation-record.ts";
/**
 * Load cases named the CAESAR II way, built only from what the engine computes.
 *
 * Basic loads: W (weight), P1..Pn and T1..Tn (pressure and temperature of each operating
 * condition), D1 (imposed support displacements, operating only), F1 (external nodal forces),
 * WIN/U (occasional wind / seismic commands), WW+HP (hydrotest).
 *
 * Combinations, per operating condition i (engine solves each one separately):
 *   OPE  W+D1+Ti+Pi+F1          displacements, reactions; B31.3 sets no OPE stress limit
 *   SUS  W+Pi+F1 (installed)    S_L ≤ S_h, displacements, reactions
 *   SUS  held operating supports, only where a support changes state
 *   EXP  OPE − SUS              S_E ≤ S_A, displacements
 *   EXP  (OPE_i−SUS_i)−(OPE_j−SUS_j) for stress; OPE_j−OPE_i for signed displacements
 *   OCC  SUS1 + WIN/U           S_L + S_occ ≤ k·S_h, reactions (occasional commands use condition 1)
 */
import type {
  AllowableSustained,
  ElementStressResult,
  SustainedSupportState,
  HydrotestResult,
  NodalDisplacement,
  NodeDisplacementResult,
  OccasionalStressResult,
  PipingBundle,
  SupportReactionResult,
  Vec3,
} from "./types.ts";

/** Base results share one convergence flag across all operating conditions.
 * A missing linear round-off bound alone does not invalidate a contact solve. */
export function baseResultWarning({stress, hydraulics, evidenceIncomplete, unlinkedPreview}: PipingBundle["evaluation"]): string {
  if (stress.converged === false && stress.convergenceReported !== false) return "Stress solver did not converge.";
  if (hydraulics?.converged === false && hydraulics.convergenceReported !== false) return "Hydraulic solver did not converge.";
  if (hydraulics?.certificate?.certified === false && hydraulics.certificate.reported !== false) return "Hydraulic balance is unverified.";
  if (unlinkedPreview) return unlinkedWarning;
  if (evidenceIncomplete || stress.converged !== true) return "Saved calculation evidence is incomplete. Recalculate before use.";
  return "";
}

export type StressType = "OPE" | "SUS" | "EXP" | "OCC" | "HYD";

export interface CaseEdgeStress {
  edgeId: number;
  stressMpa: number;
  allowableMpa: number;
  ratio: number;
  sifIn?: number;
  sifOut?: number;
  /** Short qualifier, e.g. which support state or range governs. */
  note?: string;
}

export interface CaseReaction {
  nodeId: number;
  forceKn: Vec3;
  momentKnm: Vec3;
}

export interface CasePoint {
  nodeId: number;
  bendPoint?: NodeDisplacementResult["bendPoint"];
  positionM: Vec3;
  disp: NodalDisplacement;
}

export interface LoadCase {
  /** Stable key across re-solves of the same model. */
  key: string;
  /** CAESAR-style number, e.g. "L3". */
  name: string;
  /** Load combination, e.g. "W+T1+P1". */
  combo: string;
  /** Signed movement between positions, when different from the stress combination. */
  displacementCombo?: string;
  type: StressType;
  conditionId?: string;
  description: string;
  /** Code check applied (citations as in the engine source). */
  codeCheck: string;
  /** A numerical ratio is still available when the underlying solve was unverified. */
  verified?: boolean;
  stresses?: CaseEdgeStress[];
  stressNA?: string;
  /** Short status when there are no stresses, e.g. "no code check" or "see L3". */
  stressStatus?: string;
  reactions?: CaseReaction[];
  reactionsNA?: string;
  displacements?: CasePoint[];
  displacementsNA?: string;
  /** Cases that hold only the support-state variant of another one. */
  variantOf?: string;
}

/** Labels for views that show both stress and motion. */
export function caseCombination(lc: LoadCase): string {
  return lc.displacementCombo ? `S_E: ${lc.combo} · Δu: ${lc.displacementCombo}` : lc.combo;
}

export interface BasicLoad {
  name: string;
  description: string;
}

export type OccasionalKind = "WIN" | "U";

export interface OccasionalRecord {
  /** Source command, used to replace a previous run of the same command. */
  source: string;
  kind: OccasionalKind;
  title: string;
  result: OccasionalStressResult;
}

export interface LoadCaseSet {
  basic: BasicLoad[];
  cases: LoadCase[];
}

export const CODE_SUS = "B31.3 §302.3.5(c): S_L ≤ S_h";
export const CODE_EXP = "B31.3 §302.3.5(d): S_E ≤ S_A (Eq. 1b)";
export const CODE_OCC = "B31.3 §302.3.6: S_L + S_occ ≤ k·S_h";
export const CODE_HYD = "B31.3 §345.4.2: S_L ≤ 0.9·S_y, hoop ≤ S_y";
export const CODE_NONE = "None — B31.3 sets no operating stress limit";

const OPE_STRESS_NA = "The engine reports no operating-case stresses: B31.3 has no OPE stress check.";
const EXP_REACTIONS_NA =
  "The engine reports OPE reactions scaled per §319.5.1 and SUS reactions, not the EXP range reactions.";
const OCC_DISP_NA = "The occasional commands report only the peak displacement, not nodal values.";

function governingOf(stresses: CaseEdgeStress[] | undefined): CaseEdgeStress | undefined {
  return stresses?.reduce<CaseEdgeStress | undefined>((m, s) => (!m || s.ratio > m.ratio ? s : m), undefined);
}

export function caseGoverning(c: LoadCase): CaseEdgeStress | undefined {
  return governingOf(c.stresses);
}

function sub(a: NodalDisplacement, b: NodalDisplacement): NodalDisplacement {
  return {
    translationM: [0, 1, 2].map((i) => a.translationM[i] - b.translationM[i]) as Vec3,
    rotationRad: [0, 1, 2].map((i) => a.rotationRad[i] - b.rotationRad[i]) as Vec3,
  };
}

function points(list: NodeDisplacementResult[], pick: (d: NodeDisplacementResult) => NodalDisplacement): CasePoint[] {
  return list.map((d) => ({ nodeId: d.nodeId, bendPoint: d.bendPoint, positionM: d.positionM, disp: pick(d) }));
}

function pointKey(d: { nodeId: number; bendPoint?: string }): string {
  return `${d.nodeId}:${d.bendPoint ?? ""}`;
}

function stateNote(state: ElementStressResult["slSupportState"]): string | undefined {
  return state === "installed" ? "installed state governs" : state === "operating" ? "held state governs" : undefined;
}

function sustained(edges: ElementStressResult[]): CaseEdgeStress[] {
  return edges.map((e) => ({
    edgeId: e.edgeId,
    stressMpa: e.slMpa,
    allowableMpa: e.shMpa,
    ratio: e.sustainedRatio,
    sifIn: e.sifInPlane,
    sifOut: e.sifOutPlane,
    note: stateNote(e.slSupportState),
  }));
}

function expansion(edges: ElementStressResult[]): CaseEdgeStress[] {
  return edges.map((e) => ({
    edgeId: e.edgeId,
    stressMpa: e.seMpa,
    allowableMpa: e.saMpa,
    ratio: e.expansionRatio,
    sifIn: e.sifInPlane,
    sifOut: e.sifOutPlane,
    note: joinNotes(
      rangeNote(e.seSupportState),
      e.seEquivalentCycles !== undefined ? `f from N = ${e.seEquivalentCycles} (eq. 1d)` : undefined,
      allowableSustainedNote(e.saSustained),
    ),
  }));
}

function rangeNote(state: SustainedSupportState | undefined): string | undefined {
  return state === "operating" ? "range from held SUS" : state === "installed" ? "range from installed SUS" : undefined;
}

/** Which S_L the eq. (1b) allowable S_A takes. */
export function allowableSustainedNote(s: AllowableSustained | undefined): string | undefined {
  if (!s) return undefined;
  const state = s.supportState === "operating" ? ", held supports" : s.supportState === "installed" ? ", installed supports" : "";
  return `S_A with S_L = ${s.slMpa.toFixed(1)} MPa (${s.conditionId}${state})`;
}

function joinNotes(...notes: (string | undefined)[]): string | undefined {
  const kept = notes.filter((n): n is string => n !== undefined);
  return kept.length > 0 ? kept.join("; ") : undefined;
}

/** Two arbitrary condition IDs must form a single unambiguous selection key. */
export function rangeCaseKey(from: string, to: string): string {
  return `range:${encodeURIComponent(from)}:${encodeURIComponent(to)}`;
}

/** Builds the load cases the engine evaluated for `bundle`, plus occasional / hydrotest runs. */
export function buildLoadCases(
  bundle: PipingBundle,
  occasional: readonly OccasionalRecord[] = [],
  hydro?: HydrotestResult,
): LoadCaseSet {
  const { network, evaluation } = bundle;
  const stress = evaluation.stress;
  const conds = network.conditions.length
    ? network.conditions
    : [{ id: "DEFAULT", name: "Ambient", temperatureC: network.installTemperatureC, pressurePa: 0 }];
  const multi = conds.length > 1;
  const n = conds.length;

  const hasD = network.nodes.some((node) => node.imposedDisplacementM?.some((v) => v !== 0));
  const hasF = network.nodes.some((node) => node.externalLoadKn?.some((v) => v !== 0));
  const basic: BasicLoad[] = [
    { name: "W", description: "Weight: pipe, contents, insulation and valves" },
    ...conds.map((c, i) => ({ name: `T${i + 1}`, description: `Temperature of ${c.name || c.id}` })),
    ...conds.map((c, i) => ({ name: `P${i + 1}`, description: `Pressure of ${c.name || c.id}` })),
  ];
  if (hasD) basic.push({ name: "D1", description: "Imposed support displacements (operating cases only)" });
  if (hasF) basic.push({ name: "F1", description: "External nodal forces (sustained and operating cases)" });
  const occNames = new Map<OccasionalRecord, string>();
  const counters: Record<OccasionalKind, number> = { WIN: 0, U: 0 };
  for (const rec of occasional) {
    counters[rec.kind] += 1;
    const name = `${rec.kind}${counters[rec.kind]}`;
    occNames.set(rec, name);
    basic.push({ name, description: `${rec.kind === "WIN" ? "Wind" : "Seismic"}: ${rec.title}` });
  }
  if (hydro) {
    basic.push({ name: "WW", description: "Water-filled weight (hydrotest)" });
    basic.push({ name: "HP", description: "Hydrotest pressure" });
  }

  const dispOf = (i: number): NodeDisplacementResult[] | undefined => {
    const id = conds[i].id;
    if (!multi) return stress.conditionId && stress.conditionId !== id ? undefined : stress.displacements;
    const matches = stress.conditionDisplacements?.filter(c => c.conditionId === id);
    return matches?.length === 1 && matches[0].displacements.length ? matches[0].displacements : undefined;
  };
  const reactOf = (i: number): SupportReactionResult[] | undefined => {
    const id = conds[i].id;
    if (!multi) return stress.reactions.length && (!stress.conditionId || stress.conditionId === id) ? stress.reactions : undefined;
    const matches = stress.conditionReactions?.filter(c => c.conditionId === id);
    return matches?.length === 1 && matches[0].reactions.length ? matches[0].reactions : undefined;
  };
  const edgesOf = (i: number): ElementStressResult[] | undefined => {
    if (!multi) return stress.elements;
    return stress.conditionStresses?.find((c) => c.conditionId === conds[i].id)?.edges;
  };
  const noDisp = (id: string) =>
    `Displacements unavailable. Motion for ${id} is missing, incomplete or ambiguous. Recalculate before use.`;
  const noReact = (id: string) => network.nodes.some(n => n.support.kind !== "free")
    ? `Unverified reactions for ${id}. The support table is missing, incomplete or ambiguous. Recalculate before use.`
    : "No supports in this model.";
  const noStress = multi
    ? "Per-condition stresses are missing from this result (rebuild the WASM engine)."
    : "No element stresses in this result.";

  const cases: LoadCase[] = [];
  let next = 1;
  const name = () => `L${next++}`;
  const extra = `${hasD ? "+D1" : ""}`;
  const force = hasF ? "+F1" : "";

  const opeNames: string[] = [];
  const susNames: string[] = [];
  conds.forEach((c, i) => {
    const disp = dispOf(i);
    const react = reactOf(i);
    const nm = name();
    opeNames.push(nm);
    cases.push({
      key: `ope:${c.id}`,
      name: nm,
      combo: `W${extra}+T${i + 1}+P${i + 1}${force}`,
      type: "OPE",
      conditionId: c.id,
      description: `Operating, ${c.name || c.id}`,
      codeCheck: CODE_NONE,
      stressNA: OPE_STRESS_NA,
      stressStatus: "no code check",
      displacements: disp ? points(disp, (d) => d.ope) : undefined,
      displacementsNA: disp ? undefined : noDisp(c.id),
      reactions: react?.map((r) => ({ nodeId: r.nodeId, forceKn: r.opeForceKn, momentKnm: r.opeMomentKnm })),
      reactionsNA: react ? undefined : noReact(c.id),
    });
  });
  conds.forEach((c, i) => {
    const disp = dispOf(i);
    const react = reactOf(i);
    const edges = edgesOf(i);
    const nm = name();
    susNames.push(nm);
    cases.push({
      key: `sus:${c.id}`,
      name: nm,
      combo: `W+P${i + 1}${force}`,
      type: "SUS",
      conditionId: c.id,
      description: `Sustained, installed support state, ${c.name || c.id}`,
      codeCheck: CODE_SUS,
      stresses: edges ? sustained(edges) : undefined,
      stressNA: edges ? undefined : noStress,
      displacements: disp ? points(disp, (d) => d.sus) : undefined,
      displacementsNA: disp ? undefined : noDisp(c.id),
      reactions: react?.map((r) => ({ nodeId: r.nodeId, forceKn: r.susForceKn, momentKnm: r.susMomentKnm })),
      reactionsNA: react ? undefined : noReact(c.id),
    });
  });
  // Held sustained state: only where a support changes state between installation and operation.
  conds.forEach((c, i) => {
    const disp = dispOf(i);
    const react = reactOf(i);
    const held = disp?.some((d) => d.susHeld) || react?.some((r) => r.susHeldForceKn);
    if (!held) return;
    cases.push({
      key: `susHeld:${c.id}`,
      name: name(),
      combo: `W+P${i + 1}${force} (held)`,
      type: "SUS",
      conditionId: c.id,
      description: `Sustained with the operating support state held, ${c.name || c.id}`,
      codeCheck: CODE_SUS,
      variantOf: `sus:${c.id}`,
      stressNA: `S_L is the larger of the installed and held states and is reported once, on ${susNames[i]}.`,
      stressStatus: `see ${susNames[i]}`,
      displacements: disp ? points(disp, (d) => d.susHeld ?? d.sus) : undefined,
      displacementsNA: disp ? undefined : noDisp(c.id),
      reactions: react?.map((r) => ({
        nodeId: r.nodeId,
        forceKn: r.susHeldForceKn ?? r.susForceKn,
        momentKnm: r.susHeldMomentKnm ?? r.susMomentKnm,
      })),
      reactionsNA: react ? undefined : noReact(c.id),
    });
  });
  conds.forEach((c, i) => {
    const disp = dispOf(i);
    const edges = edgesOf(i);
    cases.push({
      key: `exp:${c.id}`,
      name: name(),
      combo: `${opeNames[i]}−${susNames[i]}`,
      type: "EXP",
      conditionId: c.id,
      description: `Expansion range, installed → ${c.name || c.id}`,
      codeCheck: CODE_EXP,
      stresses: edges ? expansion(edges) : undefined,
      stressNA: edges ? undefined : noStress,
      displacements: disp ? points(disp, (d) => d.exp) : undefined,
      displacementsNA: disp ? undefined : noDisp(c.id),
      reactionsNA: EXP_REACTIONS_NA,
    });
  });
  // Ranges between operating conditions (several conditions only).
  if (multi) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = conds[i];
        const b = conds[j];
        const matches = stress.conditionRanges?.filter(r => r.fromCondition === a.id && r.toCondition === b.id);
        const range = matches?.length === 1 ? matches[0] : undefined;
        const verified = range?.verified === true && range.edges.length > 0 && !range.edges.some(e => e.pressureChange);
        const da = dispOf(i);
        const db = dispOf(j);
        let displacements: CasePoint[] | undefined;
        if (da && db && da.length === db.length) {
          const byKey = new Map(da.map(d => [pointKey(d), d]));
          const delta: CasePoint[] = [];
          for (const d of db) {
            const key = pointKey(d);
            const other = byKey.get(key);
            if (!other || !other.positionM.every((x, i) => d.positionM[i] === x)) break;
            byKey.delete(key);
            delta.push({nodeId:d.nodeId, bendPoint:d.bendPoint, positionM:d.positionM, disp:sub(d.ope, other.ope)});
          }
          if (!byKey.size && delta.length === db.length) displacements = delta;
        }
        cases.push({
          key: rangeCaseKey(a.id, b.id),
          name: name(),
          // operating_range in check.rs subtracts sustained member forces on each side.
          // The displacement table above instead subtracts the actual operating positions.
          combo: `(${opeNames[i]}−${susNames[i]})−(${opeNames[j]}−${susNames[j]})`,
          displacementCombo: `${opeNames[j]}−${opeNames[i]}`,
          type: "EXP",
          description: `Expansion range, ${a.name || a.id} → ${b.name || b.id}. Stress uses matching sustained support states; displacement is the change in operating position.`,
          codeCheck: !verified ? "Unverified · "+CODE_EXP : CODE_EXP,
          verified,
          stresses: range?.edges.map((e) => {
            const env = stress.elements.find((x) => x.edgeId === e.edgeId);
            return {
              edgeId: e.edgeId,
              stressMpa: e.seMpa,
              allowableMpa: e.saMpa,
              ratio: e.seRatio,
              sifIn: env?.sifInPlane,
              sifOut: env?.sifOutPlane,
              note: joinNotes(rangeNote(e.seSupportState), allowableSustainedNote(e.saSustained), !verified ? "Unverified range · review pressure and support states" : undefined),
            };
          }),
          stressNA: range ? undefined
            : matches?.length ? "Duplicate range. Recalculate before review."
            : stress.conditionRanges?.length || stress.conditionStresses?.length
              ? "The two conditions compile to different structural models; the engine did not evaluate this range."
              : "Ranges between conditions are missing from this result (rebuild the WASM engine).",
          displacements,
          displacementsNA: displacements ? undefined : !da ? noDisp(a.id) : !db ? noDisp(b.id)
            : `Displacements unavailable. The reported points differ between ${a.id} and ${b.id}. Recalculate before use.`,
          reactionsNA: EXP_REACTIONS_NA,
        });
      }
    }
  }
  // Apply the shared status to installed, held, operating and range cases.
  // Occasional and hydrotest commands below carry their own results.
  const warning = baseResultWarning(evaluation);
  for (const lc of cases) {
    lc.verified = !warning && lc.verified !== false;
    if (warning) {
      if (!lc.codeCheck.startsWith("Unverified")) lc.codeCheck = "Unverified · " + lc.codeCheck;
      lc.description += " · " + warning;
    }
  }
  for (const rec of occasional) {
    const load = occNames.get(rec)!;
    const r = rec.result;
    const verified = r.verified === true;
    const qualifier = verified ? "" : "Unverified · ";
    const occName = name();
    cases.push({
      key: `occonly:${rec.source}`,
      name: occName,
      combo: load,
      type: "OCC",
      description: `Occasional load alone: ${rec.title}`,
      verified,
      codeCheck: qualifier + "None — the code check applies to the SUS + occasional combination",
      stressNA: "Checked on the combination with the sustained case.",
      stressStatus: `see L${next}`,
      reactions: r.reactions?.map((x) => ({ nodeId: x.nodeId, forceKn: x.occForceKn, momentKnm: x.occMomentKnm })),
      reactionsNA: r.reactions?.length ? undefined : "No reactions in this occasional result.",
      displacementsNA: OCC_DISP_NA,
    });
    cases.push({
      key: `occ:${rec.source}`,
      name: name(),
      combo: `${susNames[0]}+${occName}`,
      type: "OCC",
      conditionId: conds[0].id,
      description: `Sustained (${conds[0].name || conds[0].id}) + ${rec.title}`,
      verified,
      codeCheck: `${qualifier}${CODE_OCC}, k = ${r.kFactor.toFixed(2)}`,
      stresses: r.edges.map((e) => {
        const env = stress.elements.find((x) => x.edgeId === e.edgeId);
        return {
          edgeId: e.edgeId,
          stressMpa: e.totalStressMpa,
          allowableMpa: e.allowableMpa,
          ratio: e.ratio,
          sifIn: env?.sifInPlane,
          sifOut: env?.sifOutPlane,
        };
      }),
      reactions: r.reactions?.map((x) => ({ nodeId: x.nodeId, forceKn: x.combinedForceKn, momentKnm: x.combinedMomentKnm })),
      reactionsNA: r.reactions?.length ? undefined : "No reactions in this occasional result.",
      displacementsNA: OCC_DISP_NA,
    });
  }
  if (hydro) {
    cases.push({
      key: "hyd",
      name: name(),
      combo: "WW+HP",
      type: "HYD",
      description: `Hydrostatic test at ${(hydro.testPressurePa / 1e5).toFixed(2)} bar g`,
      codeCheck: CODE_HYD,
      stresses: hydro.edges.map((e) => {
        const hoop = e.hoopRatio > e.slRatio;
        return {
          edgeId: e.edgeId,
          stressMpa: hoop ? e.hoopMpa : e.slHydroMpa,
          allowableMpa: hoop ? e.hoopAllowableMpa : e.slAllowableMpa,
          ratio: e.governingRatio,
          note: hoop ? "hoop" : "longitudinal",
        };
      }),
      reactions: hydro.reactions?.map((x) => ({ nodeId: x.nodeId, forceKn: x.forceKn, momentKnm: x.momentKnm })),
      reactionsNA: hydro.reactions?.length ? undefined : "No reactions in this hydrotest result.",
      displacementsNA: "The hydrotest command reports only the peak displacement, not nodal values.",
    });
  }
  return { basic, cases };
}

/** Default case: the operating case of the governing condition. */
/** Opens on the code-checked case with the highest utilization (the first of equals), so
 * the stress view, its legend and the inspector show a code check; without one, on the
 * governing condition's operating case. */
export function defaultCaseKey(bundle: PipingBundle, set: LoadCaseSet): string | undefined {
  let best: LoadCase | undefined;
  let bestRatio = -Infinity;
  for (const c of set.cases) {
    if (c.variantOf || !c.stresses?.length) continue;
    const ratio = Math.max(...c.stresses.map((s) => s.ratio));
    if (ratio > bestRatio) {
      best = c;
      bestRatio = ratio;
    }
  }
  if (best) return best.key;
  const gov = bundle.evaluation.stress.governingConditionId ?? bundle.network.conditions[0]?.id;
  return set.cases.find((c) => c.key === `ope:${gov}`)?.key ?? set.cases[0]?.key;
}

/** Parses an occasional command's result payload into an `OccasionalStressResult`, if it is one. */
export function parseOccasional(data: unknown, fallbackName: string, fallbackFactor = 1.33): OccasionalStressResult | undefined {
  if (!data || typeof data !== "object") return undefined;
  const r = data as Record<string, unknown>;
  if (!Array.isArray(r.edges)) return undefined;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const verified = r.verified === true;
  const edges = r.edges as OccasionalStressResult["edges"];
  return {
    provenance: r.provenance as OccasionalStressResult["provenance"],
    caseName: typeof r.caseName === "string" ? r.caseName : fallbackName,
    kFactor: num(r.kFactor) || fallbackFactor,
    passed: verified && r.passed === true,
    verified,
    governingRatio: num(r.governingRatio),
    maxDisplacementM: num(r.maxDisplacementM),
    maxOccDisplacementM: num(r.maxOccDisplacementM),
    edges: verified ? edges : edges.map(e => ({...e, passed: false})),
    reactions: Array.isArray(r.reactions) ? (r.reactions as OccasionalStressResult["reactions"]) : [],
    warnings: Array.isArray(r.warnings) ? r.warnings.filter((w): w is string => typeof w === "string") : [],
    ...(typeof r.signedReactions === "boolean" ? { signedReactions: r.signedReactions } : {}),
    ...(typeof r.networkFingerprint === "string" ? { networkFingerprint: r.networkFingerprint } : {}),
  };
}
