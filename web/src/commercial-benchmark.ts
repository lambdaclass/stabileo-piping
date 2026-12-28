import { screenReport } from "./commercial-screen.ts";
import { difference, units, type Limits, type Row } from "./commercial-rows.ts";
export * from "./commercial-rows.ts";

export type ReducerEnd = {
  basis: "inRange" | "wallRatio" | "smallEndSlenderness" | "unconfirmedLength";
  lengthRatio?: number;
  smallEndSlenderness?: number;
  sectionConflict?: boolean;
  splitTrial?: boolean;
  eccentric: boolean;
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
export function reducerNotice(ends: ReducerEnd[]) {
  const section = ends.some(x => x.sectionConflict)
    ? " Section conflict · Printed bending and torsion imply a section outside both input candidates. Verify the wall."
    : "";
  const warn = ends.some((x) => x.basis === "wallRatio")
    ? " Wall ratio below 1 · Extrapolation only on marked rows."
    : "";
  const thick = ends.some((x) => x.basis === "smallEndSlenderness")
    ? " Small-end D/t ≤ 5 · Extrapolation only on marked rows."
    : "";
  const split = ends.some((x) => x.splitTrial)
    ? " Off-table trial · Re-solved with two sections. Confirm the fitting and both walls." : "";
  const length = ends.some((x) => x.basis === "unconfirmedLength" && !x.splitTrial)
    ? " Off-table length · Unconfirmed size change. These bodies remain unsplit. Check actual dimensions."
    : "";
  const offset = ends.some((x) => x.eccentric)
    ? " Eccentric rows use the body axis. Confirm the taper angle and both end sections."
    : "";
  const heading = split
    ? "Reducer hypotheses · Trial geometry affects the solve. The supplementary columns are for review only."
    : "Reducer hypotheses · End sensitivity only. Excluded from run results and design checks.";
  return heading + warn + thick + split + length + offset + section;
}
export const reducerBasis =
  "The last two columns apply the same fitting equation and nominal end section to each set of signed global actions before modulus scaling. The far wall comes from the adjoining element. Confirm both walls and the fitting. Only in-range factors on verified split halves can enter the directed-end comparison.";
function reducerLabel(e: ReducerEnd) {
  const shape = e.eccentric ? "Eccentric" : "Concentric";
  switch (e.basis) {
    case "inRange":
      return shape + " · in range";
    case "unconfirmedLength":
      return shape + (e.splitTrial ? " · trial split · L/H " : " · unconfirmed · L/H ") + (e.lengthRatio?.toFixed(3) ?? "—");
    case "smallEndSlenderness":
      return "Extrapolation only · D/t " + (e.smallEndSlenderness?.toFixed(3) ?? "—");
    case "wallRatio":
      return "Extrapolation only · wall ratio";
  }
}
export function reducerTable(ends: ReducerEnd[]) {
  const stress = (n: number) => n.toFixed(3);
  const factor = (n: number) => n.toFixed(6);
  return [
    [
      "End → toward",
      "Basis",
      "Wall ratio",
      "XML SIF in / out",
      "Trial SIF bend / twist",
      "XML MPa",
      "XML loads MPa",
      "Piping loads MPa",
    ],
    ...ends.map((e) => [
      "N" + e.node + " → N" + e.toward + " · " + e.side,
      reducerLabel(e) + (e.sectionConflict ? " · Section conflict" : ""),
      factor(e.wallRatio),
      e.reportedSif.map(factor).join(" / "),
      [e.bendingSif, e.torsionSif].map(factor).join(" / "),
      stress(e.referenceMpa),
      stress(e.referenceActionsMpa),
      stress(e.trialActionsMpa),
    ]),
  ];
}
export type EndFactors = {
  node: number;
  toward: number;
  reported: [number | null, number | null];
  bending: [number, number];
  rangeBending?: [[number, number], [number, number]];
  reducer?: boolean;
  axial: number;
  torsion: number;
  withReportedBendingMpa: number | null;
};
export type ComparisonCase = {
  loadGaps?: string[];
  missingAllowables?: [quantity: "S_h" | "S_A", from: number, to: number, printed: number][];
  primarySustained?: boolean;
  unstressedRigidEnds?: [number, number][];
  endFactors?: EndFactors[];
  pendingBranchSifs?: Record<string, string>;
  fittingChecks?: [number, number, string][];
  reducerLimits?: [number, number, string][];
  expansionSectionConflicts?: [number, number][];
  tangentEnds?: [number, number][];
  unstressedEnds?: [number, number][];
  reducerEnds?: ReducerEnd[];
  name: string;
  notes: string[];
  unmatched: string[];
  rows: Row[];
};
type Guide = {
  node: number;
  sideMm: number;
  axialMm: number;
  side: number[];
  axial: number[];
  friction: number;
};
type ReplayBasis = {
  gravity: { caseNumber: number; restraints: number; resultantN: [number, number, number]; axis: "Y" | "Z" | null }[];
  pressureStretch: {
    cases: { caseNumber: number; pressureSlot: number; samples: number; medianRatio: number }[];
    pooledRatio: number | null;
    conflicting: boolean;
  };
  bourdonEnabled: boolean;
  bends: { edition: number | null; declaredCases: number[]; undatedCases: number[] };
};

// The comparison with these reference quantities cannot independently
// establish the settings that were used by the author of the source job.
export function replayEvidence(r: Report) {
  const data = r.replayBasis;
  if (!data) return undefined;
  const { gravity, pressureStretch: stretch, bourdonEnabled, bends } = data;
  const numbers = (ids: number[]) => ids.map(n => "L" + n).join(", ");
  const fmt = (n: number) => String(Number(n.toPrecision(6)));
  const axis = r.vertical + "-up" + (gravity.some(g => g.axis) ? " inferred" : " assumed");
  const bourdon = "Bourdon " + (bourdonEnabled ? "on" : "off") +
    (stretch.pooledRatio === null ? " by default" : " inferred");
  const code = bends.edition === null ? "Default bend options" : "B31.3-" + bends.edition + " bends";
  const title = ["Replay settings", axis, bourdon, code].join(" · ");
  const lines = [
    gravity.some(g => g.axis)
      ? "Vertical axis from the largest absolute component of the restraint sum. Check its sign, magnitude and report coverage."
      : "Vertical axis from input restraint codes. No usable sustained reaction sum.",
    ...gravity.map(g => "L" + g.caseNumber + " · " + g.restraints + " restraints · ΣF (X, Y, Z) = (" +
      g.resultantN.map(fmt).join(", ") + ") N · " + (g.axis ?? "no axis")),
    stretch.pooledRatio === null
      ? "No usable pressure stretch. Confirm pressure elongation in the source job."
      : "Bourdon uses the reference translations. Pooled upper median " + fmt(stretch.pooledRatio) +
        " × closed-cylinder strain. Above 0.5 selects on. This does not establish the original setting.",
    ...stretch.cases.map(c => "L" + c.caseNumber + " · P" + c.pressureSlot + " · " + c.samples +
      " straight spans · upper median " + fmt(c.medianRatio) + " ×"),
    bends.edition === null ? "No explicit edition on the compared stress tables. Confirm the bend options." :
      code + " applied throughout. Explicit edition in " + numbers(bends.declaredCases) + ".",
  ];
  if (bends.undatedCases.length) lines.push("Missing or undated CODE in " + numbers(bends.undatedCases) + ".");
  if (stretch.conflicting) lines.unshift("Pressure cases disagree on Bourdon. Check the source job before interpreting differences.");
  return { title, lines, conflicting: stretch.conflicting };
}

export type Report = {
  replayBasis?: ReplayBasis;
  plainSingleJunction?: number;
  bilateralGuides?: Guide[];
  splitTransitions?: [number, number][];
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
export const guideNotice = "Two-way vertical restraint · XML clearances";
export const guideBasis =
  "Travel along the declared XML axes. The imported support holds both directions at zero. The trial uses friction on the vertical faces only. A negative margin means travel beyond the gap with finite contact stiffness.";
export function guideTable(r: Report, c: ComparisonCase) {
  const travel = new Map(c.rows.filter((x) => x.quantity === "Translation").map((x) => [x.node, x]));
  const cells: string[][] = [];
  for (const g of r.bilateralGuides ?? []) {
    const row = travel.get(g.node);
    if (!row) continue;
    for (const [name, gap, axis] of [
      ["Guide", g.sideMm, g.side],
      ["Axial stop", g.axialMm, g.axial],
    ] as const) {
      const project = (v: number[]) => axis.reduce((s, x, i) => s + x * v[i], 0);
      const ref = project(row.reference),
        trial = project(row.calculated);
      cells.push(["N" + g.node, name, ...[gap, ref, trial, gap - Math.abs(trial)].map((x) => x.toFixed(4))]);
    }
  }
  return cells.length
    ? [["Node", "Direction", "Gap mm", "XML travel mm", "Trial travel mm", "Trial margin mm"], ...cells]
    : [];
}
export function allowableCoverage(cases: ComparisonCase[]) {
  let full = 0, partial = 0, absent = 0;
  for (const c of cases) {
    absent += c.missingAllowables?.length ?? 0;
    for (const row of c.rows) {
      if (row.quantity !== "S_h" && row.quantity !== "S_A") continue;
      if (row.partialEnds) partial++;
      else full++;
    }
  }
  return { full, partial, absent };
}

export function coverageNotes(c: ComparisonCase) {
  return c.notes.filter(n => n.startsWith("Report coverage differs ·") || n.includes(" printed reference ·") ||
    n.startsWith("Friction · cannot infer zero friction"));
}

export function allowableDetails(c: ComparisonCase) {
  const lines = (c.missingAllowables ?? []).map(([q, from, to, n]) =>
    q + " · N" + from + "–N" + to + " · 0 of " + n + " positive ends · No comparison");
  for (const row of c.rows) {
    if (!row.partialEnds) continue;
    const [positive, total] = row.partialEnds;
    lines.push(row.quantity + " · N" + row.node + "–N" + row.to + " · " + positive + " of " +
      total + " positive ends · Partial minimum");
  }
  return lines;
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
  "Calculated minus reference in the export axes. Vector error is the length of the difference. Support loads act on supports. End actions act on the member at the first node shown. End S_L and End S_E refer to that same section. S_L and S_E are run extrema. S_h and S_A use the minimum positive reference on the run. Partial minima are excluded from tolerance checks and peaks. Absolute tolerances are entered by the reviewer.";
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
    coverage: { ...summary(report), allowables: allowableCoverage(report.cases) },
    endScreen: screenReport(report),
    cases: report.cases.map((c) => ({ ...c, rows: c.rows.map((r) => ({ ...r, ...difference(r, limits) })) })),
  };
}
