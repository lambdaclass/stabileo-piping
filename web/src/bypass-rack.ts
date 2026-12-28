import { portalGeometry, type PortalGeometry } from "./pump-portal-geometry.ts";
import { Vector3 } from "three";
import type { StructuralLayer } from "./structure.ts";
import type { ObstacleBox,Vec3 } from "./types.ts";

export type RackBeam = {id:number; a:Vec3; b:Vec3; top:number; sectionId?:number; heightM?:number; portal?:PortalGeometry};
export type RouteRack = {name:string; beams:RackBeam[]; boxes:ObstacleBox[]; omitted:number};
export type SeatSite = {member:number; alongM:number; gapM:number; axis:0|1; coordinateM:number; topM:number};
export type RackSeat = {node:number; position:Vec3; topM:number};

// Keep only the placed geometry. The reference never changes the analysis model.
export function routeRack(layer:StructuralLayer,name:string):RouteRack {
  const beams:RackBeam[]=[], boxes:ObstacleBox[]=[];
  const members=new Map(layer.data.members.map(m=>[m.id,m]));
  if (members.size!==layer.data.members.length) throw Error("Duplicate rack member IDs.");
  const world=(p:Vec3)=>new Vector3(...p).applyMatrix4(layer.matrixWorld).toArray();
  const portalFor=portalGeometry(layer);
  for (const {id,box} of layer.memberBoxes()) {
    boxes.push({id:"rack-"+id,name:"Rack M"+id,min:box.min.toArray(),max:box.max.toArray()});
    const m=members.get(id)!;
    const a=world(m.start), b=world(m.end);
    const section=layer.data.sections[m.attrs.sectionId!];
    if (!["H","I","RHS","rect"].includes(section.shape??"") ||
        m.attrs.localYx!=null || m.attrs.rollAngle || section.rotation || Math.abs(a[2]-b[2])>1e-7) continue;
    const portal=portalFor(m);
    beams.push({id,a,b,top:box.max.z,sectionId:m.attrs.sectionId,heightM:section.h,...(portal?{portal}:{})});
  }
  return {name,beams,boxes,omitted:layer.axes+layer.skipped};
}

// Locate the vertical projection of the pipe on each transverse beam.
// Measure the gap from the outside of the insulated pipe to the top flange.
export function seatSites(a:Vec3,b:Vec3,from:number,to:number,radius:number,rack:RouteRack,maxGap:number) {
  const axis=a[0]!==b[0]?0:1, cross=1-axis;
  const sites:SeatSite[]=[];
  const length=Math.abs(b[axis]-a[axis]);
  for (const beam of rack.beams) {
    const span=beam.b[cross]-beam.a[cross];
    if (Math.abs(span)<1e-7 || Math.abs(beam.b[axis]-beam.a[axis])>1e-7) continue;
    const t=(a[cross]-beam.a[cross])/span;
    if (Math.min(t,1-t)*Math.abs(span)<radius) continue;
    const alongM=(beam.a[axis]-a[axis])*Math.sign(b[axis]-a[axis]);
    const gapM=a[2]-radius-beam.top;
    if (gapM<0 || gapM>maxGap || alongM<from+radius || length-alongM<to+radius) continue;
    sites.push({member:beam.id,alongM,gapM,axis,coordinateM:beam.a[axis],topM:beam.top});
  }
  return sites.sort((x,y)=>x.alongM-y.alongM || x.member-y.member);
}

export interface StationRules {
  limit:number;
  required:number[];
  excluded:number[];
}

export function readMembers(text:string,rack:RouteRack) {
  const members = new Set<number>();
  const beams = new Set(rack.beams.map(b=>b.id));
  for (const id of text.trim().split(/[\s,]+/).filter(Boolean)) {
    if (!/^M?\d+$/i.test(id)) throw Error("Enter beam IDs such as M7, M8.");
    const n=Number(id.replace(/^M/i,""));
    if (!beams.has(n)) throw Error("M"+n+" is not a horizontal beam in this rack.");
    members.add(n);
  }
  return [...members];
}

export function checkRules(rules:StationRules,maxRests:number) {
  if (!Number.isInteger(maxRests) || maxRests<0 || maxRests>4) throw Error("Choose zero to four rests.");
  if (!Number.isInteger(rules.limit) || rules.limit<4 || rules.limit>8) throw Error("Search four to eight stations.");
  if (rules.required.length>maxRests) throw Error("More required beams than allowed rests.");
  const overlap=rules.required.find(id=>rules.excluded.includes(id));
  if (overlap!==undefined) throw Error("M"+overlap+" is both required and excluded.");
}

// Filter before sampling so excluded members never spend the search budget.
// Keep required members even when an earlier member shares the same station.
export function planStations(sites:SeatSite[], maxRests:number, rules:StationRules) {
  checkRules(rules,maxRests);
  const blocked=new Set(rules.excluded), pinned=new Set(rules.required);
  const distinct:SeatSite[]=[];
  for (const site of sites) {
    if (blocked.has(site.member)) continue;
    const last=distinct.at(-1);
    if (!last || site.alongM-last.alongM>1e-6) distinct.push(site);
    else if (pinned.has(site.member) && !pinned.has(last.member)) distinct[distinct.length-1]=site;
  }
  const missing=rules.required.filter(id=>!distinct.some(s=>s.member===id));
  const optional=distinct.filter(s=>!pinned.has(s.member));
  const slots=rules.limit-pinned.size;
  const sampled=new Set(optional.length<=slots ? optional : Array.from({length:slots},(_,i)=>
    optional[Math.round((optional.length-1)*(slots===1 ? 0.5 : i/(slots-1)))]));
  const pool=distinct.filter(s=>pinned.has(s.member)||sampled.has(s));
  const choices:SeatSite[][]=missing.length?[]:[[]];
  for (const station of pool) {
    for (const existing of choices.slice()) {
      if (existing.length<maxRests) choices.push([...existing,station]);
    }
  }
  const allowed=choices.filter(c=>rules.required.every(id=>c.some(s=>s.member===id)));
  return {missing, distinct, pool, choices:allowed.sort((a,b)=>a.length-b.length)};
}

export function layouts(sites:SeatSite[],maxRests=2) {
  return planStations(sites,maxRests,{limit:4,required:[],excluded:[]}).choices;
}
