import { bomChangesCsv, bomSections, type BomChange } from "./revision-bom.ts";

export function bomView(
  rows: BomChange[], download: (name: string, content: string, mime: string) => void,
  summary: HTMLElement, note: HTMLElement,
) {
  const controls = document.createElement("div");
  controls.className = "review-controls";
  const section = document.createElement("select");
  section.setAttribute("aria-label", "BOM section");
  section.add(new Option("All sections", "all"));
  for (const [key, name] of Object.entries(bomSections)) section.add(new Option(name, key));
  const changed = document.createElement("input");
  changed.type = "checkbox";
  const label = document.createElement("label");
  label.append(changed, " Changes only");
  const exportCsv = document.createElement("button");
  exportCsv.className = "btn btn-xs";
  exportCsv.type = "button";
  exportCsv.textContent = "BOM CSV";
  exportCsv.title = "Export the displayed groups, including insulation volume";
  controls.append(section, label, exportCsv);

  const panel = document.createElement("div");
  panel.className = "revision-scroll";
  const table = document.createElement("table");
  table.className = "data-table revision-bom";
  const header = table.createTHead().insertRow();
  for (const title of ["Item", "Specification", "Change", "Unit", "Baseline", "Current", "Δ qty", "Base kg", "Now kg", "Δ kg", "Mass basis"]) {
    const cell = document.createElement("th");
    cell.textContent = title;
    if (header.cells.length >= 4 && header.cells.length <= 9) cell.className = "num";
    header.append(cell);
  }
  const body = table.createTBody();
  panel.append(table);
  function render() {
    const shown = rows.filter(r => (section.value === "all" || r.group.section === section.value)
      && (!changed.checked || r.state !== "unchanged"));
    summary.textContent = shown.length ? shown.length + " groups · " + shown.filter(r => r.state !== "unchanged").length + " changed"
      : "No matching groups";
    note.textContent = "Current − baseline · topology-based estimates · excludes rigid links · — unavailable · pipe runs in Pipe quantities";
    exportCsv.disabled = table.hidden = !shown.length;
    exportCsv.onclick = () => download("revision-bom.csv", bomChangesCsv(shown), "text/csv;charset=utf-8");
    body.replaceChildren();
    for (const {group, state, quantity, massKg, volumeM3, basisBefore, basisAfter} of shown) {
      const row = body.insertRow();
      row.insertCell().textContent = group.item;
      row.insertCell().textContent = group.specification;
      const status = row.insertCell();
      status.textContent = state;
      status.dataset.state = state;
      row.insertCell().textContent = group.unit;
      for (const triple of [quantity, massKg]) {
        triple.forEach((v, i) => {
          const cell = row.insertCell();
          cell.className = "num";
          cell.textContent = v === null ? "—" : (i === 2 && v > 0 ? "+" : "") + v;
          if (i === 2 && v) cell.dataset.change = v > 0 ? "added" : "removed";
        });
      }
      row.insertCell().textContent = basisBefore && basisAfter && basisBefore !== basisAfter
        ? basisBefore + " → " + basisAfter : basisAfter ?? basisBefore ?? "—";
      if (volumeM3) {
        const volume = body.insertRow();
        volume.className = "bom-volume";
        const title = volume.insertCell();
        title.colSpan = 3;
        title.textContent = "Insulation volume";
        volume.insertCell().textContent = "m³";
        volumeM3.forEach((v, i) => {
          const cell = volume.insertCell();
          cell.className = "num";
          cell.textContent = (i === 2 && v > 0 ? "+" : "") + v;
        });
        volume.insertCell().colSpan = 4;
      }
    }
  }
  section.onchange = changed.onchange = render;
  render();
  return { controls, panel };
}
