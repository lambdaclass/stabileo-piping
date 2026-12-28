// Run with node experimental/station-structure/report.mjs > hx201.html
import { connectionsReport, lateralReport, platformReport } from "./connection-report.mjs";
import { seatMap } from "./seat-map.mjs";
import { seatReport } from "./seat-report.mjs";
import { runScenario, runSeatOption } from "./scenario.mjs";
if (process.argv.slice(2).some(arg => arg !== "--seats")) throw Error("Usage: report.mjs [--seats]");
const result = process.argv.includes("--seats") ? await runSeatOption() : await runScenario();
if (result.format !== "station-steel-scenario/1" || result.verdict !== null || result.status !== "hold")
  throw Error("Review the scenario contract before publishing this diagnostic.");
const { cases, model, assumptions, holds, notApplied } = result;
const t = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const f = (n) => n.toFixed(3);
const chart = (title, field, scale, label) =>
  `<section><h2>${title}</h2>${cases.map((c, i) => `<div class="row"><strong>${c.id}</strong><div class="track"><div style="width:${(field(c) / scale) * 100}%" class="bar c${i}"></div></div><b>${label(field(c))}</b></div>`).join("")}</section>`;
const table = (labels, rows) =>
  `<div class="scroll"><table><thead><tr>${labels.map((h) => "<th>" + t(h) + "</th>").join("")}</tr></thead><tbody>${rows.map((r) => "<tr>" + r.map((v) => "<td>" + t(v) + "</td>").join("") + "</tr>").join("")}</tbody></table></div>`;
