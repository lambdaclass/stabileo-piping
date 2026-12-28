import {
  fittingIndex,
  factorIndex,
  bendingNote,
  probeNotes, probeText, unitNote,
  tangentKeys,
  members,
  endCoverage,
  endCsv,
  endFields,
  type Member,
} from "./commercial-ends.ts";
import {
  difference,
  units,
  type Report,
  type ComparisonCase,
  type Limits,
  type Row,
} from "./commercial-benchmark.ts";
import { modelView } from "./commercial-benchmark-map.ts";
import { el } from "./station-studies.ts";

const fmt = (v: number) => (v !== 0 && Math.abs(v) < 0.0005 ? v.toExponential(2) : v.toFixed(3));
export function showEnds(
  root: HTMLElement,
  r: Report,
  c: ComparisonCase,
  limits: Limits,
  search: string,
  preferred: Row | undefined,
  save: (csv: string) => void,
) {
  const fittings = fittingIndex(c);
  const all = members(c);
  const filtered = all.filter((m) => !search || [m.a, m.b].some((x) => String(x) === search));
  const fields = endFields(c);
  const coverage = endCoverage(c, all);
  const titleOf = (q: string) =>
    q === "End force" ? "Force" : q === "End moment" ? "Moment" : q.replace("End ", "");
  const head = el(root, "div");
  head.className = "ce-tools";
  const label = el(head, "label", "Run");
  const pick = el(label, "select");
  pick.setAttribute("data-member", "");
  for (const { a, b } of filtered) pick.add(new Option("N" + a + " — N" + b));
  const idx = filtered.findIndex(
    (m) =>
      preferred &&
      preferred.to !== null &&
      m.a === Math.min(preferred.node, preferred.to) &&
      m.b === Math.max(preferred.node, preferred.to),
  );
  if (idx >= 0) pick.selectedIndex = idx;
  const next = (step: number) => {
    const btn = el(head, "button", step < 0 ? "‹" : "›");
    btn.setAttribute("aria-label", step < 0 ? "Previous run" : "Next run");
    btn.type = "button";
    btn.className = "btn";
    btn.onclick = () => {
      pick.selectedIndex += step;
      paint();
    };
    return btn;
  };
  const prev = next(-1),
    following = next(1);
  const ordinal = el(head, "span");
  const csv = el(head, "button", "Case ends CSV");
  csv.type = "button";
  csv.className = "btn";
  csv.onclick = () => save(endCsv(r, c, limits));
  const panel = el(root, "div");
  panel.className = "ce-detail";
  let angle = 0.55;
  const locate = (pair: Member) =>
    [...pair.ends[0].values(), ...pair.ends[1].values()].find((v): v is Row => !!v);
  const marks = filtered.flatMap((m) =>
    m.ends.flatMap((e) => [...e.values()].find((v): v is Row => !!v) ?? []),
  );
  function paint() {
    const i = pick.selectedIndex,
      pair = filtered[i];
    ordinal.textContent = filtered.length ? i + 1 + " of " + filtered.length + " runs" : "No matching runs";
    pick.disabled = !pair;
    prev.disabled = i <= 0;
    following.disabled = i < 0 || i === filtered.length - 1;
    panel.replaceChildren();
    if (!pair) return;
    const left = el(panel, "div"),
      map = el(left, "div");
    map.className = "cb-map";
    const renderMap = () => {
      map.replaceChildren();
      const top = el(map, "div");
      el(top, "span", "CENTRELINE  /  Z UP");
      const rotate = el(top, "button", "Rotate 45°");
      rotate.type = "button";
      rotate.onclick = () => {
        angle += Math.PI / 4;
        renderMap();
      };
      const selected = locate(pair);
      if (!selected) el(map, "div", "No matched end on this run.");
      if (selected)
        modelView(map, r, marks, selected, angle, (row) => {
          const k = filtered.findIndex(
            (m) => m.a === Math.min(row.node, row.to!) && m.b === Math.max(row.node, row.to!),
          );
          if (k !== -1) {
            pick.selectedIndex = k;
            paint();
          }
        });
    };
    renderMap();
    el(left, "h4", "Case coverage · " + all.length + " reported runs");
    for (const x of coverage) {
      const line = el(left, "div");
      line.className = "ce-line";
      el(line, "span", titleOf(x.quantity));
      const track = el(line, "div");
      el(track, "i").style.width = (100 * x.both) / all.length + "%";
      el(line, "b", x.both + " / " + all.length);
    }
    el(left, "p", "Runs with values at both ends. Unpaired records are listed in the case notes.");
    const right = el(panel, "div");
    const table = el(right, "table");
    const h = table.createTHead(),
      group = h.insertRow(),
      titles = h.insertRow();
    el(group, "th", "Export axes");
    el(titles, "th", r.vertical + " up");
    const tangent = tangentKeys(c);
    for (const n of [pair.a, pair.b]) {
      const far = tangent.has(n + "/" + (n === pair.a ? pair.b : pair.a));
      el(group, "th", "N" + n + (far ? " · Far tangent" : "")).colSpan = 3;
      for (const name of ["CAESAR II", "Stabileo", "Δ"]) el(titles, "th", name);
    }
    for (const q of fields) {
      const body = table.createTBody();
      const title = el(body.insertRow(), "th", titleOf(q) + " · " + units[q]);
      title.colSpan = 7;
      const size = q === "End force" || q === "End moment" ? 3 : 1;
      for (let j = 0; j < size; j++) {
        const tr = body.insertRow();
        el(tr, "td", size === 1 ? "Stress" : "XYZ"[j]);
        for (const end of pair.ends) {
          const row = end.get(q);
          if (!row) {
            if (j === 0) {
              const td = el(tr, "td", row === null ? "Ambiguous" : "Unavailable");
              td.colSpan = 3;
              td.rowSpan = size;
              td.className = "ce-missing";
            }
            continue;
          }
          const { delta, above } = difference(row, limits);
          el(tr, "td", fmt(row.reference[j]));
          el(tr, "td", fmt(row.calculated[j]));
          const diff = el(tr, "td", (delta[j] > 0 ? "+" : "") + fmt(delta[j]));
          diff.className = above ? "ce-excess" : "ce-delta";
          if (above) diff.title = "Error norm above the tolerance for " + q;
        }
      }
    }
    el(
      right,
      "p",
      "Signed Δ = Stabileo − CAESAR II. Each load acts on the member at the indicated end. Stress values use that section only.",
    );
    const factors = factorIndex(c);
    if (factors.size) {
      const detail = el(right, "section");
      detail.className = "ce-factors";
      el(detail, "h4", c.name.includes("(SUS)") ? "Sustained indices" : "Expansion SIFs");
      for (const [node, to] of [
        [pair.a, pair.b],
        [pair.b, pair.a],
      ]) {
        const f = factors.get(node + "/" + to);
        if (!f) continue;
        const line = el(detail, "div");
        el(line, "b", "N" + node);
        const check = fittings.get(node + "/" + to);
        if (check) el(detail, "p", "N" + node + " · " + check);
        const pending = c.pendingBranchSifs?.[node];
        if (pending) el(detail, "p", "N" + node + " · Unverified branch declaration · " + pending);
        el(line, "span", "Printed " + f.reported.map((v) => (v === null ? "—" : fmt(v))).join(" / "));
        el(line, "span", "Applied " + f.bending.map(fmt).join(" / "));
        el(line, "span", "Axial " + fmt(f.axial) + " · Torsion " + fmt(f.torsion));
        el(
          line,
          "strong",
          "Trial " + (f.withReportedBendingMpa === null ? "—" : fmt(f.withReportedBendingMpa) + " MPa"),
        );
        if (probeText(f)) el(line, "span", probeText(f));
        if (f.withUnitFactorsMpa !== undefined)
          el(line, "span", "Unit factors " + fmt(f.withUnitFactorsMpa) + " MPa").title = unitNote;
      }
      el(detail, "p", bendingNote);
      for (const note of probeNotes(c)) el(detail, "p", note);
      if (c.endFactors?.some(f => f.withUnitFactorsMpa !== undefined)) el(detail, "p", unitNote);
    }
    const source = c.notes.find((n) => n.startsWith("Signed end actions"));
    if (source) el(right, "p", source);
  }
  pick.onchange = paint;
  paint();
}
