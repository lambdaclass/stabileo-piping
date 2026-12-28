import { onFileReselection } from "./file-selection.ts";
import { expansionTable, expansionNote } from "./commercial-expansion.ts";
import { showScreen } from "./commercial-screen-view.ts";
import { stressQuantity } from "./commercial-ends.ts";
import { showStressReview, type StressFilter } from "./commercial-stress-review.ts";
import { showEnds } from "./commercial-ends-view.ts";
import { locationLabel, isEndAction, isEndpoint } from "./commercial-benchmark.ts";
import { describeTrial } from "./commercial-trial.ts";
import demoInput from "../../docs/examples/commercial-review/DEMO_INPUT.XML?raw";
import demoOutput from "../../docs/examples/commercial-review/DEMO_OUTPUT.XML?raw";
import { printable } from "./commercial-benchmark-print.ts";
import {
  allowableDetails,
  coverageNotes,
  replayEvidence,
  basis,
  guideTable,
  guideNotice,
  guideBasis,
  reducerTable,
  reducerNotice,
  reducerBasis,
  difference,
  exportReport,
  scope,
  summary,
  units,
  type Limits,
  type Quantity,
  type Report,
  type Row,
} from "./commercial-benchmark.ts";
import { modelView } from "./commercial-benchmark-map.ts";
import { el } from "./station-studies.ts";
import "./commercial-benchmark.css";
const fmt = (n: number) => (n !== 0 && Math.abs(n) < 0.0005 ? n.toExponential(2) : n.toFixed(3));
const where = locationLabel;
const dim = (v: number[]) => fmt(v.length === 1 ? v[0] : Math.hypot(...v));
function table(parent: HTMLElement, titles: string[]) {
  const t = el(parent, "table");
  const header = t.createTHead().insertRow();
  for (const s of titles) el(header, "th", s);
  return t.createTBody();
}
function notes(root: HTMLElement, title: string, lines: string[]) {
  if (!lines.length) return;
  const d = el(root, "details");
  el(d, "summary", title + " · " + lines.length);
  const list = el(d, "ul");
  for (const text of lines) el(list, "li", text);
}
function render(root: HTMLElement, r: Report, limits: Limits, saveCsv: (csv: string) => void) {
  const counts = summary(r);
  root.innerHTML = `<div class="cb-summary"></div><div data-screen></div>
 <div class="cb-fields"><label>Load case<select data-case></select></label><label>View<select data-display><option value="quantity">By quantity</option><option value="ends">Both ends</option><option value="stress">Stress review</option></select></label><label>Quantity<select data-quantity></select></label>
 <label>Node<input type="search" data-node placeholder="All" inputmode="numeric"></label>
 <label><span data-unit></span><input type="number" min="0" step="any" data-limit placeholder="Unset"></label>
 <label class="cb-check"><input type="checkbox" data-only> Above tolerance</label></div>
 <div class="cb-results"></div><div class="cb-notes"></div>`;
  if (r.splitTransitions?.length) {
    const box = document.createElement("p");
    box.className = "cb-rotation-warning";
    box.dataset.splitWarning = "";
    box.textContent = "Unconfirmed short transitions · " + r.splitTransitions.length +
      (r.plainSingleJunction
        ? " split and re-solved in both models. Verify the fitting and both walls."
        : " split and re-solved. The baseline uses the same settings with off-table bodies left intact. Verify the fitting and both walls.");
    root.prepend(box);
  }
  for (const warning of r.notes.filter((n) => n.startsWith("Large rotation ·"))) {
    const box = document.createElement("p");
    box.className = "cb-rotation-warning";
    box.textContent = warning;
    root.prepend(box);
  }
  const get = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const cases = get<HTMLSelectElement>("[data-case]"),
    display = get<HTMLSelectElement>("[data-display]"),
    qty = get<HTMLSelectElement>("[data-quantity]"),
    node = get<HTMLInputElement>("[data-node]"),
    limit = get<HTMLInputElement>("[data-limit]"),
    only = get<HTMLInputElement>("[data-only]"),
    out = get(".cb-results");
  for (const [title, value] of Object.entries({
    Comparisons: counts.rows,
    "Cases with results": r.cases.length - counts.skipped + " / " + r.cases.length,
    "Skipped cases": counts.skipped,
    "Unmatched entries": counts.unmatched,
  })) {
    const card = el(get(".cb-summary"), "div");
    el(card, "span", title);
    el(card, "b", String(value));
  }
  function caseNotices(title: string, read: (c: Report["cases"][number]) => string[], hint?: string) {
    const affected = r.cases.map((c, index) => ({ index, c, lines: read(c) })).filter(x => x.lines.length);
    if (!affected.length) return;
    const review = document.createElement("details");
    review.className = hint ? "cb-load-gaps" : "cb-coverage";
    review.open = affected.length <= 2;
    el(review, "summary", title + " · " + affected.length + (affected.length === 1 ? " case" : " cases"));
    if (hint) el(review, "p", hint);
    for (const { c, index, lines } of affected) {
      const row = el(review, "div");
      const button = el(row, "button", c.name);
      button.type = "button";
      button.onclick = () => {
        cases.selectedIndex = index;
        changeCase();
        cases.focus();
      };
      if (hint) el(row, "span", lines.join(" · "));
      else {
        const list = el(review, "ul");
        for (const line of lines) el(list, "li", line);
      }
    }
    get(".cb-summary").after(review);
  }
  caseNotices("Review report coverage", coverageNotes);
  caseNotices("Missing or incomplete load vectors", c => c.loadGaps ?? [],
    "Check the input export and the load combinations. Dependent differences are also skipped.");
  const evidence = replayEvidence(r);
  if (evidence) {
    const review = document.createElement("details");
    review.className = "cb-replay";
    review.open = evidence.mechanicalOnly || evidence.conflicting || evidence.gravityWithheld || evidence.checkGravity;
    el(review, "summary", evidence.title + (evidence.conflicting ? " · Case conflict" : ""));
    const list = el(review, "ul");
    for (const line of evidence.lines) el(list, "li", line);
    get(".cb-summary").after(review);
  }
  const expansion = r.trial?.expansion;
  if (expansion) {
    const panel = document.createElement("div");
    panel.className = "cb-reducer cb-expansion";
    get(".cb-summary").after(panel);
    const [headers, ...rows] = expansionTable(expansion);
    const body = table(panel, headers);
    for (const row of rows) {
      const tr = body.insertRow();
      for (const cell of row) el(tr, "td", cell);
    }
    el(panel, "p", expansionNote(expansion, r.plainSingleJunction));
  }
  r.cases.forEach((c, i) => cases.add(new Option(c.name + (c.rows.length ? "" : " · Skipped"), String(i))));
  cases.selectedIndex = r.cases.findIndex((c) => c.rows.length);
  let angle = 0.55;
  let active: Row | undefined;
  let filter: StressFilter = "all";
  function results(preferred?: Row) {
    out.replaceChildren();
    const current = r.cases[cases.selectedIndex],
      q = qty.value as Quantity;
    const friction = current.notes.find(note => note.startsWith("Friction · "));
    if (q && friction) el(out, "p", friction).className = "cb-friction";
    const detailsForCase = allowableDetails(current);
    if (detailsForCase.length) {
      const notice = el(out, "details");
      notice.className = "cb-allowables";
      const partial = detailsForCase.length - (current.missingAllowables?.length ?? 0);
      el(notice, "summary", "Reference allowables · " + partial + " partial · " +
        (detailsForCase.length - partial) + " without a positive value");
      el(notice, "p", "Only runs with a positive value at every printed end enter peak and tolerance checks.");
      const list = el(notice, "ul");
      for (const line of detailsForCase) el(list, "li", line);
    }
    if (!q) {
      el(out, "p", "No comparison · " + current.notes.join(" "));
      return;
    }
    const alternate = current.notes.find((n) => n.startsWith("Alt-SUS from OPE "));
    if (alternate) el(out, "p", alternate).className = "cb-rotation-warning";
    if (display.value === "stress") {
      showStressReview(
        out,
        current,
        node.value.trim().replace(/^N/i, ""),
        filter,
        (f) => {
          filter = f;
          results();
        },
        (row) => {
          active = row;
          display.value = "ends";
          changeQuantity();
        },
      );
      return;
    }
    if (display.value === "ends") {
      showEnds(out, r, current, limits, node.value.trim().replace(/^N/i, ""), active, saveCsv);
      return;
    }
    const all = current.rows
      .filter((x) => x.quantity === q)
      .map((row) => ({ row, ...difference(row, limits) }))
      .sort((a, b) => b.error - a.error);
    const metric = r.trial?.cases[cases.selectedIndex]?.changes.find((x) => x.quantity === q);
    if (r.trial?.baselineError) el(out, "p", "Base comparison unavailable · " + r.trial.baselineError);
    if (metric) {
      const pane = el(out, "div");
      pane.className = "cb-trial";
      const top = el(pane, "div");
      el(top, "b", "Peak difference · " + units[q]);
      el(
        top,
        "span",
        metric.common + " shared locations · " + metric.lost + " base only · " + metric.added + " trial only",
      );
      const max = Math.max(metric.original ?? 0, metric.trial ?? 0);
      for (const [name, value, point] of [
        [(r.plainSingleJunction || r.trial?.settings.plainJunctions ? "Original" : r.trial?.baselineSettings ? "Intact" : "Base"), metric.original, metric.originalAt],
        ["Trial", metric.trial, metric.trialAt],
      ] as const) {
        const bar = el(pane, "div");
        el(bar, "span", name);
        const track = el(bar, "div");
        el(track, "i").style.width = (100 * (value ?? 0)) / (max || 1) + "%";
        el(bar, "strong", value === null ? "Unavailable" : fmt(value) + " · " + point);
      }
    }
    if (r.bilateralGuides?.length && (q === "Translation" || q === "Force")) {
      const [labels, ...cells] = guideTable(r, current);
      const panel = el(out, "div");
      panel.className = "cb-reducer cb-guide";
      el(panel, "div", guideNotice).className = "cb-rotation-warning";
      if (labels) {
        const body = table(panel, labels);
        for (const row of cells) {
          const tr = body.insertRow();
          for (const cell of row) el(tr, "td", cell);
        }
        el(panel, "p", guideBasis);
      } else el(panel, "p", "No paired guide travel in this case.");
    }
    if (current.reducerEnds?.length && (q === "End S_E" || q === "S_E" || q === "SIF")) {
      const panel = el(out, "div");
      panel.className = "cb-reducer";
      el(panel, "div", reducerNotice(current.reducerEnds)).className = "cb-rotation-warning";
      const [labels, ...cells] = reducerTable(current.reducerEnds);
      const body = table(panel, labels);
      for (const row of cells) {
        const tr = body.insertRow();
        for (const cell of row) el(tr, "td", cell);
      }
      el(panel, "p", reducerBasis + " This table covers the entire case.");
    }
    const search = node.value.trim().replace(/^N/i, "");
    const matches = all.filter(
      ({ row, above }) =>
        (!only.checked || above) &&
        (!search || String(row.node) === search || (row.to !== null && String(row.to) === search)),
    );
    const over = all.filter((x) => x.above).length;
    const peak = all.find(x => !x.row.partialEnds);
    const partial = all.filter(x => x.row.partialEnds).length;
    const status = el(
      out,
      "div",
      matches.length +
        " of " +
        all.length +
        " locations · " +
        (partial ? partial + " partial · " : "") +
        (peak
          ? (limits[q] === undefined ? "No tolerance set" : over + " above tolerance") +
            " · Peak difference " + fmt(peak.error) + " " + units[q] + " at " + where(peak.row)
          : "No complete reference minimum"),
    );
    status.className = "cb-status";
    if (!matches.length) {
      el(out, "p", "No matching locations. Clear the filters to see all results.");
      return;
    }
    if (isEndAction(matches[0].row)) {
      const info = el(
        out,
        "p",
        (current.tangentEnds?.length
          ? "Orange marks the nominal node. Check far tangent labels in Both ends. "
          : "Action on the member at the orange node. ") +
          (current.notes.find((t) => t.startsWith("Signed end actions")) ?? "Reported global end vectors."),
      );
      info.className = "cb-end-note";
    }
    const grid = el(out, "div");
    grid.className = "cb-grid";
    const left = el(grid, "div"),
      map = el(left, "div");
    map.className = "cb-map";
    const details = el(left, "div");
    const right = el(grid, "div");
    right.className = "cb-list";
    const vector = matches[0].row.reference.length === 3;
    const body = table(right, [
      isEndpoint(matches[0].row) ? "End → toward" : vector ? "Node" : "Run",
      vector ? "|Reference|" : "Reference",
      vector ? "|Stabileo|" : "Stabileo",
      "Error · " + units[q],
      "",
    ]);
    const rows = new Map<Row, HTMLTableRowElement>();
    function select(rw: Row, scroll = false) {
      for (const [row, tr] of rows) tr.classList.toggle("cb-current", row === rw);
      if (scroll) rows.get(rw)?.scrollIntoView({ block: "nearest" });
      map.replaceChildren();
      const top = el(map, "div");
      el(top, "span", "CENTRELINE  /  Z UP");
      const rotate = el(top, "button", "Rotate 45°");
      rotate.onclick = () => {
        angle += Math.PI / 4;
        select(rw);
      };
      modelView(
        map,
        r,
        matches.map((x) => x.row),
        rw,
        angle,
        (row) => select(row, true),
      );
      details.replaceChildren();
      el(details, "h4", where(rw) + " · " + q + " (" + units[q] + ") · Export axes, " + r.vertical + " up");
      active = rw;
      if (rw.partialEnds) {
        const [positive, total] = rw.partialEnds;
        el(details, "p", "Partial minimum · " + positive + " of " + total + " positive reference ends. Tolerance withheld.");
      }
      if (isEndpoint(rw)) {
        const opposite = all.find(({ row }) => row.node === rw.to && row.to === rw.node)?.row;
        if (opposite) {
          const swap = el(details, "button", "Inspect opposite end · N" + opposite.node);
          swap.type = "button";
          swap.className = "btn cb-swap";
          swap.onclick = () => {
            if (rows.has(opposite)) select(opposite, true);
            else {
              only.checked = false;
              results(opposite);
            }
          };
        }
      }
      const tb = table(details, [vector ? "Axis" : "Value", "Reference", "Stabileo", "Signed Δ"]);
      difference(rw, limits).delta.forEach((v, i) => {
        const tr = tb.insertRow();
        for (const cell of [
          vector ? "XYZ"[i] : q,
          fmt(rw.reference[i]),
          fmt(rw.calculated[i]),
          (v > 0 ? "+" : "") + fmt(v),
        ])
          el(tr, "td", cell);
      });
    }
    for (const { row, error, above } of matches) {
      const tr = body.insertRow();
      rows.set(row, tr);
      const b = el(el(tr, "td"), "button", where(row));
      b.type = "button";
      tr.onclick = () => select(row);
      for (const text of [dim(row.reference), dim(row.calculated), fmt(error)]) el(tr, "td", text);
      const cell = el(tr, "td");
      const bar = el(cell, "i");
      bar.style.width = (100 * error) / (all[0].error || 1) + "%";
      if (row.partialEnds) {
        el(cell, "span", "Partial " + row.partialEnds.join("/"));
      }
      if (above) {
        tr.className = "cb-over";
        el(cell, "span", "Above");
      }
    }
    select(preferred && rows.has(preferred) ? preferred : matches[0].row);
  }
  function changeQuantity() {
    for (const control of [qty, limit, only]) control.closest("label")!.hidden = display.value !== "quantity";
    const q = qty.value as Quantity;
    get("[data-unit]").textContent = "Tolerance" + (q ? " · " + units[q] : "");
    limit.value = limits[q]?.toString() ?? "";
    limit.disabled = node.disabled = !q;
    only.checked = false;
    only.disabled = limits[q] === undefined;
    results();
  }
  function changeCase() {
    active = undefined;
    const c = r.cases[cases.selectedIndex],
      previous = qty.value;
    qty.replaceChildren();
    for (const q of new Set(c.rows.map((r) => r.quantity))) qty.add(new Option(q + " · " + units[q], q));
    if (c.rows.some((r) => r.quantity === previous)) qty.value = previous;
    display.options[1].disabled = !c.rows.some(isEndpoint);
    display.options[2].disabled = display.options[1].disabled || !stressQuantity(c);
    if (display.selectedOptions[0]?.disabled) display.value = "quantity";
    filter = "all";
    display.disabled = display.options[1].disabled;
    qty.disabled = !c.rows.length;
    node.value = "";
    const n = get(".cb-notes");
    n.replaceChildren();
    el(n, "p", basis);
    notes(n, "Case notes and unmatched records", [...c.notes, ...c.unmatched]);
    notes(
      n,
      "Skipped cases",
      r.cases.filter((x) => !x.rows.length).map((x) => x.name + " · " + x.notes.join(" ")),
    );
    notes(n, "Import warnings and replay settings", r.notes);
    notes(n, "Source fingerprints", [
      "Input SHA-256 " + r.inputSha256,
      "Output SHA-256 " + r.outputSha256,
      ...(r.trial?.reportSha256 ? ["Fitting report SHA-256 " + r.trial.reportSha256] : []),
      "piping-wasm " + r.version,
    ]);
    changeQuantity();
  }
  showScreen(get("[data-screen]"), r, (index, next) => {
    cases.selectedIndex = index;
    display.value = "stress";
    changeCase();
    filter = next;
    results();
    out.scrollIntoView({ block: "nearest" });
  });
  display.onchange = changeQuantity;
  cases.onchange = changeCase;
  qty.onchange = changeQuantity;
  node.oninput = () => results();
  only.onchange = () => results();
  limit.oninput = () => {
    for (const control of [qty, limit, only]) control.closest("label")!.hidden = display.value !== "quantity";
    const q = qty.value as Quantity;
    if (!limit.validity.valid || !limit.value) {
      delete limits[q];
      only.checked = false;
    } else limits[q] = limit.valueAsNumber;
    only.disabled = limits[q] === undefined;
    results();
  };
  changeCase();
}

