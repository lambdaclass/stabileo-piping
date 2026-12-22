import { sourceWarnings } from "./import-warnings.ts";
import { missingHeadIssues } from "./issues.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { sectionReview } from "./pipe-study.ts";
import type { PipingBundle } from "./types.ts";

type Lookup = (dn: number, schedule: string) => number | undefined;
export type AuditSource = Pick<PipingBundle, "network" | "importFormat" | "importWarnings" | "importWarningRecords">;
export const auditLabels = {
  difference: "Dimensions differ",
  unavailable: "No comparison",
  invalid: "Invalid section",
  recorded: "Dimensions agree",
  catalogue: "Catalogue only",
  rigid: "Rigid",
  equipment: "Equipment",
  weighted: "Weighted span",
};
export type AuditKind = keyof typeof auditLabels;

// Use the exact metal area returned by Rust. Recover t from A = π t (D − t)
// with the rationalized small root. Never infer t from DN alone.
function reference(dn: number, schedule: string, lookup: Lookup) {
  const od = exactPipeOdM(dn);
  if (od === undefined) return;
  const area = lookup(dn, schedule);
  if (area === undefined || !Number.isFinite(area) || area <= 0) return;
  const bore2 = od * od - 4 * area / Math.PI;
  if (bore2 <= 0) return;
  return {odMm: od * 1000, wallMm: 2000 * area / Math.PI / (od + Math.sqrt(bore2))};
}

const mm = (n?: number) => n !== undefined && Number.isFinite(n) ? n * 1000 : undefined;
const toleranceMm = 1e-7; // only absorb inverse-formula and unit-conversion roundoff

/** Compare the current network with its catalogue labels. Original warnings are
 * separate because the project may have changed after import. No solve needed. */
export function auditImport({network, importFormat, importWarnings, importWarningRecords}: AuditSource, lookup: Lookup) {
  const edges = new Set<number>();
  const nodes = new Set(network.nodes.map(n => n.id));
  if (nodes.size !== network.nodes.length) throw Error("Duplicate node IDs prevent a reliable review.");
  const sections = network.stressData?.sections ?? {};
  const rows = network.edges.map(e => {
    if (edges.has(e.id)) throw Error("Duplicate edge ID E" + e.id + " prevents a reliable review.");
    edges.add(e.id);
    if (!nodes.has(e.from) || !nodes.has(e.to)) throw Error("Missing endpoint on E" + e.id + ".");
    const {dn, schedule, kind} = e.kind;
    const actual = sectionReview(network, e.id, lookup);
    const rigid = actual?.rigidMassKg != null;
    const catalogue = !rigid && kind === "pipe" ? reference(dn, schedule, lookup) : undefined;
    const recorded = actual ? {
      odMm: mm(actual.odM), wallMm: mm(actual.wallM), corrosionMm: mm(actual.corrosion),
      rigidMassKg: actual.rigidMassKg,
    } : undefined;
    let status: AuditKind;
    if (rigid) status = Number.isFinite(actual.rigidMassKg) && actual.rigidMassKg! >= 0 ? "rigid" : "invalid";
    else if (network.stressData?.inlineComponents?.[e.id]) status = "weighted";
    else if (kind !== "pipe") status = "equipment";
    else if (!recorded) status = Object.hasOwn(sections, e.id) ? "invalid" : catalogue ? "catalogue" : "unavailable";
    else if (!(recorded.wallMm && recorded.wallMm > 0 && recorded.odMm && recorded.odMm > 2 * recorded.wallMm))
      status = "invalid";
    else if (!catalogue) status = "unavailable";
    else status = Math.abs(recorded.odMm - catalogue.odMm) > toleranceMm ||
      Math.abs(recorded.wallMm - catalogue.wallMm) > toleranceMm ? "difference" : "recorded";
    return {
      edgeId:e.id, name:e.name, from:e.from, to:e.to, kind, dn, schedule, material:e.material,
      component:network.stressData?.inlineComponents?.[e.id], recorded, catalogue, status, grossAreaDeltaPct: (status === "difference" || status === "recorded") ? actual?.delta : undefined,
      arc: !!sections[e.id]?.bendArc,
    };
  });
  const orphanSectionIds = Object.keys(sections).filter(id => String(Number(id)) !== id || !edges.has(Number(id)));
  return {
    format: "piping-import-audit/1", model: network.name, importFormat: importFormat ?? null,
    scope: "Current model in SI. Compare recorded and catalogue dimensions in mm before corrosion. No source equivalence or design verdict.",
    catalogueComparisonToleranceMm: toleranceMm,
    ...(importWarningRecords ? {importWarningRecords: sourceWarnings(importWarnings ?? [], importWarningRecords)} : {}),
    importWarnings: importWarnings ?? [], missingHead: missingHeadIssues(network), orphanSectionIds,
    conditions: network.conditions, rows,
  };
}
