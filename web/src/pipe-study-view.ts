import { DEFAULT_CONSTRAINTS, STANDARD_DNS, type PipingNetwork } from "./types.ts";
import { resizePipes, sectionReview, studyPipes, type StudyRow } from "./pipe-study.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import type { ImportNotes } from "./history.ts";
import "./pipe-study.css";

const dollars = new Intl.NumberFormat("en-US", {maximumFractionDigits: 2, minimumFractionDigits: 2});
const number = (value?: number) => value === undefined ? "—" : String(+value.toPrecision(4));
const status = { pass: "Pass", fail: "Fail", incomplete: "Incomplete", unavailable: "Unavailable" };
const label = (row: StudyRow) => row.size ? "Sch " + row.size.schedule : "Current";

export function showSection(host: HTMLElement, network: PipingNetwork, id: number, live: boolean) {
  const section = sectionReview(network, id, live ? pipe_metal_area_m2 : () => undefined);
  if (!section) return;
  const {odM, wallM, rigidMassKg, delta, corrosion} = section;
  const mm = (m?: number) => m !== undefined && Number.isFinite(m) ? String(+(m * 1000).toFixed(5)) : "—";
  const box = document.createElement("section");
  box.className = "ps-section";
  const title = document.createElement("strong");
  title.textContent = "Recorded section · E" + id;
  box.append(title);
  const add = (label: string) => {
    const line = document.createElement("div");
    line.textContent = label;
    box.append(line);
  };
  if (rigidMassKg != null) add("Rigid element · " + rigidMassKg + " kg");
  else {
    add("OD " + mm(odM) + " mm · Wall " + mm(wallM) + " mm");
    if (corrosion != null) add("Corrosion allowance " + mm(corrosion) + " mm");
    add(delta === undefined ? "Catalogue comparison unavailable" :
      "Gross metal area vs DN / schedule · " + (delta >= 0.005 ? "+" : "") + Number(delta.toFixed(2)) + "%");
  }
  add("Catalogue edits leave this section unchanged.");
  host.prepend(box);
}

