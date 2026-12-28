import { fingerprint } from "./offline/snapshot.ts";
import type { CoupledConstraints, PipingBundle } from "./types.ts";

// The call made by the workbench. Rust applies its own defaults on the named
// entry points. Do not substitute the browser's editing defaults for them.
export type SolveSource = { engine: string } & (
  | { kind: "evaluate"; constraints: CoupledConstraints }
  | { kind: "import"; constraints: Pick<CoupledConstraints, "hydraulicOptions"> }
  | { kind: "example" | "route" }
);

const format = "piping-calculation/v1";
export const unlinkedWarning = "Saved results have no link to these inputs. Recalculate before use.";
export const recordMismatch = "Cannot match the saved calculation to this project.";

// Sort object keys, preserving array order and the original wire names. Hash
// the parsed project, before normalization can fill gaps or drop extra fields.
function ordered(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(value).sort()) result[key] = (value as Record<string, unknown>)[key];
  return result;
}

function digest(project: Record<string, unknown>) {
  // Cover the report and source warnings as well as the calculation. The
  // title block is editable independently and is applied after calculation.
  const { calculationRecord, reportInfo, ...data } = project;
  return fingerprint(JSON.stringify({ format, data }, ordered));
}

/** The caller supplies an immutable copy captured at Save, never the live model. */
export async function calculatedFile(project: Record<string, unknown>): Promise<string> {
  if (!project.solvedBy || !project.network || !project.evaluation || "calculationRecord" in project)
    throw Error("A fresh calculation is required to attach results.");
  return JSON.stringify({ ...project, calculationRecord: { format, sha256: await digest(project) } }, null, 2);
}

export async function checkRecord(project: Record<string, unknown>): Promise<boolean> {
  if (!("calculationRecord" in project)) return false;
  const record = project.calculationRecord as { format?: unknown; sha256?: unknown } | null;
  const source = project.solvedBy as Partial<SolveSource> | null;
  if (record?.format !== format || typeof record.sha256 !== "string" ||
      !project.network || !project.evaluation || !source?.engine || await digest(project) !== record.sha256)
    throw Error(recordMismatch);
  return true;
}

/** An unlinked file can supply historical readings and recorded failures.
 * It cannot establish a passing decision for the displayed model. */
export function holdUnlinked(bundle: PipingBundle) {
  const result = bundle.evaluation;
  result.unlinkedPreview = true;
  result.evidenceIncomplete = true;
  result.feasible = result.overallPass = result.stress.pass = false;
  if (result.designVerdict !== "fail") result.designVerdict = "incomplete";
  (result.issues ??= []).push({ source: "evidence", severity: "warn", message: unlinkedWarning });
  delete bundle.report;
}
