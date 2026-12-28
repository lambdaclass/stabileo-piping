import type { PipingEdge, EdgeHydraulicData, Fitting } from "./types.ts";

export function localLiquid(edge: PipingEdge): EdgeHydraulicData | undefined {
  const { temperatureC, pressureAbsPa } = edge.hydraulicData ?? {};
  if (temperatureC == null && pressureAbsPa == null) return;
  return {
    ...(temperatureC != null ? { temperatureC } : {}),
    ...(pressureAbsPa != null ? { pressureAbsPa } : {}),
  };
}

const elbow = (f: Fitting) => f.kind === "elbow90" || f.kind === "elbow45";
export function endElbow(edge: PipingEdge) {
  const fittings = edge.hydraulicData?.fittings;
  return edge.kind.kind === "pipe" && !!edge.kind.bendRadiusM &&
    fittings?.length === 1 && elbow(fittings[0]);
}

export function splitLiquidProblem(edge: PipingEdge) {
  const fittings = edge.hydraulicData?.fittings;
  if (edge.kind.kind === "pipe" && edge.kind.bendRadiusM && fittings?.some(elbow) && !endElbow(edge))
    return "Locate the hydraulic fittings on E" + edge.id + " before splitting a run with several fittings and a bend.";
}

// Both copies still have the original pipe properties here. A single elbow
// follows the bend at the far end. Other lumped fittings stay on the first run.
export function splitLosses(near: PipingEdge, far: PipingEdge) {
  const clear = endElbow(far) ? near : far;
  if (clear.hydraulicData?.fittings) {
    const { fittings: _, ...data } = clear.hydraulicData;
    clear.hydraulicData = Object.keys(data).length ? data : undefined;
  }
}

export function liquidJoinProblem(a: PipingEdge, b: PipingEdge) {
  const x = a.hydraulicData, y = b.hydraulicData;
  const changed = [];
  const show = (v: number | undefined, unit: string) => v == null ? "inherited" : v + " " + unit;
  if (x?.temperatureC !== y?.temperatureC)
    changed.push("temperature (" + show(x?.temperatureC, "°C") + " vs " + show(y?.temperatureC, "°C") + ")");
  if (x?.pressureAbsPa !== y?.pressureAbsPa)
    changed.push("absolute pressure (" + show(x?.pressureAbsPa, "Pa") + " vs " + show(y?.pressureAbsPa, "Pa") + ")");
  if (changed.length) return "separates E" + a.id + " and E" + b.id + " with different hydraulic " +
    changed.join(" and ") + ". Review both runs in Hydraulic properties.";
  if (a.kind.kind === "pipe" && b.kind.kind === "pipe" && a.kind.roughnessM !== b.kind.roughnessM)
    return "separates runs of different hydraulic roughness.";
}
