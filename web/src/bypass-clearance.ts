import type { Vec3, ObstacleBox } from "./types.ts";

// The squared distance to a box is quadratic between crossings of its six planes.
// Check each interval's stationary point and both ends, including a point segment.
export function nearestBox(a:Vec3,b:Vec3,box:Pick<ObstacleBox,"min"|"max">) {
  const d=b.map((x,i)=>x-a[i]);
  const cuts=[0,1];
  for (let i=0;i<3;i++) if (d[i]) {
    for (const face of [box.min[i],box.max[i]]) {
      const t=(face-a[i])/d[i];
      if (t>0 && t<1) cuts.push(t);
    }
  }
  cuts.sort((x,y)=>x-y);
  let best=Infinity, at=0;
  function check(t:number) {
    let dist=0;
    for (let i=0;i<3;i++) {
      const x=a[i]+d[i]*t;
      dist+=Math.max(0,box.min[i]-x,x-box.max[i])**2;
    }
    if (dist<best) {best=dist;at=t;}
  }
  check(0);
  for (let j=1;j<cuts.length;j++) {
    const left=cuts[j-1],right=cuts[j],mid=(left+right)/2;
    check(right);
    let slope=0,weight=0;
    for (let i=0;i<3;i++) {
      const x=a[i]+d[i]*mid;
      if (x>=box.min[i] && x<=box.max[i]) continue;
      const face=x<box.min[i]?box.min[i]:box.max[i];
      slope+=(a[i]-face)*d[i];
      weight+=d[i]**2;
    }
    if (weight && -slope/weight>left && -slope/weight<right) check(-slope/weight);
  }
  const point=a.map((x,i)=>x+at*d[i]) as Vec3;
  const target=point.map((x,i)=>Math.min(box.max[i],Math.max(box.min[i],x))) as Vec3;
  return {distance:Math.sqrt(best),point,target};
}

export type Sweep = {points:Vec3[]; error:number[]; radii:number[]};
// 48 chords per 90° bend. error[k] bounds the deviation of segment k → k+1.
// Only interior elbows of the selected orthogonal chain are rounded.
export function roundRoute(path:Vec3[],radii:number[],outer:number[]):Sweep {
  const points=[path[0]], error:number[]=[], sizes:number[]=[];
  function push(p:Vec3,size:number,err=0) {points.push(p);sizes.push(size);error.push(err);}
  for (let i=1;i<path.length-1;i++) {
    const p=path[i], r=radii[i-1];
    if (!r) {push(p,outer[i-1]);continue;}
    const incoming=p.findIndex((v,j)=>v!==path[i-1][j]);
    const outgoing=p.findIndex((v,j)=>v!==path[i+1][j]);
    if (incoming<0 || outgoing<0 || incoming===outgoing) throw Error("Check the direction at the declared bend.");
    const u=Math.sign(path[i-1][incoming]-p[incoming]), v=Math.sign(path[i+1][outgoing]-p[outgoing]);
    const sagitta=r*(1-Math.cos(Math.PI/192));
    for (let k=0;k<=48;k++) {
      const a=Math.PI*k/96;
      const q=[...p] as Vec3;
      q[incoming]+=u*r*(k===48 ? 0 : 1-Math.sin(a));
      q[outgoing]+=v*r*(k===48 ? 1 : 1-Math.cos(a));
      push(q,k?Math.max(outer[i-1],outer[i]):outer[i-1],k?sagitta:0);
    }
  }
  push(path.at(-1)!,outer.at(-1)!);
  return {points,error,radii:sizes};
}

export interface Witness {
  name:string;
  gapM:number;
  chordErrorM:number;
  point:Vec3;
  target:Vec3;
}
export function inspectBoxes(sweep:Sweep, boxes:ObstacleBox[], clearance:number) {
  let closest:Witness|undefined;
  const conflicts=new Set<string>();
  for (const box of boxes) {
    const name=box.name || box.id;
    for (const [i,err] of sweep.error.entries()) {
      const a=sweep.points[i], b=sweep.points[i+1];
      const pad=sweep.radii[i]+err+(box.marginM??0);
      const reach=pad+Math.max(closest?.gapM??Infinity,clearance);
      if (reach>=0 && a.some((x,j)=>Math.min(x,b[j])>box.max[j]+reach || Math.max(x,b[j])<box.min[j]-reach)) continue;
      const {distance,point,target}=nearestBox(a,b,box);
      const gapM=distance-pad;
      if (gapM<clearance) conflicts.add(name);
      if (!closest || gapM<closest.gapM) closest={name,gapM,chordErrorM:err,point,target};
    }
  }
  return {closest,conflicts:[...conflicts]};
}
