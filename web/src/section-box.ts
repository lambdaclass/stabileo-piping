import { Box3, Euler, Plane, Quaternion, Vector3 } from "three";
import type { Vec3 } from "./types.ts";

export interface CutBox {
  center: Vec3;
  size: Vec3;
  degrees: Vec3;
}

export function validBox(box: CutBox): boolean {
  return [box.center, box.size, box.degrees].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
    && box.size.every(x => x > 0);
}

/** Inward-facing planes. World coordinates are in metres, with XYZ intrinsic rotation. */
export class SectionVolume {
  readonly planes: Plane[] = [];
  readonly corners: Vector3[] = [];
  readonly box: CutBox;
  constructor(box: CutBox) {
    this.box = box;
    if (!validBox(box)) throw new Error("Enter finite coordinates and positive dimensions.");
    const center = new Vector3(...box.center);
    const half = new Vector3(...box.size).multiplyScalar(0.5);
    const rotation = new Quaternion().setFromEuler(new Euler(...box.degrees.map(d => d * Math.PI / 180)));
    for (let i = 0; i < 3; i++) {
      for (const sign of [-1, 1]) {
        const normal = new Vector3().setComponent(i, sign).applyQuaternion(rotation);
        this.planes.push(new Plane(normal, half.getComponent(i) - center.dot(normal)));
      }
    }
    for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) {
      this.corners.push(new Vector3(x,y,z).multiply(half).applyQuaternion(rotation).add(center));
    }
  }

  contains(point: Vector3): boolean {
    return this.planes.every(p => p.distanceToPoint(point) >= -1e-8);
  }

  static around(bounds: Box3, margin: number): CutBox {
    return {
      center: bounds.getCenter(new Vector3()).toArray(),
      size: bounds.getSize(new Vector3()).addScalar(2 * margin).max(new Vector3(0.01,0.01,0.01)).toArray(),
      degrees: [0,0,0],
    };
  }
}
