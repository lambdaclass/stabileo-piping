import type { PipingNode, StressModelData, Vec3 } from './types.ts';

export const modeScope =
  'Rigid pipe circuit, all bearings and gap directions engaged, friction ignored. Open contacts and internal flexibility can allow further movement.';
const axes: Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const unit = (a: number[]) => a.map((x) => x / Math.hypot(...a));
const labels = ['X', 'Y', 'Z', 'Rx', 'Ry', 'Rz'];

// Use a supported point as the rotation centre. Scale distances to keep the
// rank test independent of model units and of distance from the global origin.
export function restraintModes(
  points: PipingNode[],
  neighbours: Map<number, number[]>,
  byId: Map<number, PipingNode>,
  data?: StressModelData,
) {
  if (Array.isArray(data?.nodeLinks) && data.nodeLinks.length)
    return { reason: 'Node links can couple pipe circuits.' };
  if (points.length < 2) return { reason: 'Isolated point.' };
  const origin = points.find((n) => n.support?.kind && n.support.kind !== 'free') ?? points[0];
  const offsets = points.map((n) => n.position.map((x, i) => x - origin.position[i]));
  const length = offsets.reduce((max, r) => Math.max(max, Math.hypot(...r)), 0);
  if (!Number.isFinite(length) || length === 0) return { reason: 'Invalid circuit dimensions.' };
  const basis: number[][] = [];
  // Modified Gram-Schmidt with reorthogonalization, at most six basis rows.
  function add(row: number[]) {
    for (let pass = 0; pass < 2; pass++)
      for (const b of basis) {
        const projection = dot(row, b);
        row = row.map((x, i) => x - projection * b[i]);
      }
    if (Math.hypot(...row) > 1e-10) basis.push(unit(row));
  }
  const fixed = data?.fixedDofs as Record<number, boolean[]> | undefined;
  const stops = data?.guideStops as Record<number, number> | undefined;
  for (const [i, n] of points.entries()) {
    const s = n.support;
    if (!s || s.kind === 'free') continue;
    const [x, y, z] = offsets[i].map((v) => v / length);
    // d · (translation + rotation × r) = 0
    const hold = ([a, b, c]: Vec3) => add([a, b, c, y * c - z * b, z * a - x * c, x * b - y * a]);
    if (s.kind === 'anchor' || s.kind === 'flexible') {
      for (const [j, d] of axes.entries()) {
        if (s.kind === 'anchor' || s.kTransKnM[j] > 0 || fixed?.[n.id]?.[j]) hold(d);
        if (s.kind === 'anchor' || s.kRotKnmRad[j] > 0 || fixed?.[n.id]?.[j + 3]) add([0, 0, 0, ...d]);
      }
    } else if (s.kind === 'spring' || s.kind === 'rest') hold(axes[2]);
    else if (s.kind === 'guide' || s.kind === 'lineStop') {
      if (s.kind === 'guide' && stops?.[n.id] != null) {
        axes.forEach(hold);
        continue;
      }
      // On a straight run the axis is independent of element ordering.
      const directions = neighbours
        .get(n.id)!
        .map((id) => unit(byId.get(id)!.position.map((v, j) => v - n.position[j])));
      const run = directions[0];
      if (!run || directions.some((d) => !(Math.abs(dot(d, run)) > 1 - 1e-12)))
        return { reason: 'Check the local restraint axis at N' + n.id + ' on a turn or branch.' };
      if (Math.abs(run[2]) > 0.95) {
        if (s.kind === 'guide') {
          hold(axes[0]);
          hold(axes[1]);
        } else hold(axes[2]);
      } else {
        hold(axes[2]);
        const [a, b] = unit(run.slice(0, 2));
        hold(s.kind === 'guide' ? [-b, a, 0] : [a, b, 0]);
      }
    } else return { reason: 'Unknown restraint at N' + n.id + '.' };
  }
  const free = labels.filter((_, j) => basis.every((b) => Math.abs(b[j]) < 1e-10));
  return { origin: origin.id, free, coupled: 6 - basis.length - free.length, count: 6 - basis.length };
}
