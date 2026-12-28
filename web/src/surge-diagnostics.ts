// Evidence for the modal basis that actually drove a structural history.
// Stress ratios, participation mass and load sensitivity are separate checks.
type SolverCode = { code:string; severity:"warning"|"error" };
type Diagnostics = { nullModeCount:number; finiteSpectrumReported:boolean; solver:SolverCode[] };

export function readModalDiagnostics(value:unknown): Diagnostics | null {
  if (value == null) return null;
  const invalid = () => Error("Invalid modal solver diagnostics. Repeat the event with the current engine.");
  const d = value as Diagnostics;
  if (typeof d !== "object" || Array.isArray(d) || Object.keys(d).length !== 3 ||
      !Number.isSafeInteger(d.nullModeCount) || d.nullModeCount < 0 ||
      typeof d.finiteSpectrumReported !== "boolean" || !Array.isArray(d.solver)) throw invalid();
  const seen = new Set<string>();
  const solver:SolverCode[] = [];
  for (const s of d.solver) {
    if (!s || typeof s !== "object" || Array.isArray(s) || Object.keys(s).length !== 2 ||
        typeof s.code !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(s.code) ||
        (s.severity !== "warning" && s.severity !== "error")) throw invalid();
    const key = s.code + "/" + s.severity;
    if (seen.has(key)) throw invalid();
    seen.add(key);
    solver.push({code:s.code, severity:s.severity});
  }
  return { nullModeCount:d.nullModeCount, finiteSpectrumReported:d.finiteSpectrumReported, solver };
}

export function modalDiagnosticsSummary(value:unknown) {
  const d = readModalDiagnostics(value);
  if (!d) return {text:"Diagnostics unavailable", warning:"Review modal basis · No solver record"};
  const errors = d.solver.filter(s=>s.severity === "error").map(s=>s.code);
  const reasons = [
    d.nullModeCount ? "Zero-frequency modes excluded: " + d.nullModeCount : "",
    errors.length ? "Solver errors: " + errors.join(", ") : ""
  ].filter(Boolean);
  const notices = d.solver.filter(s=>s.severity === "warning").map(s=>"Warning · "+s.code);
  if (d.finiteSpectrumReported) notices.push("Finite spectrum reported");
  return {
    text:[...reasons,...notices].join(" · ") || "No solver flags",
    warning:reasons.length ? "Review modal basis · "+reasons.join(" · ") : ""
  };
}

// Keep solver order. The validated codes cannot include CSV delimiters,
// colons or pipes. Three blanks denote absent evidence, not a clean solve.
export const diagnosticColumns = "modal_null_mode_count,modal_finite_spectrum_reported,modal_solver_diagnostics";
export function diagnosticValues(value: unknown): string {
  const d = readModalDiagnostics(value);
  if (!d) return ",,";
  const entries = d.solver.map(s => s.code + ":" + s.severity).join("|");
  return [d.nullModeCount, d.finiteSpectrumReported, entries].join(",");
}
