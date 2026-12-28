import { ignoredBendReview } from "./design-check.ts";
import { hydrotestReview } from "./load-cases.ts";
import type { CodeProvenance, HydrotestResult, OccasionalStressResult } from "./types.ts";

// Code trace for the separate occasional (§302.3.6) and hydrotest (§345) tools.
// Every number comes from the solver payload. Absent fields stay absent and are
// listed in `missing`; nothing is recomputed into a decision.

export type LoadOrigin = "solver" | "solver (recommended §345.4.2)" | "user" | "caller";

export interface LoadInput {
  label: string;
  value: string;
  unit: string;
  origin: LoadOrigin;
}

export interface LoadRow {
  edgeId: number;
  check: "occasional" | "hydroLongitudinal" | "hydroHoop";
  equation: string;
  computed: number | null;
  allowable: number | null;
  unit: "MPa";
  ratio: number | null;
  /** Each hydrotest row follows its own check. An overload always fails. */
  longitudinalVerified?: boolean;
  pass: boolean | null;
  limit: string;
  parts?: { slMpa: number | null; sOccMpa: number | null };
}

export interface LoadTrace {
  kind: "occasional" | "hydrotest";
  caseName: string;
  inputs: LoadInput[];
  provenance?: CodeProvenance;
  verified: boolean | null;
  passed: boolean | null;
  governingRatio: number | null;
  rows: LoadRow[];
  missing: string[];
  warnings: string[];
  ignoredBendNodes?: number[];
  unverifiedSifNodes?: number[];
  limits: string[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function provenanceOf(result: { provenance?: CodeProvenance }, missing: string[]): CodeProvenance | undefined {
  const p = result.provenance;
  if (p && typeof p.clause === "string" && typeof p.standard === "string") {
    return {
      standard: p.standard,
      edition: typeof p.edition === "string" ? p.edition : "",
      clause: p.clause,
      scope: typeof p.scope === "string" ? p.scope : "",
      exclusions: Array.isArray(p.exclusions) ? p.exclusions.filter((x): x is string => typeof x === "string") : [],
    };
  }
  missing.push("Solver provenance (standard, edition, clause, scope) was not kept with this result.");
  return undefined;
}

/**
 * Occasional trace. `request.accelerationG` is what the caller sent; the solver
 * does not echo it, so it is labelled with origin "caller".
 */
export function traceOccasional(
  result: OccasionalStressResult,
  request: { accelerationG?: [number, number, number]; conditionIndex?: number } = {},
): LoadTrace {
  const missing: string[] = [];
  const provenance = provenanceOf(result, missing);
  const { ignoredBendNodes, unverifiedSifNodes } = result;
  const verified = ignoredBendNodes?.length || unverifiedSifNodes?.length ? false
    : typeof result.verified === "boolean" ? result.verified : null;
  if (verified === null) missing.push("The solver did not report verification of this occasional case.");
  else if (!verified) missing.push("Unverified occasional case. Only overloads are reported as failures. Review the solver warnings.");
  if (ignoredBendNodes?.length) missing.push(ignoredBendReview(ignoredBendNodes));
  if (unverifiedSifNodes?.length) missing.push("Unverified SIFs at " + unverifiedSifNodes.map(n => "N"+n).join(", ") + ".");
  const inputs: LoadInput[] = [
    { label: "Case", value: result.caseName, unit: "", origin: "solver" },
    { label: "k factor", value: String(result.kFactor), unit: "", origin: "solver" },
  ];
  if (request.accelerationG) inputs.push({ label: "Acceleration [gx, gy, gz]", value: `[${request.accelerationG.join(", ")}]`, unit: "g", origin: "caller" });
  else missing.push("Applied acceleration is not echoed by the solver and was not supplied.");
  inputs.push({ label: "Sustained condition index", value: String(request.conditionIndex ?? 0), unit: "", origin: "caller" });
  if (result.kFactor !== 1.33) missing.push(`k = ${result.kFactor} is a user factor, not the §302.3.6(a)(1) value 1.33.`);
  const rows: LoadRow[] = result.edges.map(e => {
    const sl = num(e.slMpa), so = num(e.sOccMpa), total = num(e.totalStressMpa), allow = num(e.allowableMpa);
    if (sl === null || so === null || total === null || allow === null)
      missing.push(`E${e.edgeId}: one or more stresses are absent from the solver result.`);
    return {
      edgeId: e.edgeId,
      check: "occasional",
      equation: "S_L + S_occ ≤ k·S_h",
      computed: total,
      allowable: allow,
      unit: "MPa",
      ratio: num(e.ratio),
      pass: verified ? e.passed : e.ratio > 1 ? false : null,
      limit: `k·S_h with k = ${result.kFactor}`,
      parts: { slMpa: sl, sOccMpa: so },
    };
  });
  if (!result.reactions?.length) missing.push("No support reactions in this occasional result.");
  return {
    kind: "occasional",
    ...(ignoredBendNodes?.length ? {ignoredBendNodes: [...ignoredBendNodes]} : {}),
    ...(unverifiedSifNodes?.length ? {unverifiedSifNodes: [...unverifiedSifNodes]} : {}),
    caseName: result.caseName,
    inputs,
    ...(provenance ? { provenance } : {}),
    verified,
    passed: verified ? result.passed : result.governingRatio > 1 ? false : null,
    governingRatio: num(result.governingRatio),
    rows: rows.sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1)),
    missing,
    warnings: [...result.warnings],
    limits: [
      "Uniform g-acceleration on the sustained condition; no response spectrum, time history or nonlinear lift-off under the occasional load.",
      "Site wind and seismic levels are user input; this is not a full B31.3 review.",
      "Only the peak displacement is reported, not nodal values.",
    ],
  };
}

