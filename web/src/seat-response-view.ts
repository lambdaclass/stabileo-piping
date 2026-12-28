import { seatLayout } from "./seat-layout.ts";
import type { SeatReport } from "./seat-response.ts";
import type { PipingNetwork } from "./types.ts";
import "./seat-response.css";

const fixed = (n: number) => Number(n.toFixed(3)).toFixed(3);
const signed = (n: number) => (n >= 0.0005 ? "+" : "") + fixed(n);
const mm = (v: number[]) => fixed(1000 * Math.hypot(...v));

function results(root: HTMLElement, r: SeatReport) {
  const down = (key: "before" | "after") => r.seats.reduce((n, s) => n - s[key][2], 0);
  const delta = (s: Pick<SeatReport["seats"][number], "before" | "after">) => s.before[2] - s.after[2];
  const rows = [...r.seats].sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a)));
  const changed = rows.filter((s) => s.beforeContact.state !== s.afterContact.state);
  const peak = rows.reduce((a, b) => (Math.hypot(...a.motionM) > Math.hypot(...b.motionM) ? a : b));
  root.innerHTML = `
    <div class="ms-summary">
      <div>Downward on steel<strong>${fixed(down("before"))} → ${fixed(down("after"))} kN</strong></div>
      <div>Largest shift · N${rows[0].node}<strong>${signed(delta(rows[0]))} kN</strong></div>
      <div>Peak travel · N${peak.node}<strong>${mm(peak.motionM)} mm</strong></div>
      <div>Contact changes<strong>${changed.length} of ${rows.length}</strong></div>
    </div>
    <div class="ms-warning" hidden></div>
    <div class="ms-legend"><b>Downward pipe force</b><span>○ Fixed seats</span><span>● Moving seats</span>
      <label><input type="checkbox"> Contact changes only</label></div>
    <div class="ms-scroll"><table aria-label="Moving seat results"><thead><tr>
      <th>Seat</th><th>Beam</th><th>Contact</th><th>Fixed kN</th><th>Moving kN</th><th>Δ kN</th><th>Force comparison</th><th>Travel mm</th><th>Gap mm</th>
    </tr></thead><tbody></tbody></table></div>
    <details><summary>Outside steel · ${r.external.length} supports</summary><table><thead><tr><th>Node</th><th>Boundary</th><th>Fixed kN ↓</th><th>Moving kN ↓</th><th>Δ kN ↓</th></tr></thead><tbody></tbody></table></details>
    <details><summary>Replay · ${r.history.length} iterations · ${r.warnings.length} warnings</summary><p></p><ul></ul></details>`;
  const warning = root.querySelector<HTMLElement>(".ms-warning")!;
  const concerns = [];
  if (r.warnings.some((w) => /near.singular|conditioning/i.test(w)))
    concerns.push("Check frame conditioning");
  if (r.warnings.some((w) => /cut short/i.test(w))) concerns.push("Friction equilibrium search incomplete");
  if (concerns.length) {
    warning.hidden = false;
    warning.textContent = concerns.join(" · ") + ". See warnings below.";
  }
  const [body, outside] = root.querySelectorAll("tbody");
  const max = Math.max(0.001, ...rows.flatMap((s) => [-s.before[2], -s.after[2]]));
  for (const s of rows) {
    const tr = body.insertRow();
    const change = changed.includes(s);
    tr.dataset.node = String(s.node);
    if (change) tr.className = "ms-changed";
    const state = change ? s.beforeContact.state + " → " + s.afterContact.state : s.afterContact.state;
    for (const value of [
      "N" + s.node,
      "M" + s.member,
      state,
      fixed(-s.before[2]),
      fixed(-s.after[2]),
      signed(delta(s)),
    ])
      tr.insertCell().textContent = value;
    const x = (z: number) => 6 + (Math.max(0, -z) / max) * 144;
    tr.insertCell().innerHTML = `<svg width="156" height="14" aria-hidden="true">
      <path d="M6 7H150" stroke="var(--border-strong)"/><path d="M${x(s.before[2])} 7H${x(s.after[2])}" stroke="#079a99" stroke-width="3"/>
      <circle cx="${x(s.before[2])}" cy="7" r="4.5" fill="var(--bg-surface)" stroke="currentColor"/>
      <circle cx="${x(s.after[2])}" cy="7" r="3" fill="#079a99"/></svg>`;
    tr.insertCell().textContent = mm(s.motionM);
    tr.insertCell().textContent = fixed(s.afterContact.openingM * 1000);
  }
  const toggle = root.querySelector("input")!;
  toggle.disabled = !changed.length;
  toggle.onchange = () => {
    for (const row of body.rows) row.hidden = toggle.checked && !row.className;
  };
  for (const s of r.external) {
    const row = outside.insertRow();
    for (const value of ["N" + s.node, s.basis, fixed(-s.before[2]), fixed(-s.after[2]), signed(delta(s))])
      row.insertCell().textContent = value;
  }
  root.querySelector("p")!.textContent =
    r.scope +
    " Replay residuals: " +
    r.replay.forceResidualKn.toExponential(2) +
    " kN, " +
    r.replay.momentResidualKnm.toExponential(2) +
    " kN·m, " +
    r.replay.motionResidualM.toExponential(2) +
    " m.";
  for (const warning of r.warnings) {
    const li = document.createElement("li");
    li.textContent = warning;
    root.querySelector("ul")!.append(li);
  }
}

