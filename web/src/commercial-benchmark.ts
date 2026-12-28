export const units = {
  Translation: "mm",
  Rotation: "°",
  Force: "kN",
  "End force": "kN",
  "End moment": "kN·m",
  Moment: "kN·m",
  S_L: "MPa",
  S_E: "MPa",
  S_h: "MPa",
  S_A: "MPa",
  SIF: "factor",
} as const;
export type Quantity = keyof typeof units;
export type Limits = Partial<Record<Quantity, number>>;
export type Row = {
  node: number;
  to: number | null;
  quantity: Quantity;
  reference: number[];
  calculated: number[];
};
export type ReducerEnd = {
  node: number;
  toward: number;
  side: "large" | "small";
  wallRatio: number;
  reportedSif: [number, number];
  bendingSif: number;
  torsionSif: number;
  referenceMpa: number;
  referenceActionsMpa: number;
  trialActionsMpa: number;
};
export const reducerNotice =
  "Inferred reducer · Wall ratio below 1. Extrapolation only, excluded from run results and design checks.";
export const reducerBasis =
  "The last two stresses use the same nominal section and extrapolated factors with different end loads. The far wall comes from the adjoining pipe. Confirm the fitting and both walls.";
export function reducerTable(ends: ReducerEnd[]) {
  const stress = (n: number) => n.toFixed(3);
  const factor = (n: number) => n.toFixed(6);
  return [
    ["End → toward", "Wall ratio", "XML SIF in / out", "Trial SIF bend / twist", "XML MPa", "XML loads MPa", "Piping loads MPa"],
    ...ends.map((e) => [
      "N" + e.node + " → N" + e.toward + " · " + e.side,
      factor(e.wallRatio),
      e.reportedSif.map(factor).join(" / "),
      [e.bendingSif, e.torsionSif].map(factor).join(" / "),
      stress(e.referenceMpa),
      stress(e.referenceActionsMpa),
      stress(e.trialActionsMpa),
    ]),
  ];
}
export type ComparisonCase = { reducerEnds?: ReducerEnd[]; name: string; notes: string[]; unmatched: string[]; rows: Row[] };
export type Report = {
  trial?: import("./commercial-trial.ts").ComparisonTrial;
  nodes: [number, [number, number, number]][];
  edges: [number, number][];
  vertical: "Y" | "Z";
  notes: string[];
  bilinear: boolean;
  cases: ComparisonCase[];
  inputSha256: string;
  outputSha256: string;
  version: string;
  synthetic: boolean;
};
export function difference(r: Row, limits: Limits) {
  if (
    !Object.hasOwn(units, r.quantity) ||
    ![1, 3].includes(r.reference.length) ||
    r.reference.length !== r.calculated.length ||
    ![...r.reference, ...r.calculated].every(Number.isFinite)
  )
    throw Error("Incomplete or non-finite reference or calculated values.");
  const delta = r.calculated.map((x, i) => x - r.reference[i]),
    error = Math.hypot(...delta),
    threshold = limits[r.quantity];
  if (!Number.isFinite(error) || (threshold !== undefined && (!Number.isFinite(threshold) || threshold < 0)))
    throw Error("Invalid error or tolerance.");
  return { delta, error, above: threshold === undefined ? null : error > threshold };
}
export function summary(report: Report) {
  const cases = report.cases;
  return {
    rows: cases.reduce((a, c) => a + c.rows.length, 0),
    skipped: cases.filter((c) => !c.rows.length).length,
    unmatched: cases.reduce((a, c) => a + c.unmatched.length, 0),
  };
}
export const scope =
  "Diagnostic replay only. Some model settings are inferred from the output. No independent validation or design approval.";
export const basis =
  "Calculated minus reference in the export axes. Vector error is the length of the difference. Support loads act on supports. End actions act on the member at the first node shown. Stress values are run extrema. Absolute tolerances are entered by the reviewer.";
export function exportReport(report: Report, limits: Limits) {
  return {
    format: "commercial-benchmark/1",
    status: "hold",
    verdict: null,
    scope,
    basis,
    units,
    limits: { ...limits },
    geometry: "Plant coordinates in m, Z up",
    ...report,
    coverage: summary(report),
    cases: report.cases.map((c) => ({ ...c, rows: c.rows.map((r) => ({ ...r, ...difference(r, limits) })) })),
  };
}

export const isEndAction = (r: Row) => r.quantity === "End force" || r.quantity === "End moment";
export const locationLabel = (r: Row) =>
  "N" + r.node + (r.to === null ? "" : (isEndAction(r) ? " → N" : "–N") + r.to);
