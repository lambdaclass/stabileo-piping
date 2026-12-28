import { declaredVertical } from "./vertical-model.ts";
import type { PipingBundle, PumpCheck, PumpComponent, PumpLoads, PumpNozzleCheck } from "./types.ts";
import type { Units } from "./units.ts";
import "./pump-review.css";

const axes = ["fx", "fy", "fz", "fr", "mx", "my", "mz", "mr"] as const;
const component = (key: keyof PumpLoads): key is PumpComponent => key !== "fr" && key !== "mr";
const axisName = (key: string) => key[0].toUpperCase() + key[1];
const ratio = (v?: number) => v == null ? "—" : v.toFixed(3);

function add<T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = "", cls = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  parent.append(el);
  return el;
}

// Identify the solver's governing value; never infer a verdict from rounded display values.
export function pumpCriterion(p: PumpCheck): string {
  if (p.nozzles?.some(n => n.face === "unknown")) return "Unsupported shaft";
  if (!p.basis) return "Basis unavailable";
  const basis = p.basis === "table5" ? "Table 5" : "Annex F";
  if (p.ratio == null) return basis;
  for (const n of p.nozzles ?? []) {
    if (p.basis === "annexF" && n.interaction === p.ratio) return `${basis} · ${n.name} interaction`;
    if ((p.basis === "table5" ? n.table5 : n.twice) !== p.ratio) continue;
    const axis = axes.find(k => component(k) && n.componentRatios?.[k] === n.table5);
    return `${basis} · ${n.name} ${axis ? axisName(axis) : ""}${p.basis === "annexF" ? " / 2× Table 5" : ""}`;
  }
  if (p.basis === "annexF") {
    if (p.frca === p.ratio) return "Annex F.3 · Centre Fr";
    if (p.myca === p.ratio) return "Annex F.4 · Centre My";
    if (p.mrca === p.ratio) return "Annex F.5 · Centre Mr";
  }
  return basis;
}

// Display the denominators from api610.rs F.3–F.5. Ratios and verdicts always come from WASM.
function centreLimits(p: PumpCheck): PumpLoads {
  function limit(key: "fr" | "my" | "mr", factor: number) {
    if (!p.nozzles || p.nozzles.length < 2) return undefined;
    let sum = 0;
    for (const n of p.nozzles) {
      const v = n.table?.[key];
      if (v == null) return undefined;
      sum += v;
    }
    return factor * sum;
  }
  return { fr: limit("fr", 1.5), my: limit("my", 2), mr: limit("mr", 1.5) };
}

function matrix(parent: HTMLElement, p: PumpCheck, units: Units, bendHold: boolean) {
  const table = add(parent, "table");
  const plantAxes = p.nozzles?.some(n => n.face === "unknown");
  table.setAttribute("aria-label", plantAxes ? "Loads in plant axes" : "API 610 loads in pump axes");
  const head = table.createTHead().insertRow();
  add(head, "th", plantAxes ? "Plant axes" : "Pump axes");
  add(head, "th", "Load / limit");
  for (const key of axes) add(head, "th", axisName(key));

  function loads(body: HTMLTableSectionElement, title: string, values?: PumpLoads, group?: PumpNozzleCheck | "Centre") {
    const tr = body.insertRow();
    if (group) {
      const cell = add(tr, "th", group === "Centre" ? group : group.name);
      cell.rowSpan = 3;
      cell.scope = "rowgroup";
      if (group !== "Centre") {
        add(cell, "small", `DN ${group.dn ?? "—"} · ${group.face ?? "—"}`);
        const status = bendHold && (group.table5Passed || group.annexFPassed) ? "Incomplete (ignored bend)"
          : group.table5Passed ? "T5 pass" : group.annexFPassed ? "Annex F only"
          : group.annexFPassed === false ? "Fail" : "Not evaluated";
        add(cell, "small", status);
      }
    }
    add(tr, "th", title).scope = "row";
    for (const key of axes) {
      const v = values?.[key];
      // The Units API expects kN and kN·m; both API 610 load vectors are in N and N·m.
      const text = v == null ? "—" : units.fmt(key[0] === "f" ? "force" : "moment", v / 1000, units.system === "SI" ? 3 : 1);
      add(tr, "td", text);
    }
  }
  function ratios(body: HTMLTableSectionElement, title: string, values?: PumpLoads) {
    const tr = body.insertRow();
    tr.className = "pr-ratios";
    add(tr, "th", title).scope = "row";
    for (const key of axes) {
      const v = values?.[key];
      add(tr, "td", ratio(v), v != null && v > 1 ? "pr-over" : "");
    }
  }
  for (const n of p.nozzles ?? []) {
    const body = table.createTBody();
    loads(body, "Applied", n.applied, n);
    loads(body, "Table 5", n.table);
    ratios(body, "T5 ratio", n.componentRatios);
  }
  if (p.centre) {
    const body = table.createTBody();
    loads(body, "Combined", p.centre, "Centre");
    loads(body, "Annex F limit", centreLimits(p));
    ratios(body, "Annex F ratio", { fr: p.frca, my: p.myca, mr: p.mrca });
  }
}