export function openCommercialBenchmark(download: (name: string, content: string, mime: string) => void) {
  const d = document.createElement("dialog");
  d.id = "commercial-benchmark";
  d.className = "modal-card";
  d.setAttribute("aria-labelledby", "cb-title");
  d.innerHTML = `<header class="modal-head"><h2 id="cb-title">Commercial benchmark · CAESAR II</h2><button class="icon-close" aria-label="Close benchmark">×</button></header>
 <div class="modal-body"><p>Compare a pair of CAESAR II exports locally. The open project stays unchanged.</p>
 <div class="cb-files"><label>Input XML <input data-input type="file" accept=".xml"></label><label>Output XML <input data-output type="file" accept=".xml"></label>

 <button class="btn" data-demo>Try synthetic example</button></div>
 <div class="cb-fields cb-options"><label>Fitting model<select data-mode>
 <option value="base">As imported</option><option value="plain">Plain undeclared tees · sensitivity</option><option value="infer">Infer B16.9 reducers · sensitivity</option><option value="short">Infer reducers + split short transitions · sensitivity</option><option value="report">Reported reducers</option><option value="outlets">Reported reducers + 2.6 run outlets</option></select></label>
 <label data-supplement hidden>Fitting report · metric TXT<input type="file" data-fittings accept=".txt"></label>
 <label>Installation trial · °C<input data-ambient type="number" step="0.001" min="-273.149" placeholder="Use import default" title="Optional sensitivity. Use the installation temperature from the same run."></label>
 <label class="cb-check"><input data-bilinear type="checkbox"> Bilinear stops</label>
 <label class="cb-check"><input data-guide-trial type="checkbox"> XML gaps · two-way vertical</label>
 <label class="cb-check"><input data-single-junction type="checkbox"> Single untyped tee · plain joint</label>
 <label class="cb-check"><input data-frictionless type="checkbox"> Zero friction</label></div>
 <label class="cb-check" hidden data-confirm><input type="checkbox"> All files are from the same job and revision.</label>
 <output role="status"></output><div role="alert"></div><section></section>
 <p>${scope}</p></div>
 <footer class="modal-foot"><span>On hold · Engineering review required</span><button class="btn" data-html hidden>Printable report</button><button class="btn" data-json hidden>Export JSON</button><button class="btn btn-primary" data-run disabled>Compare XML</button></footer>`;
  const get = <T extends HTMLElement = HTMLElement>(s: string) => d.querySelector<T>(s)!;
  const input = get<HTMLInputElement>("[data-input]"),
    output = get<HTMLInputElement>("[data-output]"),
    bilinear = get<HTMLInputElement>("[data-bilinear]"),
    mode = get<HTMLSelectElement>("[data-mode]"),
    single = get<HTMLInputElement>("[data-single-junction]"),
    guideTrial = get<HTMLInputElement>("[data-guide-trial]"),
    ambient = get<HTMLInputElement>("[data-ambient]"),
    frictionless = get<HTMLInputElement>("[data-frictionless]"),
    fittings = get<HTMLInputElement>("[data-fittings]"),
    confirm = get<HTMLInputElement>("[data-confirm] input"),
    run = get<HTMLButtonElement>("[data-run]"),
    print = get("[data-html]"),
    save = get("[data-json]"),
    status = get("output"),
    error = get("[role=alert]"),
    result = get("section");
  let worker: Worker | undefined;
  const pickers = [input, output, fittings];
  function reset() {
    worker?.terminate();
    worker = undefined;
    print.hidden = save.hidden = true;
    print.onclick = null;
    save.onclick = null;
    result.replaceChildren();
    status.textContent = error.textContent = "";
    run.textContent = "Compare XML";
    const needsTable = (mode.value === "report" || mode.value === "outlets");
    single.disabled = !["base", "infer", "short"].includes(mode.value);
    if (single.disabled) single.checked = false;
    get("[data-supplement]").hidden = !needsTable;
    run.disabled =
      (needsTable && !fittings.files?.length) ||
      !input.files?.length ||
      !output.files?.length ||
      !confirm.checked;
    get("[data-confirm]").hidden = !input.files?.length && !output.files?.length;
  }
  const [clearInput, clearOutput, clearFittings] = pickers.map(picker => {
    const invalidate = () => {
      if (picker === input) ambient.value = "";
      const prior = confirm.checked || !!worker || !save.hidden;
      confirm.checked = false;
      reset();
      if (prior) {
        const source = picker === input ? "Input XML" : picker === output ? "Output XML" : "Fitting report";
        status.textContent = source + " selection changed. Check the files and confirm the pair again.";
      }
    };
    picker.onchange = invalidate;
    return onFileReselection(picker, invalidate);
  });
  mode.onchange = () => {
    if (!["report", "outlets"].includes(mode.value)) {
      clearFittings();
    }
    confirm.checked = false;
    reset();
  };
  ambient.oninput = reset;
  single.onchange = confirm.onchange = bilinear.onchange = guideTrial.onchange = frictionless.onchange = reset;
  function start(synthetic: boolean) {
    if (synthetic) {
      clearInput();
      clearOutput();
      clearFittings();
      ambient.value = "";
      mode.value = "base";
      single.checked = bilinear.checked = guideTrial.checked = frictionless.checked = false;
      confirm.checked = false;
    }
    reset();
    const job = (worker = new Worker(new URL("./commercial-benchmark.worker.ts", import.meta.url), {
      type: "module",
    }));
    status.textContent = "Solving the imported model and matching reference cases…";
    run.disabled = false;
    run.textContent = "Cancel";
    job.onerror = () => {
      if (worker === job) {
        reset();
        error.textContent = "Comparison stopped. Check the XML files and available memory.";
      }
    };
    job.onmessage = ({ data }: { data: { error?: string; report?: Report } }) => {
      if (worker !== job) return;
      reset();
      const r = data.report;
      if (!r) {
        error.textContent = data.error || "No comparison available.";
        return;
      }
      status.textContent =
        (r.synthetic
          ? "Synthetic example · Invented reference values"
          : "Local exports · Pair confirmed by user") +
        (r.trial ? " · Trial · " + describeTrial(r.trial.settings) : " · Base model");
      const limits: Limits = {};
      render(result, r, limits, (csv) => download("member-ends.csv", csv, "text/csv;charset=utf-8"));
      print.hidden = save.hidden = false;
      print.onclick = () => {
        if (get<HTMLInputElement>("[data-limit]").reportValidity())
          download("commercial-benchmark.html", printable(r, limits), "text/html");
      };
      save.onclick = () => {
        if (get<HTMLInputElement>("[data-limit]").reportValidity())
          download(
            "commercial-benchmark.json",
            JSON.stringify(exportReport(r, limits), null, 2),
            "application/json",
          );
      };
    };
    job.postMessage({
      input: synthetic ? new Blob([demoInput]) : input.files![0],
      output: synthetic ? new Blob([demoOutput]) : output.files![0],
      mode: mode.value,
      installationTemperatureC: ambient.value === "" ? undefined : ambient.valueAsNumber,
      frictionless: frictionless.checked,
      bilateralGuides: guideTrial.checked,
      plainSingleJunction: single.checked,
      fittings: fittings.files?.[0],
      bilinear: bilinear.checked,
      synthetic,
    });
  }
  get("[data-demo]").onclick = () => start(true);
  run.onclick = () => {
    if (worker) {
      reset();
      status.textContent = "Comparison cancelled.";
    } else if (ambient.reportValidity()) start(false);
  };
  get(".icon-close").onclick = () => d.close();
  d.onclose = () => {
    reset();
    d.remove();
  };
  document.body.append(d);
  d.showModal();
}
