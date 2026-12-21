import type { TapSite } from "./pipe-taps.ts";
import type { Vec3 } from "./types.ts";

export type Project = (p: Vec3) => number[];

// Under a perspective projection the screen midpoint need not be the
// physical midpoint. Fit the 1D projective map from three known stations.
export function tapProjection(site: TapSite, project: Project) {
  const { min, max, position } = site;
  if (!(max > min)) return;
  const [x, y] = project(position(min)),
    [u, v] = project(position(max));
  const dx = u - x,
    dy = v - y,
    length = Math.hypot(dx, dy);
  if (!(length >= 10)) return;
  const along = (i: number, j: number) => ((i - x) * dx + (j - y) * dy) / (length * length);
  const [mx, my] = project(position((min + max) / 2));
  const mid = along(mx, my);
  if (!(mid > 0 && mid < 1)) return;
  const k = (2 * mid - 1) / (1 - mid);
  const station = (i: number, j: number) => {
    const s = Math.min(1, Math.max(0, along(i, j)));
    return min + ((max - min) * s) / (1 + k * (1 - s));
  };
  const distance = (i: number, j: number) => {
    const s = Math.min(1, Math.max(0, along(i, j)));
    return Math.hypot(i - x - s * dx, j - y - s * dy);
  };
  return { site, x, y, dx, dy, length, station, distance };
}

type View = NonNullable<ReturnType<typeof tapProjection>>;
export function nearestTap(views: View[], x: number, y: number) {
  let nearest: View | undefined,
    best = Infinity,
    second = Infinity;
  for (const v of views) {
    const d = v.distance(x, y);
    if (d > 10) continue;
    if (d < best) {
      second = best;
      best = d;
      nearest = v;
    } else second = Math.min(second, d);
  }
  if (!nearest) return;
  if (second - best < 2) return "ambiguous";
  return { site: nearest.site, at: nearest.station(x, y) };
}
export function snapTap(site: TapSite, at: number, pitch: number) {
  return Math.max(site.min, Math.min(site.max, Math.round(Math.round(at / pitch) * pitch * 1000) / 1000));
}