export function renderPumpReview(host: HTMLElement, bundle: PipingBundle, units: Units, focus: (edgeId: number) => void, vertical: () => void, modelReview?: (id: number) => void): void {
  const checks = bundle.evaluation.stress.pumpChecks ?? [];
  const ignored = bundle.evaluation.stress.ignoredBendNodes ?? [];
  host.replaceChildren();
  const panel = add(host, "div", "", "pump-review");
  const bar = add(panel, "div", "", "pr-strip pr-bar");
  add(bar, "strong", "API 610");
  const addVertical = () => {
    const open = add(bar, "button", "Vertical in-line…");
    open.type = "button";
    open.onclick = vertical;
  };
  if (!checks.length) {
    addVertical();
    add(panel, "div", "No API 610 pump checks in these results.", "pr-strip");
    return;
  }
  const select = add(bar, "select");
  select.setAttribute("aria-label", "Review pump");
  for (const p of checks) {
    const option = add(select, "option", p.label);
    option.value = String(p.edgeId ?? p.label);
    option.selected = host.dataset.pump === option.value;
  }
  const locate = add(bar, "button", "Focus in model");
  locate.type = "button";
  const condition = add(bar, "span");
  const verdict = add(bar, "strong");
  const governing = add(bar, "b");
  addVertical();
  const detail = add(panel, "div");
  function show() {
    const p = checks[select.selectedIndex];
    host.dataset.pump = select.value;
    locate.disabled = p.edgeId == null;
    locate.onclick = () => { if (p.edgeId != null) focus(p.edgeId); };
    const primary = p.cases?.[0];
    condition.textContent = (p.passed == null ? "Displayed only · " : "Condition ") + (p.conditionId ?? "—") + (primary ?
      " · " + (primary.operating ? "OPE" : "SUS") + " · " + primary.supportBasis + (primary.frictionlessRepeat ? " · μ=0 repeat" : "") : "");
    verdict.textContent = p.passed == null ? "NOT EVALUATED" : !p.passed ? "FAIL" : ignored.length ? "INCOMPLETE" : p.requiresPurchaserApproval ? "APPROVAL REQUIRED" : "PASS";
    verdict.className = p.passed == null || (p.passed && ignored.length) || p.requiresPurchaserApproval ? "pr-warn" : p.passed ? "pr-ok" : "pr-over";
    governing.textContent = `${pumpCriterion(p)} · ${ratio(p.ratio)}`;
    detail.replaceChildren();
    if (ignored.length) add(detail, "div", "Review ignored bend radii at " + ignored.map(n => "N"+n).join(", ")
      + " and recalculate before using these nozzle loads.", "pr-strip pr-warn");
    if (p.passed && p.requiresPurchaserApproval) add(detail, "div", "Annex F acceptance requires purchaser approval.", "pr-strip pr-warn");
    if (p.nozzles?.some(n => n.face === "unknown")) {
      add(detail, "div", p.diagnostics?.[0] ?? "Unsupported shaft. Loads shown in plant axes.", "pr-strip pr-warn");
      if (p.edgeId != null && declaredVertical(bundle.network, p.edgeId)) {
        const row = add(detail, "div", "", "pr-strip");
        if (modelReview) {
          const button = add(row, "button", "Review model pairs…");
          button.type = "button";
          button.onclick = () => modelReview(p.edgeId!);
          add(row, "span", "Vertical in-line · Separate OH3 / OH6 review of both faces in every case.");
        } else add(row, "span", "Solve the model to review vertical pairs.");
      }
      add(detail, "div", `Plant axes · F (${units.label("force")}) · M (${units.label("moment")}) · r resultant`, "pr-strip pr-meta");
      matrix(detail, p, units, ignored.length > 0);
    } else if (p.nozzles?.length || p.centre) {
      add(detail, "div", `X shaft · Y transverse · Z up   |   F (${units.label("force")}) · M (${units.label("moment")}) · r resultant   |   Table 5 ${ratio(p.table5)} · Annex F ${ratio(p.annexF)} · Ratio limit 1.000`, "pr-strip pr-meta");
      matrix(detail, p, units, ignored.length > 0);
      const footer = add(detail, "div", "", "pr-strip pr-meta");
      add(footer, "b", "Annex F");
      for (const n of p.nozzles ?? []) {
        add(footer, "span", `${n.name}: 2× T5 ${ratio(n.twice)} · Interaction ${ratio(n.interaction)}`);
      }
      add(footer, "span", "Centre: F.3 Fr · F.4 My · F.5 Mr");
    } else {
      add(detail, "div", "No nozzle load details in these results. Solve again to refresh.", "pr-strip");
    }
    if (p.cases?.length) {
      const cases = add(detail, "details");
      add(cases, "summary", "All load cases (" + p.cases.length + (p.passed == null ? ") · no governing horizontal check" : ") · governing case first"));
      const table = add(cases, "table");
      const header = table.createTHead().insertRow();
      for (const col of ["Condition", "Load", "Supports", "Friction", "Table 5", "Annex F", "Decision"]) add(header, "th", col);
      const body = table.createTBody();
      for (const c of p.cases) {
        const row = body.insertRow();
        for (const cell of [c.conditionId, c.operating ? "OPE" : "SUS", c.supportBasis,
          c.frictionlessRepeat ? "μ=0 repeat" : "As modeled", ratio(c.table5 ?? undefined), ratio(c.annexF ?? undefined),
          c.passed == null ? "Not evaluated" : !c.passed ? "Fail" : ignored.length ? "Incomplete (ignored bend)" : c.requiresPurchaserApproval ? "Purchaser approval required" : "Table 5 pass"])
          row.insertCell().textContent = cell;
      }
    }
    const notes = [...(p.diagnostics ?? []), ...(p.nozzles ?? []).flatMap(n => n.diagnostics ?? [])];
    if (notes.length) {
      const details = add(detail, "details");
      add(details, "summary", `Solver notes (${notes.length})`);
      for (const note of notes) add(details, "div", note);
    }
  }
  select.onchange = show;
  show();
}
