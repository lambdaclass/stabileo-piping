import type { PipingBundle } from "./types.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import { compareQuantities, quantitiesCsv } from "./revision-quantities.ts";

export function quantityView(
  before: PipingBundle, after: PipingBundle, download: (name: string, content: string, mime: string) => void,
) {
  const rows = compareQuantities(before, after, pipe_metal_area_m2);
  const controls = document.createElement("div");
  controls.className = "review-controls";
  const metric = document.createElement("select");
  metric.setAttribute("aria-label", "Pipe quantity");
  metric.add(new Option("Length · m", "length"));
  metric.add(new Option("Mass · kg", "mass"));
  metric.add(new Option("Pipe runs", "runs"));
  const exportCsv = document.createElement("button");
  exportCsv.className = "btn btn-xs";
  exportCsv.type = "button";
  exportCsv.textContent = "All quantities CSV";
  exportCsv.onclick = () => download("pipe-quantities.csv", quantitiesCsv(rows), "text/csv;charset=utf-8");
  controls.append(metric, exportCsv);
  const panel = document.createElement("div");
  panel.className = "revision-scroll";
  const table = document.createElement("table");
  table.className = "data-table quantity-table";
  const header = table.createTHead().insertRow();
  for (const name of ["DN · Sch", "Material", "Group", "Baseline", "Current", "Δ"]) {
    const cell = document.createElement("th");
    cell.textContent = name;
    header.append(cell);
  }
  const body = table.createTBody();
  panel.append(table);
  function render() {
    body.replaceChildren();
    const totals: (number | null)[] = [0, 0, 0];
    function cells(row: HTMLTableRowElement, values: (number | null)[]) {
      values.forEach((value, i) => {
        const v = value === null ? null : Number(value.toFixed(6));
        const cell = row.insertCell();
        cell.className = "num";
        cell.textContent = v === null ? "—" : (i === 2 && v > 0 ? "+" : "") + v;
        if (i === 2 && v) cell.dataset.change = v > 0 ? "added" : "removed";
      });
    }
    for (const r of rows) {
      const row = body.insertRow();
      row.insertCell().textContent = r.dn + " · " + r.schedule;
      const material = row.insertCell();
      material.textContent = r.material;
      material.title = r.materialName ?? r.material;
      row.insertCell().textContent = r.state;
      const values = metric.value === "length" ? [r.lengthBeforeM, r.lengthAfterM, r.deltaLengthM]
        : metric.value === "mass" ? [r.massBeforeKg, r.massAfterKg, r.deltaMassKg]
        : [r.runsBefore, r.runsAfter, r.deltaRuns];
      cells(row, values);
      values.forEach((v, i) => {
        const prev = totals[i];
        totals[i] = v === null || prev === null ? null : prev + v;
      });
    }
    const total = body.insertRow();
    const label = total.insertCell();
    label.colSpan = 3;
    label.textContent = "Total · " + metric.selectedOptions[0].text;
    cells(total, totals);
  }
  metric.onchange = render;
  render();
  const summary = rows.length + " pipe groups · " + rows.filter(r => r.state !== "unchanged").length + " changed";
  return { controls, panel, summary };
}