export function openPipeStudy(net: PipingNetwork, ids: number[], notes: ImportNotes,
  current: () => PipingNetwork | undefined, apply: (network: PipingNetwork) => void,
  download: (name: string, content: string, mime: string) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "modal-card";
  dialog.id = "pipe-study";
  dialog.setAttribute("aria-labelledby", "ps-title");
  dialog.innerHTML = `
    <header class="modal-head"><h2 id="ps-title">Compare pipe sizes</h2>
      <button class="icon-close" aria-label="Close comparison">×</button></header>
    <div class="modal-body">
      <div class="ps-setup"><div><strong id="ps-scope"></strong><div id="ps-pipes"></div></div>
        <label class="field"><span>Proposed diameter</span><select id="ps-dn"><option value="">Keep each DN</option></select></label>
      </div>
      <div id="ps-status" role="status"></div>
      <div id="ps-results" hidden>
        <div class="ps-scroll"><table aria-label="Whole network comparison">
          <thead><tr><th>Schedule</th><th>Design</th><th>Est. USD</th><th>Δ USD</th><th>Stress max</th>
            <th>V max · m/s</th><th>|ΔF| · kN</th><th>|ΔM| · kN·m</th></tr></thead>
          <tbody></tbody></table></div>
        <div class="ps-note">Whole network estimates · Operating reaction changes compare the same support and case.
          Force and moment maxima may occur separately.</div>
        <section id="ps-detail"></section>
        <label id="ps-confirm" hidden><input type="checkbox"> Apply as a model edit with the checks above still open</label>
      </div>
    </div>
    <footer class="modal-foot"><button class="btn" id="ps-export" disabled>Study JSON</button>
      <button class="btn" id="ps-cancel">Cancel</button><button class="btn btn-primary" id="ps-apply" disabled>Apply &amp; solve</button></footer>`;
  const get = <T extends HTMLElement = HTMLElement>(key: string) => dialog.querySelector<T>("#ps-" + key)!;
  const dn = get<HTMLSelectElement>("dn"), message = get("status"), table = dialog.querySelector("tbody")!;
  const submit = get<HTMLButtonElement>("apply"), save = get<HTMLButtonElement>("export");
  const confirm = get("confirm"), accept = confirm.querySelector("input")!, detail = get("detail");
  const selected = new Set(ids);
  const pipes = net.edges.filter(e => selected.has(e.id));
  const specs = new Set(pipes.map(e => "DN" + e.kind.dn + " Sch " + e.kind.schedule));
  get("scope").textContent = ids.length + (ids.length === 1 ? " pipe" : " pipes") + " · " + [...specs].join(" / ");
  get("pipes").textContent = pipes.map(e => "E" + e.id).join(", ") + " · Materials and routing unchanged";
  for (const size of STANDARD_DNS) dn.add(new Option("DN" + size, String(size)));
  const snapshot = JSON.stringify(net);
  let worker: Worker | undefined;
  let choice: StudyRow | undefined;
  let report = "";
  function reset() {
    worker?.terminate();
    worker = undefined;
    choice = undefined;
    report = "";
    save.disabled = submit.disabled = get("results").hidden = true;
    table.replaceChildren();
  }
  function valid() {
    if (dialog.open && current() === net && JSON.stringify(net) === snapshot) return true;
    reset();
    message.textContent = "Model changed. Select the pipes again.";
    return false;
  }
  const close = () => dialog.close();
  dialog.querySelector("button")!.onclick = get("cancel").onclick = close;
  dialog.onclose = () => { reset(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();

  function select(row: StudyRow, tr: HTMLTableRowElement) {
    if (!valid()) return;
    choice = row;
    for (const item of table.rows) {
      item.classList.toggle("ps-selected", item === tr);
      item.querySelector("button")!.setAttribute("aria-pressed", String(item === tr));
    }
    const title = document.createElement("strong");
    title.textContent = label(row) + " · " + status[row.status] +
      (row.changed.length ? " · Change " + row.changed.map(id => "E" + id).join(", ") : "");
    detail.replaceChildren(title);
    const text = (line: string, failure = false) => {
      const p = document.createElement("div");
      p.textContent = line;
      if (failure) p.className = "ps-failure";
      detail.append(p);
    };
    if (row.error) text(row.error);
    const issues = row.issues.map(issue => ({
      failure: issue.severity === "fail",
      line: [issue.severity.toUpperCase(), issue.source, issue.edgeId != null ? "E" + issue.edgeId : "",
        issue.nodeId != null ? "N" + issue.nodeId : "", issue.message].filter(Boolean).join(" · "),
    }));
    for (const issue of issues) if (issue.failure) text(issue.line, true);
    if (row.force) text("Largest force change · " + row.force.item + " · " + row.force.condition + " · " + number(row.force.change) + " kN");
    if (row.moment) text("Largest moment change · " + row.moment.item + " · " + row.moment.condition + " · " + number(row.moment.change) + " kN·m");
    for (const reason of row.review) text("Review · " + reason);
    for (const note of notes.importWarnings ?? []) text("Original import · " + note);
    for (const issue of issues) if (!issue.failure) text(issue.line);
    detail.scrollTop = 0;
    accept.checked = false;
    confirm.hidden = !row.changed.length || row.status === "unavailable" ||
      (row.status === "pass" && !row.review.length && !notes.importWarnings?.length);
    submit.textContent = row.size ? "Apply " + label(row) + " & solve" : "Apply & solve";
    submit.disabled = !row.changed.length || row.status === "unavailable" || !confirm.hidden;
  }
  accept.onchange = () => { submit.disabled = !accept.checked; };
  submit.onclick = () => {
    if (!valid() || !choice?.size || !choice.changed.length || choice.status === "unavailable" ||
      (!confirm.hidden && !accept.checked)) return;
    const { network } = resizePipes(net, ids, choice.size, pipe_metal_area_m2);
    close();
    apply(network);
  };
  save.onclick = () => {
    if (valid() && report) download("pipe-size-study.json", report, "application/json");
  };
  function render(rows: StudyRow[], version: string) {
    const [base, ...alternatives] = rows;
    const ranked = alternatives.filter(r => r.cost !== undefined && r.status === "pass")
      .sort((a,b) => a.cost! - b.cost!);
    const cheapest = ranked[0];
    message.textContent = cheapest ? "Lowest estimate among passing alternatives · " + label(cheapest) + " · USD " + dollars.format(cheapest.cost!)
      : "No passing alternative. Select a row to review the checks.";
    if (cheapest && base.status === "pass" && base.cost !== undefined && base.cost <= cheapest.cost!)
      message.textContent = "No passing alternative costs less than the current design.";
    if (notes.importWarnings?.length)
      message.textContent = "Review import assumptions before using any result. " + message.textContent;
    const requestedDn = Number(dn.value) || undefined;
    report = JSON.stringify({format: "piping-size-study/1", version, ids, requestedDn, ...notes,
      original: pipes.map(e => ({id:e.id, dn:e.kind.dn, schedule:e.kind.schedule, material:e.material})),
      constraints: {...DEFAULT_CONSTRAINTS, hydraulicOptions: {
        useFluidProperties: net.fluid.propertyModel !== undefined, includeLossDetails: true,
      }}, conditions: net.conditions,
      units: {cost:"USD", ratio:"fraction", velocity:"m/s", force:"kN", moment:"kN·m"},
      scope: "Whole network. Peak OPE reaction vector differences by matching node and case. Rack response excluded.",
      rows}, null, 2);
    for (const row of rows) {
      const tr = table.insertRow();
      const button = document.createElement("button");
      button.textContent = label(row);
      button.onclick = () => select(row, tr);
      tr.insertCell().append(button);
      const badge = document.createElement("span");
      badge.dataset.status = row.status;
      badge.textContent = status[row.status];
      tr.insertCell().append(badge);
      tr.insertCell().textContent = row.cost === undefined ? "—" : dollars.format(row.cost);
      const delta = row.cost === undefined || base.cost === undefined ? undefined : +(row.cost - base.cost).toFixed(2);
      tr.insertCell().textContent = !row.size || delta === undefined ? "—" : (delta > 0 ? "+" : "") + dollars.format(delta || 0);
      const stress = tr.insertCell();
      stress.textContent = row.ratio === undefined ? "—" : number(100 * row.ratio) + "%";
      if (row.ratio !== undefined) {
        stress.className = "ps-ratio";
        stress.style.setProperty("--fill", Math.min(100, 100 * row.ratio / DEFAULT_CONSTRAINTS.maxStressRatio) + "%");
        stress.title = "Design limit " + (100 * DEFAULT_CONSTRAINTS.maxStressRatio) + "%";
      }
      tr.insertCell().textContent = row.velocity !== undefined && row.velocity > 0 && row.velocity < 1e-6 ? "<0.000001" : number(row.velocity);
      tr.insertCell().textContent = number(row.force?.change);
      tr.insertCell().textContent = number(row.moment?.change);
      tr.onclick = e => { if (e.target !== button) button.click(); };
    }
    save.disabled = get("results").hidden = false;
    select(base, table.rows[0]);
  }
  function compare() {
    reset();
    if (!valid()) return;
    message.textContent = "Recalculating the current model and available schedules…";
    try {
      studyPipes(net, ids);
      const job = new Worker(new URL("./pipe-study.worker.ts", import.meta.url), {type:"module"});
      worker = job;
      job.onmessage = ({data}) => {
        if (worker !== job || !valid()) return;
        job.terminate();
        worker = undefined;
        if (data.error) message.textContent = data.error;
        else render(data.rows, data.version);
      };
      job.onerror = () => {
        if (worker !== job) return;
        reset();
        message.textContent = "The comparison worker failed. No changes applied.";
      };
      job.postMessage({network:net, ids, dn:Number(dn.value) || undefined});
    } catch (error) { reset(); message.textContent = String(error); }
  }
  dn.onchange = compare;
  compare();
  return close;
}
