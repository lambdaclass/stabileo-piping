import type { Matrix4, Plane } from "three";
import { catalogueSize } from "./line-schedule.ts";
import type { MetalArea } from "./revision-quantities.ts";
import type { StressSectionData } from "./types.ts";
import { tubeCut } from "./tube-cut.ts";
import { cylX, type MeshBatch } from "./viewer-parts.ts";
import { edgeColor, fixed, HEX } from "./viewer-palette.ts";

export type TubeSource = {
  id:number; frame:Matrix4; start:number; end:number; seg:number;
  diameter:number; insulation:number; dn:number; schedule:string;
  section?:StressSectionData;
};

// A section override owns both dimensions. A failed override or unavailable
// catalogue lookup cannot provide a wall by borrowing an unrelated dimension.
export function sectionBore(source:TubeSource, area:MetalArea) {
  const {diameter,dn,schedule,section}=source;
  if (section?.rigidMassKg!==undefined || section?.bendArc) return;
  let size;
  try {
    size=section ?? catalogueSize(dn,schedule,area);
  } catch { return; } // Static preview may not have a WASM catalogue.
  if (!size || size.odM!==diameter || !Number.isFinite(diameter) ||
      !(size.wallM>0) || 2*size.wallM>=diameter) return;
  return diameter/2-size.wallM;
}

function innerSurface(radius:number, start:number, end:number, seg:number) {
  const geo=cylX(radius,radius,start,end,seg,true);
  // The visible face and lighting normal both point into the bore.
  const indices=geo.index!.array, normals=geo.getAttribute("normal").array;
  for(let i=0;i<indices.length;i+=3) [indices[i],indices[i+1]]=[indices[i+1],indices[i]];
  for(let i=0;i<normals.length;i++) normals[i]*=-1;
  return geo;
}

export function sectionFaces(sources:TubeSource[], planes:Plane[], area:MetalArea,
    metal:MeshBatch, insulation:MeshBatch) {
  let walls=0, jackets=0, unknown=0;
  const cache=new Map<string,number|undefined>();
  const lookup:MetalArea=(dn,schedule)=>{
    const name=dn+"/"+schedule;
    if(!cache.has(name)) cache.set(name,area(dn,schedule));
    return cache.get(name);
  };
  for(const tube of sources) {
    const {id,frame,start,end,seg,diameter}=tube;
    const key="edge:"+id, r=diameter/2;
    const bore=sectionBore(tube,lookup);
    // Slice 10 micrometres inside the volume to keep the planar faces
    // clear of the float32 clipping boundary at normal plant scales.
    if(bore!==undefined) {
      const face=tubeCut(frame,start,end,r,bore,seg,planes,1e-5);
      if(face) {
        metal.add(face,null,edgeColor(id,"pipe",HEX.pipe),key);
        metal.add(innerSurface(bore,start,end,seg),frame,edgeColor(id,"pipe",HEX.pipe),key);
        walls++;
      }
    } else unknown++;
    if (tube.insulation>0) {
      const jacket=tubeCut(frame,start,end,r+tube.insulation,r,seg,planes,1e-5);
      if(jacket) {
        insulation.add(jacket,null,fixed(0xf1aa4e),key);
        jackets++;
      }
    }
  }
  return {walls,jackets,unknown};
}
