import { nozzleBendNote } from "./nozzle-schedule.ts";
import type { RackBeam } from "./bypass-rack.ts";
import type { Option, Metrics } from "./pump-routing.ts";
import { solvePortal, type PortalBasis, type PortalResult } from "./pump-portal.ts";

import type { PipingNetwork } from "./types.ts";
import type { SeatFeedback } from "./pump-seat-feedback.ts";
export type PortalCheck = PortalResult & { frictionless: boolean; feedback?: SeatFeedback };

function add<T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
}

function display(panel: HTMLElement, p: PortalResult) {
  add(panel, "strong", "Crossbeam bending · peak |My| in kN·m");
  const legend = add(panel, "div");
  legend.className = "pr-moments";
  const series = [
    ["Simple · Fz", p.simple, "#506783", "5 3"],
    ["Portal · Fz", p.vertical, "#a55809", "2 2"],
    ["Portal · XYZ", p.combined, "#007774", "none"],
  ] as const;
  const max = Math.max(...series.map(([, d]) => d.peakKnm)) || 1;
  const x = (s: number) => 24 + (s / p.simple.lengthM) * 412;
  const y = (m: number) => 58 - (48 * m) / max;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 460 128");
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    "Bending from beam start to end, sagging positive. Discontinuities show eccentric seat moments.",
  );
  svg.innerHTML = '<path d="M24 58H436" stroke="#9bb3bc"/><text x="6" y="62" fill="#506783">0</text>';
  function mark(tag: string, attrs: Record<string, string>) {
    const elem = document.createElementNS(svg.namespaceURI, tag);
    for (const [name, value] of Object.entries(attrs)) elem.setAttribute(name, value);
    svg.append(elem);
    return elem;
  }
  for (const { stationM: s, node } of p.points) {
    mark("path", { d: "M" + x(s) + " 5V110", stroke: "#cfdbdf" });
    mark("text", { x: String(x(s)), y: "124", "text-anchor": "middle", fill: "currentColor" }).textContent =
      "N" + node;
  }
  for (const [name, caseData, c, dash] of series) {
    const key = add(legend, "div", name);
    key.style.color = c;
    add(key, "b", caseData.peakKnm.toFixed(3));
    const pts = caseData.diagram.map((d) => x(d.stationM) + "," + y(d.momentKnm)).join(" ");
    mark("polyline", {
      fill: "none",
      stroke: c,
      "stroke-width": "2.6",
      "stroke-dasharray": dash,
      points: pts,
    });
  }
  panel.append(svg);
  const grid = add(panel, "div");
  grid.className = "pr-actions";
  function row(name: string, data: (string | number)[]) {
    add(grid, "div", name);
    for (const d of data) add(grid, "div", typeof d === "string" ? d : d.toFixed(4));
  }
  row("Portal · global XYZ", ["X", "Y", "Z"]);
  for (const s of p.combined.movement) row("Seat N" + s.node + " · mm", s.seatMm);
  for (const r of p.combined.reactions) row("Base N" + r.sourceNode + " · kN", [r.fx, r.fy, r.fz]);
  const detail = add(panel, "details");
  const warnings = new Set([...p.vertical.warnings, ...p.combined.warnings]);
  const summary = add(
    detail,
    "summary",
    "Base moments and balance" + (warnings.size ? " · Solver warnings (" + warnings.size + ")" : ""),
  );
  if (warnings.size) summary.className = "pr-warning";
  for (const r of p.combined.reactions)
    add(
      detail,
      "div",
      "N" + r.sourceNode + " · " + [r.mx, r.my, r.mz].map((v) => v.toFixed(4)).join(" / ") + " kN·m",
    );
  const peak = (i: number) => Math.max(...p.combined.residual.slice(i, i + 3).map(Math.abs)).toExponential(1);
  add(detail, "div", "Maximum imbalance · " + peak(0) + " kN · " + peak(3) + " kN·m");
  for (const note of warnings) add(detail, "div", note);
  add(
    panel,
    "div",
    "Rigid arms to pipe centerlines. New loads only. Excludes steel weight, pipe feedback and capacity checks.",
  );
}

export function offerPortal(
  root: HTMLElement,
  beam: RackBeam,
  r: Option,
  rows: NonNullable<Metrics["seatLoads"]>,
  key: PortalBasis,
  frictionless: boolean,
  valid: () => boolean,
  checks: PortalCheck[],
  network: PipingNetwork,
  pumps: number[],
) {
  const panel = add(root, "div");
  panel.className = "pr-portal";
  const header = add(panel, "section");
  add(header, "strong", "M" + beam.id + " · Isolated 3D portal");
  const button = add(header, "button", "Solve portal");
  button.type = "button";
  add(panel, "div", "Linear · fixed bases · rigid knees · steel E 200 GPa · ν 0.30");
  const result = add(panel, "div");
  button.onclick = () => {
    try {
      if (!valid()) throw Error("Model or reference changed. Reopen the study.");
      const p = solvePortal(beam, r.rests, rows, key);
      display(result, p);
      const check: PortalCheck = { ...p, frictionless };
      checks.push(check);
      if (key === "opeForceKn" && network.conditions.length === 1 && r.rests.length === p.points.length)
        offerFeedback(result, network, pumps, r, check, () => valid() && checks.includes(check));
      else add(result, "div", "Seat feedback needs OPE with one condition and all new rests on this portal.");
      button.hidden = true;
    } catch (err) {
      result.textContent = String(err);
    }
  };
}

