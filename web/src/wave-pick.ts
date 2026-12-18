import { Matrix4, Vector3, Vector4, type Camera } from "three";

export interface PickPath {
  points: Vector3[];
  distance: number[];
  pipe: { fractions: number[] };
  visible: boolean;
}

// Pick on the drawn path, then snap along that pipe to a retained sample.
// Work in CSS pixels so the hit area is stable at any zoom or pixel density.
export function pickStation(paths: PickPath[], camera: Camera, width: number, height: number,
  x: number, y: number, contains: (point: Vector3) => boolean) {
  if (width <= 0 || height <= 0) return;
  const transform = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const a = new Vector4(), b = new Vector4(), point = new Vector3();
  let best: { pipe:number; station:number; error:number; depth:number } | undefined;
  for (const [pipe,run] of paths.entries()) {
    if (!run.visible) continue;
    const { points, distance, pipe: { fractions } } = run;
    const length = distance[distance.length - 1];
    if (!length) continue;
    for (let i=1; i<points.length; i++) {
      const p = points[i-1], q = points[i];
      a.set(p.x,p.y,p.z,1).applyMatrix4(transform);
      b.set(q.x,q.y,q.z,1).applyMatrix4(transform);
      // Clip at the near plane before dividing by w. A segment may extend
      // behind the eye, where the projected screen direction would reverse.
      const da = a.z + a.w, db = b.z + b.w;
      if (da < 0 && db < 0) continue;
      const lo = da < 0 ? da/(da-db) : 0, hi = db < 0 ? da/(da-db) : 1;
      if (da < 0) a.lerp(b,lo);
      if (db < 0) b.lerp(a,1-hi);
      const ax = (1+a.x/a.w)*width/2, ay = (1-a.y/a.w)*height/2;
      const dx = (1+b.x/b.w)*width/2 - ax, dy = (1-b.y/b.w)*height/2 - ay;
      const span = dx*dx+dy*dy;
      if (span < 1e-8) continue; // End-on. There is no unique position.
      const u = Math.max(0, Math.min(1, ((x-ax)*dx+(y-ay)*dy)/span));
      const error = Math.hypot(x-ax-u*dx, y-ay-u*dy);
      if (error > 13) continue;
      const depth = (1-u)*a.z/a.w + u*b.z/b.w;
      if (depth > 1 || (best && (error > best.error + 1e-6 ||
        (Math.abs(error-best.error) <= 1e-6 && depth >= best.depth)))) continue;
      const t = lo + (hi-lo)*u*a.w / ((1-u)*b.w + u*a.w);
      if (!contains(point.lerpVectors(p,q,t))) continue;
      const fraction = (distance[i-1] + t*(distance[i]-distance[i-1])) / length;
      let left=0, right=fractions.length-1;
      while (right-left>1) {
        const mid = (left+right) >> 1;
        if (fractions[mid] < fraction) left=mid;
        else right=mid;
      }
      const station = fraction <= (fractions[left]+fractions[right])/2 ? left : right;
      best = {pipe,station,error,depth};
    }
  }
  if (best) return {pipe:best.pipe,station:best.station};
}
