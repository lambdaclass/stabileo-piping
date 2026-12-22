import { lineListCsv, scheduleCsv, scheduleFilename, type EndPoint, type LineSchedule, type ScheduleSource, type ScheduleRow } from "./line-schedule.ts";
import "./line-schedule.css";

export const scheduleHead = "<tr>" + ["Run", "From", "To", "Rise · m", "Size", "Material", "Length · m",
  "Straight · m", "Fittings and gaps"].map(c => '<th scope="col">' + c + "</th>").join("") + "</tr>";

function add(parent: HTMLElement, tag: string, text: string, className = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  parent.append(el);
  return el;
}

const fixed = (value: number | undefined, digits = 3) => {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const out = value.toFixed(digits);
  return /^-0\.?0*$/.test(out) ? out.slice(1) : out;
};
const mm = (value: number) => String(+(value * 1000).toFixed(2));

function bendText(row: ScheduleRow) {
  const { bend } = row;
  if (!bend) return "";
  const angle = bend.angleDeg === undefined ? "" : +bend.angleDeg.toFixed(1) + "° ";
  const type = row.kind === "Bend chord" ? "bend, one chord" : bend.joints ? "miter, " + bend.joints + (bend.joints === 1 ? " joint" : " joints") : "bend";
  const text = angle + type + " R " + mm(bend.radiusM) + " mm" + (row.kind === "Bend chord" ? "" : " at N" + row.to.id);
  return text[0].toUpperCase() + text.slice(1);
}

/** The gap count doubles as a filter for the affected runs. */
export function scheduleSummary(host: HTMLElement, s: LineSchedule, gapsOnly: boolean, toggle: () => void) {
  const items = [
    [s.name, "Line"],
    [fixed(s.pipeLengthM) + " m", s.pipeRuns + (s.pipeRuns === 1 ? " pipe run" : " pipe runs")],
    [String(s.equipment), s.equipment === 1 ? "valve or pump" : "valves and pumps"],
    [String(s.supports), "supported nodes"],
    [fixed(s.minZ) + " to " + fixed(s.maxZ) + " m", "elevation"],
  ];
  for (const [value, label] of items) {
    const cell = document.createElement("div");
    add(cell, "b", value);
    add(cell, "span", label);
    host.append(cell);
  }
  const gaps = add(host, "button", "") as HTMLButtonElement;
  gaps.type = "button";
  gaps.disabled = !s.gaps;
  gaps.setAttribute("aria-pressed", String(gapsOnly));
  gaps.title = gapsOnly ? "Show all runs" : "Show only runs with data gaps";
  add(gaps, "b", String(s.gaps));
  add(gaps, "span", s.gaps === 1 ? "data gap" : "data gaps");
  gaps.onclick = toggle;
}

/** Rows arrive in route order. `edit` returns no action for locked runs. */
export function scheduleRows(body: HTMLElement, schedule: LineSchedule, rows: ScheduleRow[], changed: Set<number>,
  edit: (id: number) => (() => void) | undefined) {
  let route = 0;
  for (const row of rows) {
    if (schedule.routes > 1 && row.route !== route) {
      const all = schedule.rows.filter(r => r.route === row.route), first = all[0], last = all.at(-1)!;
      const tr = document.createElement("tr");
      tr.className = "ls-route";
      const th = add(tr, "th", "Route " + row.route + " · N" + (first.against ? first.to.id : first.from.id) + " → N" +
        (last.against ? last.from.id : last.to.id) + " · " + all.length + (all.length === 1 ? " run" : " runs")) as HTMLTableCellElement;
      th.colSpan = 9;
      body.append(tr);
    }
    route = row.route;
    const tr = document.createElement("tr");
    tr.dataset.run = String(row.id);
    tr.dataset.draft = String(changed.has(row.id));
    const run = add(tr, "td", ""), action = edit(row.id);
    if (action) {
      const button = add(run, "button", "E" + row.id) as HTMLButtonElement;
      button.type = "button";
      button.title = "Edit E" + row.id;
      button.onclick = action;
    } else add(run, "b", "E" + row.id);
    if(row.lineSpec) add(run,"small",row.lineSpec.number,"ls-number").title = row.lineSpec.number;
    add(run, "small", row.tag || (row.kind === "Pipe" ? "" : row.kind));
    const end = (p: EndPoint) => {
      const td = add(tr, "td", "");
      add(td, "span", "N" + p.id + "  Z " + fixed(p.position?.[2]));
      for (const detail of [p.tag === "N" + p.id ? "" : p.tag, p.support]) if (detail) add(td, "small", detail).title = detail;
    };
    end(row.from);
    end(row.to);
    const a = row.from.position, b = row.to.position;
    add(tr, "td", a && b ? fixed(b[2] - a[2]) : "—", "num");
    const size = add(tr, "td", "DN" + row.dn + " Sch " + row.schedule);
    if (row.odM !== undefined)
      add(size, "small", mm(row.odM) + " × " + mm(row.wallM!) + " mm" + (row.sizeSource === "recorded" ? ", recorded" : ""));
    if (row.insulationM > 0) add(size, "small", "Insulation " + mm(row.insulationM) + " mm");
    const material = add(tr, "td", row.kind === "Pipe" || row.kind === "Bend chord" ? row.material : row.kind);
    if (row.componentMassKg !== undefined) {
      const mass = row.componentMassKg > 0 && row.componentMassKg < 0.001 ? "<0.001" : fixed(row.componentMassKg);
      const label = row.massSource === "dry replacement" ? "dry" : row.massSource;
      add(material, "small", mass + " kg · " + label).title = row.massSource === "dry replacement"
        ? "Dry mass replaces pipe steel. Fluid and insulation are separate." : mass + " kg";
    }
    add(tr, "td", fixed(row.lengthM), "num");
    add(tr, "td", fixed(row.straightM), "num");
    const notes = add(tr, "td", "", "ls-notes");
    for (const note of [bendText(row), ...row.connections]) if (note) add(notes, "span", note);
    // The bend already explains its elbow loss. The CSV keeps every entry.
    const losses = row.bend ? row.losses.filter(name => !name.startsWith("Elbow")) : row.losses;
    if (losses.length) add(notes, "span", "Loss entry: " + losses.join(", "));
    if (row.against) add(notes, "span", "Drawn against the route");
    for (const gap of row.gaps) add(notes, "span", gap, "ls-gap");
    body.append(tr);
  }
}

export function exportSchedule(schedule: LineSchedule, source: ScheduleSource, list = false) {
  const url = URL.createObjectURL(new Blob([list ? lineListCsv(schedule,source) : scheduleCsv(schedule, source)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = list ? scheduleFilename(schedule.name).replace(/line-schedule\.csv$/, "line-list.csv") : scheduleFilename(schedule.name);
  link.click();
  URL.revokeObjectURL(url);
}
