import { axisIndex, segmentAxis, type LegAxis } from "./pipe-sketch.ts";
import type { Vec3 } from "./types.ts";

export type RunSelection = { points: Vec3[]; run: number; axis: LegAxis };

export function offsetAxes(points: Vec3[], run: number) {
  const along = segmentAxis(points[run], points[run + 1]);
  return (["X", "Y", "Z"] as const).filter((axis) => axis !== along);
}

// Move only the selected span. A parallel approach can extend or shorten.
// At a fixed end or a different approach, insert a perpendicular connector.
// Build each preview from the original points so that dragging back to zero
// also removes any added corners. The normal router checks trims and ports.
export function offsetRun({ points, run, axis }: RunSelection, delta: number): RunSelection {
  if (!Number.isFinite(delta) || !offsetAxes(points, run).includes(axis))
    throw Error("Move perpendicular to the selected run.");
  if (delta === 0) return { points, run, axis };
  const j = axisIndex(axis);
  const shifted = (p: Vec3) => {
    const q: Vec3 = [...p];
    q[j] = Number((p[j] + delta).toFixed(9));
    return q;
  };
  const a = points[run],
    b = points[run + 1];
  const before = run > 0 && segmentAxis(points[run - 1], a) === axis;
  const after = run + 2 < points.length && segmentAxis(b, points[run + 2]) === axis;
  const left = points.slice(0, before ? run : run + 1);
  return {
    points: [...left, shifted(a), shifted(b), ...points.slice(run + (after ? 2 : 1))],
    run: left.length,
    axis,
  };
}
