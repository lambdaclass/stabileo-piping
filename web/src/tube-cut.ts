import { BufferGeometry, Float32BufferAttribute, Matrix4, Plane, Vector3 } from "three";

// Clip a convex polygon to the kept side of another box face.
function clip(points: Vector3[], p: Plane): Vector3[] {
  const out: Vector3[] = [];
  let a = points[points.length - 1], da = p.distanceToPoint(a);
  for (const b of points) {
    const db = p.distanceToPoint(b);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) out.push(a.clone().lerp(b, da / (da - db)));
    if (db >= 0) out.push(b);
    a = b;
    da = db;
  }
  return out;
}

/**
 * Cut faces only, matching cylX(outer, outer, x0, x1, seg, true) in a rigid frame.
 * Lengths in metres. Supply the known inner radius and inward world planes of a
 * SectionVolume. Returns world coordinates (batch with null frame) facing out.
 * insetM optionally slices a little deeper to avoid GPU clipping artifacts.
 */
export function tubeCut(
  frame: Matrix4, x0: number, x1: number, outer: number, inner: number,
  seg: number, planes: readonly Plane[], insetM = 0,
): BufferGeometry | undefined {
  if (!planes.length || ![x0, x1, outer, inner, insetM].every(Number.isFinite) ||
      x1 <= x0 || !(outer > inner && inner > 0) || insetM < 0 ||
      !Number.isInteger(seg) || seg < 3 || seg > 4096) return;

  // Reject an untouched or wholly discarded tube before constructing any sectors.
  const a = new Vector3(x0, 0, 0).applyMatrix4(frame);
  const b = new Vector3(x1, 0, 0).applyMatrix4(frame);
  const cuts: Plane[] = [];
  for (const p of planes) {
    const da = p.distanceToPoint(a), db = p.distanceToPoint(b);
    if (Math.max(da, db) <= -outer) return;
    if (Math.min(da, db) < outer) cuts.push(p);
  }
  if (!cuts.length) return;

  // Adjacent radial slices bound convex eight-corner prisms. Intersect them
  // separately so a cut can never bridge the bore, even parallel to the axis.
  const points: Vector3[] = [];
  for (let i = 0; i < seg; i++) {
    const theta = i * 2 * Math.PI / seg, y = -Math.sin(theta), z = Math.cos(theta);
    for (const r of [outer, inner]) {
      points.push(new Vector3(x0, r*y, r*z).applyMatrix4(frame), new Vector3(x1, r*y, r*z).applyMatrix4(frame));
    }
  }
  const xyz: number[] = [], normals: number[] = [];
  const u = new Vector3(), v = new Vector3(), centre = new Vector3(), cross = new Vector3();
  for (const p of cuts) {
    const outward = p.normal.clone().negate();
    const d = points.map(q => p.distanceToPoint(q));
    if (d.every(t => t <= 1e-10)) return;
    if (d.every(t => t >= -1e-10)) continue; // Tangency or an existing end face.
    // Intersect the inset plane itself. Translating an oblique polygon after
    // slicing would move one edge into the bore and another beyond the shell.
    for (let j = 0; j < d.length; j++) {
      const t = d[j] - insetM;
      d[j] = Math.abs(t) < 1e-10 ? 0 : t;
    }
    const axis = Math.abs(outward.x) < .9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.crossVectors(outward, axis).normalize();
    v.crossVectors(outward, u);
    for (let i = 0; i < points.length; i += 4) {
      // Bits 0, 1, 2 of j select end, radius, and angular slice.
      const index = (j: number) => (i + j) % points.length;
      let kept = false, touched = false;
      for (let j = 0; j < 8; j++) {
        if (d[index(j)] > 0) kept = true;
        else touched = true;
      }
      // When a plane lies on a radial seam, only the kept sector owns the face.
      if (!kept || !touched) continue;
      let polygon: Vector3[] = [];
      for (let j = 0; j < 8; j++) {
        const k = index(j);
        if (d[k] === 0) polygon.push(points[k]);
        for (let bit = 1; bit <= 4; bit *= 2) if (!(j & bit)) {
          const l = index(j | bit);
          if (d[k] * d[l] < 0) polygon.push(points[k].clone().lerp(points[l], d[k] / (d[k] - d[l])));
        }
      }
      if (polygon.length < 3) continue;
      centre.set(0, 0, 0);
      for (const q of polygon) centre.add(q);
      centre.multiplyScalar(1 / polygon.length);
      const angle = (q: Vector3) => Math.atan2(q.dot(v) - centre.dot(v), q.dot(u) - centre.dot(u));
      polygon.sort((a, b) => angle(a) - angle(b));
      for (const other of cuts) {
        if (other !== p) polygon = clip(polygon, other);
        if (polygon.length < 3) break;
      }
      for (let j = 2; j < polygon.length; j++) {
        const a = polygon[0], b = polygon[j - 1], c = polygon[j];
        if (cross.crossVectors(b.clone().sub(a), c.clone().sub(a)).dot(outward) <= 1e-20) continue;
        for (const q of [a, b, c]) {
          xyz.push(q.x, q.y, q.z);
          normals.push(outward.x, outward.y, outward.z);
        }
      }
    }
  }
  if (!xyz.length) return;
  return new BufferGeometry().setAttribute("position", new Float32BufferAttribute(xyz, 3))
    .setAttribute("normal", new Float32BufferAttribute(normals, 3));
}
