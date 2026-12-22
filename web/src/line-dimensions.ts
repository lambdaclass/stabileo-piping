import type { EndPoint, ScheduleRow } from "./line-schedule.ts";
import type { Vec3 } from "./types.ts";

export type Point = [number, number];
/** Convex outline in sheet units. Two points make a segment. */
export type Shape = Point[];

/** A straight distance between two nodes, always measured in model coordinates. */
export type Span = {
  from: EndPoint;
  to: EndPoint;
  runs: number[];
  lengthM?: number;
  /** "part" lies between splits or branches inside a longer straight leg. */
  kind: "leg" | "part";
  /** The same straight leg carries on in a run that is on another sheet. */
  continues: boolean;
  /** Spans of one leg share this number. */
  leg: number;
};

export type Dimension = {
  span: Span;
  label: string;
  extensions: [Point, Point][];
  line: [Point, Point];
  arrows: Point[][];
  text: Point;
  angle: number;
  box: Shape;
};

export type Obstacles = {
  /** Pipe centrelines. */
  pipes: [Point, Point][];
  /** Node symbols, labels and compass. No dimension ink may touch them. */
  boxes: Shape[];
  /** Callout leaders. Lines may cross them, dimension text may not. */
  leaders: [Point, Point][];
  /** Sheet area as left, top, right, bottom. */
  panel: [number, number, number, number];
};

const FONT = 14;
const START = 14; // extension line starts clear of the node and weld symbols
const OVERRUN = 5;

/** Same figures as the run table: millimetres, at most two decimals. */
export const millimetres = (m: number) => String(+(m * 1000).toFixed(2));
export const spanName = (s: Span) => "N" + s.from.id + "–N" + s.to.id;

export const box = (x: number, y: number, halfW: number, halfH: number): Shape => [
  [x - halfW, y - halfH],
  [x + halfW, y - halfH],
  [x + halfW, y + halfH],
  [x - halfW, y + halfH],
];

/** Whether two convex outlines come within `gap`, by separating axes. Near corners it errs towards touching. */
export function touches(a: Shape, b: Shape, gap = 0): boolean {
  // Most pairs on a sheet are far apart, so try the sheet axes first.
  for (const k of [0, 1]) {
    let a0 = Infinity,
      a1 = -Infinity,
      b0 = Infinity,
      b1 = -Infinity;
    for (const p of a) {
      if (p[k] < a0) a0 = p[k];
      if (p[k] > a1) a1 = p[k];
    }
    for (const p of b) {
      if (p[k] < b0) b0 = p[k];
      if (p[k] > b1) b1 = p[k];
    }
    if (a0 - b1 > gap + 1e-9 || b0 - a1 > gap + 1e-9) return false;
  }
  for (const s of [a, b])
    for (let i = 0; i < s.length; i++) {
      const [p, q] = [s[i], s[(i + 1) % s.length]];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (l < 1e-9) continue;
      const ux = (q[0] - p[0]) / l,
        uy = (q[1] - p[1]) / l;
      for (const [nx, ny] of [
        [ux, uy],
        [-uy, ux],
      ]) {
        let a0 = Infinity,
          a1 = -Infinity,
          b0 = Infinity,
          b1 = -Infinity;
        for (const [x, y] of a) {
          const d = x * nx + y * ny;
          a0 = Math.min(a0, d);
          a1 = Math.max(a1, d);
        }
        for (const [x, y] of b) {
          const d = x * nx + y * ny;
          b0 = Math.min(b0, d);
          b1 = Math.max(b1, d);
        }
        if (a0 - b1 > gap + 1e-9 || b0 - a1 > gap + 1e-9) return false;
      }
    }
  return true;
}

/**
 * Straight legs among the runs on this sheet, plus the parts between splits and
 * branches. `all` is the whole drawing scope, so a leg cut by paging is marked.
 * Recorded bend chords are not straight pipe and never enter a leg.
 */