function offerFeedback(
  root: HTMLElement,
  network: PipingNetwork,
  pumps: number[],
  r: Option,
  check: PortalCheck,
  valid: () => boolean,
) {
  const host = add(root, "div");
  host.className = "pr-feedback";
  const header = add(host, "section");
  add(header, "strong", "Pipe ↔ portal · OPE" + (check.frictionless ? " · μ = 0" : ""));
  const run = add(header, "button", "Solve feedback");
  run.type = "button";
  const body = add(
    host,
    "div",
    "Return portal movement to the pipe and recompute both systems. SUS seats stay fixed.",
  );
  run.onclick = () => {
    if (!valid()) return;
    run.disabled = true;
    const worker = new Worker(new URL("./pump-seat-feedback.worker.ts", import.meta.url), { type: "module" });
    const stop = () => {
      worker.terminate();
      observer.disconnect();
      dialog.removeEventListener("close", stop);
    };
    const observer = new MutationObserver(() => {
      if (!host.isConnected || host.closest("[hidden]")) stop();
    });
    observer.observe(host.closest("dialog")!, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    const dialog = host.closest("dialog")!;
    dialog.addEventListener("close", stop, { once: true });
    const fail = (msg: string) => {
      stop();
      run.disabled = false;
      body.textContent = "No feedback result. " + msg;
    };
    worker.onerror = () => fail("The feedback worker could not run.");
    worker.onmessage = ({ data }) => {
      if (!valid() || !host.isConnected) return stop();
      if (data.progress) {
        body.textContent = "Solving pipe and portal · " + data.progress;
        return;
      }
      if (!data.result) return fail(data.error);
      stop();
      run.hidden = true;
      check.feedback = data.result;
      displayFeedback(body, data.result);
    };
    worker.postMessage({ network, pumps, rests: r.rests, portal: check, frictionless: check.frictionless });
  };
}

function displayFeedback(host: HTMLElement, f: SeatFeedback) {
  const { initial: a, final: b } = f;
  host.replaceChildren();
  add(host, "div", "New seats only · " + f.solves + " solves including replay · SUS fixed");
  const geometry = nozzleBendNote([...new Set([...(a.ignoredBendNodes ?? []), ...(b.ignoredBendNodes ?? [])])]);
  if (geometry) add(host, "strong", "Incomplete · " + geometry).className = "pr-warning";
  const table = add(host, "table");
  function row(values: string[], head = false) {
    const tr = add(table, "tr");
    for (const v of values) add(tr, head ? "th" : "td", v);
  }
  row(["Operating case", "Fixed seats", "Moving seats"], true);
  const num = (x: number) => x.toFixed(3);
  const pct = (x: number) => (x * 100).toFixed(1) + "%";
  for (const [i, p] of b.pumpsOpe.entries()) {
    const prev = a.pumpsOpe[i];
    row(["E" + p.pump + " · Suction Mz · kN·m", num(prev.mzKnm), num(p.mzKnm)]);
    row(["E" + p.pump + " · Peak Table 5", pct(prev.table5), pct(p.table5)]);
  }
  for (const [i, c] of b.contacts.entries()) {
    const prev = a.contacts[i];
    row(["N" + c.node + " · Seat X · mm", num(0), num(c.seatM[0] * 1000)]);
    row(["N" + c.node + " · Fx on beam · kN", num(prev.opeForceKn[0]), num(c.opeForceKn[0])]);
    row(["N" + c.node + " · Contact", prev.state, c.state]);
  }
  for (const [stage, state] of [["Fixed seats", a], ["Moving seats", b]] as const) {
    for (const p of state.pumpsOpe) {
      const label = stage + " · E" + p.pump + " · ";
      if (p.cases.some(k => k.passed === false))
        add(host, "strong", label + "OPE pump check failed. ").className = "pr-warning";
      else if (p.cases.some(k => k.requiresPurchaserApproval))
        add(host, "strong", label + "OPE requires purchaser approval. ").className = "pr-warning";
    }
  }
  add(
    host,
    "div",
    "Global axes · Mz on pump, held or common basis. Seat forces use unscaled equilibrium reactions. Feedback is excluded from ranking and Apply.",
  );
  const warn = add(
    host,
    "div",
    "Review only · Contact margin and steel capacity require independent checks.",
  );
  warn.className = "pr-warning";
  const detail = add(host, "details");
  add(detail, "summary", "Replay and solver notes");
  add(
    detail,
    "div",
    "Largest mismatch · " +
      f.motionResidualM.toExponential(2) +
      " m · " +
      f.forceResidualKn.toExponential(2) +
      " kN",
  );
  if (b.certificate.note) add(detail, "div", b.certificate.note);
  for (const line of new Set([...b.warnings, ...b.portal.warnings])) add(detail, "div", line);
}
