import { Line3, Ray, Triangle, Vector3 as V } from "three";

export interface RunPath {
  points: V[];
  length: number;
  radius: number;
  insulation: number;
}
export interface Approach { a: V; b: V; distance: number }

function pair(a: V,b: V): Approach { return {a,b,distance:a.distanceTo(b)}; }
function nearest(a: Approach,b: Approach) { return a.distance <= b.distance ? a : b; }

// Boundary minima plus the stationary point of the two infinite lines.
export function segments(a: V,b: V,c: V,d: V): Approach {
  const x = new Line3(a,b), y = new Line3(c,d);
  if (x.distanceSq() === 0 && y.distanceSq() === 0) return pair(a,c);
  const on = (l: Line3,p: V) => l.distanceSq() ? l.closestPointToPoint(p,true,new V()) : l.start;
  let hit = [pair(a,on(y,a)),pair(b,on(y,b)),pair(on(x,c),c),pair(on(x,d),d)].reduce(nearest);
  const u=x.delta(new V()), v=y.delta(new V()), w=c.clone().sub(a);
  const n=new V().crossVectors(u,v), denom=n.lengthSq();
  if (denom > 0) {
    const s=new V().crossVectors(w,v).dot(n)/denom, t=new V().crossVectors(w,u).dot(n)/denom;
    if (s>=0 && s<=1 && t>=0 && t<=1) hit=nearest(hit,pair(x.at(s,new V()),y.at(t,new V())));
  }
  return hit;
}

export function face(a: V,b: V,tri: Triangle): Approach {
  const ray=new Ray(a,b.clone().sub(a).normalize());
  const p=ray.intersectTriangle(tri.a,tri.b,tri.c,false,new V());
  if (p && p.distanceToSquared(a)<=a.distanceToSquared(b)) return pair(p,p);
  return [pair(a,tri.closestPointToPoint(a,new V())),pair(b,tri.closestPointToPoint(b,new V())),
    segments(a,b,tri.a,tri.b),segments(a,b,tri.b,tri.c),segments(a,b,tri.c,tri.a)].reduce(nearest);
}

export function between(x: RunPath,y: RunPath): Approach {
  let best=pair(x.points[0],y.points[0]);
  for(let i=1;i<x.points.length;i++) for(let j=1;j<y.points.length;j++)
    best=nearest(best,segments(x.points[i-1],x.points[i],y.points[j-1],y.points[j]));
  return best;
}

export function clearance(a: RunPath,distance: number,b?: RunPath) {
  const bare=distance-a.radius-(b?.radius ?? 0);
  return {bare, insulated:bare-a.insulation-(b?.insulation ?? 0)};
}

export function status(gap: number) {
  return Math.abs(gap)<1e-6 ? "Contact" : gap<0 ? "Overlap" : "Clear";
}

// Rack axes = Rz(angle) × piping axes. Translation cancels for displacements.
export function relativeMotion(pipeM:number[],rackMm:number[],angle:number) {
  const a=angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
  const [x,y,z]=rackMm.map(v=>v/1000);
  return [pipeM[0]-c*x-s*y,pipeM[1]+s*x-c*y,pipeM[2]-z];
}
