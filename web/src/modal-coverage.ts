import { modalDiagnosticsSummary } from "./surge-diagnostics.ts";

// Display the participation of the actual basis. This review is separate
// from the stress ratio, span mesh check and transient verification issues.
type Data = Record<string, unknown>;
const axes = ["X","Y","Z"] as const;
const fraction = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const targetText = (v: number) => Number((100*v).toFixed(8))+"%";

function solverEvidence(value: unknown) {
  try {
    const {text, warning} = modalDiagnosticsSummary(value);
    return {text, review: Boolean(warning)};
  } catch {
    return {text:"Invalid modal solver record. Repeat the calculation.", review:true};
  }
}

export type ModalBasis = "Spectrum" | "DLF" | "Modal";

export function modalCoverage(kind: ModalBasis, basis: Data) {
  const dlf = kind === "DLF";
  const modes = dlf ? basis.frequenciesHz : basis.modes;
  const mass = basis.modalMass as Data | null;
  const target = dlf ? mass?.target : basis.minMassParticipation;
  const values = axes.map(axis => dlf ? mass?.[axis.toLowerCase()] : basis["cumulativeMassRatio"+axis]);
  const label = kind === "Modal" ? "Modal mass" : kind+" modal mass";
  const evidence = solverEvidence(basis.modalDiagnostics);
  const missing = { review:true, text:label+" · Review required. Missing or inconsistent participation data. Repeat the calculation. · "+evidence.text };
  if (!Array.isArray(modes) || !modes.length || !fraction(target) || !values.every(fraction)) return missing;
  const issues = [];
  const low = axes.filter((_,i) => values[i] < target);
  if (dlf) {
    if (target !== 0.9 || !modes.every(f => Number.isFinite(f) && f > 0)) return missing;
    const named = (id: unknown) => typeof id === "string" && id.trim().length > 0;
    if (!named(basis.stressConditionId) || (basis.modalConditionId !== null && !named(basis.modalConditionId))) return missing;
    if (basis.modalConditionId !== basis.stressConditionId && basis.modalConditionId !== null)
      issues.push("Modal and stress conditions differ");
  } else if (axes.some((axis,i) => basis["meets90PercentMass"+axis] !== (values[i] >= target))) return missing;
  const goal = targetText(target);
  if (low.length) issues.push(low.join(", ")+" below target");
  if (basis.spanMeshLimited !== false) issues.push(basis.spanMeshLimited ? "Mesh limit reached" : "Mesh check unavailable");
  const readings = axes.map((axis,i)=>{
    const shown = (100*values[i]).toFixed(2);
    return axis+" "+(values[i] < target && Number(shown) >= 100*target ? "<"+goal : shown+"%");
  });
  const parts = [label, modes.length+" mode"+(modes.length===1?"":"s"), ...readings, "Target "+goal];
  if (dlf) parts.push("Modes at "+(basis.modalConditionId ?? "ambient")+" with default stress options",
    "Stress at "+basis.stressConditionId);
  if (evidence.review) issues.push(evidence.text);
  else parts.push(evidence.text);
  if (issues.length) parts.push("Review required. "+issues.join(". ").replace(/\.$/,"")+".");
  return {review:issues.length>0,text:parts.join(" · ")};
}

export function modalVerdict(status: string, review: boolean): string {
  return review && status === "Pass" ? "Review" : status;
}
