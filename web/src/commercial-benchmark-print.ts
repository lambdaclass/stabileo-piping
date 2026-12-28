import { expansionTable, expansionNote } from "./commercial-expansion.ts";
import { probeNotes, probeText, unitNote, bendingDifference, stressReview, members, endCoverage } from "./commercial-ends.ts";
import { guideTable, guideBasis, guideNotice, locationLabel, reducerTable, reducerNotice, reducerBasis } from "./commercial-benchmark.ts";
import { describeTrial } from "./commercial-trial.ts";
import { replayEvidence, allowableDetails, basis, exportReport, scope, units, type Limits, type Report } from "./commercial-benchmark.ts";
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
  const { cases, coverage, endScreen } = exportReport(r, limits);
  const evidence = replayEvidence(r);
  const t = endScreen.totals;
  let review = "";
  const expansion = r.trial?.expansion;
  if (expansion) {
    const [head, ...body] = expansionTable(expansion);
    const cells = (tag: "td" | "th", values: string[]) =>
      "<tr>" + values.map(v => "<" + tag + ">" + esc(v) + "</" + tag + ">").join("") + "</tr>";
    review = `<table><thead>${cells("th", head)}</thead><tbody>${body.map(row => cells("td", row)).join("")}</tbody></table><p class="warn">${esc(expansionNote(expansion, r.plainSingleJunction))}</p>`;
  }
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
        const full = rows.filter(x => !x.partialEnds);
        const q = rows[0].quantity;
        if (!full.length)
          return `<tr><th>${q} · ${units[q]}</th><td class="warn">${rows.length} partial</td><td colspan="5">No complete reference minimum</td></tr>`;
        const peak = full.reduce((a, b) => (a.error >= b.error ? a : b));
        const count = full.filter((x) => x.above).length;
        const rowCount = rows.length === full.length ? rows.length : full.length + " full + " + (rows.length - full.length) + " partial";
        return `<tr><th>${q} · ${units[q]}</th><td>${rowCount}</td><td>${esc(locationLabel(peak))}</td><td>${format(peak.error)}</td><td>${peak.delta.map(format).join(" / ")}</td><td>${limits[q] ?? "Unset"}</td><td${count ? ' class="warn"' : ""}>${limits[q] === undefined ? "—" : count}</td></tr>`;
      }).join("");
      const sample = endScreen.cases.find((x) => x.index === index);
      const check = sample?.counts;
      const endNote = sample && check ? `<p><b>${sample.basis} · Directed ends</b> · Matched ${check.complete}/${check.ends} · Above screen ${check.flagged} · Missing on rigid items ${check.rigid} · Other incomplete ${check.otherMissing} · Unverified branch ends ${check.pending}</p>` : "";
      const pairs=members(c);
      const coverageNote=pairs.length ? "<p>Both ends matched · "+endCoverage(c,pairs).map(x=>
        x.quantity+" · "+x.both+" of "+pairs.length+" runs"+(x.rms===null?"":" · RMS on "+x.count+" matched ends "+format(x.rms)+" "+units[x.quantity])).join(" / ")+"</p>" : "";
      let factorNote = "";
      if (c.endFactors?.length) {
        const reviewed = stressReview(c);
        const factors = reviewed.filter(x=>bendingDifference(x.factor)!==null);
        const mismatched=factors.filter(x=>bendingDifference(x.factor));
        factorNote = "<p>Bending pairs differing at three decimals · " + mismatched.length + " of " + factors.length + " comparable ends. See the end CSV for the bending-only trial.</p>";
        const unit = reviewed.flatMap(({node, to, factor}) =>
          factor?.withUnitFactorsMpa !== undefined && [...factor.bending, factor.axial, factor.torsion].some(v => v !== 1)
            ? ["N" + node + " → N" + to + " · " + format(factor.withUnitFactorsMpa) + " MPa"] : []);
        if (unit.length) factorNote += "<p>" + esc(unitNote) + " Ends with non-unit factors</p>" + list(unit);
        const probes = reviewed.flatMap(({node, to, factor}) => {
          const text = probeText(factor);
          return text ? ["N" + node + " → N" + to + " · " + text] : [];
        });
        if (probes.length) factorNote += "<h3>Diagnostics at fixed actions</h3>" + list(probeNotes(c)) + list(probes);
        const checked = reviewed.filter(x => x.fitting);
        if (checked.length)
          factorNote += "<p>Check fittings · " + checked.length + " ends</p>" +
            list(checked.map(x => "N" + x.node + " → N" + x.to + " · " + x.fitting));
      }
      const [headers, ...travel] = guideTable(r,c);
      const guideRow = (values: string[]) => "<tr>" + values.map(v => "<td>" + esc(v) + "</td>").join("") + "</tr>";
      const guide = headers ? `<p class="warn">${guideNotice}</p><table><thead>${guideRow(headers)}</thead><tbody>${travel.map(guideRow).join("")}</tbody></table><p>${guideBasis}</p>` : "";
      let reducer = "";
      if (c.reducerEnds?.length) {
        const [labels, ...cells] = reducerTable(c.reducerEnds);
        const row = (values: string[]) => "<tr>" + values.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>";
        reducer = `<p class="warn">${reducerNotice(c.reducerEnds)}</p><table><thead>${row(labels)}</thead><tbody>${cells.map(row).join("")}</tbody></table><p>${reducerBasis}</p>`;
      }
      return `<section><h2>${esc(c.name)}</h2>${grid ? `<table><thead><tr><th>Quantity</th><th>Rows</th><th>Peak at</th><th>Error</th><th>Signed Δ at peak · XYZ or scalar</th><th>Tolerance</th><th>Above</th></tr></thead><tbody>${grid}</tbody></table>` : '<b class="warn">No comparison</b>'}${coverageNote}${endNote}${factorNote}${guide}${reducer}${list(deltas)}${list(c.notes)}${list(allowableDetails(c))}${c.unmatched.length ? `<h3>Unmatched · ${c.unmatched.length}</h3>${list(c.unmatched)}` : ""}</section>`;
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
 <p>${scope}</p>${r.plainSingleJunction ? `<p class="warn">Single junction trial · N${r.plainSingleJunction}. Baseline retains the original junction and all other trial settings. Short transitions split in both models · ${r.splitTransitions?.length ?? 0}.</p>` : r.trial?.settings.plainJunctions ? `<p class="warn">Baseline retains the original junctions and all other trial settings.</p>` : r.trial?.baselineSettings ? `<p class="warn">Unconfirmed short transitions · ${r.splitTransitions?.length ?? 0} split and re-solved. Baseline with the same settings and off-table bodies intact · ${esc(describeTrial(r.trial.baselineSettings))}</p>` : ""}<div class="warn">${list(r.notes.filter((n) => n.startsWith("Large rotation ·")))}</div>${r.trial?.baselineError ? list(["Base withheld · " + r.trial.baselineError]) : ""}</header><aside>Comparisons ${coverage.rows} &nbsp; · &nbsp; Skipped cases ${coverage.skipped} &nbsp; · &nbsp; Unmatched entries ${coverage.unmatched}</aside>
 ${evidence ? `<h2>${esc(evidence.title)}</h2>${list(evidence.lines)}` : ""}
 <p>${basis} Each row identifies the largest error in that quantity. See the JSON export for individual locations.</p>
 ${t.ends?`<aside>SUS / EXP · ${t.complete} of ${t.ends} recorded ends matched · ${t.flagged} above screen · ${t.rigid} rigid without stress · ${t.otherMissing} other incomplete</aside><p>${endScreen.rule}</p>`:""}
 ${review}
 ${sheets}<h2>Import warnings and replay settings</h2>${list(r.notes)}
 <footer>piping-wasm ${esc(r.version)}<br>Input SHA-256 ${esc(r.inputSha256)}<br>Output SHA-256 ${esc(r.outputSha256)}${r.trial?.reportSha256 ? "<br>Fitting report SHA-256 " + esc(r.trial.reportSha256) : ""}</footer></body></html>`;
}
