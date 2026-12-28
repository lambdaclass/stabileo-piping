import { Box3, BufferGeometry, Float32BufferAttribute, Ray, Vector3 } from "three";
import { inspectEquipment, type PlacedEquipment } from "./plant-equipment.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

/** Positions in GLB scene axes converted to mm and Z up. Rotation precedes the plant offset. */
export interface EquipmentAttachment {
  tag: string;
  nodeId: number;
  nozzle: string;
  kind: PlacedEquipment["kind"];
  register: string;
  source: string;
  revision: string;
  rotationDeg: number;
  offsetMm: Vec3;
  trianglesMm: number[];
}
export const equipmentKey = (tag: string) => tag.trim().toUpperCase();

export function equipmentDatums(net: PipingNetwork) {
  const rows = net.plantEquipment ?? [];
  const { placed, errors, specs } = inspectEquipment(net, rows);
  // A missing secondary face must not silently disappear from the registration.
  for (const index of errors.keys()) {
    const tag = specs[index]?.tag;
    if (tag) for (const e of placed.values()) if (equipmentKey(e.tag) === equipmentKey(tag)) placed.delete(e.nodeId);
  }
  return placed;
}

export function binding(placed: Map<number,PlacedEquipment>, face: PlacedEquipment) {
  // Relative geometry allows translation of an intact assembly. Independent of
  // row order and of which nozzle the viewer chooses to draw the shared body.
  const tag = equipmentKey(face.tag);
  const ports = [...placed.values()].filter(e=>equipmentKey(e.tag) === tag).sort((a,b)=>a.nodeId-b.nodeId);
  const register = JSON.stringify(ports.map(e=>[
    e.nodeId, e.nozzle, e.dn, e.odM, e.projectionM, e.diameterM, e.lengthM,
    e.face.map((x,i)=>Math.round((x-face.face[i])*1e9)), e.outward.map(x=>Math.round(x*1e9)),
    ...(e.compressor ? [e.compressor.axisDeg,e.compressor.stationM,e.compressor.direction] : []),
  ]));
  return {tag, nodeId:face.nodeId, nozzle:face.nozzle, kind:face.kind, register};
}

export function meshBounds(points: number[]) {
  if (!Array.isArray(points) || !points.length || points.length % 9 || points.length > 45000 ||
      !points.every(x => Number.isFinite(x) && Math.abs(x) <= 10000))
    throw Error("Use 1–5,000 triangles with coordinates within ±10 m of the GLB origin.");
  const bounds = new Box3().setFromArray(points);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i=0; i<points.length; i+=9) {
    a.fromArray(points,i);
    b.fromArray(points,i+3).sub(a);
    c.fromArray(points,i+6).sub(a);
    if (b.cross(c).lengthSq()>0 && bounds.min.distanceTo(bounds.max)>=0.1) return bounds;
  }
  throw Error("Expected a non-degenerate surface at least 0.1 mm across.");
}

export function validateAttachments(items: EquipmentAttachment[], net: PipingNetwork, occupied: Set<number>) {
  if (!items.length) return 0;
  const placed = equipmentDatums(net);
  const used = new Set<string>();
  let triangles = 0;
  for (const item of items) {
    const face = placed.get(item?.nodeId);
    if (!face) throw Error("Equipment reference face unavailable. Check the equipment register.");
    const expected = binding(placed, face);
    if (item.tag!==expected.tag || item.nozzle!==face.nozzle || item.kind!==face.kind ||
        item.register!==expected.register || used.has(expected.tag))
      throw Error(face.tag + " · check the equipment tag, nozzle layout and duplicate attachments.");
    if ([...placed.values()].some(e=>equipmentKey(e.tag)===expected.tag && occupied.has(e.nodeId)))
      throw Error(face.tag + " · remove catalog accessories at its nozzles before attaching a shell.");
    if (![item.source,item.revision].every(s=>typeof s==="string" && s.trim() && s.length<=120) ||
        !Number.isFinite(item.rotationDeg) || Math.abs(item.rotationDeg)>360 ||
        !Array.isArray(item.offsetMm) || item.offsetMm.length!==3 ||
        !item.offsetMm.every(n=>Number.isFinite(n) && Math.abs(n)<=10000))
      throw Error("Enter source and revision, rotation within ±360° and offsets within ±10,000 mm.");
    meshBounds(item.trianglesMm);
    used.add(expected.tag);
    triangles += item.trianglesMm.length/9;
    if (triangles>50000) throw Error("Limit the catalog to 50,000 imported triangles.");
  }
  return triangles;
}

export function attachmentGeometry(item: EquipmentAttachment, datum: PlacedEquipment) {
  const geo = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(item.trianglesMm, 3));
  const origin = new Vector3(...datum.face).addScaledVector(new Vector3(...item.offsetMm), 0.001);
  geo.scale(0.001,0.001,0.001).rotateZ(item.rotationDeg*Math.PI/180).translate(...origin.toArray());
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}

// An empty space under a vessel or between its nozzles is not a pickable face.
export function attachmentDistance(ray: Ray, points: Float32Array) {
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
  let best = Infinity;
  for (let i=0; i<points.length; i+=9) {
    if (ray.intersectTriangle(a.fromArray(points,i), b.fromArray(points,i+3), c.fromArray(points,i+6), false, hit))
      best = Math.min(best, ray.origin.distanceTo(hit));
  }
  return best;
}
