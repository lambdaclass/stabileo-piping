import type { LineSchedule, ScheduleRow, ScheduleSource, EndPoint } from "./line-schedule.ts";
import type { Vec3 } from "./types.ts";
import { textCell } from "./revision-quantities.ts";
import { weldPlace, type LineWeld } from "./line-weld.ts";
import {
  box,
  dimensionFits,
  dimensionSpans,
  placeDimensions,
  spanName,
  type Dimension,
  type Obstacles,
  type Point,
  touches,
  type Span,
} from "./line-dimensions.ts";

export const rowsPerSheet = 14;
export type SheetInfo = ScheduleSource & {
  check?: string;
  designCheck?: string;
  nozzles?: string[];
  project: string;
  title: string;
  spool?: string;
  breaks?: number[];
  welds?: LineWeld[];
  draft?: boolean;
};
export function registerCsv(rows: (string | number)[][], info: SheetInfo) {
  const headings = [
    "Project",
    "Line scope",
    "Drawing spool",
    "Manual breaks",
    "Revision",
    "Network SHA-256",
    "Source warnings",
    "Scope class check",
    "Plan status",
    "Design check",
  ];
  const fields = [
    info.project,
    info.title,
    info.spool ?? "",
    info.breaks?.map((id) => "N" + id).join(" ") ?? "",
    info.revision ?? "",
    info.networkSha256,
    String(info.warningCount),
    info.check ?? "",
    info.draft ? "Unsaved draft" : "Project",
    info.designCheck ?? "Not checked",
  ];
  return (
    rows
      .map((row, i) =>
        [...row, ...(i ? fields : headings)]
          .map((v) => typeof v === "number" && Number.isFinite(v) ? String(v) : textCell(String(v)))
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}

const escape = (v: string) =>
  v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufffe\uffff\ud800-\udfff]/gu, "\ufffd");
const shorten = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const number = (n: number) => String(+n.toFixed(2));
const mm = (m?: number) => (m === undefined ? "—" : number(m * 1000));
const raw = ([x, y, z]: Vec3, flip: boolean): Point => [
  ((x - (flip ? -y : y)) * Math.sqrt(3)) / 2,
  (x + (flip ? -y : y)) * 0.5 - z,
];
const ink = "#152e42",
  teal = "#007b81",
  grey = "#536c7a",
  gold = "#bd6424",
  violet = "#6b3fa0",
  blue = "#1f5fa8";
const path = (a: Point, b: Point, color: string, w: number, dash = "") =>
  `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${dash}"/>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, border = "none", r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${border}"/>`;
const txt = (x: number, y: number, t: string, size = 14, color = ink, weight = 500, align = "start") =>
  `<text x="${x}" y="${y}" text-anchor="${align}" fill="${color}" font-size="${size}" font-weight="${weight}">${escape(t)}</text>`;

const dimension = (d: Dimension) => {
  const { span, label, extensions, line, arrows, text, angle } = d;
  const f = (n: number) => +n.toFixed(2);
  const pts = (list: Point[]) => list.map((p) => p.map(f).join(",")).join(" ");
  const about =
    `N${span.from.id} to N${span.to.id}: ${label.split(" ")[0]} mm between model centreline nodes, ` +
    span.runs.map((id) => "E" + id).join(" ") +
    (span.continues ? ". This straight leg continues on another sheet." : "");
  return (
    `<g data-dimension="${span.from.id}-${span.to.id}"><title>${escape(about)}</title>` +
    extensions.map(([a, b]) => path(a.map(f) as Point, b.map(f) as Point, blue, 0.9)).join("") +
    path(line[0].map(f) as Point, line[1].map(f) as Point, blue, 1.2) +
    arrows.map((a) => `<polygon points="${pts(a)}" fill="${blue}"/>`).join("") +
    `<polygon points="${pts(d.box)}" fill="white"/>` +
    `<text x="${f(text[0])}" y="${f(text[1])}" dy="5" transform="rotate(${f(angle)} ${f(text[0])} ${f(text[1])})" ` +
    `text-anchor="middle" fill="${blue}" font-size="14" font-weight="700">${label}</text></g>`
  );
};

