import { textCell } from "./revision-quantities.ts";
import { type Cut, type Row, type Site, type Review, key, state, peak } from "./flange-data.ts";

export const scope =
  "ASME B16.5 (2020) · Kellogg screening only. Static piping loads at the selected cut, with the structural model’s pressure and temperature for each condition. No coupled thermal overrides, occasional loads, leak prediction or bolting approval.";
const columns = [
  "Cut",
  "DN",
  "Connection",
  "Class",
  "Group",
  "G mm",
  "Case",
  "T °C",
  "P bar g",
  "Axial kN",
  "Bend kN·m",
  "ΔP bar",
  "P eq bar g",
  "Rating bar g",
  "Ratio %",
  "Status",
];
type Cell = string | number;
const name = (s: Cut) => "E" + s.edgeId + " / N" + s.nodeId;

function records(sites: Site[], review: Review) {
  const rows = new Map(review.rows.map((row) => [key(row.spec.location), row]));
  const table: Cell[][] = [];
  for (const site of sites) {
    const row = rows.get(key(site));
    if (!row && !site.candidate) continue;
    const spec = row?.spec;
    const meta = [
      name(site),
      site.dn,
      site.label,
      spec?.flangeClass.slice(5) ?? "",
      spec?.materialGroup.slice(5).replace("_", ".") ?? "",
      spec?.gasketDiameterMm ?? "",
    ];
    if (!row?.cases.length || row.issue) {
      table.push([...meta, ...Array(9).fill(""), row?.issue ?? "Unassigned"]);
      continue;
    }
    for (const c of row.cases) {
      table.push([
        ...meta,
        state(c),
        c.temperatureC,
        c.pressureKpa / 100,
        c.axialKn,
        c.bendingKnm,
        c.externalKpa / 100,
        c.totalKpa / 100,
        c.ratingKpa / 100,
        c.ratio * 100,
        c.ratio > 1 ? "Over rating (screen only)" : "≤ rating (screen only)",
      ]);
    }
  }
  return table;
}

export function flangeCsv(sites: Site[], review: Review) {
  const rows = records(sites, review).map((r) => [
    ...r,
    review.networkFingerprint,
    scope,
    review.warnings.join(" | "),
  ]);
  return (
    [[...columns, "Network fingerprint", "Scope", "Solver warnings"], ...rows]
      .map((row) => row.map((v) => (typeof v === "string" ? textCell(v) : v)).join(","))
      .join("\r\n") + "\r\n"
  );
}

export function deltaLabel(row: Row, base?: Review) {
  if (!base) return "";
  const old = base.rows.find((r) => key(r.spec.location) === key(row.spec.location));
  const a = peak(old),
    b = peak(row);
  if (!a || !b || !old) return "No comparable peak";
  const delta = (b.ratio - a.ratio) * 100;
  return (
    "Peak Δ " +
    (delta > 0 ? "+" : "") +
    delta.toFixed(1) +
    " pp · prior " +
    state(a) +
    " (" +
    (100 * a.ratio).toFixed(1) +
    "%) · Class " +
    old.spec.flangeClass.slice(5) +
    ", group " +
    old.spec.materialGroup.slice(5).replace("_", ".") +
    ", G " +
    old.spec.gasketDiameterMm +
    " mm"
  );
}

export function flangeReport(sites: Site[], review: Review, project: string, baseline?: Review) {
  const escape = (v: Cell) =>
    typeof v === "number"
      ? Number(v.toPrecision(6)).toString()
      : v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const table = (headers: string[], rows: Cell[][]) =>
    "<table><thead><tr>" +
    headers.map((h) => "<th>" + escape(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows.map((row) => "<tr>" + row.map((c) => "<td>" + escape(c) + "</td>").join("") + "</tr>").join("") +
    "</tbody></table>";
  const peaks = review.rows.map((r) => [
    name(r.spec.location),
    r.issue ?? peak(r)!.ratio * 100,
    peak(r) ? state(peak(r)!) : "—",
    deltaLabel(r, baseline),
  ]);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Flange review · ${escape(project)}</title>
    <style>body{font:14px/1.5 system-ui;color:#172d3d;margin:3%}h1{color:#125e7a}table{border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:12px}
    th,td{padding:5px 8px;text-align:left;border-bottom:1px solid #d3dee5}th{background:#e8f3f7}tr{break-inside:avoid}
    @page{size:A4 landscape;margin:10mm}@media print{body{margin:0}table{font-size:8pt}th,td{padding:3px}}</style>
    <h1>Flange screening · ${escape(project)}</h1><p>${escape(scope)}</p><p>Model ${escape(review.networkFingerprint)}
    ${baseline ? " · Pinned model " + escape(baseline.networkFingerprint) + " · Independent maxima matched by pipe and node IDs. Check for changes in cases and specifications." : ""}</p>
    <p>Pressure contribution from tensile axial force and resultant bending. P eq = P + 4 max(F,0)/(πG²) + 16 |M|/(πG³), in consistent units. Confirm material group, gasket reaction diameter G and applicability of the rating table.</p>
    <h2>Governing cases</h2>${table(["Cut", "Peak % / issue", "Case", "Pinned comparison"], peaks)}
    <h2>Load register</h2>${table(columns, records(sites, review))}
    <h2>Solver notes</h2>${review.warnings.map((w) => "<p>" + escape(w) + "</p>").join("") || "None reported."}</html>`;
}