export function traceHydrotest(result: HydrotestResult, request: { testPressurePa?: number } = {}): LoadTrace {
  const missing: string[] = [];
  const provenance = provenanceOf(result, missing);
  const review = hydrotestReview(result);
  if (review.reason) missing.push(review.reason);
  const recommended = result.recommendedPressureUsed;
  const pressureOrigin: LoadOrigin = recommended === true ? "solver (recommended §345.4.2)" : recommended === false ? "user" : "solver";
  if (recommended === undefined) missing.push("The solver did not report whether the test pressure was the §345.4.2 recommendation.");
  if (recommended === false && request.testPressurePa !== undefined && request.testPressurePa !== result.testPressurePa)
    missing.push(`Requested ${request.testPressurePa} Pa differs from the solver's ${result.testPressurePa} Pa.`);
  const rows: LoadRow[] = [];
  for (const e of result.edges) {
    const decision = review.byEdge.get(e.edgeId)!;
    if ([e.slHydroMpa,e.slAllowableMpa,e.slRatio,e.hoopMpa,e.hoopAllowableMpa,e.hoopRatio].some(v=>num(v)===null))
      missing.push(`E${e.edgeId} has an incomplete hydrotest result.`);
    rows.push({
      edgeId: e.edgeId,
      check: "hydroLongitudinal",
      equation: "S_L,hydro ≤ 0.90·S_y",
      computed: num(e.slHydroMpa),
      allowable: num(e.slAllowableMpa),
      unit: "MPa",
      ratio: num(e.slRatio),
      longitudinalVerified: decision.longitudinalVerified,
      pass: decision.sl,
      limit: "0.90·S_y — conservative project limit, not a B31.3 clause",
    });
    rows.push({
      edgeId: e.edgeId,
      check: "hydroHoop",
      equation: "P_T·D / (2·t_min) ≤ S_y",
      computed: num(e.hoopMpa),
      allowable: num(e.hoopAllowableMpa),
      unit: "MPa",
      ratio: num(e.hoopRatio),
      pass: decision.hoop,
      limit: "S_y (§345.2.1(a)), minimum wall of new pipe",
    });
  }
  if (!result.reactions?.length) missing.push("No support reactions in this hydrotest result.");
  return {
    kind: "hydrotest",
    caseName: "WW + HP (ambient, water-filled)",
    inputs: [
      { label: "Test pressure P_T", value: (result.testPressurePa / 1e5).toFixed(3), unit: "bar(g)", origin: pressureOrigin },
      { label: "Temperature", value: "ambient", unit: "", origin: "solver" },
    ],
    ...(provenance ? { provenance } : {}),
    ...(result.ignoredBendNodes?.length ? {ignoredBendNodes: [...result.ignoredBendNodes]} : {}),
    ...(result.unverifiedSifNodes?.length ? {unverifiedSifNodes: [...result.unverifiedSifNodes]} : {}),
    verified: result.verified === undefined ? null : review.verified,
    passed: review.verdict === "INCOMPLETE" ? null : review.verdict === "PASS",
    governingRatio: num(result.governingRatio),
    rows: rows.sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1)),
    missing,
    warnings: [...result.warnings],
    limits: [
      "Pneumatic tests (§345.5), elevation head across tall risers and spring-hanger travel stops are outside the check.",
      "Each row checks its own ratio. Hoop stress at the stated pressure does not establish the required minimum test pressure.",
      "This trace excludes nodal displacements.",
    ],
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = (v: number | null, d = 2) => (v === null ? "—" : v.toFixed(d));


