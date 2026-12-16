import * as THREE from "three";
import type { PumpFrame } from "./pump-frame.ts";

const inks = [0xff715d, 0x68dc92, 0x64b8ff];

/** Direction-only symbols. Values remain in the review table and are never scaled together. */
export function loadGlyphs(group: THREE.Group, frame: PumpFrame, port: number, mode: "axes"|"force"|"moment", length: number) {
  const {point,nozzle} = frame.ports[port];
  const data = nozzle.applied;
  const values = mode === "axes" ? [1,1,1] : mode === "force" ? [data?.fx,data?.fy,data?.fz] : [data?.mx,data?.my,data?.mz];
  for (const [i,value] of values.entries()) {
    if (!value || !Number.isFinite(value)) continue;
    const axis = frame.axes[i].clone().multiplyScalar(Math.sign(value));
    const material = new THREE.MeshBasicMaterial({color:inks[i],depthTest:false,depthWrite:false});
    const piece = (geometry: THREE.BufferGeometry) => {
      const item = new THREE.Mesh(geometry,material);
      item.renderOrder = 300;
      group.add(item);
      return item;
    };
    let end = point.clone().addScaledVector(axis,length);
    let direction = axis;
    if (mode === "moment") {
      // Positive sweep follows the right hand rule around the signed component.
      const radial = frame.axes[(i+1)%3].clone().multiplyScalar(length*(.48+i*.13));
      const sweep = 1.35*Math.PI;
      const samples = Array.from({length:33},(_,k) => radial.clone().applyAxisAngle(axis,sweep*k/32).add(point));
      end = samples[32];
      direction = axis.clone().cross(end.clone().sub(point)).normalize();
      piece(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(samples),32,length*.015,6));
    } else {
      const shaft = piece(new THREE.CylinderGeometry(length*.015,length*.015,length*.86,8));
      shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),axis);
      shaft.position.copy(point).addScaledVector(axis,length*.43);
    }
    const head = piece(new THREE.ConeGeometry(length*.065,length*.18,12));
    head.position.copy(end).addScaledVector(direction,-length*.09);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),direction);
  }
}