export function dimensionSpans(rows: ScheduleRow[], all: ScheduleRow[], breaks: number[] = []): Span[] {
  const unit = (r: ScheduleRow, from: number): Vec3 | undefined => {
    const [a, b] = r.from.id === from ? [r.from, r.to] : [r.to, r.from];
    if (!a.position || !b.position) return;
    const v = b.position.map((c, i) => c - a.position![i]) as Vec3;
    const l = Math.hypot(...v);
    return l > 1e-9 && Number.isFinite(l) ? (v.map((c) => c / l) as Vec3) : undefined;
  };
  const straight = all.filter((r) => r.kind !== "Bend chord");
  const incident = new Map<number, ScheduleRow[]>();
  for (const r of straight)
    for (const n of new Set([r.from.id, r.to.id])) {
      const list = incident.get(n);
      if (list) list.push(r);
      else incident.set(n, [r]);
    }
  const degree = new Map<number, number>();
  for (const r of all) for (const n of [r.from.id, r.to.id]) degree.set(n, (degree.get(n) ?? 0) + 1);
  // The only run leaving `node` directly opposite to `r`. Two candidates are
  // overlapping pipe, where a through dimension would be a guess.
  const onward = (r: ScheduleRow, node: number) => {
    const u = unit(r, node);
    if (!u) return;
    const next = incident.get(node)!.filter((o) => {
      const v = o !== r && unit(o, node);
      return v && Math.hypot(u[0] + v[0], u[1] + v[1], u[2] + v[2]) < 1e-5;
    });
    return next.length === 1 ? next[0] : undefined;
  };
  const here = new Set(rows);
  const seen = new Set<ScheduleRow>();
  const spans: Span[] = [];
  let leg = 0;
  for (const seed of rows) {
    if (seen.has(seed) || seed.kind === "Bend chord") continue;
    seen.add(seed);
    const chain = [seed],
      nodes = [seed.from, seed.to];
    const cut = [false, false];
    for (const side of [0, 1])
      for (;;) {
        const end = side ? nodes.length - 1 : 0;
        const run = side ? chain[chain.length - 1] : chain[0];
        const next = onward(run, nodes[end].id);
        if (!next || seen.has(next) || onward(next, nodes[end].id) !== run) break;
        if (!here.has(next)) {
          cut[side] = true;
          break;
        }
        seen.add(next);
        const far = next.from.id === nodes[end].id ? next.to : next.from;
        if (side) {
          chain.push(next);
          nodes.push(far);
        } else {
          chain.unshift(next);
          nodes.unshift(far);
        }
      }
    const span = (i: number, j: number, kind: Span["kind"]): Span => {
      const [a, b] = [nodes[i], nodes[j]];
      const lengthM = Math.hypot(...a.position!.map((c, k) => c - b.position![k]));
      const sum = chain.slice(i, j).reduce((s, r) => s + (r.lengthM ?? NaN), 0);
      return {
        from: a,
        to: b,
        runs: chain.slice(i, j).map((r) => r.id),
        // Never print a figure that disagrees with the run table.
        lengthM: lengthM > 0 && Math.abs(sum - lengthM) < 5e-6 ? lengthM : undefined,
        kind,
        continues: kind === "leg" && (cut[0] || cut[1]),
        leg,
      };
    };
    const last = nodes.length - 1;
    const stops = nodes
      .map((_, i) => i)
      .filter((i) => !i || i === last || breaks.includes(nodes[i].id) || degree.get(nodes[i].id)! > 2);
    if (stops.length > 2) for (let i = 1; i < stops.length; i++) spans.push(span(stops[i - 1], stops[i], "part"));
    spans.push(span(0, last, "leg"));
    leg++;
  }
  return spans;
}

const at = (p: Point, d: Point, t: number): Point => [p[0] + d[0] * t, p[1] + d[1] * t];

function draw(span: Span, a: Point, b: Point, dir: Point, offset: number, shift: number): Dimension {
  const label = millimetres(span.lengthM!) + (span.continues ? "  PART" : "");
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const u: Point = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  const p = at(a, dir, offset),
    q = at(b, dir, offset);
  const half = label.length * 4.1 + 4;
  // Short spans carry their text on an extended line, with arrows from outside.
  const outside = l < 2 * half + 26;
  const middle = outside ? (shift < 0 ? -24 - half : l + 24 + half) : l / 2 + shift * (l / 2 - half - 13);
  const text = at(p, u, middle);
  const line: [Point, Point] = outside
    ? [at(p, u, shift < 0 ? -24 : -18), at(q, u, shift < 0 ? 18 : 24)]
    : [p, q];
  let angle = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
  if (angle > 90 - 1e-6) angle -= 180;
  else if (angle < -90 - 1e-6) angle += 180;
  const n: Point = [-u[1], u[0]];
  const head = (tip: Point, s: number): Point[] => [tip, at(at(tip, u, s * 10), n, 3), at(at(tip, u, s * 10), n, -3)];
  const corner = (s: number, t: number) => at(at(text, u, s * half), n, t * (FONT / 2 + 1));
  return {
    span,
    label,
    extensions: [
      [at(a, dir, START), at(a, dir, offset + OVERRUN)],
      [at(b, dir, START), at(b, dir, offset + OVERRUN)],
    ],
    line,
    arrows: outside ? [head(p, -1), head(q, 1)] : [head(p, 1), head(q, -1)],
    text,
    angle,
    box: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
  };
}

const inside = (points: Point[], [l, t, r, b]: Obstacles["panel"]) =>
  points.every(([x, y]) => x >= l && x <= r && y >= t && y <= b);
const sameLeg = (a: Dimension, b: Dimension) => a.span.leg === b.span.leg;

