import { matchesActive, traceState, type CodeTrace, type TraceCheck, type StressEnd } from "./code-trace.ts";
import type { PipingBundle } from "./types.ts";
import { ignoredBendReview } from "./design-check.ts";
import "./code-trace.css";
import {teeStudyView} from "./tee-study-view.ts";

type Actions = {
  solved: () => boolean;
  locate: (id: number) => void;
  download: (name: string, content: string, mime: string) => void;
};
const names = {wallThickness: "Pressure", sustained: "Sustained", expansion: "Expansion"};
const value = (n?: number | null) => n != null && Number.isFinite(n) ? String(+n.toPrecision(6)) : "—";
const pct = (n?: number | null) => n == null || !Number.isFinite(n) ? "—" : value(n * 100) + "%";

function add<T extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: T, text: string, cls = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  host.append(el);
  return el;
}

function showEnd(box: HTMLElement, kind: TraceCheck["check"], end?: StressEnd) {
  box.replaceChildren();
  box.hidden = kind === "wallThickness";
  if (box.hidden) return;
  if (!end) {
    add(box, "div", "Governing end and signed actions unavailable.", "ct-muted");
    return;
  }
  const sl = kind === "sustained";
  const signed = (n: number) => (n > 0 ? "+" : "") + value(n);
  const basis = (id: string, repeat?: boolean) => id + (repeat ? " (frictionless repeat)" : "");
  const first = basis(end.conditionId, end.frictionlessRepeat);
  const label = sl ? "SUS · " + first : end.subtractConditionId
    ? "Scaled (OPE − SUS) · " + first + " minus " + basis(end.subtractConditionId, end.subtractFrictionlessRepeat)
    : "OPE − SUS · " + first;
  add(box, "strong", "Governing member " + end.elementId + " · " + (end.start ? "start" : "end") +
    " · solver node " + end.solverNodeId);
  add(box, "div", label + " · Local axes");
  const grid = add(box, "div", "", "ct-actions");
  const labels = ["N · kN", "T · kN·m", "My · kN·m", "Mz · kN·m"];
  for (const [i, n] of [end.axialKn, ...end.momentsKnm].entries()) {
    const item = add(grid, "div", "");
    add(item, "span", (sl ? "" : "Δ") + labels[i], "ct-muted");
    add(item, "strong", signed(n));
  }
  if (sl) add(box, "div", "Pressure thrust added to N · " + signed(end.pressureThrustKn!) + " kN");
  if (end.stressScale !== 1) add(box, "div", "Stress scale ×" + value(end.stressScale));
  if (!sl && end.inPlaneYz) {
    const [y,z]=end.inPlaneYz, norm=Math.hypot(y,z);
    const [,my,mz]=end.momentsKnm;
    if (norm>=2**-1022 && Number.isFinite(norm)) {
      const ny=y/norm,nz=z/norm;
      add(box,"div","In-plane axis [Y, Z] = ["+[ny,nz].map(signed).join(", ")+"] · "+
        "ΔMi "+signed(ny*my+nz*mz)+" · ΔMo "+signed(-nz*my+ny*mz)+" kN·m","ct-projection");
    } else add(box,"div","Degenerate direction · Check the maximum bending index.","ct-muted");
  }
  add(box, "div", "End indices · axial / in / out / torsion · " + end.indices.map(value).join(" / "), "ct-muted");
  add(box, "div", "A " + value(end.areaM2 * 1e6) + " mm² · Z " + value(end.sectionModulusM3 * 1e9) + " mm³", "ct-muted");
}

