import { Matrix4, Vector3 } from "three";
import type { PumpCheck } from "./types.ts";

export function pumpFrame(check: PumpCheck | undefined, start: Vector3, end: Vector3) {
  if (!check?.shaftAxis || !check.centerM || check.nozzles?.length !== 2) return;
  const x = new Vector3(...check.shaftAxis);
  x.z = 0;
  if (x.lengthSq() < 1e-12) return;
  x.normalize();
  const z = new Vector3(0,0,1), y = z.clone().cross(x);
  const center = new Vector3(...check.centerM);
  const plant = new Matrix4().makeBasis(x,y,z).setPosition(center);
  const ends = [start,end];
  const ports = [];
  for (const [i,n] of check.nozzles.entries()) {
    if (!n.position || !n.axisGlobal) return;
    const axis = new Vector3(...n.axisGlobal);
    const point = new Vector3(...n.position).applyMatrix4(plant);
    // Reject a stale evaluation instead of moving a connection to match it.
    if (axis.lengthSq() < 1e-12 || point.distanceTo(ends[i]) > 1e-5) return;
    ports.push({point: ends[i].clone(), axis:axis.normalize(), nozzle:n});
  }
  // The motor is on the opposite side from the axial nozzle. Keep signed
  // calculation axes independent of this schematic choice of drive side.
  const axial = ports.find(p => Math.abs(p.axis.dot(x)) > 0.95);
  const drive = x.clone().multiplyScalar(axial && axial.axis.dot(x)>0 ? -1 : 1);
  const body = new Matrix4().makeBasis(drive.clone().cross(z),drive,z).setPosition(center);
  return { center, centerInferred:check.centerInferred, body, axes:[x,y,z], ports };
}
export type PumpFrame = NonNullable<ReturnType<typeof pumpFrame>>;
