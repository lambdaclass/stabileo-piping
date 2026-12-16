import {Box3, Euler, Matrix4, Plane, Triangle, Vector3 as V, Shape, ExtrudeGeometry} from "three";
import type {EnvelopeSpec} from "./catalog.ts";
import {face,segments,type Approach} from "./spatial.ts";

// A convex polygon extruded between two flat ends. Render and measure the same
// polygon, and include the cylinder's omitted arc in the search tolerance.
export function envelope(spec:EnvelopeSpec,anchor:Matrix4) {
  const angles=spec.rotationDeg.map(a=>a*Math.PI/180);
  const frame=anchor.clone().multiply(new Matrix4().makeTranslation(...spec.offsetM))
    .multiply(new Matrix4().makeRotationFromEuler(new Euler(angles[0],angles[1],angles[2],"ZYX")));
  const ring:V[]=[];
  let half:number, error=0;
  if(spec.shape==="box") {
    const [x,y,z]=spec.sizeM.map(n=>n/2);
    half=z;
    ring.push(new V(-x,-y,0),new V(x,-y,0),new V(x,y,0),new V(-x,y,0));
  } else {
    const radius=spec.diameterM/2, n=64;
    half=spec.lengthM/2;
    if(spec.shape==="cylinderX") frame.multiply(new Matrix4().makeRotationY(Math.PI/2));
    if(spec.shape==="cylinderY") frame.multiply(new Matrix4().makeRotationX(-Math.PI/2));
    for(let i=0;i<n;i++) ring.push(new V(radius*Math.cos(i*2*Math.PI/n),radius*Math.sin(i*2*Math.PI/n),0));
    error=radius*(1-Math.cos(Math.PI/n));
  }
  const planes=[new Plane(new V(0,0,1),-half),new Plane(new V(0,0,-1),-half)];
  const edges:[V,V][]=[];
  const bounds=new Box3();
  for(const [i,p] of ring.entries()) {
    const q=ring[(i+1)%ring.length];
    planes.push(new Plane().setFromNormalAndCoplanarPoint(new V(q.y-p.y,p.x-q.x,0).normalize(),p));
    const a=p.clone().setZ(-half), b=p.clone().setZ(half);
    edges.push([a,b],[a,q.clone().setZ(-half)],[b,q.clone().setZ(half)]);
    for(const v of [a,b]) bounds.expandByPoint(v.clone().applyMatrix4(frame));
  }
  return {spec,frame,inverse:frame.clone().invert(),ring,half,planes,edges,bounds,error};
}
export type Envelope=ReturnType<typeof envelope>;

export function envelopeMesh(v:Envelope) {
  const shape=new Shape();
  for(const [i,p] of v.ring.entries()) {
    if(i===0) shape.moveTo(p.x,p.y);
    else shape.lineTo(p.x,p.y);
  }
  shape.closePath();
  return new ExtrudeGeometry(shape,{depth:v.half*2,bevelEnabled:false})
    .translate(0,0,-v.half).applyMatrix4(v.frame);
}

// Clip the rack triangle against every face, including the cylinder caps.
// A face entering the interior is an intersection even if all of its vertices
// are outside the envelope. Mere surface contact is kept separate.
function intersection(tri:Triangle,v:Envelope) {
  let polygon=[tri.a,tri.b,tri.c];
  for(const plane of v.planes) {
    const next:V[]=[];
    let a=polygon.at(-1)!,da=plane.distanceToPoint(a);
    for(const b of polygon) {
      const db=plane.distanceToPoint(b);
      if((da>0)!==(db>0)) next.push(a.clone().lerp(b,da/(da-db)));
      if(db<=0) next.push(b);
      a=b; da=db;
    }
    if(!next.length) return;
    polygon=next;
  }
  const p=polygon.reduce((c,q)=>c.add(q),new V()).divideScalar(polygon.length);
  if(v.planes.every(plane=>plane.distanceToPoint(p)<-1e-6)) return p;
}

// Nearest point of the closed prism to a rack vertex, in prism coordinates.
function project(p:V,v:Envelope) {
  const z=Math.max(-v.half,Math.min(v.half,p.z));
  if(v.planes.every((plane,i)=>i<2 || plane.distanceToPoint(p)<=0)) return p.clone().setZ(z);
  let best=Infinity, result=new V();
  for(const [i,a] of v.ring.entries()) {
    const b=v.ring[(i+1)%v.ring.length];
    const dx=b.x-a.x,dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy)));
    const q=new V(a.x+t*dx,a.y+t*dy,z),d=q.distanceToSquared(p);
    if(d<best) { result=q; best=d; }
  }
  return result;
}

