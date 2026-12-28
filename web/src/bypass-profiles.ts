import type { RackBeam, RouteRack } from "./bypass-rack.ts";
import type { RouteStudy } from "./bypass-structure.ts";
import type { StructuralPreview } from "./structure.ts";

export interface ProfileChange {
  member:number;
  elements:number[];
  from:number;
  to:number;
  heightA:number;
  heightB:number;
}

// Parsed inputs, with exact numbers and array order but independent JSON key order.
export function same(a:unknown,b:unknown):boolean {
  if (a===b) return true;
  if (!a || !b || typeof a!=="object" || typeof b!=="object" || Array.isArray(a)!==Array.isArray(b)) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) &&
    same((a as Record<string,unknown>)[k],(b as Record<string,unknown>)[k]));
}

function indexed<T extends {id:string|number}>(items:T[]) {
  const map=new Map(items.map(item=>[item.id,item]));
  if (map.size!==items.length) throw Error("Duplicate rack IDs.");
  return map;
}

const tolerance=1e-6; // plant coordinates, metres, as in parseRouteStudy

// A single partition of the span, including every station. Check the intervals
// even for members extending past either end: a second path must not be ignored.
function span(frame:RouteStudy["frame"],beam:RackBeam) {
  const {id,a,b}=beam;
  const invalid=Error("Need one continuous, unrotated frame section along M"+id+".");
  const d=b.map((v,i)=>v-a[i]);
  const length=Math.hypot(...d);
  if (!(length>tolerance) || !Number.isFinite(length) || Math.abs(d[2])>1e-7) throw invalid;
  const unit=d.map(v=>v/length);
  const station=new Map<number,number>();
  for (const n of Object.values(frame.nodes)) {
    const p=[n.x-a[0],n.y-a[1],n.z-a[2]];
    const t=p.reduce((s,v,i)=>s+v*unit[i],0);
    if (Math.hypot(...p.map((v,i)=>v-t*unit[i]))<=tolerance) station.set(n.id,t);
  }
  const nodes=[...station].filter(([,t])=>t>=-tolerance && t<=length+tolerance).sort((x,y)=>x[1]-y[1]);
  const at=(id:number,p:number[])=>{
    const n=frame.nodes[id];
    return Math.hypot(n.x-p[0],n.y-p[1],n.z-p[2])<=tolerance;
  };
  if (nodes.length<2 || !at(nodes[0][0],a) || !at(nodes.at(-1)![0],b) ||
      nodes.some(([,t],i)=>i>0 && t-nodes[i-1][1]<=tolerance)) throw invalid;
  const next=new Map(nodes.slice(1).map(([n],i)=>[nodes[i][0],n]));
  const parts=new Map<number,number>();
  for (const e of Object.values(frame.elements)) {
    const x=station.get(e.nodeI), y=station.get(e.nodeJ);
    if (x===undefined || y===undefined || Math.max(x,y)<=tolerance || Math.min(x,y)>=length-tolerance) continue;
    const [start,end]=x<y?[e.nodeI,e.nodeJ]:[e.nodeJ,e.nodeI];
    if (next.get(start)!==end || parts.has(start) || e.sectionId!==beam.sectionId ||
        !("type" in e) || e.type!=="frame" ||
        Object.keys(e).some(k=>!["id","type","nodeI","nodeJ","materialId","sectionId"].includes(k))) throw invalid;
    parts.set(start,e.id);
  }
  if (parts.size!==next.size) throw invalid;
  return [...next.keys()].map(n=>parts.get(n)!);
}

// Grouping may differ. Unchanged members must keep their individual limits.
function limits(study:RouteStudy,changed:Set<number>) {
  const values=new Map<number,unknown>();
  for (const group of study.memberScreen.limits) {
    const {members,...actions}=group as {members:number[];[key:string]:unknown};
    if (!Array.isArray(members) || !members.length) throw Error("Missing rack limit members.");
    for (const id of members) {
      if (study.frame.elements[id]?.id!==id || values.has(id)) throw Error("Invalid or duplicate rack limit member.");
      values.set(id,actions);
    }
  }
  if (values.size!==Object.keys(study.frame.elements).length) throw Error("Incomplete rack limits.");
  return Object.fromEntries([...values].filter(([id])=>!changed.has(id)));
}

function fixedInputs(study:RouteStudy) {
  const {frame,memberScreen,...rest}=study;
  const {loads,...model}=frame as RouteStudy["frame"] & {loads?:unknown};
  const {limits,...screen}=memberScreen;
  return {model,screen,rest};
}

