import {Box3,Vector3} from "three";
import {clearance,type RunPath,type Approach} from "./spatial.ts";
import {envelopeGap,type Envelope} from "./envelopes.ts";
import type {StructuralLayer} from "./structure.ts";

export interface RackFinding {
  edge?:number;
  volume?:Envelope;
  overlap?:boolean;
  rimError?:number;
  profileError:number;
  member:number;
  hit:Approach;
  bare:number;
  insulated:number;
  gap:number;
}
type MemberBox={id:number;box:Box3};
type Branch={box:Box3;items?:MemberBox[];children?:Branch[]};

// Split by the longest extent. The broad phase only excludes disjoint boxes,
// including the swept radius, insulation and the requested review distance.
function tree(items:MemberBox[]):Branch {
  const box=new Box3();
  for(const item of items) box.union(item.box);
  if(items.length<12) return {box,items};
  const extent=box.getSize(new Vector3());
  const axis=extent.x>extent.y && extent.x>extent.z?"x":extent.y>extent.z?"y":"z";
  const mid=({box:b}:MemberBox)=>b.min[axis]+b.max[axis];
  items.sort((a,b)=>mid(a)-mid(b));
  const n=items.length>>1;
  return {box,children:[tree(items.slice(0,n)),tree(items.slice(n))]};
}

function *candidates(branch:Branch,box:Box3):Generator<number> {
  if(!branch.box.intersectsBox(box)) return;
  for(const child of branch.children??[]) yield* candidates(child,box);
  for(const item of branch.items??[]) if(item.box.intersectsBox(box)) yield item.id;
}

export async function scanRack(layer:StructuralLayer, ids:number[], path:(id:number)=>(RunPath & {chordError?:number})|undefined,
  margin:number, insulation:boolean, progress:(done:number)=>boolean, volumes:Envelope[]=[]) {
  if(!Number.isFinite(margin)||margin<0) throw Error("Use a non-negative review distance.");
  const index=tree(layer.memberBoxes());
  const findings:RackFinding[]=[];
  let omitted=0, last=performance.now();
  for(const [i,edge] of ids.entries()) {
    const run=path(edge);
    if(!run) { omitted++; continue; }
    const threshold=margin+(run.chordError ?? 0)+1e-6;
    const box=new Box3().setFromPoints(run.points).expandByScalar(run.radius+(insulation?run.insulation:0)+threshold);
    for(const member of candidates(index,box)) {
      if(performance.now()-last>18) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(!progress(i)) return;
        last=performance.now();
      }
      const hit=layer.approach(run,member);
      if(!hit) continue;
      const gaps=clearance(run,hit.distance);
      const gap=insulation?gaps.insulated:gaps.bare;
      const profileError=layer.profileError(member);
      if(gap<=threshold+profileError) findings.push({edge,member,hit,gap,profileError,rimError:run.chordError,...gaps});
    }
  }
  for(const [i,volume] of volumes.entries()) {
    const threshold=margin+volume.error+1e-6;
    for(const member of candidates(index,volume.bounds.clone().expandByScalar(threshold))) {
      if(performance.now()-last>18) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(!progress(ids.length+i)) return;
        last=performance.now();
      }
      const surface=layer.surface(member);
      if(!surface) continue;
      const pair=envelopeGap(volume,surface.triangles,surface.contains);
      const profileError=layer.profileError(member);
      if(!pair || pair.hit.distance>threshold+profileError) continue;
      const gap=pair.hit.distance;
      const edge=volume.spec.anchor==="edge" ? volume.spec.id : undefined;
      findings.push({edge,member,volume,profileError,...pair,gap,bare:gap,insulated:gap});
    }
  }
  findings.sort((a,b)=>Number(!!b.overlap)-Number(!!a.overlap) || a.gap-b.gap ||
    (a.edge??a.volume!.spec.id)-(b.edge??b.volume!.spec.id) || a.member-b.member);
  return {findings,omitted};
}
