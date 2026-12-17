import { BufferGeometry, Float32BufferAttribute, Vector3 as V, type Curve } from "three";

// Intersect successive tangents to the effective bend circle. Equal increments
// give N mitre planes and N+1 straight pieces without shifting either terminal.
export function miterPath(curve:Curve<V>,radius:number,angle:number,count:number) {
  if(!Number.isInteger(count) || count<1 || count>128 || !(angle>0 && angle<Math.PI && radius>0)) return;
  const points=[curve.getPoint(0)];
  const half=radius*Math.tan(angle/(2*count));
  for(let i=0;i<count;i++) points.push(curve.getPoint(i/count).addScaledVector(curve.getTangent(i/count),half));
  points.push(curve.getPoint(1));
  // Keep the half-length split on a joint or insert a collinear midpoint.
  if(points.length%2===0) {
    const i=points.length/2;
    points.splice(i,0,points[i-1].clone().lerp(points[i],.5));
  }
  return points;
}

export function pathLength(points:V[]) {
  return points.slice(1).reduce((sum,p,i)=>sum+p.distanceTo(points[i]),0);
}

// Both adjoining cylinders meet in the same elliptical cross-section.
export function miterShell(points:V[],radius:number,seg:number,first:number,last:number) {
  const dirs=points.slice(1).map((p,i)=>p.clone().sub(points[i]).normalize());
  const normal=dirs[0].clone().cross(dirs.at(-1)!).normalize();
  const positions:number[]=[],indices:number[]=[];
  for(let i=first;i<=last;i++) {
    const a=dirs[Math.max(0,i-1)],b=dirs[Math.min(i,dirs.length-1)];
    const axis=a.clone().add(b).normalize();
    const inPlane=normal.clone().cross(axis).multiplyScalar(radius/axis.dot(a));
    for(let k=0;k<seg;k++) {
      const angle=2*Math.PI*k/seg;
      const p=points[i].clone().addScaledVector(inPlane,Math.cos(angle)).addScaledVector(normal,radius*Math.sin(angle));
      positions.push(p.x,p.y,p.z);
      if(i===last) continue;
      const m=(i-first)*seg+k, n=(i-first)*seg+(k+1)%seg;
      indices.push(m,n,m+seg,n,n+seg,m+seg);
    }
  }
  const g=new BufferGeometry();
  g.setAttribute("position",new Float32BufferAttribute(positions,3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

export function reducerShell(a:V,b:V,axis:V,r0:number,r1:number,seg:number) {
  const y=new V(0,0,1);
  if(Math.abs(axis.z)>.99) y.set(0,1,0);
  y.cross(axis).normalize();
  const z=axis.clone().cross(y);
  const positions:number[]=[], indices:number[]=[];
  for(let k=0;k<seg;k++) {
    const t=2*Math.PI*k/seg;
    const d=y.clone().multiplyScalar(Math.cos(t)).addScaledVector(z,Math.sin(t));
    positions.push(...a.clone().addScaledVector(d,r0).toArray(),...b.clone().addScaledVector(d,r1).toArray());
    const i=k*2,j=(k+1)%seg*2;
    indices.push(i,j,i+1,j,j+1,i+1);
  }
  const g=new BufferGeometry();
  g.setAttribute("position",new Float32BufferAttribute(positions,3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/** An imported reducer is two straight analysis members with a synthetic midpoint.
 * Recover parallel end planes from the adjacent run. Refuse edited or ambiguous
 * geometry rather than moving a connection to make the fitting look plausible. */
export function importedTaper(start: V, mid: V, end: V, inlet: number, outlet: number, reference: V) {
  const delta = end.clone().sub(start);
  const axis = reference.clone().normalize();
  if (axis.dot(delta) < 0) axis.negate();
  const length = axis.dot(delta);
  const offset = delta.clone().addScaledVector(axis, -length).length();
  if (length <= 1e-6 || Math.abs(inlet - outlet) < 1e-6 ||
      start.clone().lerp(end, .5).distanceTo(mid) > 1e-6 ||
      (offset > .001 && Math.abs(offset - Math.abs(inlet - outlet) / 2) > .001)) return;
  return {axis, midOd: (inlet + outlet) / 2, eccentric: offset > .001};
}
