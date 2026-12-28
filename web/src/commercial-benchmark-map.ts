import { isEndAction } from "./commercial-benchmark.ts";
import type { Report, Row } from "./commercial-benchmark.ts";
export function modelView(
  root: HTMLElement,
  report: Report,
  rows: Row[],
  selected: Row,
  angle: number,
  choose: (r: Row) => void,
) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 460 245");
  svg.setAttribute(
    "aria-label",
    "Imported centreline in plant coordinates. Select a marked point to inspect its largest difference.",
  );
  root.append(svg);
  function draw(tag: string, attrs: Record<string, string | number>, label = "") {
    const e = document.createElementNS(svg.namespaceURI, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    e.textContent = label;
    svg.append(e);
    return e;
  }
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const project = ([x, y, z]: number[]) => [c * x - s * y, 0.48 * (s * x + c * y) - 0.877 * z];
  const points = new Map(report.nodes.map(([id, p]) => [id, project(p)]));
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points.values()) {
    bounds[0] = Math.min(x, bounds[0]);
    bounds[1] = Math.min(y, bounds[1]);
    bounds[2] = Math.max(x, bounds[2]);
    bounds[3] = Math.max(y, bounds[3]);
  }
  const scale = Math.min(
    350 / Math.max(1e-6, bounds[2] - bounds[0]),
    163 / Math.max(1e-6, bounds[3] - bounds[1]),
  );
  for (const p of points.values()) {
    p[0] = 232 + (p[0] - (bounds[0] + bounds[2]) / 2) * scale;
    p[1] = 126 + (p[1] - (bounds[1] + bounds[3]) / 2) * scale;
  }
  const line = (x1: number, y1: number, x2: number, y2: number, width: number, stroke: string) =>
    draw("line", { x1, y1, x2, y2, stroke, "stroke-width": width, "stroke-linecap": "round" });
  const size = report.edges.length > 80 ? 2 : 7;
  for (const [a, b] of report.edges) {
    const p = points.get(a),
      q = points.get(b);
    if (!p || !q) continue;
    line(p[0], p[1], q[0], q[1], size + 3, "#122f42");
    line(p[0], p[1], q[0], q[1], size, "#7eb3c8");
  }
  if (isEndAction(selected) && selected.to !== null) {
    const a = points.get(selected.node),
      b = points.get(selected.to);
    if (
      a &&
      b &&
      report.edges.some(
        ([i, j]) => (i === selected.node && j === selected.to) || (j === selected.node && i === selected.to),
      )
    )
      line(a[0], a[1], b[0], b[1], size, "#ffb354");
  }
  const marked = new Set<number>();
  function mark(id: number, row: Row, active: boolean) {
    const p = points.get(id);
    if (
      !p ||
      (!active && (marked.has(id) || id === selected.node || (!isEndAction(selected) && id === selected.to)))
    )
      return;
    marked.add(id);
    const [cx, cy] = p;
    if (active) draw("circle", { cx, cy, r: 15, fill: "#ffb35433", stroke: "#ffb354" });
    const dot = draw("circle", {
      cx,
      cy,
      r: active ? 7 : size < 3 ? 3 : 5,
      stroke: "#0b2537",
      "stroke-width": 1.7,
      fill: active ? "#ffb354" : "#7befdb",
      cursor: "pointer",
    });
    dot.addEventListener("click", () => choose(row));
    if (active || points.size <= 12)
      draw(
        "text",
        {
          x: cx,
          y: cy - (active ? 20 : 11),
          "text-anchor": "middle",
          fill: active ? "#ffc579" : "#c6e5ee",
          "font-size": active ? 14 : 11,
          "font-weight": 700,
          stroke: "#132f42",
          "stroke-width": 3,
          "paint-order": "stroke",
        },
        "N" + id,
      );
  }
  for (const row of rows) {
    mark(row.node, row, false);
    if (!isEndAction(row) && row.to !== null) mark(row.to, row, false);
  }
  mark(selected.node, selected, true);
  if (selected.to !== null) {
    if (!isEndAction(selected)) mark(selected.to, selected, true);
    else {
      const opposite = rows.find((r) => r.node === selected.to && r.to === selected.node);
      if (opposite) mark(selected.to, opposite, false);
    }
  }
  for (const [i, name] of ["X", "Y", "Z"].entries()) {
    const [x, y] = project([0, 1, 2].map((j) => (i === j ? 1 : 0)));
    const color = ["#ff977e", "#83dcb3", "#84ccff"][i];
    line(36, 207, 36 + 22 * x, 207 + 22 * y, 2, color);
    draw(
      "text",
      { x: 36 + 32 * x, y: 211 + 32 * y, "text-anchor": "middle", fill: color, "font-size": 10 },
      name,
    );
  }
  if (!points.has(selected.node) || (selected.to !== null && !points.has(selected.to)))
    draw(
      "text",
      { x: 228, y: 233, "text-anchor": "middle", fill: "#ffca80", "font-size": 12 },
      "Selected location missing from imported geometry",
    );
}