/** Compact evidence block, displayed above the existing occasional/hydrotest cards. */
export function renderLoadTrace(t: LoadTrace, maxRows = 500): string {
  const prov = t.provenance
    ? `<p class="trace-cite">${esc(`${t.provenance.standard} ${t.provenance.edition} ${t.provenance.clause}`)}</p><p class="trace-scope">${esc(t.provenance.scope)}</p>`
    : "";
  const inputs = t.inputs
    .map(i => `<li>${esc(i.label)}: ${esc(i.value)}${i.unit ? " " + esc(i.unit) : ""} <span class="trace-origin">(${esc(i.origin)})</span></li>`)
    .join("");
  const rows = t.rows
    .slice(0, maxRows)
    .map(
      r => `<tr data-edge="${r.edgeId}"><td>E${r.edgeId}</td><td>${esc(r.equation)}${r.parts ? `<small>${fmt(r.parts.slMpa,2)} + ${fmt(r.parts.sOccMpa,2)} MPa</small>` : ""}</td><td class="num">${fmt(r.computed)}</td><td class="num">${fmt(r.allowable)}</td><td>${r.unit}</td><td class="num">${r.ratio === null ? "—" : (r.ratio * 100).toFixed(1) + "%"}</td><td>${esc(r.limit)}</td>${t.kind === "hydrotest" ? `<td>${r.pass === null ? "INCOMPLETE" : r.pass ? "PASS" : "FAIL"}</td>` : ""}</tr>`,
    )
    .join("");
  const list = (title: string, items: string[]) =>
    items.length ? `<p class="trace-label">${title}</p><ul>${items.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
  return `<details class="code-trace-load" data-kind="${t.kind}"><summary>Code trace · ${esc(t.caseName)} · ${t.rows.length} checks</summary>
${prov}<ul class="trace-inputs">${inputs}</ul>
<div class="trace-table"><table><thead><tr><th>Run</th><th>Equation</th><th>Computed</th><th>Allowable</th><th>Unit</th><th>Ratio</th><th>Limit</th>${t.kind === "hydrotest" ? "<th>Status</th>" : ""}</tr></thead><tbody>${rows}</tbody></table></div>
${t.rows.length > maxRows ? `<p class="trace-more">${t.rows.length - maxRows} more rows in the JSON.</p>` : ""}
${list("Missing", t.missing)}${list("Solver warnings", t.warnings)}<details class="trace-limits"><summary>Limits and exclusions</summary>${list("Limits", [...t.limits, ...(t.provenance?.exclusions ?? [])])}</details>
</details>`;
}

export function loadTraceJson(traces: LoadTrace[], solverVersion: string, networkSha256: string, unverifiedSifNodes: number[],
  ignoredBendNodes: number[] = []): string {
  return JSON.stringify({ format:"piping-load-trace/1", solverVersion, networkSha256, unverifiedSifNodes,
    ...(ignoredBendNodes.length ? {ignoredBendNodes} : {}), traces }, null, 2);
}
