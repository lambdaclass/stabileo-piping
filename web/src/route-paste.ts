import { editNumber } from "./edit-number.ts";
import type { Vec3 } from "./types.ts";

/** Compact readout only. Matching and saved coordinates use full precision. */
export function positionText(point: Vec3, raw = false) {
  const [x,y,z] = raw ? point : point.map(value => {
    const short = Number(value.toPrecision(15));
    return Math.abs(value - short) < 1e-9 ? short : value;
  });
  return `X ${x} · Y ${y} · Z ${z} m`;
}

/** A single chain of offsets only. Never discard From/To columns, infer
 * source units from the magnitude, or treat a blank component as zero. */
export function routeOffsets(text: string, decimal: string, units: string, vertical = "Z"): Vec3[] {
  if (decimal !== "." && decimal !== ",") throw Error("Choose a decimal separator.");
  if (units !== "m" && units !== "mm") throw Error("Choose metres or millimetres for the source offsets.");
  if (vertical !== "Z" && vertical !== "Y") throw Error("Choose the source vertical axis.");
  if (!text.trim()) throw Error("Paste three tab-separated columns of offsets.");
  if (text.length > 1_000_000) throw Error("Paste up to 1,000,000 characters.");
  const rows = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  // This dialog mounts every editable row. Keep the synchronous preview bounded.
  if (rows.length > 1000) throw Error("This editor supports up to 1,000 pasted elements per route.");
  return rows.map((row, i) => {
    const cells = row.split("\t");
    if (cells.length !== 3)
      throw Error(`Row ${i + 1} needs exactly ΔX, ΔY, ΔZ. Omit IDs, headers and other columns.`);
    const [x, y, z] = cells.map((cell, j) => {
      const value = cell.includes(decimal === "." ? "," : ".") ? undefined : editNumber(cell);
      const at = `Row ${i + 1}, Δ${"XYZ"[j]}`;
      if (value === undefined)
        throw Error(`${at} needs a number with a decimal ${decimal === "." ? "point" : "comma"}. Use 0 for no change. Omit thousands separators.`);
      const metres = units === "mm" ? value / 1000 : value;
      if (value !== 0 && metres === 0) throw Error(`${at} is too small to represent in metres.`);
      return metres;
    });
    const length = Math.hypot(x, y, z);
    if (!Number.isFinite(length) || length < 0.05)
      throw Error(`Row ${i + 1} needs a finite length of at least 50 mm.`);
    // Same right-handed Y-up rotation as piping-interop's CII import.
    // The start point is already in the model axes.
    return vertical === "Y" ? [x, z === 0 ? 0 : -z, y] : [x, y, z];
  });
}

export function routeStations(start: Vec3, legs: Vec3[]): Vec3[] {
  const points = [start];
  for (const d of legs) {
    const p = points.at(-1)!;
    points.push([p[0] + d[0], p[1] + d[1], p[2] + d[2]]);
  }
  return points;
}

/** Keep a manual rest only at an unambiguous and exactly matching station.
 * A moved, invalid or repeated station needs an explicit removal decision. */
export function matchRests(
  start: Vec3, oldLegs: Vec3[], rests: number[], legs: Vec3[],
  canRest: (current: Vec3, next?: Vec3) => boolean,
) {
  const before = routeStations(start, oldLegs);
  const after = routeStations(start, legs);
  const key = (p: Vec3) => p.join("/");
  function unique(points: Vec3[]) {
    const map = new Map<string, number>();
    points.forEach((p, i) => {
      const id = key(p);
      map.set(id, map.has(id) ? -1 : i);
    });
    return map;
  }
  const existing = unique(before), proposed = unique(after);
  const kept: number[] = [], removed: number[] = [];
  for (const index of rests) {
    const p = before[index];
    const target = proposed.get(key(p));
    if (p.every(Number.isFinite) && existing.get(key(p)) === index && target !== undefined &&
        target > 0 && target < legs.length && canRest(legs[target - 1], legs[target])) {
      kept.push(target);
    } else removed.push(index);
  }
  return { kept, removed };
}
