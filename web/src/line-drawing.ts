import type { LineSchedule, ScheduleSource, EndPoint } from "./line-schedule.ts";
import type { Vec3 } from "./types.ts";
import { textCell } from "./revision-quantities.ts";
import { weldPlace, type LineWeld } from "./line-weld.ts";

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
export function registerCsv(rows: string[][], info: SheetInfo) {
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
      .map((row, i) => [...row, ...(i ? fields : headings)].map((v) => textCell(String(v))).join(","))
      .join("\r\n") + "\r\n"
  );
}

const escape = (v: string) =>
  v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
const shorten = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const number = (n: number) => String(+n.toFixed(2));
const mm = (m?: number) => (m === undefined ? "—" : number(m * 1000));
type Point = [number, number];
const raw = ([x, y, z]: Vec3, flip: boolean): Point => [
  ((x - (flip ? -y : y)) * Math.sqrt(3)) / 2,
  (x + (flip ? -y : y)) * 0.5 - z,
];
const ink = "#152e42",
  teal = "#007b81",
  grey = "#536c7a",
  gold = "#bd6424",
  violet = "#6b3fa0";
const path = (a: Point, b: Point, color: string, w: number, dash = "") =>
  `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${dash}"/>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, border = "none", r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${border}"/>`;
const txt = (x: number, y: number, t: string, size = 14, color = ink, weight = 500, align = "start") =>
  `<text x="${x}" y="${y}" text-anchor="${align}" fill="${color}" font-size="${size}" font-weight="${weight}">${escape(t)}</text>`;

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
  const scale = Math.min(
    668 / Math.max(0.001, bounds[0][1] - bounds[0][0]),
    400 / Math.max(0.001, bounds[1][1] - bounds[1][0]),
  );
  const project = (n: EndPoint): Point => {
    const [x, y] = raw(n.position!, flip);
    return [
      425 + (x - (bounds[0][0] + bounds[0][1]) / 2) * scale,
      395 + (y - (bounds[1][0] + bounds[1][1]) / 2) * scale,
    ];
  };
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
  const segs = rows.map((r, i) => {
    const a = project(r.from),
      b = project(r.to);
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
    return { a, b, r };
  });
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
  const welds = info.welds?.filter((w) => nodes.has(w.node)) ?? [];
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
  // Test possible callouts against earlier labels, the compass and the pipe geometry.
  const occupied = [[origin[0], origin[1] - 7, 53, 55]];
  for (const n of nodes.values())
    if (info.breaks?.includes(n.id)) {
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
  const place = (x: number, y: number, w: number, angle: number): Point | undefined => {
    let best = Infinity,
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
        const hits = segs.some(({ a, b }) => crosses(a, b, u, v, w / 2 + 8, 22));
        const obscures =
          links.some(([a, b]) => crosses(a, b, u, v, w / 2 + 2, 15)) ||
          occupied.some(([px, py, pw, ph]) => crosses([x, y], [u, v], px, py, pw + 2, ph + 2));
        const score = d + Math.abs(Math.sin(theta - angle)) * 15 + (hits ? 500 : 0) + (obscures ? 180 : 0);
        if (score < best) {
          best = score;
          bx = u;
          by = v;
        }
      }
    return best < Infinity ? [bx, by] : undefined;
  };
  const behindLabels = out.length;
  const leaders: string[] = [];
  for (const { a, b, r } of segs) {
    const x = (a[0] + b[0]) / 2,
      y = (a[1] + b[1]) / 2;
    const label = "E" + r.id + "  ·  " + mm(r.lengthM);
    const w = Math.max(86, label.length * 7.4 + 14);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
    const [bx, by] = place(x, y, w, angle) ?? [x, y];
    occupied.push([bx, by, w / 2, 13]);
    links.push([
      [x, y],
      [bx, by],
    ]);
    leaders.push(path([x, y], [bx, by], "#7c939c", 1.2));
    out.push(
      rect(bx - w / 2, by - 13, w, 26, "#f1f8f8", "#b4ced1", 4),
      txt(bx, by + 5, label, 14, ink, 700, "middle"),
    );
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
    leaders.push(path([x, y], [bx, by], violet, 1.2));
    out.push(
      `<g data-weld="${escape(weld.id)}">`,
      rect(bx - w / 2, by - 13, w, 26, "#f7f2fc", violet, 13),
      txt(bx, by + 5, label, 14, violet, 700, "middle"),
      "</g>",
    );
  }
  out.splice(behindLabels, 0, ...leaders);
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
      706,
      "●   Node      ▲   Support      ○   Manual split        /        Run dimensions in mm, node to node",
      15,
      ink,
      600,
    ),
    txt(
      39,
      729,
      "Schematic projection. Elevations at pipe centreline. Bend tangents and joint allowances are not deducted.",
      14,
      grey,
    ),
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
