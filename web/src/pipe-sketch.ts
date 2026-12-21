import type { Vec3 } from "./types.ts";

export type LegAxis = "X" | "Y" | "Z";
export type SketchLeg = { axis: LegAxis; distance: number; grade: number };
export const axisIndex = (axis: LegAxis) => "XYZ".indexOf(axis);
const clean = (v: number) => Math.round(v * 1e9) / 1e9;
export const validLength = (n: number) => Number.isFinite(n) && Math.abs(n) >= 1e-6 && Math.abs(n) <= 1e6;

// Distance is signed in plant axes. A positive grade always rises along the
// direction of drawing, including a run going towards -X or -Y.
export function sketchPoint(origin: Vec3, leg: SketchLeg): Vec3 {
  const { axis, distance, grade } = leg;
  if (axisIndex(axis) < 0 || !validLength(distance))
    throw Error("Enter a signed length of 0.000001 to 1000000 m.");
  if (!Number.isFinite(grade) || Math.abs(grade) > 20 || (axis === "Z" && grade !== 0))
    throw Error("Use a grade between −20% and 20% on horizontal runs only.");
  const next: Vec3 = [...origin];
  next[axisIndex(axis)] = clean(next[axisIndex(axis)] + distance);
  if (grade) next[2] = clean(next[2] + (Math.abs(distance) * grade) / 100);
  return next;
}

export function sketchPoints(start: Vec3, legs: SketchLeg[]) {
  const out = [start];
  for (const leg of legs) out.push(sketchPoint(out.at(-1)!, leg));
  return out;
}

export function segmentAxis(a: Vec3, b: Vec3): LegAxis {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    dz = b[2] - a[2];
  if (dx !== 0 && dy !== 0) throw Error("Choose a point on X, Y or Z. Add a corner first.");
  const plan = Math.hypot(dx, dy);
  if (plan > 0 && Math.abs(dz) > plan * 0.2 + 1e-9)
    throw Error("Use a separate vertical leg for grades above 20%.");
  if (!plan && !dz) throw Error("A run needs two distinct points.");
  return dx !== 0 ? "X" : dy !== 0 ? "Y" : "Z";
}

// Use the projected axis as a ruler. Perspective projection is nonlinear, so
// use samples at one and two metres to invert the perspective mapping.
export function cursorLeg(
  origin: Vec3,
  axis: LegAxis,
  grade: number,
  step: number,
  project: (p: Vec3) => number[],
  x: number,
  y: number,
): SketchLeg | undefined {
  if (!validLength(step) || step < 0 || !Number.isFinite(grade) || Math.abs(grade) > 20) return;
  const [ox, oy] = project(origin);
  let winner: { leg: SketchLeg; error: number } | undefined;
  for (const sign of [1, -1]) {
    const leg = { axis, distance: sign, grade: axis === "Z" ? 0 : grade };
    const [u, v] = project(sketchPoint(origin, leg));
    const dx = u - ox,
      dy = v - oy,
      scale = dx * dx + dy * dy;
    if (scale < 0.001) continue;
    const d = ((x - ox) * dx + (y - oy) * dy) / scale;
    if (d <= 0) continue;
    const [endX, endY] = project(sketchPoint(origin, { ...leg, distance: 2 * sign }));
    const twice = ((endX - ox) * dx + (endY - oy) * dy) / scale;
    // Screen coordinate at t metres is t*(1+k)/(1+k*t).
    const k = (2 - twice) / (2 * (twice - 1));
    const distance = sign * Math.round(d / (1 + k - k * d) / step) * step;
    if (!validLength(distance) || sign * distance <= 0) continue;
    leg.distance = clean(distance);
    const [px, py] = project(sketchPoint(origin, leg));
    const error = Math.hypot(px - x, py - y);
    if (!winner || error < winner.error) winner = { leg, error };
  }
  return winner?.leg;
}
