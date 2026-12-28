import type { PipingBundle } from "./types.ts";
import {
  commonConditions, compareResults, hydraulicMetric, revisionMetrics,
  type RevisionComponent, type RevisionMetric, type RevisionRow, type RevisionTarget,
} from "./revision-results.ts";
import { signReversals, type Axis, type VectorMetric } from "./revision-report.ts";
import "./revision-results.css";

const directions = {
  all: "All results",
  changed: "Changed",
  up: "Increases",
  down: "Decreases",
  same: "Unchanged",
  missing: "No comparison",
  reversed: "Sign reversals",
};

function direction(row: RevisionRow) {
  const { delta } = row;
  return delta === undefined ? "missing" : delta === 0 ? "same" : delta > 0 ? "up" : "down";
}

function choice(label: string, options: Record<string, string>) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", label);
  for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
  return select;
}

function number(value?: number) {
  return value === undefined ? "—" : Number(value.toPrecision(6)).toString();
}

export function resultView(
  baseline: PipingBundle, current: PipingBundle, locate: (target: RevisionTarget) => void,
) {
  const ids = commonConditions(baseline.network, current.network);
  if (!ids.length) throw new Error("No common operating condition ID. Check the network inputs.");
  const panel = document.createElement("div");
  panel.className = "review-panel revision-results";
  const controls = document.createElement("div");
  controls.className = "review-controls";
  const metric = choice("Revision metric", revisionMetrics);
  const condition = choice("Revision condition", {});
  for (const id of ids) condition.add(new Option("Case " + id, id));
  const component = choice("Revision component", {
    norm: "Magnitude change", x: "Global X", y: "Global Y", z: "Global Z", distance: "Vector difference |Δ|",
  });
  const sign = choice("Revision direction", directions);
  const filter = document.createElement("input");
  filter.type = "search";
  filter.placeholder = "Filter by ID or name";
  filter.setAttribute("aria-label", filter.placeholder);
  controls.append(metric, condition, component, sign, filter);

  const note = document.createElement("small");
  const summary = document.createElement("strong");
  summary.setAttribute("role", "status");
  const scroll = document.createElement("div");
  scroll.className = "revision-scroll";
  const table = document.createElement("table");
  table.className = "data-table";
  const header = table.createTHead().insertRow();
  for (const title of ["Item · 3D", "Baseline", "Current", "Δ", "Decrease / Increase"]) {
    const cell = document.createElement("th");
    cell.textContent = title;
    header.append(cell);
  }
  const body = table.createTBody();
  scroll.append(table);
  const caption = document.createElement("div");
  caption.className = "review-controls";
  caption.append(summary, note);
  panel.append(caption, scroll);
  let rows: RevisionRow[] = [];
  let flips = new Map<string, Axis[]>();
  let flipError = "";

  // Even detached rows are expensive to populate in a large workbench
  // document. Fill them in a separate document and adopt them together.
  const rowDocument = document.implementation.createHTMLDocument();
  function render() {
    const distance = !component.hidden && component.value === "distance";
    const query = filter.value.trim().toLowerCase();
    const shown = rows.filter(r => {
      const state = direction(r);
      if (sign.value === "reversed") { if (!flips.has(r.item)) return false; }
      else if (sign.value === "changed" ? state !== "up" && state !== "down" :
          sign.value !== "all" && state !== sign.value) return false;
      return (r.item + " " + (r.name ?? "")).toLowerCase().includes(query);
    });
    const matched = rows.filter(r => r.delta !== undefined).length;
    const changed = rows.filter(r => r.delta !== undefined && r.delta !== 0).length;
    summary.textContent = rows.length
      ? shown.length + " / " + rows.length + " matches · " + changed + " changed · " + (rows.length - matched) + " unpaired"
      : "No results for this metric.";
    if (flips.size) summary.textContent += " · " + flips.size + " with sign reversal";
    if (flipError) summary.textContent += " · sign check unavailable: " + flipError;
    if (shown.length > 500) summary.textContent += " · first 500 shown, narrow the filter";
    const fragment = rowDocument.createDocumentFragment();
    scroll.hidden = !shown.length;
    // Keep the scale fixed when narrowing the results.
    const peak = Math.abs(rows[0]?.delta ?? 0);
    for (const result of shown.slice(0, 500)) {
      const row = rowDocument.createElement("tr");
      fragment.append(row);
      const target = result.target;
      const item = row.insertCell();
      item.title = result.name ?? "";
      if (target) {
        const focus = rowDocument.createElement("button");
        focus.type = "button";
        focus.className = "btn btn-xs";
        focus.textContent = result.item;
        focus.setAttribute("aria-label", "Focus " + result.item + " in 3D");
        focus.onclick = () => {
          body.querySelector(".selected")?.classList.remove("selected");
          row.classList.add("selected");
          locate(target);
        };
        item.append(focus);
      } else item.textContent = result.item;
      const flipped = flips.get(result.item);
      if (flipped) {
        row.dataset.reversed = flipped.join("");
        const badge = rowDocument.createElement("span");
        badge.className = "revision-flip";
        badge.textContent = "Reverses " + flipped.map(a => a.toUpperCase()).join(", ");
        badge.title = "A global component changes sign. The magnitude can be unchanged.";
        item.append(" ", badge);
      }
      for (const value of [result.before, result.after, result.delta]) {
        const cell = row.insertCell();
        cell.className = "num";
        cell.textContent = number(value);
        if (value !== undefined) cell.title = String(value);
      }
      const chart = row.insertCell();
      row.dataset.direction = direction(result);
      if (result.delta === undefined) {
        chart.textContent = result.reason ?? "—";
        continue;
      }
      if (distance) row.dataset.direction = "distance";
      else if (result.delta > 0) row.cells[3].prepend("+");
      const track = rowDocument.createElement("div");
      track.className = "revision-track";
      track.setAttribute("aria-hidden", "true");
      const bar = rowDocument.createElement("span");
      bar.style.width = (peak ? (distance ? 100 : 50) * (Math.abs(result.delta) / peak) : 0) + "%";
      track.append(bar);
      chart.append(track);
    }
    body.replaceChildren(fragment);
  }

  function update() {
    const key = metric.value as RevisionMetric;
    const hydraulic = hydraulicMetric(key);
    condition.hidden = hydraulic;
    component.hidden = !["movement", "force", "moment"].includes(key);
    const mode = component.hidden ? "norm" : component.value as RevisionComponent;
    const distance = mode === "distance";
    for (const option of Array.from(sign.options)) {
      option.disabled = (distance && ["up", "down"].includes(option.value)) || (component.hidden && option.value === "reversed");
      if (option.disabled && option.selected) sign.value = "all";
    }
    header.cells[1].textContent = distance ? "|Baseline|" : "Baseline";
    header.cells[2].textContent = distance ? "|Current|" : "Current";
    header.cells[4].textContent = distance ? "Vector change" : "Decrease / Increase";
    const id = hydraulic ? current.network.conditions[0].id : condition.value;
    note.textContent = (hydraulic ? "Hydraulic reference · " + id : "Common cases only")
      + (distance ? " · norm of current vector − baseline vector" : " · current − baseline") + (key === "ratio" ? " in percentage points" : "")
      + " · bars scaled to max |Δ| · select ID to focus";
    header.cells[3].textContent = key === "ratio" ? "Δ (pp)" : distance ? "|Δ vector|" : "Δ";
    try {
      rows = compareResults(baseline, current, key, id, mode);
      flips = new Map();
      flipError = "";
      if (!component.hidden) {
        try {
          for (const r of signReversals(baseline, current, key as VectorMetric, id)) {
            if (mode !== "norm" && mode !== "distance" && r.axis !== mode) continue;
            flips.set(r.item, [...flips.get(r.item) ?? [], r.axis]);
          }
        } catch (error) {
          flipError = error instanceof Error ? error.message : String(error);
        }
      }
      sign.disabled = filter.disabled = false;
      render();
    } catch (error) {
      rows = [];
      body.replaceChildren();
      scroll.hidden = sign.disabled = filter.disabled = true;
      summary.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  sign.onchange = filter.oninput = render;
  metric.onchange = condition.onchange = component.onchange = update;
  update();
  return { panel, controls };
}
