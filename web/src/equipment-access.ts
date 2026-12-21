import { Box3, Vector3 } from "three";
import type { Envelope } from "./envelopes.ts";
import type { RouteRack } from "./bypass-rack.ts";
import { nearestBox } from "./bypass-clearance.ts";
import { clearanceSpans } from "./move-clearance.ts";
import { DEFAULT_CONSTRAINTS, type ObstacleBox, type PipingNetwork } from "./types.ts";

export const accessDirections=["+X","-X","+Y","-Y","+Z","-Z"] as const;
export type AccessDirection=typeof accessDirections[number];
export type AccessPart=Envelope["spec"]["part"];
export type AccessInput={direction:AccessDirection; start:number; depth:number; width:number; height:number; part?:AccessPart; padding?:number};
const bounds=(box:ObstacleBox)=>new Box3(new Vector3(...box.min),new Vector3(...box.max));

// The equipment itself stays in the model. Only the adjacent removal volume
// becomes a keep-out, so the equipment's own ports need no collision exemption.
export function accessContext<T extends Pick<Envelope,"bounds"|"error"|"spec">=Envelope>(net:PipingNetwork,id:number,volumes:T[]=[],rack?:RouteRack) {
  const edge=net.edges.find(e=>e.id===id);
  if (!edge || edge.kind.kind==="pipe" || net.stressData?.sections?.[id]?.rigidMassKg!=null)
    throw Error("Choose a pump or valve.");
  if (new Set(net.edges.map(e=>e.id)).size!==net.edges.length ||
      new Set(net.nodes.map(n=>n.id)).size!==net.nodes.length) throw Error("Resolve duplicate IDs first.");
  const ends=[edge.from,edge.to].map(i=>{
    const pos=net.nodes.find(n=>n.id===i)?.position;
    if (pos?.length!==3 || !pos.every(Number.isFinite)) throw Error("Invalid equipment node N"+i+".");
    return new Vector3(...pos);
  });
  const origin=ends[0].clone().lerp(ends[1],.5);
  const warnings=new Set<string>();
  const all=clearanceSpans(net,net.edges,DEFAULT_CONSTRAINTS.minClearanceM,warnings,false);
  // Report exactly which equipment is outside this check.
  const covered=new Set<number>();
  const own=new Box3();
  const parts=new Map<AccessPart,{volume:T;box:Box3}>();
  const boxes=[...net.obstacles,...rack?.boxes??[]].map(b=>{
    if (b.min.length!==3 || b.max.length!==3 || ![...b.min,...b.max,b.marginM??0].every(Number.isFinite) || (b.marginM??0)<0 || bounds(b).isEmpty())
      throw Error("Invalid obstacle or rack bounds.");
    return {name:b.name||b.id,box:bounds(b).expandByScalar(b.marginM??0)};
  });
  for (const v of volumes) {
    const b=v.bounds.clone().expandByScalar(v.error);
    if (b.isEmpty() || ![...b.min.toArray(),...b.max.toArray(),v.error].every(Number.isFinite) || v.error<0)
      throw Error("Invalid catalog bounds.");
    if (v.spec.anchor==="edge") {
      if (v.spec.id===id) {
        if (parts.has(v.spec.part)) throw Error("Ambiguous equipment part.");
        parts.set(v.spec.part,{volume:v,box:b});
        own.union(b);
        continue;
      }
      covered.add(v.spec.id);
    }
    boxes.push({box:b,name:v.spec.part+" "+(v.spec.anchor==="edge"?"E":"N")+v.spec.id});
  }
  const omitted=net.edges.filter(e=>e.kind.kind!=="pipe" && e.id!==id && !covered.has(e.id));
  if (omitted.length) warnings.add("No catalog volumes for "+omitted.map(e=>"E"+e.id).join(", ")+".");
  if (rack?.omitted) warnings.add(rack.omitted+" rack members omitted.");
  const prefix="ACCESS-E"+id+"-";
  let count=1;
  const taken=new Set(net.obstacles.map(o=>o.id));
  while (taken.has(prefix+count)) count++;
  const name=(edge.name || "E"+id)+" · Access";
  function face(direction:AccessDirection) {
    if (own.isEmpty()) return;
    const k="XYZ".indexOf(direction[1]);
    const sign=direction[0]==="+" ? 1 : -1;
    return Math.max(0,sign*((sign>0?own.max:own.min).getComponent(k)-origin.getComponent(k)));
  }
  function inspect({direction,start,depth,width,height,part,padding=0}:AccessInput) {
    const selected=part===undefined?undefined:parts.get(part);
    if (part!==undefined && !selected) throw Error("Missing catalog part.");
    if (!accessDirections.includes(direction) || !Number.isFinite(depth) || depth<.05 ||
        (!selected && (![start,width,height].every(Number.isFinite) || start<0 || Math.min(width,height)<.05)))
      throw Error("Use a nonnegative start and dimensions of at least 50 mm.");
    const axis="XYZ".indexOf(direction[1]), sign=direction[0]==="+"?1:-1;
    const shift=new Vector3().setComponent(axis,sign*depth);
    let b:Box3;
    if (selected) {
      if (!Number.isFinite(padding) || padding<0) throw Error("Use a nonnegative side allowance.");
      // Only reserve the new, leading strip of the translated bounds. The
      // installed footprint is already occupied and remains in the catalog.
      b=selected.box.clone().expandByScalar(padding);
      const face=(sign>0?selected.box.max:selected.box.min).getComponent(axis);
      b.min.setComponent(axis,face+Math.min(0,sign*depth));
      b.max.setComponent(axis,face+Math.max(0,sign*depth));
    } else {
      const size=[width,height];
      size.splice(axis,0,depth);
      const center=origin.clone().setComponent(axis,origin.getComponent(axis)+sign*(start+depth/2));
      b=new Box3().setFromCenterAndSize(center,new Vector3(...size));
    }
    const box:ObstacleBox={id:prefix+count,name:name+" "+(part?part+" ":"")+direction,min:b.min.toArray(),max:b.max.toArray(),marginM:0};
    if (!box.min.every((x,i)=>Number.isFinite(x) && Number.isFinite(box.max[i]) && box.max[i]>x))
      throw Error("Invalid access bounds.");
    const hits=new Set<string>();
    const near=face(direction);
    if (selected) {
      for (const [key,other] of parts) {
        if (key===part) continue;
        const overlap=b.clone().intersect(other.box).getSize(new Vector3());
        if (Math.min(...overlap.toArray())>1e-9) hits.add(key+" E"+id);
      }
    } else if (near!=null && start+1e-9<near && b.intersectsBox(own)) hits.add("Selected equipment envelope");
    for (const other of boxes) if (b.intersectsBox(other.box)) hits.add(other.name);
    let gap=Infinity, pipe:number|undefined;
    for (const {points,pad,edge} of all) for(let j=1;j<points.length;j++) {
      const d=nearestBox(points[j-1].toArray(),points[j].toArray(),box).distance-pad;
      if (!Number.isFinite(d)) throw Error("Invalid distance on E"+edge.id+".");
      if (d<gap) {gap=d;pipe=edge.id;}
      if (d<DEFAULT_CONSTRAINTS.minClearanceM) hits.add("Pipe E"+edge.id);
    }
    return {box,pipe,gap,hits:[...hits],shift:part?shift.toArray():undefined};
  }
  return {inspect,face,origin,ends,parts,warnings:[...warnings]};
}

// With a fixed start and cross-section, shorter boxes are nested in the
// requested box. Search whole mm only within the requested travel. Never
// shorten the reservation automatically or extrapolate beyond this interval.
export function compareAccess(ctx:ReturnType<typeof accessContext>, input:AccessInput) {
  const limit=Math.floor(input.depth*1000);
  if (!Number.isSafeInteger(limit)) throw Error("Travel outside the comparison range.");
  return accessDirections.map(direction=>{
    const check=(depth:number)=>ctx.inspect({...input,direction,depth});
    const requested=check(input.depth);
    if (!requested.hits.length) return {direction,requested,freeMm:limit,first:[]};
    let low=49, high=limit+1;
    let first=requested.hits;
    while (high-low>1) {
      const mid=low+Math.floor((high-low)/2);
      const {hits}=check(mid/1000);
      if (hits.length) { high=mid; first=hits; }
      else low=mid;
    }
    return {direction,requested,freeMm:low<50?null:low,first};
  });
}