const excluded = Object.entries(notApplied).flatMap(([key, v]) =>
  v.loads.map((e) => [
    "N" + e.node,
    key === "equipment" ? "Equipment" : "Unassigned",
    ...cases.map((c) => f(e.loads[c.id][2])),
  ]),
);
console.log(`<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HX-201 · Steel response</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#e8eff3;color:#123448;font:14px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}main{max-width:920px;margin:auto;background:white;padding:24px 4%;border-top:5px solid #077b82}header{display:flex;justify-content:space-between;align-items:center;gap:8px;color:#016d73;font-size:12px;font-weight:700;letter-spacing:.06em}mark{background:#fff1dd;color:#913800;padding:5px 10px}h1{font-size:26px;margin:14px 0 5px}p{margin:5px 0 14px;color:#415c6b}h2{font-size:15px;margin:18px 0 9px}section{border-top:1px solid #cedae1;margin:15px 0}.row{display:grid;grid-template-columns:38px auto 94px;align-items:center;gap:12px;margin:8px 0}.track,.bar{height:13px;border-radius:2px}.track{background:#eef2f5}.c0{background:#087e83}.c1{background:#3f6099}.row b{text-align:right}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:right;padding:7px 10px;border-bottom:1px solid #dce5ec}th{background:#eff5f7}td:first-child,th:first-child{text-align:left}summary{color:#066e74;cursor:pointer;font-weight:600;padding:9px 0}details{border-top:1px solid #dce5ec}li{margin:6px 0}.warn{border-left:3px solid #c26a23;background:#fffbf3;padding:10px 15px;margin:18px 0}code{font-size:11px;overflow-wrap:anywhere}
@media print{body{print-color-adjust:exact}main{max-width:none}.scroll{overflow:visible}tr,section{break-inside:avoid}details::details-content{content-visibility:visible}}
</style><main><header><span>STABILEO PIPING &nbsp; / &nbsp; HX-201</span><mark>ON HOLD · SYNTHETIC SCENARIO</mark></header>
<h1>${result.option ? "Proposed seats and steel capacity review" : "Steel response under pipe loads"}</h1>
<p>${model.sourceMembers} members · ${model.components} frames · ${model.fixedBases} assumed fixed bases · ${model.seats} simulated seats</p>
<p>Operating (OPE) and sustained (SUS) cases each include ${f(cases[0].applied.steelWeightKn)} kN of steel weight. The pipe forces stay fixed while the steel deforms.</p>
${result.option ? seatMap(result) + platformReport(result, table) + connectionsReport(result, table) + lateralReport(result, table) + seatReport(result, table, f) : ""}
${chart(
  "Peak displacement with second-order effects",
  (c) => c.peak.mm,
  Math.ceil(Math.max(...cases.map((c) => c.peak.mm))),
  (n) => f(n) + " mm",
)}
${table(
  ["Case", "Pipe Fz (kN)", "Linear (mm)", "P-Δ (mm)", "Peak location"],
  cases.map((c) => [
    c.id,
    f(c.applied.pipeKn[2]),
    f(c.peak.linearMm),
    f(c.peak.mm),
    c.peak.seat ? "Seat N" + c.peak.seat : "Steel node " + c.peak.node,
  ]),
)}
${chart(
  "Lowest elastic buckling factor",
  (c) => c.buckling.factor,
  Math.ceil(Math.max(...cases.map((c) => c.buckling.factor)) / 10) * 10,
  (n) => n.toFixed(1) + " ×",
)}
<p>Factors scale pipe actions and steel weight together. Seat arms span ${Math.hypot(...result.scenario.seat.offsetM) * 1000} mm. Applying equivalent moments at beam level changes these factors to ${cases.map((c) => c.checks.transferFactor.toFixed(1) + " (" + c.id + ")").join(" and ")}.</p>
${result.loadStudies.length ? `<h2>Load sensitivity</h2>
<p>Each row is a new solve. The pipe factor scales one complete case at the ${model.seats} matched seats. The steel factor scales self-weight. These synthetic factors test sensitivity only.</p>
${table(["Pipe ×", "Steel ×", "Case", "Pipe Fz (kN)", "Steel (kN)", "Peak P-Δ (mm)", "Elastic factor", "Critical frame", "Uplift bases"],
  result.loadStudies.flatMap(({ factors, cases }) => cases.map((c) => [
    factors.pipe, factors.steel, c.id, f(c.applied.pipeKn[2]), f(c.applied.steelWeightKn), f(c.peak.mm),
    c.buckling.factor.toFixed(2), c.buckling.criticalComponent, c.upliftBases.join(", ") || "none",
  ])))}` : ""}
<div class="warn"><strong>No structural approval.</strong> Only the ${model.seats} matched seats load the steel. The model excludes ${notApplied.equipment.loads.length} equipment connections and ${notApplied.ambiguous.loads.length} unresolved supports. ${result.option ? "Strength checks are partial. Foundations, wind, seismic actions and design combinations remain open." : "Strength, foundations, wind, seismic actions and load combinations remain unchecked."}</div>
<details><summary>Excluded pipe loads · ${excluded.length} points</summary>${table(["Pipe node", "Path", ...cases.map((c) => c.id + " Fz (kN)")], excluded)}</details>
<details><summary>Frame results · ${model.components} frames</summary>${table(
  ["Case", "Frame", "Seats", "Peak P-Δ (mm)", "Elastic factor"],
  cases.flatMap((c) =>
    c.components.map((r) => [
      c.id,
      r.component,
      r.seats.map((i) => "N" + i).join(", ") || "—",
      f(r.peakMm),
      r.elasticBucklingFactor?.toFixed(2) ?? "—",
    ]),
  ),
)}</details>
<details open><summary>Pipe solver warnings · ${result.pipeWarnings.length}</summary><ul>${result.pipeWarnings.map((w) => "<li>" + t(w) + "</li>").join("")}</ul></details>
<details><summary>Assumptions and open checks</summary><ul>${assumptions.map((a) => "<li>" + t(a.text) + "</li>").join("")}</ul><h2>${result.option ? "Proposed frame" : "Original station"}</h2><ul>${holds.map((h) => "<li>" + t(h.detail) + "</li>").join("")}</ul>
${Object.values(result.scenario.sources)
  .map((s) => "<p>" + t(s.path) + "<br><code>" + t(s.sha256) + "</code></p>")
  .join("")}</details>
</main></html>`);
