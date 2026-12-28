import type { Vec3 } from "./types.ts";

/** Right-handed plant frame. Positions and displacements are in metres, axes are unit vectors. */
export type WorkPlane = { origin: Vec3; u: Vec3; v: Vec3; n: Vec3 };

function finite(p: Vec3): Vec3 {
  if (!Array.isArray(p) || p.length !== 3 ||
      !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2]))
    throw Error("Use three finite coordinates in metres.");
  return p;
}

function difference(a: Vec3, b: Vec3): Vec3 {
  return finite([a[0] - b[0], a[1] - b[1], a[2] - b[2]]);
}

function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function unit(a: Vec3): Vec3 {
  const length = Math.hypot(...a);
  if (!(length > 0) || !Number.isFinite(length)) throw Error("Cannot resolve the work plane direction.");
  return a.map(x => x === 0 ? 0 : x / length) as Vec3;
}

/** The third point sets the positive side of V. Its component along U is unrestricted. */
export function workPlane(origin: Vec3, alongU: Vec3, towardV: Vec3): WorkPlane {
  finite(origin);
  const a = difference(finite(alongU), origin);
  const b = difference(finite(towardV), origin);
  // Sketch distances resolve to 1 nm. Also account for floating-point spacing at large plant coordinates.
  const resolution = (p: Vec3) => Math.max(1e-9, ...p.map((x, i) =>
    4 * Number.EPSILON * Math.max(Math.abs(x), Math.abs(origin[i]))));
  const bLength = Math.hypot(...b);
  if (Math.hypot(...a) <= resolution(alongU) || bLength <= resolution(towardV))
    throw Error("Choose axis points distinct from the work plane origin.");
  const u = unit(a);
  const normal = cross(u, unit(b));
  const sine = Math.hypot(...normal);
  if (sine <= Math.sqrt(Number.EPSILON) || sine * bLength <= resolution(towardV))
    throw Error("Choose a third point away from the U axis. The points are collinear or too close to it.");
  // Rebuild N after V so cancellation in the first cross product cannot tilt it along U.
  const v = unit(cross(normal, u));
  return { origin: [...origin], u, v, n: unit(cross(u, v)) };
}

function checkFrame(frame: WorkPlane) {
  const { origin, u, v, n } = frame;
  finite(origin);
  for (const axis of [u, v, n])
    if (Math.abs(dot(finite(axis), axis) - 1) > 1e-12) throw Error("Expected unit work plane axes.");
  if (Math.abs(dot(u, v)) > 1e-12 || Math.hypot(...difference(cross(u, v), n)) > 1e-12)
    throw Error("Expected a right-handed orthonormal work plane.");
}

/** Plant vector to [dU, dV, dN], independent of the origin. */
export function toLocalVector(frame: WorkPlane, delta: Vec3): Vec3 {
  checkFrame(frame);
  finite(delta);
  return finite([dot(frame.u, delta), dot(frame.v, delta), dot(frame.n, delta)]);
}

/** Local vector to [dX, dY, dZ], independent of the origin. */
export function toPlantVector(frame: WorkPlane, delta: Vec3): Vec3 {
  checkFrame(frame);
  const [du, dv, dn] = finite(delta);
  return finite(frame.u.map((u, i) => du * u + dv * frame.v[i] + dn * frame.n[i]) as Vec3);
}

/** Plant position to local coordinates. N is the signed distance from the plane. */
export function toLocal(frame: WorkPlane, point: Vec3): Vec3 {
  return toLocalVector(frame, difference(finite(point), finite(frame.origin)));
}

export function toPlant(frame: WorkPlane, uvn: Vec3): Vec3 {
  const offset = toPlantVector(frame, uvn);
  return finite(frame.origin.map((x, i) => x + offset[i]) as Vec3);
}

/** Constrain the move itself. An off-plane start keeps its original normal coordinate. */
export function constrainDisplacement(frame: WorkPlane, delta: Vec3): Vec3 {
  const [du, dv, dn] = toLocalVector(frame, delta);
  const noise = 8 * Number.EPSILON * Math.max(...delta.map(Math.abs));
  if (Math.abs(dn) <= noise) return [...delta];
  if (Math.max(Math.abs(du), Math.abs(dv)) <= noise) return [0, 0, 0];
  return finite(delta.map((x, i) => x - dn * frame.n[i]) as Vec3);
}

/** Edit only one local coordinate (0 = U, 1 = V, 2 = N). Never round-trip the other fields. */
export function setLocalCoordinate(frame: WorkPlane, point: Vec3, axis: 0 | 1 | 2, value: number): Vec3 {
  if ((axis !== 0 && axis !== 1 && axis !== 2) || !Number.isFinite(value))
    throw Error("Choose U, V or N and enter a finite coordinate in metres.");
  const change = value - toLocal(frame, point)[axis];
  const direction = [frame.u, frame.v, frame.n][axis];
  // A repeated entry can differ from its projection by a few rounding units.
  const scale = Math.max(Math.abs(value), ...point.map((x, i) =>
    Math.abs(direction[i]) * Math.max(Math.abs(x), Math.abs(frame.origin[i]))));
  if (Math.abs(change) <= 4 * Number.EPSILON * scale) return [...point];
  return finite(point.map((x, i) => direction[i] === 0 ? x : x + change * direction[i]) as Vec3);
}