/** States the basis and what is missing, so an incomplete sheet never looks complete. */
function dimensionNote(spans: Span[], omitted: Span[], chords: boolean) {
  const write = (names: number) => {
    const notes: string[] = [];
    if (omitted.length < spans.length) notes.push("Dimension lines: mm, centreline node to node.");
    if (spans.some((s) => s.continues && !omitted.includes(s))) notes.push("PART: leg continues on another sheet.");
    if (omitted.length) {
      const list = omitted.slice(0, names).map(spanName).join(", ");
      const rest = omitted.length - names;
      notes.push(
        omitted.length +
          " not drawn, see run table" +
          (list && ": " + list + (rest > 0 ? " +" + rest : "")) +
          ".",
      );
    }
    if (chords) notes.push("Bend chords: callout only.");
    return notes.join("  ");
  };
  // The class checks share this strip of the title block.
  for (let names = 4; names; names--) if (write(names).length <= 145) return write(names);
  return write(0);
}

type Callout = { from: Point; at: Point; w: number; label: string; weld?: LineWeld };

/**
 * Tries a few pipe scales, with dimensions placed before or after the callouts.
 * The plain layout is the reference: no candidate may lose a weld callout or
 * push more callouts over pipe than it does.
 */
function arrange(
  rows: ScheduleRow[],
  nodes: Map<number, EndPoint>,
  welds: LineWeld[],
  breaks: number[],
  spans: Span[],
  fit: number,
  bounds: number[][],
  flip: boolean,
) {
  const axes = [0, 1, 2].map((i) => raw([0, 1, 2].map((j) => +(i === j)) as Vec3, flip));
  const attempt = (share: number, first: boolean, longestFirst: boolean) => {
    const project = (n: EndPoint): Point => {
      const [x, y] = raw(n.position!, flip);
      return [
        425 + (x - (bounds[0][0] + bounds[0][1]) / 2) * fit * share,
        395 + (y - (bounds[1][0] + bounds[1][1]) / 2) * fit * share,
      ];
    };
    const segs = rows.map((r) => ({ a: project(r.from), b: project(r.to), r }));
    // Pick the corner furthest from the projected pipe, including long spans.
    const corners: Point[] = [
      [87, 218],
      [766, 218],
      [87, 616],
      [766, 616],
    ];
    const room = ([x, y]: Point) =>
      Math.min(
        ...segs.map(({ a, b }) => {
          const dx = b[0] - a[0],
            dy = b[1] - a[1];
          const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
          return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
        }),
      );
    const origin = corners.sort((a, b) => room(b) - room(a))[0];
    const symbols = [box(origin[0], origin[1] - 7, 53, 55)];
    for (const n of nodes.values()) {
      const [x, y] = project(n);
      const ring = breaks.includes(n.id) || welds.some((w) => w.node === n.id);
      symbols.push(box(x, y, ring ? 11 : 5, ring ? 11 : 5));
      if (n.support) symbols.push(box(x, y + 9, 7, 6));
      if (breaks.includes(n.id)) symbols.push(box(x, y - 21, 18, 7));
    }
    const obstacles: Obstacles = {
      pipes: segs.map(({ a, b }) => [a, b]),
      boxes: symbols,
      leaders: [],
      panel: [24, 142, 834, 676],
    };
    let dimensions = first ? placeDimensions(spans, project, axes, obstacles, longestFirst).placed : [];
    // Test possible callouts against earlier labels, the compass and the pipe geometry.
    const occupied = [[origin[0], origin[1] - 7, 53, 55]];
    for (const n of nodes.values())
      if (breaks.includes(n.id)) {
        const [x, y] = project(n);
        occupied.push([x, y - 20, 18, 8]);
      }
    // Segment vs axis-aligned box, by separating axes. Keep new labels off
    // existing leaders and avoid routing a new leader through a previous label.
    const crosses = (a: Point, b: Point, x: number, y: number, w: number, h: number) => {
      const dx = (b[0] - a[0]) / 2,
        dy = (b[1] - a[1]) / 2;
      const u = a[0] + dx - x,
        v = a[1] + dy - y;
      return (
        Math.abs(u) <= w + Math.abs(dx) &&
        Math.abs(v) <= h + Math.abs(dy) &&
        Math.abs(u * dy - v * dx) <= w * Math.abs(dy) + h * Math.abs(dx)
      );
    };
    const links: [Point, Point][] = [];
    let hits = 0,
      unclear = 0,
      effort = 0;
    const ink = dimensions.flatMap((d) => [d.line, ...d.extensions]);
    const place = (x: number, y: number, w: number, angle: number): Point | undefined => {
      let best = Infinity,
        hit = false,
        fault = false,
        bx = x,
        by = y;
      for (let d = 27; d < 300; d += 17)
        for (let i = 0; i < 16; i++) {
          const theta = angle + (i * Math.PI) / 8;
          const u = x + d * Math.cos(theta),
            v = y + d * Math.sin(theta);
          if (u - w / 2 < 27 || u + w / 2 > 831 || v < 155 || v > 659) continue;
          if (occupied.some(([px, py, pw, ph]) => Math.abs(u - px) < w / 2 + pw + 4 && Math.abs(v - py) < ph + 16))
            continue;
          if (d >= best) continue;
          const area = dimensions.length ? box(u, v, w / 2, 13) : [];
          if (dimensions.some((o) => touches(area, o.box, 4))) continue;
          const over = segs.some(({ a, b }) => crosses(a, b, u, v, w / 2 + 8, 22));
          // Past its own node or run, a leader over pipe looks like more pipe.
          const start: Point = [x + 14 * Math.cos(theta), y + 14 * Math.sin(theta)];
          const along = segs.some(({ a, b }) => touches([start, [u, v]], [a, b], 5));
          const leader: Point[] = [
            [x, y],
            [u, v],
          ];
          const spoils =
            ink.some((l) => touches(area, l, 1)) ||
            dimensions.some((o) => touches(leader, o.box, 2));
          const obscures =
            links.some(([a, b]) => crosses(a, b, u, v, w / 2 + 2, 15)) ||
            occupied.some(([px, py, pw, ph]) => crosses([x, y], [u, v], px, py, pw + 2, ph + 2));
          const faults = (over ? 500 : 0) + (spoils ? 400 : 0) + (along ? 220 : 0) + (obscures ? 180 : 0);
          const score = d + Math.abs(Math.sin(theta - angle)) * 15 + faults;
          if (score < best) {
            best = score;
            hit = over;
            fault = faults > 0;
            bx = u;
            by = v;
          }
        }
      if (best === Infinity) return;
      if (hit) hits++;
      if (fault) unclear++;
      effort += best;
      return [bx, by];
    };
    const callouts: Callout[] = [],
      marks: Callout[] = [];
    for (const { a, b, r } of segs) {
      const x = (a[0] + b[0]) / 2,
        y = (a[1] + b[1]) / 2;
      const label = "E" + r.id + "  ·  " + mm(r.lengthM);
      const w = Math.max(86, label.length * 7.4 + 14);
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
      const spot = place(x, y, w, angle);
      if (!spot) hits++;
      const [bx, by] = spot ?? [x, y];
      occupied.push([bx, by, w / 2, 13]);
      links.push([
        [x, y],
        [bx, by],
      ]);
      callouts.push({ from: [x, y], at: [bx, by], w, label });
    }
    let unplaced = 0;
    for (const weld of welds) {
      const [x, y] = project(nodes.get(weld.node)!);
      const label = weld.id + "  ·  " + weldPlace[weld.place];
      const w = label.length * 8.4 + 14;
      const spot = place(x, y, w, -Math.PI / 2);
      if (!spot) {
        unplaced++;
        continue;
      }
      const [bx, by] = spot;
      occupied.push([bx, by, w / 2, 13]);
      links.push([
        [x, y],
        [bx, by],
      ]);
      marks.push({ from: [x, y], at: [bx, by], w, label, weld });
    }
    const all = [...callouts, ...marks];
    obstacles.boxes = [...symbols, ...all.map((c) => box(c.at[0], c.at[1], c.w / 2, 13))];
    obstacles.leaders = all.map((c) => [c.from, c.at]);
    // Callouts may still have landed on a dimension. The dimension gives way.
    if (first) dimensions = dimensions.filter((d) => dimensionFits(d, obstacles, dimensions));
    else dimensions = placeDimensions(spans, project, axes, obstacles, longestFirst).placed;
    const drawn = new Set(dimensions.map((d) => d.span));
    const omitted = spans.filter((s) => !drawn.has(s));
    const cost = omitted.length * 2000 + (hits + unclear) * 300 + (1 - share) * 600 + effort * 0.4;
    return { project, segs, origin, callouts, marks, unplaced, hits, unclear, dimensions, omitted, cost };
  };
  const plain = attempt(1, false, false);
  let best = plain;
  for (const share of [1, 0.88, 0.76, 0.66]) {
    for (const first of [true, false])
      for (const longestFirst of [false, true]) {
        const next = attempt(share, first, longestFirst);
        if (next.unplaced <= plain.unplaced && next.hits <= plain.hits && next.cost < best.cost) best = next;
      }
    // Shrink the pipe only while something is missing or hard to follow.
    if (!best.omitted.length && !best.hits && !best.unclear) break;
  }
  return best;
}