export function envelopeGap(v:Envelope,triangles:Triangle[],contains:(p:V)=>boolean) {
  const overlap=(p:V)=>({hit:{a:p,b:p,distance:0},overlap:true});
  const center=new V().setFromMatrixPosition(v.frame);
  if(contains(center)) return overlap(center);
  let best:Approach|undefined;
  for(const triangle of triangles) {
    const tri=triangle.clone();
    for(const p of [tri.a,tri.b,tri.c]) p.applyMatrix4(v.inverse);
    const cross=intersection(tri,v);
    if(cross) return overlap(cross.applyMatrix4(v.frame));
    if(best && best.distance<1e-9) continue;
    for(const b of [tri.a,tri.b,tri.c]) {
      const a=project(b,v),distance=a.distanceTo(b);
      if(!best || distance<best.distance) best={a,b,distance};
    }
    for(const [a,b] of v.edges) {
      const d=face(a,b,tri);
      if(!best || d.distance<best.distance) best=d;
    }
  }
  if(best) return {hit:{a:best.a.clone().applyMatrix4(v.frame),b:best.b.clone().applyMatrix4(v.frame),
    distance:best.distance},overlap:false};
}

// Clip a segment to the closed prism in its own coordinates. A segment can
// traverse both caps even when none of the prism edges are close to its axis.
function clipped(a:V,b:V,v:Envelope) {
  let low=0, high=1;
  for(const plane of v.planes) {
    // A rigid transform can put both ends of a coplanar edge a few ulps
    // outside. Snap to the plane before both rejection and interpolation.
    let da=plane.distanceToPoint(a), db=plane.distanceToPoint(b);
    if(Math.abs(da)<1e-10) da=0;
    if(Math.abs(db)<1e-10) db=0;
    if(da>0 && db>0) return;
    if(da>0) low=Math.max(low,da/(da-db));
    if(db>0) high=Math.min(high,da/(da-db));
    if(high<low) return;
  }
  return [a.clone().lerp(b,low),a.clone().lerp(b,high)];
}

// With no crossing, a minimum is either an endpoint projection or an
// edge-to-edge minimum, including the case of a segment parallel to a face.
function nearestOutside(a:V,b:V,v:Envelope,checkEdges=true) {
  const endpoint=(p:V)=>{
    const q=project(p,v);
    return {a:p,b:q,distance:p.distanceTo(q)};
  };
  let best=endpoint(a);
  const other=endpoint(b);
  if(other.distance<best.distance) best=other;
  if(checkEdges) for(const [c,d] of v.edges) {
    const pair=segments(a,b,c,d);
    if(pair.distance<best.distance) best=pair;
  }
  return best;
}

function world(hit:Approach,v:Envelope):Approach {
  return {a:hit.a.clone().applyMatrix4(v.frame),b:hit.b.clone().applyMatrix4(v.frame),distance:hit.distance};
}

export function pathToEnvelope(points:V[],v:Envelope):Approach {
  let best:Approach|undefined;
  let a=points[0].clone().applyMatrix4(v.inverse);
  for(const point of points.slice(1)) {
    const b=point.clone().applyMatrix4(v.inverse);
    const cross=clipped(a,b,v);
    if(cross) return world({a:cross[0],b:cross[0],distance:0},v);
    const hit=nearestOutside(a,b,v);
    if(!best || hit.distance<best.distance) best=hit;
    a=b;
  }
  if(!best) throw Error("A swept path needs at least two points.");
  return world(best,v);
}

export function betweenEnvelopes(left:Envelope,right:Envelope) {
  let best:Approach|undefined;
  const shared:V[]=[];
  // Every vertex of the convex intersection is an original vertex or an
  // edge/face crossing. Clip both ways, including fully contained edges.
  for(const [a,b] of [[left,right],[right,left]]) {
    const transform=b.inverse.clone().multiply(a.frame);
    for(const [start,end] of a.edges) {
      const p=start.clone().applyMatrix4(transform), q=end.clone().applyMatrix4(transform);
      const cross=clipped(p,q,b);
      if(cross) {
        for(const point of cross) shared.push(point.applyMatrix4(b.frame));
      } else if(!shared.length) {
        const hit=nearestOutside(p,q,b,a===left);
        if(!best || hit.distance<best.distance) {
          const pair=world(hit,b);
          best=a===left ? pair : {a:pair.b,b:pair.a,distance:pair.distance};
        }
      }
    }
  }
  if(!shared.length) return {hit:best!,overlap:false};
  // The centroid is interior for positive-volume intersections, including
  // coincident prisms whose edges all lie on each other's boundary.
  const center=shared.reduce((sum,p)=>sum.add(p),new V()).divideScalar(shared.length);
  const overlap=[left,right].every(v=>{
    const p=center.clone().applyMatrix4(v.inverse);
    return v.planes.every(plane=>plane.distanceToPoint(p)<-1e-9);
  });
  return {hit:{a:center,b:center,distance:0},overlap};
}