export function openSeatResponse(
  net: PipingNetwork,
  text: string,
  name: string,
  valid: () => boolean,
  download: (name: string, content: string, mime: string) => void,
) {
  const { frame, seats, bases, external } = seatLayout(net, text);
  if (!net.conditions.length) throw Error("Add an operating condition first.");
  const d = document.createElement("dialog");
  d.id = "moving-seats";
  d.className = "modal-card";
  d.setAttribute("aria-labelledby", "ms-title");
  d.innerHTML = `<header class="modal-head"><h2 id="ms-title">Moving supports</h2>
    <button class="icon-close" aria-label="Close moving supports">×</button></header>
    <div class="modal-body">
      <div class="ms-source"><strong></strong><span></span></div>
      <fieldset>
        <div class="ms-settings"><label>Operating condition<select aria-label="Operating condition"></select></label>
          <label>Steel E · MPa<input name="e" type="number" value="200000"></label>
          <label>Density · kg/m³<input name="density" type="number" value="7850"></label>
          <label>Fixed bases · structural node IDs<input name="bases" type="text"></label>
        </div>
        <div class="ms-summary"><div>Moving seats<strong>${seats.length}</strong></div><div>Outside steel<strong>${external.length}</strong></div>
          <div>Members<strong>${Object.keys(frame.elements).length}</strong></div><div>Fixed bases<strong data-count></strong></div></div>
        <div class="ms-scroll"><table aria-label="Proposed seat connections"><thead><tr>
          <th>Pipe node</th><th>Restraint</th><th>Beam</th><th>Station</th><th>Arm mm</th><th>X m</th><th>Y m</th><th>Z m</th>
        </tr></thead><tbody></tbody></table></div>
        <p data-outside></p>
        <p>Lowest nodes proposed as fixed bases. Self-weight included once. Vertical members use local Y along −Y. Poisson ratio 0.3. Weightless arms use 100× the first section properties.</p>
        <label><input type="checkbox" name="confirm"> Use these assumed bases, material and seat connections for this trial.</label>
      </fieldset>
      <div data-results hidden></div>
      <output role="status"></output><div role="alert"></div>
    </div>
    <footer class="modal-foot"><span>On hold · Static OPE with P-Δ · No design approval</span>
      <button class="btn" data-reset hidden>Change inputs</button><button class="btn" data-save hidden>Export JSON</button>
      <button class="btn btn-primary" data-run disabled>Run feedback</button></footer>`;
  const $ = <T extends HTMLElement = HTMLElement>(q: string) => d.querySelector<T>(q)!;
  $(".ms-source strong").textContent = net.name;
  $(".ms-source span").textContent = name;
  const select = $<HTMLSelectElement>("select");
  net.conditions.forEach((c) => select.add(new Option(c.id + " · " + c.temperatureC + " °C")));
  const inputs = $<HTMLFieldSetElement>("fieldset"),
    basesField = $<HTMLInputElement>("[name=bases]");
  basesField.value = bases.join(", ");
  const ids = () =>
    basesField.value
      .trim()
      .split(/[,\s]+/)
      .filter(Boolean)
      .map((s) => (/^[1-9]\d*$/.test(s) ? Number(s) : NaN));
  const run = $<HTMLButtonElement>("[data-run]"),
    save = $("[data-save]"),
    reset = $("[data-reset]"),
    confirm = $<HTMLInputElement>("[name=confirm]");
  const output = $("[data-results]"),
    status = $("output"),
    error = $("[role=alert]");
  const update = () => {
    $("[data-count]").textContent = String(ids().length);
    run.disabled = !confirm.checked;
  };
  inputs.oninput = (e) => {
    if (e.target !== confirm) confirm.checked = false;
    update();
  };
  update();
  for (const s of seats) {
    const row = $<HTMLTableSectionElement>("tbody").insertRow();
    for (const value of [
      "N" + s.node,
      s.kind,
      "M" + s.member,
      (100 * s.fraction).toFixed(1) + "%",
      fixed(1000 * s.dropM),
      ...s.positionM.map(fixed),
    ])
      row.insertCell().textContent = value;
  }
  $("[data-outside]").textContent =
    "Original boundary conditions retained outside steel · " +
    (external.map((s) => "N" + s.node + " " + s.basis).join("  /  ") || "None");
  let worker: Worker | undefined, report: SeatReport | undefined;
  const stop = () => {
    worker?.terminate();
    worker = undefined;
    inputs.disabled = false;
    run.textContent = "Run feedback";
    run.classList.add("btn-primary");
    status.textContent = "";
  };
  reset.onclick = () => {
    stop();
    $(".ms-source span").textContent = name;
    report = undefined;
    output.replaceChildren();
    output.hidden = save.hidden = reset.hidden = true;
    inputs.hidden = run.hidden = false;
    confirm.checked = false;
    update();
  };
  const current = () => {
    if (d.open && valid()) return true;
    reset.click();
    error.textContent = "Network or steel changed. Reopen Moving supports.";
    inputs.disabled = run.disabled = true;
    return false;
  };
  run.onclick = () => {
    if (worker) {
      stop();
      return;
    }
    if (!current() || !confirm.checked) return;
    error.textContent = "";
    inputs.disabled = true;
    const task = (worker = new Worker(new URL("./seat-response.worker.ts", import.meta.url), {
      type: "module",
    }));
    run.textContent = "Cancel solve";
    run.classList.remove("btn-primary");
    status.textContent = "Solving the pipe on fixed seats…";
    task.onerror = (e) => {
      if (task === worker) {
        stop();
        error.textContent = e.message || "Feedback worker failed.";
      }
    };
    task.onmessage = ({ data }) => {
      if (task !== worker || !current()) return;
      if (data.step) {
        status.textContent =
          "Iteration " +
          data.step.iteration +
          " / 80 · Maximum motion mismatch " +
          (data.step.motionResidualM * 1e3).toPrecision(4) +
          " mm";
        return;
      }
      stop();
      if (data.error) {
        error.textContent = data.error;
        return;
      }
      report = data.report as SeatReport;
      results(output, report);
      output.hidden = save.hidden = reset.hidden = false;
      inputs.hidden = run.hidden = true;
      $(".ms-source span").textContent = name + " · " + report.conditionId;
      $(".modal-body").scrollTop = 0;
    };
    task.postMessage({
      net,
      text,
      settings: {
        bases: ids(),
        condition: select.selectedIndex,
        eMPa: $<HTMLInputElement>("[name=e]").valueAsNumber,
        density: $<HTMLInputElement>("[name=density]").valueAsNumber,
      },
    });
  };
  save.onclick = () => {
    if (report && current())
      download("moving-seats.json", JSON.stringify(report, null, 2), "application/json");
  };
  $(".icon-close").onclick = () => d.close();
  d.onclose = () => {
    stop();
    d.remove();
  };
  document.body.append(d);
  d.showModal();
}