/** Schematic centreline projection. All lengths and elevations come from model coordinates, never the view. */
export function lineDrawing(scope: LineSchedule, info: SheetInfo, page = 0, flip = false) {
  const pages = Math.ceil(scope.rows.length / rowsPerSheet);
  if (!Number.isInteger(page) || page < 0 || page >= pages) throw Error("No runs on this sheet.");
  const rows = scope.rows.slice(page * rowsPerSheet, (page + 1) * rowsPerSheet);
  const nodes = new Map<number, EndPoint>();
  for (const row of rows)
    for (const n of [row.from, row.to]) {
      if (!n.position?.every(Number.isFinite)) throw Error("Missing coordinates for N" + n.id);
      nodes.set(n.id, n);
    }
  const points = [...nodes.values()].map((n) => raw(n.position!, flip));
  const bounds = [0, 1].map((d) => [Math.min(...points.map((p) => p[d])), Math.max(...points.map((p) => p[d]))]);
  const fit = Math.min(
    668 / Math.max(0.001, bounds[0][1] - bounds[0][0]),
    400 / Math.max(0.001, bounds[1][1] - bounds[1][0]),
  );
  const welds = info.welds?.filter((w) => nodes.has(w.node)) ?? [];
  const spans = dimensionSpans(rows, scope.rows, info.breaks);
  const { project, segs, origin, callouts, marks, unplaced, dimensions, omitted } = arrange(
    rows,
    nodes,
    welds,
    info.breaks ?? [],
    spans,
    fit,
    bounds,
    flip,
  );
  const spec = rows[0].lineSpec;
  const subtitle = scope.rows.every((e) => e.lineSpec?.number === spec?.number)
    ? [spec?.service, spec?.pipingClass].filter(Boolean).join("   /   ")
    : "";
  const title = info.title + (info.spool ? "   /   " + info.spool : "");
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 800" width="1240" height="800" font-family="Arial,sans-serif" role="img"><title>${escape(title)} · centreline review</title>`,
    rect(0, 0, 1240, 800, "white"),
    rect(18, 18, 1204, 764, "white", ink),
    rect(18, 18, 1204, 7, teal),
    txt(
      40,
      52,
      "STABILEO   /   PIPING                                      " +
        (info.spool ? "SPOOL PLAN" : "LINE ISOMETRIC"),
      14,
      teal,
      700,
    ),
    txt(40, 91, shorten(title, 37), 32, ink, 700),
    txt(40, 116, shorten(subtitle || info.project, 83), 16, grey),
    txt(
      1198,
      54,
      "SHEET   " + (page + 1) + " / " + pages + "     ·     REV   " + shorten(info.revision || "—", 24),
      15,
      grey,
      700,
      "end",
    ),
    txt(1198, 91, shorten(info.project, 45), 19, ink, 700, "end"),
    txt(1198, 116, "PLANNING ONLY    /    NOT FOR FABRICATION", 13, gold, 700, "end"),
    path([18, 136], [1222, 136], ink, 1),
    path([840, 136], [840, 681], ink, 1),
    rect(841, 137, 380, 37, "#edf4f6"),
  ];
  for (const [i, h] of ["Run", "From → To", "DN", "C–C mm", "To EL m"].entries())
    out.push(txt([854, 906, 1035, 1118, 1205][i], 161, h, 13, grey, 700, i < 2 ? "start" : "end"));
  rows.forEach((r, i) => {
    const y = 197 + i * 33;
    if (i % 2) out.push(rect(841, y - 21, 380, 33, "#f6f9fa"));
    for (const [j, v] of [
      "E" + r.id,
      "N" + r.from.id + " → N" + r.to.id,
      String(r.dn || "—"),
      mm(r.lengthM),
      r.to.position![2].toFixed(3),
    ].entries())
      out.push(
        txt(
          [854, 906, 1035, 1118, 1205][j],
          y,
          v,
          v.length > 11 ? 11 : 14,
          j ? ink : teal,
          j ? 500 : 700,
          j < 2 ? "start" : "end",
        ),
      );
  });
  for (const [i, label] of ["X", "Y", "Z"].entries()) {
    const v: Vec3 = [0, 0, 0];
    v[i] = 1;
    const [dx, dy] = raw(v, flip);
    out.push(
      path(origin, [origin[0] + dx * 34, origin[1] + dy * 34], grey, 1.6),
      txt(origin[0] + dx * 47, origin[1] + 5 + dy * 47, label, 13, grey, 700, "middle"),
    );
  }
  for (const { a, b, r } of segs)
    out.push(path(a, b, "white", 12), path(a, b, r.kind === "Pipe" || r.kind === "Bend chord" ? teal : gold, 7));
  const interactive: string[] = [];
  for (const n of nodes.values()) {
    const [x, y] = project(n);
    interactive.push(
      `<circle data-node="${n.id}" cx="${x}" cy="${y}" r="10" fill="transparent"><title>N${n.id}</title></circle>`,
    );
    if (n.support) out.push(`<path d="M${x} ${y + 3} l-7 12 h14 z" fill="${ink}"/>`);
    out.push(`<circle cx="${x}" cy="${y}" r="4" fill="white" stroke="${ink}" stroke-width="2"/>`);
    const here = welds.filter((w) => w.node === n.id);
    if (here.some((w) => w.place === "field"))
      out.push(`<path d="M${x} ${y - 9} l9 9 l-9 9 l-9 -9 z" fill="none" stroke="${violet}" stroke-width="2.5"/>`);
    if (here.some((w) => w.place === "shop")) out.push(`<circle cx="${x}" cy="${y}" r="5" fill="${violet}"/>`);
    if (info.breaks?.includes(n.id)) {
      out.push(
        `<circle cx="${x}" cy="${y}" r="10" fill="none" stroke="${gold}" stroke-width="2.5"/>`,
        txt(x, y - 16, "N" + n.id, 14, gold, 700, "middle"),
      );
    }
  }
  for (const c of [...callouts, ...marks])
    out.push(path(c.from, c.at, c.weld ? violet : "#7c939c", 1.2));
  for (const d of dimensions) out.push(dimension(d));
  for (const { at: [bx, by], w, label } of callouts)
    out.push(
      rect(bx - w / 2, by - 13, w, 26, "#f1f8f8", "#b4ced1", 4),
      txt(bx, by + 5, label, 14, ink, 700, "middle"),
    );
  for (const { at: [bx, by], w, label, weld } of marks)
    out.push(
      `<g data-weld="${escape(weld!.id)}">`,
      rect(bx - w / 2, by - 13, w, 26, "#f7f2fc", violet, 13),
      txt(bx, by + 5, label, 14, violet, 700, "middle"),
      "</g>",
    );
  if (welds.length)
    out.push(
      txt(
        39,
        742,
        "Welds from the entered register:  ●  Shop    ◇  Field" +
          (unplaced ? "    ·    " + unplaced + " callouts do not fit, see register" : ""),
        12,
        violet,
        700,
      ),
    );
  if (info.nozzles?.length) out.push(txt(855, 656, shorten(info.nozzles.join("    ·    "), 45), 14, teal, 700));
  if (info.check) out.push(txt(1204, 726, "Operating · " + info.check, 12, gold, 600, "end"));
  if (info.designCheck) out.push(txt(1204, 740, "Design · " + info.designCheck, 12, gold, 600, "end"));
  out.push(
    path([18, 681], [1222, 681], ink, 1),
    txt(
      39,
      700,
      "●   Node      ▲   Support      ○   Manual split        /        Run dimensions in mm, node to node",
      14,
      ink,
      600,
    ),
    txt(
      39,
      715,
      "Schematic projection. Elevations at pipe centreline. Bend tangents and joint allowances are not deducted.",
      12,
      grey,
    ),
    txt(39, 729, dimensionNote(spans, omitted, rows.some((r) => r.kind === "Bend chord")), 12, blue, 600),
    txt(
      1204,
      707,
      "SCOPE    " + scope.rows.length + " runs    /    " + scope.pipeLengthM.toFixed(3) + " m pipe",
      16,
      teal,
      700,
      "end",
    ),
    txt(853, 707, scope.gaps + " gaps · " + info.warningCount + " import warnings", 13, grey, 600, "end"),
    rect(19, 745, 1202, 36, "#edf4f6"),
    txt(39, 768, "MODEL    " + info.networkSha256, 13, grey, 500),
    txt(1204, 768, "DO NOT SCALE", 13, ink, 700, "end"),
    ...(info.draft ? [txt(926, 768, "UNSAVED PLAN", 13, gold, 700, "middle")] : []),
    ...interactive,
    "</svg>",
  );
  return out.join("");
}
