import { totalsBasis, transferBasis } from "./support-transfer.ts";
import { supportBasis, type SupportReview } from "./line-supports.ts";

export function supportView(
  pane: HTMLElement,
  review: SupportReview,
  table: (rows: string[][]) => void,
  locate: (id: number) => void,
  exportTotals: () => void,
) {
  const { locations, rows, actions, warnings, pathRows } = review;
  const controls = document.createElement("div");
  controls.className = "ld-support";
  const stats = document.createElement("strong");
  const count = (key: string) => rows.filter((r) => r[6] === key).length;
  stats.textContent =
    locations.length -
    1 +
    " supports · " +
    count("Lift-off") +
    (count("Lift-off") === 1 ? " lift-off · " : " lift-offs · ") +
    count("Open both") +
    " open in both cases";
  controls.append(stats);
  const options = [
    ["Seat changes", rows],
    ["Forces and moments", actions],
    ["Locations", locations],
    ["Load paths", pathRows],
    ["Path totals", review.totals],
    ["Beam actions", review.beamRows],
    ["Warnings (" + (warnings.length - 1) + ")", warnings],
    ["Calculation notes", review.method],
  ] as const;
  const select = (index: number, filter = "") => {
    pane.replaceChildren(controls);
    controls.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(index === i)));
    const data = options[index][1];
    const note = document.createElement("p");
    note.className = "ld-basis";
    const geometry = review.pathBasis.replace(/ · placed geometry SHA-256 [0-9a-f]{64}/, ".");
    if (data === review.totals) note.textContent = totalsBasis + " " + geometry;
    else if (data === review.beamRows) note.textContent = transferBasis + " " + geometry;
    else if (data === pathRows) note.textContent = geometry;
    else note.textContent = supportBasis + (index === 0 ? " Select a node to locate it in 3D." : "");
    if (data === review.totals) {
      const actions = document.createElement("div");
      actions.className = "ld-tally";
      const download = document.createElement("button");
      download.className = "btn btn-xs";
      download.textContent = "Export totals CSV";
      download.onclick = exportTotals;
      actions.append(download);
      pane.append(actions);
    }
    if (data === pathRows) {
      const tally = document.createElement("div");
      tally.className = "ld-tally";
      for (const label of ["", "Unassigned", "Ambiguous", "Equipment", "Beam candidate"]) {
        const n = new Set(
          data
            .slice(1)
            .filter((r) => !label || r[4] === label)
            .map((r) => r[0]),
        ).size;
        if (!n) continue;
        const badge = document.createElement("button");
        badge.className = "btn btn-xs";
        badge.setAttribute("aria-pressed", String(filter === label));
        badge.onclick = () => select(index, label);
        badge.textContent = (label || "All") + " · " + n;
        if (label === "Unassigned" || label === "Ambiguous") badge.classList.add("ld-change");
        tally.append(badge);
      }
      pane.append(tally);
    }
    pane.append(note);
    const visible = filter ? [data[0], ...data.slice(1).filter((row) => row[4] === filter)] : data;
    table(visible);
    if (data === review.totals || data === review.beamRows)
      pane.querySelector("table")?.classList.add(data === review.totals ? "ld-totals" : "ld-beam");
    if (data === warnings || data === review.method) return;
    for (const [i, tr] of pane.querySelectorAll<HTMLTableRowElement>("tbody tr").entries()) {
      const row = visible[i + 1];
      if (data === review.totals) {
        const role = row[2];
        if (role === "All paths") tr.classList.add("ld-sum");
        else {
          const button = document.createElement("button");
          button.className = "btn btn-xs";
          button.title = "Show all supports in this group";
          button.textContent = role;
          button.onclick = () => select(options.findIndex(([, data]) => data === pathRows), role);
          tr.cells[2].replaceChildren(button);
          if (role === "Unassigned" || role === "Ambiguous") tr.cells[2].classList.add("ld-change");
        }
        continue;
      }
      if (data === review.beamRows && row.at(-1) !== "Confirm seat detail")
        tr.cells[11].classList.add("ld-change");
      if (data === rows && ["Open both", "Lift-off", "Seats", "Unknown"].includes(row[6]))
        tr.cells[6].classList.add("ld-change");
      if (data === pathRows) {
        if (["Unassigned", "Ambiguous"].includes(row[4])) tr.cells[4].classList.add("ld-change");
        for (const k of [7, 8]) if (Number(row[k]) < 0) tr.cells[k].classList.add("ld-change");
      }
      const button = document.createElement("button");
      button.className = "btn btn-xs";
      button.textContent = row[0];
      button.title = "Locate support " + row[0] + " in 3D";
      button.onclick = () => locate(Number(row[0].slice(1)));
      tr.cells[0].replaceChildren(button);
    }
  };
  for (const [i, [label]] of options.entries()) {
    const b = document.createElement("button");
    b.className = "btn btn-xs";
    b.textContent = label;
    b.onclick = () => select(i);
    controls.append(b);
  }
  select(0);
}