export function codeTracePanel(bundle: PipingBundle, selected: number | undefined, actions: Actions) {
  const panel = document.createElement("div");
  panel.className = "review-panel code-trace";
  const snapshot = JSON.stringify(bundle.network);
  const message = add(panel, "div", "Recalculating the coupled report…");
  const valid = () => {
    if (actions.solved() && snapshot === JSON.stringify(bundle.network)) return true;
    panel.textContent = "Solve the current network and reopen Code trace.";
    return false;
  };
  if (!valid()) return panel;
  const job = new Worker(new URL("./code-trace.worker.ts", import.meta.url), { type:"module" });
  const stop = () => { job.terminate(); observer.disconnect(); };
  const observer = new MutationObserver(() => { if (!panel.isConnected) stop(); });
  queueMicrotask(() => {
    if (panel.parentElement) observer.observe(panel.parentElement, {childList:true});
    else stop();
  });
  job.onerror = () => { stop(); message.textContent = "Code trace could not run. No report available."; };
  job.onmessage = ({data}) => {
    stop();
    if (!panel.isConnected || !valid()) return;
    const trace: CodeTrace = data.trace;
    if (data.error || !trace?.edges.length) {
      message.textContent = data.error || "No runs in this report.";
      return;
    }
    if (!matchesActive(trace, bundle.evaluation.stress.elements, bundle.evaluation.stress.ignoredBendNodes)) {
      message.textContent = "Recalculated stress evidence differs from the displayed results. Solve again before tracing.";
      return;
    }
    message.remove();
    const controls = add(panel, "div", "", "review-controls");
    const edges = add(controls, "select", "");
    edges.setAttribute("aria-label", "Trace run");
    if (trace.ignoredBendNodes.length) add(panel, "div", ignoredBendReview(trace.ignoredBendNodes), "ct-warn");
    const nodes=trace.directionalTeeNodes;
    if (nodes.length) {
      const note = add(panel, "div", "", "ct-inclined");
      add(note, "strong", "Directional tee flexibility · " + nodes.map(n => "N"+n).join(", "));
      add(note, "span", " The stress calculation uses separate stiffnesses for in-plane bending, out-of-plane bending and torsion.");
      teeStudyView(panel, bundle.network, trace.networkSha256, valid, actions.download);
    }
    const detail = add(panel, "div", "", "ct-body");
    const source = add(panel, "details", "");
    const notes = [...(bundle.importWarnings ?? []), ...trace.warnings,
      ...trace.solverDiagnostics.map(d => [d.severity, d.code, d.cases.join(", "), d.message].join(" · ")),
      ...trace.issues.map(i => i.source + " · " + i.message)];
    add(source, "summary", "Scope, certification and network notes (" + notes.length + ")");
    add(source, "div", trace.scope);
    add(source, "div", trace.limits);
    add(source, "div", trace.certificate?.note || "No certificate note supplied.");
    for (const note of notes) add(source, "div", note);
    for (const edge of trace.edges) {
      const label = "E" + edge.edgeId + " · " + pct(edge.result?.governingRatio) + (edge.name ? " · " + edge.name : "");
      edges.add(new Option(label, String(edge.edgeId)));
    }
    if (selected !== undefined && trace.edges.some(e => e.edgeId === selected)) edges.value = String(selected);
    const chosen = () => trace.edges[edges.selectedIndex];
    add(controls, "button", "Peak stress", "btn btn-xs").onclick = () => { edges.selectedIndex = 0; render(); };
    add(controls, "button", "Locate", "btn btn-xs").onclick = () => { if (valid()) actions.locate(chosen().edgeId); };
    add(controls, "button", "Trace JSON", "btn btn-xs").onclick = () => {
      if (valid()) actions.download("code-trace-" + trace.networkSha256.slice(0,12) + ".json", JSON.stringify({
        ...trace, selectedEdge: chosen().edgeId, importFormat: bundle.importFormat, importWarnings: bundle.importWarnings,
      }, null, 2), "application/json");
    };
    add(controls, "span", "Network " + trace.networkSha256.slice(0,12) + " · Row checks only", "ct-muted").title = trace.networkSha256;

    function render() {
      if (!valid()) return;
      const edge = chosen();
      const { result, checks } = edge;
      detail.replaceChildren();
      const left = add(detail,"div","");
      const right = add(detail,"div","","ct-evidence");
      add(left, "strong", "E" + edge.edgeId + " · N" + edge.from + " → N" + edge.to + " · DN" + edge.dn + " Sch " + edge.schedule + " · " + edge.material);
      if (edge.missing.length) add(left, "div", "Checks absent · " + edge.missing.join(", "), "ct-warn");
      if (result?.temperatureWithinLimits === false) add(left, "div", "Outside material temperature limits.", "ct-warn");
      if (result?.pressureThicknessOk === false) add(left, "div", "Wall check requires review.", "ct-warn");
      const table = add(left, "table", "", "ct-checks");
      const header = table.createTHead().insertRow();
      for (const label of ["Check", "Value", "Limit", "Ratio", "Row"]) add(header, "th", label);
      const body = table.createTBody();
      const actionsBox = add(left,"div","","ct-end");
      function inspect(row: TraceCheck, tr: HTMLTableRowElement) {
        for (const item of body.rows) {
          item.classList.toggle("ct-picked", item === tr);
          item.querySelector("button")!.setAttribute("aria-pressed", String(item === tr));
        }
        showEnd(actionsBox, row.check, row.check === "sustained" ? result?.slEnd : result?.seEnd);
        right.replaceChildren();
        add(right, "strong", names[row.check] + " · " + row.code.equation);
        add(right, "div", row.loadCase + (row.supportState ? " · " + row.supportState : ""));
        if (traceState(row) === "Incomplete") {
          const reason = row.incompleteReason?.includes("ignored bend")
            ? [ignoredBendReview(trace.ignoredBendNodes),
              row.incompleteReason.includes("range") && "Verify the operating range.",
              row.incompleteReason.includes("SIF") && "Verify the junction SIF."].filter(Boolean).join(" ")
            : row.incompleteReason === "range" ? "Verify the operating range."
            : row.incompleteReason === "range and SIF" ? "Verify the operating range and junction SIF."
            : "Review the network notes.";
          add(right, "div", "Verification incomplete. " + reason, "ct-warn");
        }
        add(right, "div", row.code.formula, "ct-formula");
        if (row.check!=="wallThickness" && result && Number.isFinite(result.slInstalledMpa)) {
          const basis=add(right,"div","","ct-basis");
          const state=(s?:string)=>s==="operating" ? "Operating held" : s==="installed" ? "Installed" : "—";
          add(basis,"strong","Support states · "+names[row.check]);
          const items=add(basis,"dl","");
          function entry(label:string,detail:string) {
            add(items,"dt",label);
            add(items,"dd",detail);
          }
          entry("Installed S_L peak",value(result.slInstalledMpa)+" MPa");
          entry("Sustained check",value(result.slMpa)+" MPa · "+state(result.slSupportState));
          if (row.check==="expansion") {
            if (!result.seRange?.fromCondition)
              entry("SUS subtracted",state(result.seSupportState));
            const credit=result.saSustained;
            if (credit) entry("S_L at expansion end",value(credit.slMpa)+" MPa · "+credit.conditionId+
              (credit.supportState ? " · "+state(credit.supportState) : ""));
          }
          add(basis,"div","Operating held applies sustained loads with the operating contacts fixed.", "ct-muted");
        }
        if (row.sif) {
          add(right,"div","Edge SIF in / out · " + row.sif.map(value).join(" / ") + "   ·   k " + value(result?.flexibilityFactorK));
          add(right,"div", row.sifSource || "SIF source unavailable.");
          if (result?.sifSource?.kind === "tee" && !result.sifSource.branchType)
            add(right, "div", "Undeclared tee type · engine default used", "ct-warn");
        }
        add(right, "div", row.code.citation, "ct-muted");
        add(right, "div", row.code.verified ? "Citation checked by the engine authors." : "Citation unverified.", "ct-muted");
      }
      for (const row of checks) {
        const tr = body.insertRow();
        const button = add(tr.insertCell(), "button", names[row.check] + " · " + row.unit);
        button.onclick = () => inspect(row, tr);
        tr.onclick = e => { if (e.target !== button) button.click(); };
        for (const n of [row.computed, row.allowable]) tr.insertCell().textContent = value(n);
        tr.insertCell().textContent = pct(row.ratio);
        const state = traceState(row);
        tr.insertCell().textContent = state;
        tr.dataset.state = state;
      }
      const peak = checks.reduce((i, row, j) => (row.ratio ?? -1) > (checks[i].ratio ?? -1) ? j : i, 0);
      if (checks.length) inspect(checks[peak], body.rows[peak]);
      else add(right,"div","No checks reported for this element.");
      for (const c of edge.cases)
        add(left, "div", c.id + " · Input " + value(c.temperatureC) + " °C / " + value(c.pressurePa / 1e5) + " bar g · Stress input " + value(c.stressTemperatureC) + " °C");
      add(left,"div","Input pressure can differ from coupled pressure. Solver node IDs include generated stations.", "ct-muted");
    }
    edges.onchange = render;
    render();
  };
  job.postMessage(bundle.network);
  return panel;
}