// Both inputs come from parseRouteStudy, which checks the frame references
// and positive limits. Only section assignments may change in the frame model.
// The caller still reviews both load sets and solves both independent studies.
export function compareProfiles(a:RouteRack,studyA:RouteStudy,b:RouteRack,studyB:RouteStudy):ProfileChange[] {
  if (a.omitted || b.omitted || !a.beams.length || a.beams.length!==b.beams.length ||
      a.boxes.length!==b.boxes.length || "placement" in studyA || "placement" in studyB)
    throw Error("Use two complete racks and studies in plant coordinates.");
  const frame=studyA.frame;
  for (const record of [frame.nodes,frame.elements,frame.sections]) {
    for (const [key,v] of Object.entries(record))
      if (!Number.isSafeInteger(v.id) || String(v.id)!==key) throw Error("Invalid frame IDs.");
  }
  const expected=structuredClone(studyA);
  const beams=indexed(b.beams), boxesA=indexed(a.boxes), boxesB=indexed(b.boxes);
  const changes:ProfileChange[]=[];
  const used=new Set<number>(), changed=new Set<number>(), changedBoxes=new Set<string>();
  const heights=new Map<number,number>();
  function profile(beam:RackBeam) {
    const {sectionId:id,heightM:h}=beam;
    const s=id==null ? undefined : frame.sections[id];
    if (id==null || !s || !Number.isFinite(h) || !h || h<=0 || !Number.isFinite(beam.top) ||
        Math.abs(beam.top-beam.a[2]-h/2)>tolerance || (heights.has(id) && heights.get(id)!==h) ||
        Object.keys(s).some(k=>!["id","a","iy","iz","j"].includes(k)))
      throw Error("Check the unrotated section and height on M"+beam.id+".");
    heights.set(id,h);
    return {id,h};
  }
  for (const beam of indexed(a.beams).values()) {
    const member=beam.id, other=beams.get(member), key="rack-"+member;
    if (!other || !same(beam.a,other.a) || !same(beam.b,other.b) || !boxesA.has(key) || !boxesB.has(key))
      throw Error("Beam endpoints or profiles differ at M"+member+".");
    const {id:from,h:heightA}=profile(beam), {id:to,h:heightB}=profile(other);
    const elements=span(frame,beam);
    for (const id of elements) {
      if (used.has(id)) throw Error("Overlapping visual beams at frame member "+id+".");
      used.add(id);
      if (from!==to) {
        changed.add(id);
        expected.frame.elements[id].sectionId=to;
      }
    }
    if (from!==to) {
      changedBoxes.add(key);
      changes.push({member,elements,from,to,heightA,heightB});
    }
  }
  if (!changes.length) throw Error("No beam section was reassigned.");
  for (const [key,box] of boxesA) if (!changedBoxes.has(String(key)) && !same(box,boxesB.get(key)))
    throw Error("Other rack geometry changed at "+key+".");
  if (!same(fixedInputs(expected),fixedInputs(studyB)))
    throw Error("Match frame geometry, section assignments, definitions, supports, connections and combinations.");
  if (!same(limits(studyA,changed),limits(studyB,changed)))
    throw Error("Keep the same limits on members without a section change.");
  return changes.sort((x,y)=>x.member-y.member);
}

// A box cannot identify a column's web or local axes. Check the full previews
// before offering the comparison. Neither preview carries the layer placement.
export function checkProfilePreviews(a:StructuralPreview,b:StructuralPreview,changes:ProfileChange[]) {
  const {members:left,...base}=a, {members:right,...other}=b;
  if (a.skipped || b.skipped || !same(base,other) || left.length!==right.length)
    throw Error("Use complete rack previews with identical material and section definitions.");
  const wanted=indexed(structuredClone(left)), actual=indexed(right);
  const rotated=(angle?:number)=>angle!==undefined && angle!==0;
  for (const {member,from,to,heightA,heightB} of changes) {
    const m=wanted.get(member);
    if (!m || m.attrs.sectionId!==from || a.sections[from]?.h!==heightA || b.sections[to]?.h!==heightB ||
        rotated(a.sections[from].rotation) || rotated(b.sections[to].rotation) || rotated(m.attrs.rollAngle) ||
        ["variableSection","localYx","localYy","localYz"].some(k=>Object.hasOwn(m.attrs,k)))
      throw Error("Check the profile and local axes of M"+member+".");
    m.attrs.sectionId=to;
  }
  for (const [id,m] of wanted) if (!same(m,actual.get(id)))
    throw Error("Unexpected visual rack change at M"+id+".");
}
