import type { SupportLoadSheet, SupportSheetRow, Vec3 } from "./types.ts";

type Action = SupportSheetRow["loads"][number];

export function checkSheetBasis(sheet: SupportLoadSheet) {
  if (sheet.transferIssue) throw Error(sheet.transferIssue);
  if (
    sheet.schema !== "piping-support-loads/2" ||
    sheet.converged !== true ||
    sheet.initialStiffnessOnly !== false ||
    sheet.axes.verticalAxis !== "Z" ||
    !Array.isArray(sheet.axes.up) ||
    sheet.axes.up.length !== 3 ||
    sheet.axes.up.some((v, i) => v !== Number(i === 2)) ||
    sheet.signConvention !== "Forces and moments exerted by the pipe on the support (load on the structure), the opposite of the restraint reaction on the pipe." ||
    sheet.units.force !== "kN" ||
    sheet.units.moment !== "kN·m" ||
    sheet.units.length !== "m"
  )
    throw Error("Unsupported or incomplete support sheet for " + sheet.conditionId);
  const ids = new Set(sheet.cases.map((c) => c.id));
  if (ids.size !== sheet.cases.length) throw Error("Duplicate load case in " + sheet.conditionId);
  for (const c of sheet.cases) {
    const expected = c.id === "SUS" ? "sustainedTotal" : c.id === "OPE" ? "operatingTotal" : undefined;
    if (
      expected
        ? c.reference !== true || c.category !== expected || c.actionCategory != null
        : c.reference !== false || c.category === "operatingTotal" || c.category === "sustainedTotal"
    )
      throw Error("Invalid reference total " + c.id + " for " + sheet.conditionId);
  }
}

export const transferBasis =
  "Candidate beam axes only. Plant axes, Z up. Beam moment includes (pipe position − beam point) × force. Do not add the offset twice. Confirm the attachment and seat detail.";
export const totalsBasis =
  "Raw pipe actions about the plant origin, Z up. Down and up are separate magnitudes. Each case stands alone. Shared supports carry the full node load, so do not sum line or spool reports.";

export function momentAt(load: Action, position: Vec3, target: Vec3): Vec3 {
  const [x, y, z] = position.map((v, i) => v - target[i]);
  const [fx, fy, fz, mx, my, mz] = load;
  const moment: Vec3 = [mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx];
  if (!moment.every(Number.isFinite)) throw Error("Invalid moment at the transfer point.");
  return moment;
}

export type PathRole = "Beam candidate" | "Equipment" | "Unassigned" | "Ambiguous";
const roles: PathRole[] = ["Beam candidate", "Equipment", "Unassigned", "Ambiguous"];

export function pathTotals(
  entries: { role: PathRole; load: Action; position: Vec3 }[],
) {
  const groups = [...roles, "All paths" as const];
  return groups.flatMap((role) => {
    const rows = role === "All paths" ? entries : entries.filter((r) => r.role === role);
    if (!rows.length) return [];
    // Move each moment to the same origin before summing. Opposite vertical
    // actions may cancel, so retain both magnitudes as well as signed FZ.
    const sums = Array<number>(8).fill(0);
    for (const { position, load } of rows) {
      const [fx, fy, fz] = load;
      const values = [Math.max(-fz, 0), Math.max(fz, 0), fx, fy, fz, ...momentAt(load, position, [0, 0, 0])];
      values.forEach((v, i) => { sums[i] += v; });
    }
    if (!sums.every(Number.isFinite)) throw Error("Invalid support load sum.");
    return [{ role, count: rows.length, sums }];
  });
}
