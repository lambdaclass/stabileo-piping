import { locationLabel } from "./commercial-benchmark.ts";
import { difference, type Report, type Quantity, type Row } from "./commercial-benchmark.ts";

export type ReducerRow = {
  from: number;
  to: number;
  d1: number;
  t1: number;
  d2: number;
  t2: number;
  alpha: number;
  r2: number;
  l2: number;
};
export type TrialSettings = {
  bilinear: boolean;
  plainJunctions: boolean;
  plainSingleJunction?: boolean;
  frictionless: boolean;
  installationTemperatureC?: number;
  bilateralGuides: boolean;
  inferReducers: boolean;
  splitShortTransitions?: boolean;
  reducers: ReducerRow[];
  outlets: Outlet[];
};
export type ComparisonTrial = {
  settings: TrialSettings;
  expansion?: import("./commercial-expansion.ts").ExpansionReview;
  reportSha256?: string;
  baselineError?: string;
  baselineSettings?: TrialSettings;
  cases: { name: string; changes: PeakChange[] }[];
};
export type PeakChange = {
  quantity: Quantity;
  common: number;
  lost: number;
  added: number;
  original: number | null;
  trial: number | null;
  originalAt: string;
  trialAt: string;
};
// One contiguous CAESAR metric table. Ignore printed factors when building the model.
export function readReducers(text: string): ReducerRow[] {
  const lines = text.split(/\r?\n/).map((x) => x.trim().replace(/\s+/g, " "));
  const headers = lines.flatMap((x, i) => (/^CAESAR II REDUCER REPORT$/i.test(x) ? [i] : []));
  if (headers.length !== 1) throw Error("Expected one CAESAR II REDUCER REPORT in plain text.");
  const start = lines.findIndex(
    (x, i) =>
      i > headers[0] && i <= headers[0] + 20 && /^FROM TO D1 T1 D2 T2 ALPHA R2 L2 SIFi SIFo SIFt U$/i.test(x),
  );
  if (
    start < 0 ||
    lines[start + 1] !== "(mm.) (mm.) (mm.) (mm.) (deg.) (mm.) (mm.)" ||
    !/^---+$/.test(lines[start + 2])
  )
    throw Error("Use a reducer table with D1, T1, D2, T2, ALPHA, R2 and L2 in mm and degrees.");
  const rows: ReducerRow[] = [];
  const seen = new Set<string>();
  for (let i = start + 3; i < lines.length && lines[i]; i++) {
    const fields = lines[i].split(" ");
    if (fields.length !== 12 || fields.some((v) => !/^\d+(?:\.\d+)?$/.test(v) || !Number.isFinite(Number(v))))
      throw Error("Incomplete reducer row or user-defined factors. Check the original report.");
    const [from, to, d1, t1, d2, t2, alpha, r2, l2] = fields.map(Number);
    const pair = [from, to].sort().join(":");
    if (![from, to].every((n) => Number.isSafeInteger(n) && n > 0) || from === to || seen.has(pair))
      throw Error("Invalid or duplicate reducer endpoints.");
    seen.add(pair);
    rows.push({ from, to, d1, t1, d2, t2, alpha, r2, l2 });
  }
  if (!rows.length) throw Error("The reducer table has no rows.");
  return rows;
}

