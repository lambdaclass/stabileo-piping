import { supportBasis, type SupportReview } from "./line-supports.ts";

export function supportView(
  pane: HTMLElement,
  review: SupportReview,
  table: (rows: string[][]) => void,
  locate: (id: number) => void,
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
    ["Warnings (" + (warnings.length - 1) + ")", warnings],
    ["Calculation notes", review.method],
  ] as const;
  const select = (index: number, filter = "") => {
    pane.replaceChildren(controls);
    controls.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(index === i)));
    const data = options[index][1];
    const note = document.createElement("p");
    note.className = "ld-basis";
    note.textContent =
      data === pathRows
        ? review.pathBasis.replace(/SHA-256 [0-9a-f]{64}/, "· geometry only.")
        : supportBasis + (index === 0 ? " Select a node to locate it in 3D." : "");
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
    if (data === warnings || data === review.method) return;
    for (const [i, tr] of pane.querySelectorAll<HTMLTableRowElement>("tbody tr").entries()) {
      const row = visible[i + 1];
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
