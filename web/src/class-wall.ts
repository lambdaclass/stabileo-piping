import type { PipingEdge, PipingNetwork } from "./types.ts";
import { catalogueSize } from "./line-schedule.ts";
import type { MetalArea } from "./revision-quantities.ts";

/** All three values come from a project size row. No code limits are implied. */
export interface WallRule {
  minRemainingWallMm: number;
  millTolerancePct: number;
  minCorrosionMm: number;
}
export interface WallResult extends WallRule {
  basis: "Catalogue" | "Recorded section";
  allowanceBasis: "Section" | "Network" | "Model default";
  nominalMm?: number;
  corrosionMm?: number;
  remainingMm?: number;
  status: "deviation" | "within" | "missing";
  text: string;
  detail?: string;
}
const mm = (x: number) => String(+x.toPrecision(12));

// Round only floating-point noise at decimal equality. Evaluate the requirement before display rounding.
const below = (a: number, b: number) => a < b && b - a > 8 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));

export function checkWall(
  net: PipingNetwork,
  edge: PipingEdge,
  rule: WallRule,
  source: string,
  area?: MetalArea,
): WallResult {
  const data = net.stressData;
  const section = data?.sections?.[edge.id];
  const wall = section
    ? section.wallM > 0 && section.wallM * 2 < section.odM && Number.isFinite(section.odM)
      ? section.wallM
      : undefined
    : area
      ? catalogueSize(edge.kind.dn, edge.kind.schedule, area)?.wallM
      : undefined;
  const corrosion = section?.corrosionAllowanceM ?? data?.corrosionAllowanceM ?? 0;
  const { minRemainingWallMm, millTolerancePct, minCorrosionMm } = rule;
  const result: WallResult = {
    minRemainingWallMm,
    millTolerancePct,
    minCorrosionMm,
    basis: section ? "Recorded section" : "Catalogue",
    allowanceBasis:
      section?.corrosionAllowanceM !== undefined
        ? "Section"
        : data?.corrosionAllowanceM !== undefined
          ? "Network"
          : "Model default",
    status: "missing",
    text: "",
  };
  const notes: string[] = [];
  if (!source.trim()) notes.push("Class rule source missing");
  if (wall && wall > 0 && Number.isFinite(wall * 1000)) result.nominalMm = wall * 1000;
  else notes.push(result.basis + " wall unavailable");
  if (!Number.isFinite(corrosion * 1000) || corrosion < 0) notes.push("Invalid corrosion allowance");
  else result.corrosionMm = corrosion * 1000;
  let deviation = false;
  if (result.corrosionMm !== undefined) {
    const low = below(result.corrosionMm, minCorrosionMm);
    deviation = low;
    const minimum = mm(minCorrosionMm) + " mm minimum";
    notes.push(
      result.allowanceBasis +
        " corrosion allowance " +
        mm(result.corrosionMm) +
        " mm" +
        (low ? " below " : " meets ") +
        minimum,
    );
    if (result.nominalMm !== undefined) {
      const remaining = result.nominalMm * (1 - millTolerancePct / 100) - result.corrosionMm;
      result.remainingMm = remaining;
      const thin = below(remaining, minRemainingWallMm);
      deviation ||= thin;
      notes.unshift(
        "Remaining wall " +
          mm(remaining) +
          " mm" +
          (thin ? " below " : " meets ") +
          mm(minRemainingWallMm) +
          " mm minimum",
      );
      result.detail =
        result.basis +
        " wall " +
        mm(result.nominalMm) +
        " mm × (1 − " +
        mm(millTolerancePct) +
        "%) − " +
        mm(result.corrosionMm) +
        " mm";
      if (thin) result.detail += " · Short by " + mm(minRemainingWallMm - remaining) + " mm";
    }
  }
  result.status = deviation
    ? "deviation"
    : result.remainingMm !== undefined && source.trim()
      ? "within"
      : "missing";
  result.text = notes.join(" · ");
  return result;
}

export const wallColumns = [
  "Wall basis",
  "Nominal wall (mm)",
  "Mill tolerance (%)",
  "Allowance basis",
  "Corrosion allowance (mm)",
  "Minimum allowance (mm)",
  "Remaining wall (mm)",
  "Minimum remaining (mm)",
  "Wall result",
];
export function wallCells(w?: WallResult) {
  if (!w) return wallColumns.map((_, i) => (i === wallColumns.length - 1 ? "Not checked" : ""));
  const value = (n?: number) => (n === undefined ? "" : mm(n));
  return [
    w.basis,
    value(w.nominalMm),
    value(w.millTolerancePct),
    w.allowanceBasis,
    value(w.corrosionMm),
    value(w.minCorrosionMm),
    value(w.remainingMm),
    value(w.minRemainingWallMm),
    w.status === "within" ? "Within rules" : w.status === "missing" ? "Missing data" : "Deviation",
  ];
}