/** The line without its last 2 units at each end. */
const trimmed = ([p, q]: [Point, Point]): Shape => {
  const t = Math.min(0.4, 2 / (Math.hypot(q[0] - p[0], q[1] - p[1]) || 1));
  return [
    [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t],
    [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t],
  ];
};

/** Hard rules: nothing unreadable, clipped, or drawn over pipe or another label. */
export function dimensionFits(d: Dimension, obstacles: Obstacles, others: Dimension[] = []): boolean {
  const { pipes, boxes, leaders, panel } = obstacles;
  const lines = [d.line, ...d.extensions];
  if (!inside([...d.box, ...lines.flat()], panel)) return false;
  if (boxes.some((b) => touches(d.box, b, 4) || lines.some((l) => touches(l, b, 1)))) return false;
  if (pipes.some((p) => touches(d.box, p, 8) || touches(d.line, p, 9) || d.extensions.some((l) => touches(l, p, 5))))
    return false;
  if (leaders.some((l) => touches(d.box, l, 2))) return false;
  // Its own extension lines may only meet the text of a short, outside label.
  if (d.extensions.some((l) => touches(d.box, l, 2))) return false;
  return others.every((o) => {
    if (o === d) return true;
    const ink = [o.line, ...o.extensions];
    if (touches(d.box, o.box, 4) || ink.some((l) => touches(d.box, l, 2))) return false;
    if (lines.some((l) => touches(l, o.box, 2))) return false;
    // At a corner two legs share a node, so an arrow may rest on the other
    // leg's extension line. Crossing or running along it is not allowed.
    const d0 = trimmed(d.line),
      o0 = trimmed(o.line);
    if (!sameLeg(d, o) && (o.extensions.some((l) => touches(d0, l)) || d.extensions.some((l) => touches(l, o0))))
      return false;
    // Dimensions chained along one leg meet end to end.
    return !touches(d0, o0, sameLeg(d, o) ? 1 : 12);
  });
}

/**
 * Offsets each span along a projected model axis, nearest clear position first.
 * Parts of one leg try to share a level, and the overall leg goes outside them.
 */
export function placeDimensions(
  spans: Span[],
  project: (n: EndPoint) => Point,
  axes: Point[],
  obstacles: Obstacles,
  longestFirst = false,
): { placed: Dimension[]; omitted: Span[] } {
  const placed: Dimension[] = [];
  const omitted: Span[] = [];
  const directions = axes.flatMap(([x, y]): Point[] => [
    [x, y],
    [-x, -y],
  ]);
  const side = new Map<number, Point>();
  const attempt = (group: Span[]): boolean => {
    let best = Infinity,
      choice: Dimension[] | undefined,
      chosen: Point | undefined;
    const before = side.get(group[0].leg);
    for (const dir of directions)
      for (let offset = 30; offset <= 190; offset += 10) {
        if (offset >= best) break;
        const row: Dimension[] = [];
        let cost = offset + (before && before !== dir ? 150 : 0);
        for (const span of group) {
          const a = project(span.from),
            b = project(span.to);
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const sine = l ? Math.abs((b[0] - a[0]) * dir[1] - (b[1] - a[1]) * dir[0]) / l : 0;
          // Seen end-on, or offset nearly along itself: it cannot be read.
          if (l < 9 || sine < 0.4) break;
          const d = [0, 0.5, -0.5, 1, -1]
            .map((shift) => draw(span, a, b, dir, offset, shift))
            .find((d) => dimensionFits(d, obstacles, [...placed, ...row]));
          if (!d) break;
          row.push(d);
          for (const s of obstacles.leaders)
            cost += (touches(d.line, s) ? 14 : 0) + d.extensions.filter((e) => touches(e, s)).length * 14;
          for (const o of placed) cost += d.extensions.filter((e) => touches(e, o.line)).length * 20;
        }
        if (row.length === group.length && cost < best) {
          best = cost;
          choice = row;
          chosen = dir;
        }
      }
    if (!choice) return false;
    placed.push(...choice);
    side.set(group[0].leg, chosen!);
    return true;
  };
  const known = spans.filter((s) => s.lengthM !== undefined);
  omitted.push(...spans.filter((s) => s.lengthM === undefined));
  const legs = [...new Set(known.map((s) => s.leg))];
  if (longestFirst) {
    const size = (leg: number) => Math.max(...known.filter((s) => s.leg === leg).map((s) => s.lengthM!));
    legs.sort((a, b) => size(b) - size(a));
  }
  for (const leg of legs) {
    const own = known.filter((s) => s.leg === leg);
    const parts = own.filter((s) => s.kind === "part");
    if (parts.length && !attempt(parts)) for (const p of parts) if (!attempt([p])) omitted.push(p);
    for (const s of own) if (s.kind === "leg" && !attempt([s])) omitted.push(s);
  }
  return { placed, omitted };
}
