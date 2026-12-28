import { locationLabel, reducerTable, reducerNotice, reducerBasis } from "./commercial-benchmark.ts";
import { describeTrial } from "./commercial-trial.ts";
import { basis, exportReport, scope, units, type Limits, type Report } from "./commercial-benchmark.ts";
const esc = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, " ");
const list = (lines: string[]) =>
  lines.length ? "<ul>" + lines.map((n) => "<li>" + esc(n) + "</li>").join("") + "</ul>" : "";
const format = (v: number) => Number(v.toPrecision(5)).toString();
export function printable(r: Report, limits: Limits) {
  const { cases, coverage } = exportReport(r, limits);
  const sheets = cases
    .map((c, index) => {
      const changes = r.trial?.cases[index]?.changes ?? [];
      const deltas = changes.map(
        (m) =>
          m.quantity +
          " · " +
          m.common +
          " shared · " +
          m.lost +
          " base only · " +
          m.added +
          " trial only · peak error " +
          (m.original === null || m.trial === null
            ? "unavailable"
            : format(m.original) +
              " at " +
              m.originalAt +
              " → " +
              format(m.trial) +
              " at " +
              m.trialAt +
              " " +
              units[m.quantity]),
      );
      const groups = new Map<string, typeof c.rows>();
      for (const item of c.rows) {
        const group = groups.get(item.quantity) ?? [];
        group.push(item);
        groups.set(item.quantity, group);
      }
      const grid = Array.from(groups.values(), (rows) => {
        const peak = rows.reduce((a, b) => (a.error >= b.error ? a : b)),
          q = peak.quantity;
        const count = rows.filter((x) => x.above).length;
        return `<tr><th>${q} · ${units[q]}</th><td>${rows.length}</td><td>${esc(locationLabel(peak))}</td><td>${format(peak.error)}</td><td>${peak.delta.map(format).join(" / ")}</td><td>${limits[q] ?? "Unset"}</td><td${count ? ' class="warn"' : ""}>${limits[q] === undefined ? "—" : count}</td></tr>`;
      }).join("");
      let reducer = "";
      if (c.reducerEnds?.length) {
        const [labels, ...cells] = reducerTable(c.reducerEnds);
        const row = (values: string[]) => "<tr>" + values.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>";
        reducer = `<p class="warn">${reducerNotice}</p><table><thead>${row(labels)}</thead><tbody>${cells.map(row).join("")}</tbody></table><p>${reducerBasis}</p>`;
      }
      return `<section><h2>${esc(c.name)}</h2>${grid ? `<table><thead><tr><th>Quantity</th><th>Rows</th><th>Peak at</th><th>Error</th><th>Signed Δ at peak · XYZ or scalar</th><th>Tolerance</th><th>Above</th></tr></thead><tbody>${grid}</tbody></table>` : '<b class="warn">No comparison</b>'}${reducer}${list(deltas)}${list(c.notes)}${c.unmatched.length ? `<h3>Unmatched · ${c.unmatched.length}</h3>${list(c.unmatched)}` : ""}</section>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Stabileo Piping · CAESAR II comparison</title><style>
 body{font:14px/1.55 system-ui;color:#162f44;max-width:1100px;margin:3% auto;padding:0 22px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
 header{border-top:5px solid #107886;padding-top:14px}h1{font-size:28px;margin:5px 0}b{color:#107886}h2{font-size:17px;margin:24px 0 8px;break-after:avoid}h3{font-size:14px}
 table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:7px 6px;border-bottom:1px solid #cedde3;text-align:right}th:first-child{text-align:left}thead th{background:#e6f1f3;color:#315462}tr{break-inside:avoid}.warn{color:#a3440e;font-weight:700}
 aside{background:#e6f1f3;padding:10px 14px;font-weight:700}footer{font:12px/1.6 monospace;border-top:1px solid #b5c6ca;padding:12px 0}
 @page{size:A4 landscape;margin:14mm}@media print{body{font-size:10pt;padding:0;margin:0}table{font-size:9pt}section{break-inside:avoid}}
 </style><body><header><b>STABILEO PIPING &nbsp; / &nbsp; CAESAR II</b>
 <h1>Load case comparison</h1><strong class="warn">ON HOLD · ${r.synthetic ? "Synthetic example · Invented reference values" : "Local XML exports"}</strong> · ${r.trial ? "Trial · " + esc(describeTrial(r.trial.settings)) : "Base model"} · ${r.vertical} up
 <p>${scope}</p><div class="warn">${list(r.notes.filter((n) => n.startsWith("Large rotation ·")))}</div>${r.trial?.baselineError ? list(["Base withheld · " + r.trial.baselineError]) : ""}</header><aside>Comparisons ${coverage.rows} &nbsp; · &nbsp; Skipped cases ${coverage.skipped} &nbsp; · &nbsp; Unmatched entries ${coverage.unmatched}</aside>
 <p>${basis} Each row identifies the largest error in that quantity. See the JSON export for individual locations.</p>
 ${sheets}<h2>Import warnings and replay settings</h2>${list(r.notes)}
 <footer>piping-wasm ${esc(r.version)}<br>Input SHA-256 ${esc(r.inputSha256)}<br>Output SHA-256 ${esc(r.outputSha256)}${r.trial?.reportSha256 ? "<br>Fitting report SHA-256 " + esc(r.trial.reportSha256) : ""}</footer></body></html>`;
}