const site = locationLabel;
function locations(rows: Row[], q: Quantity) {
  const map = new Map<string, Row>();
  for (const row of rows)
    if (row.quantity === q && !row.partialEnds) {
      const id = site(row);
      if (map.has(id)) throw Error("Ambiguous trial location " + id);
      map.set(id, row);
    }
  return map;
}
export function changes(base: Pick<Report, "cases">, trial: Pick<Report, "cases">) {
  const originals = new Map(base.cases.map((c) => [c.name, c]));
  if (originals.size !== trial.cases.length || base.cases.length !== originals.size)
    throw Error("Trial changed the load case set.");
  return trial.cases.map((c) => {
    const original = originals.get(c.name);
    if (!original) throw Error("Trial changed load case labels.");
    originals.delete(c.name);
    const comparisons: PeakChange[] = [];
    for (const q of new Set([...original.rows, ...c.rows].map((r) => r.quantity))) {
      const a = locations(original.rows, q),
        b = locations(c.rows, q);
      if (!a.size && !b.size) continue;
      const metric: PeakChange = {
        quantity: q,
        common: 0,
        lost: 0,
        added: 0,
        original: null,
        trial: null,
        originalAt: "",
        trialAt: "",
      };
      for (const [id, row] of a) {
        const next = b.get(id);
        if (
          !next ||
          row.reference.length !== next.reference.length ||
          row.reference.some((x, i) => x !== next.reference[i])
        )
          continue;
        metric.common++;
        const before = difference(row, {}).error,
          after = difference(next, {}).error;
        if (metric.original === null || before > metric.original) {
          metric.original = before;
          metric.originalAt = id;
        }
        if (metric.trial === null || after > metric.trial) {
          metric.trial = after;
          metric.trialAt = id;
        }
      }
      metric.lost = a.size - metric.common;
      metric.added = b.size - metric.common;
      comparisons.push(metric);
    }
    return { name: c.name, changes: comparisons };
  });
}
export type Outlet = {
  node: number;
  meanMm: number;
  wallMm: number;
  branchMeanMm: number;
  branchWallMm: number;
  radiusMm: number;
};
export function readOutlets(text: string): Outlet[] {
  const lines = text.split(/\r?\n/).map((x) => x.trim().replace(/\s+/g, " "));
  const rows: Outlet[] = [];
  for (const [i, line] of lines.entries()) {
    if (!/^Tee Node=.*Type = 2\.6\b/.test(line)) continue;
    const head = line.match(/^Tee Node= (\d+) \| Type = 2\.6 \| D = ([\d.]+) mm\. \| T = ([\d.]+) mm\. \|$/);
    const leg = lines[i + 1]?.match(
      /^Srf\.Node= \| tp = 0\.0+ mm\. \| d = ([\d.]+) mm\. \| t = ([\d.]+) mm\. \|$/,
    );
    const end = lines[i + 2]?.match(
      /^Flange = None \| Tc = 0\.0+ mm\. \| rx = 0\.0+ mm\. \| rp = ([\d.]+) mm\. \|$/,
    );
    if (!head || !leg || !end)
      throw Error("Expected a metric 2.6 run fitting without a surface node, pad or flange.");
    const row = {
      node: Number(head[1]),
      meanMm: Number(head[2]),
      wallMm: Number(head[3]),
      branchMeanMm: Number(leg[1]),
      branchWallMm: Number(leg[2]),
      radiusMm: Number(end[1]),
    };
    if (
      !Object.values(row).every((x) => Number.isFinite(x) && x > 0) ||
      rows.some((r) => r.node === row.node)
    )
      throw Error("Invalid or duplicate type 2.6 fitting.");
    rows.push(row);
  }
  if (!rows.length) throw Error("No type 2.6 outlet records in the report.");
  return rows;
}
export function describeTrial(s: TrialSettings) {
  return [
    s.plainSingleJunction && "Single untyped junction as plain",
    s.plainJunctions && "Plain undeclared tees",
    s.inferReducers && "Inferred reducers",
    s.splitShortTransitions && "Short transitions split · unconfirmed",
    s.reducers.length && s.reducers.length + " reported reducers",
    s.outlets.length && s.outlets.length + " run outlets",
    s.bilinear && "Bilinear stops",
    s.bilateralGuides && "XML gaps with two-way vertical restraint",
    s.frictionless && "Zero friction",
    s.installationTemperatureC !== undefined && "Installation " + s.installationTemperatureC + " °C",
  ]
    .filter(Boolean)
    .join(" · ");
}
