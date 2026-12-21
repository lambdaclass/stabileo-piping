import {Box3,Vector3 as V} from "three";
import type { RouteRack } from "./bypass-rack.ts";
import type { Envelope } from "./envelopes.ts";
import type { relocate } from "./equipment-move.ts";
import { clearanceSpans, moveClearance } from "./move-clearance.ts";
import { nearestBox } from "./bypass-clearance.ts";
import { DEFAULT_CONSTRAINTS, type Vec3 } from "./types.ts";

// Check the destination, not the swept handling path. A bounding box may
// report a near miss as a conflict, particularly on rotated equipment.
export function relocationClearance(result:Pick<ReturnType<typeof relocate>,"network"|"affected"|"ports"|"contacts">,offset:Vec3,volumes:Pick<Envelope,"bounds"|"error"|"spec">[],rack?:RouteRack,addedOnly=false){
  const {network,affected,ports,contacts}=result;
  const {warnings,conflicts}=moveClearance(network,contacts,rack,addedOnly?affected:undefined);
  const hits=new Set(conflicts.map(c=>c.message));
  const boxes=volumes.map(({bounds,error,spec})=>{
    const moved=spec.anchor==="edge"?affected.some(e=>e.kind.kind!=="pipe" && spec.id===e.id):ports.has(spec.id);
    const box=bounds.clone().expandByScalar(error);
    if(moved) box.translate(new V(...offset));
    return {moved,box,name:spec.part+" "+(spec.anchor==="edge"?"E":"N")+spec.id};
  });
  if(!boxes.length) return {warnings,hits:[...hits]};
  const gap=DEFAULT_CONSTRAINTS.minClearanceM;
  const spans=clearanceSpans(network,affected,gap,new Set(),false);
  const stationary=boxes.filter(b=>!b.moved);
  const fixed=[...stationary,...[...network.obstacles,...rack?.boxes??[]].map(b=>({
    name:b.name||b.id,box:new Box3(new V(...b.min),new V(...b.max)).expandByScalar(b.marginM??0)
  }))];
  for(const {moved,box,name} of boxes) {
    const expanded=box.clone().expandByScalar(gap);
    if(moved) for(const other of fixed)
      if(expanded.intersectsBox(other.box)) hits.add(name+" near "+other.name);
    const shape={min:box.min.toArray(),max:box.max.toArray()};
    for(const {selected,points,pad,bounds,edge} of spans) {
      if(!(moved||selected)||!expanded.intersectsBox(bounds)) continue;
      for(let i=1;i<points.length;i++) {
        if(nearestBox(points[i-1].toArray(),points[i].toArray(),shape).distance<pad+gap){
          hits.add(name+" near E"+edge.id);
          break;
        }
      }
    }
  }
  warnings.push("Catalogue bounds include intended connections. Check unlisted parts separately.");
  return {warnings,hits:[...hits]};
}
