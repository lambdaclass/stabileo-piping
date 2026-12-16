import {signature} from "./view-signature.ts";
import { face, type Approach, type RunPath } from "./spatial.ts";
import * as THREE from "three";
import type { StabileoPlacement, Vec3 } from "./types.ts";

interface Section {
  name?: string;
  shape?: string;
  h?: number;
  b?: number;
  t?: number;
  tw?: number;
  tf?: number;
  rotation?: number;
}
interface Member {
  id: number;
  nodeI: number;
  nodeJ: number;
  start: Vec3;
  end: Vec3;
  attrs: {
    materialId?: number;
    sectionId?: number;
    rollAngle?: number;
    localYx?: number;
    localYy?: number;
    localYz?: number;
    variableSection?: unknown;
  };
}
export interface StructuralPreview {
  materials?: Record<number,{name?:string;gradeId?:string}>;
  members: Member[];
  sections: Record<number, Section>;
  skipped: number;
}

// Three samples each ellipse with twice the requested curve segment count.
const curveSegments=10;

// Stabileo section coordinates are local y (width) and z (depth), in metres.
// Only use explicit dimensions. A catalogue name alone cannot define an outline.
function outline(section: Section): THREE.Shape | undefined {
  const {shape, b = 0, h = 0, tw = 0, tf = 0, t = 0} = section;
  if (![b,h,tw,tf,t].every(Number.isFinite)) return;
  const y = b / 2, z = h / 2, w = tw / 2;
  const profile = new THREE.Shape();
  if (shape === "CHS") {
    const r = z || y;
    if (!(r > t && t > 0)) return;
    profile.absarc(0,0,r,0,Math.PI*2,false);
    profile.holes.push(new THREE.Path().absarc(0,0,r-t,0,Math.PI*2,true));
    return profile;
  }
  if (y <= 0 || z <= 0) return;
  if ((shape === "H" || shape === "I") && w > 0 && w < y && tf > 0 && tf < z) {
    const a = z - tf;
    profile.moveTo(-y,-z).lineTo(y,-z).lineTo(y,-a).lineTo(w,-a)
      .lineTo(w,a).lineTo(y,a).lineTo(y,z).lineTo(-y,z).lineTo(-y,a)
      .lineTo(-w,a).lineTo(-w,-a).lineTo(-y,-a);
  } else if (shape === "L" && t > 0 && t < Math.min(b,h)) {
    profile.moveTo(-y,-z).lineTo(y,-z).lineTo(y,t-z).lineTo(t-y,t-z).lineTo(t-y,z).lineTo(-y,z);
  } else if (shape === "U" && tw > 0 && tw < b && tf > 0 && tf < z) {
    // Stabileo locates the channel axis on the outer web face.
    profile.moveTo(0,-z).lineTo(b,-z).lineTo(b,tf-z).lineTo(tw,tf-z)
      .lineTo(tw,z-tf).lineTo(b,z-tf).lineTo(b,z).lineTo(0,z);
  } else if (shape === "T" && w > 0 && w < y && tf > 0 && tf < h) {
    profile.moveTo(-w,-z).lineTo(w,-z).lineTo(w,z-tf).lineTo(y,z-tf)
      .lineTo(y,z).lineTo(-y,z).lineTo(-y,z-tf).lineTo(-w,z-tf);
  } else if (shape === "rect" || (shape === "RHS" && t > 0 && t < Math.min(y,z))) {
    profile.moveTo(-y,-z).lineTo(y,-z).lineTo(y,z).lineTo(-y,z);
    if (shape === "RHS") {
      const hole = new THREE.Path();
      hole.moveTo(t-y,t-z).lineTo(t-y,z-t).lineTo(y-t,z-t).lineTo(y-t,t-z).closePath();
      profile.holes.push(hole);
    }
  } else return;
  profile.closePath();
  return profile;
}

function memberMatrix(member: Member, section: Section): THREE.Matrix4 | undefined {
  const start = new THREE.Vector3(...member.start);
  const axis = new THREE.Vector3(...member.end).sub(start);
  const x = axis.clone().normalize();
  const { localYx, localYy, localYz, rollAngle = 0 } = member.attrs;
  const up = Math.abs(x.z) > 0.999 ? new THREE.Vector3(1,0,0) : new THREE.Vector3(0,0,1);
  const explicit = [localYx, localYy, localYz].some(v => v != null);
  if (explicit && ![localYx, localYy, localYz].every(Number.isFinite)) return;
  const y = explicit ? new THREE.Vector3(localYx,localYy,localYz).projectOnPlane(x) : up.cross(x);
  const rotation = section.rotation ?? 0;
  if (y.lengthSq() < 1e-20 || !Number.isFinite(rollAngle) || !Number.isFinite(rotation)) return;
  y.normalize().applyAxisAngle(x, THREE.MathUtils.degToRad(rotation + rollAngle));
  return new THREE.Matrix4().makeBasis(y, x.clone().cross(y), axis).setPosition(start);
}

/** Standalone reference layer. Never contributes to pipe picking, supports or the solver. */
export class StructuralLayer extends THREE.Group {
  readonly bounds = new THREE.Box3();
  readonly profiles: number;
  readonly axes: number;
  readonly skipped: number;

  readonly data: StructuralPreview;
  readonly dataSignature: string;
  private readonly parts = new Map<number,{mesh:THREE.InstancedMesh;index:number;matrix:THREE.Matrix4;arcError:number}>();
  constructor(data: StructuralPreview) {
    super();
    this.data=data;
    this.dataSignature=signature(data);
    const groups = new Map<number, {ids:number[]; shape?: THREE.Shape; matrices: THREE.Matrix4[]}>();
    const lines: number[] = [];
    this.skipped = data.skipped;
    for (const member of data.members) {
      const id = member.attrs.sectionId;
      const sec = id != null ? data.sections[id] : undefined;
      if (sec && id != null && !member.attrs.variableSection) {
        let group = groups.get(id);
        if (!group) {
          group = {ids:[],shape: outline(sec), matrices: []};
          groups.set(id, group);
        }
        const matrix = group.shape && memberMatrix(member, sec);
        if (matrix) { group.ids.push(member.id); group.matrices.push(matrix); continue; }
      }
      lines.push(...member.start, ...member.end);
    }
    for (const [sectionId,{ids, shape, matrices}] of groups) {
      if (!shape || !matrices.length) continue;
      const section=data.sections[sectionId];
      // The outer sagitta bounds both the outer and the inner polygon.
      const radius=section.shape==="CHS" ? (section.h || section.b || 0)/2 : 0;
      const arcError=radius*(1-Math.cos(Math.PI/(2*curveSegments)));
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, curveSegments });
      const material = new THREE.MeshStandardMaterial({ color: 0x846e56, metalness: 0.24, roughness: 0.64 });
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
      matrices.forEach((m,i) => {
        mesh.setMatrixAt(i,m);
        // InstancedMesh rounds translations to Float32. Keep the original
        // matrix for measurements, particularly with survey coordinates.
        this.parts.set(ids[i],{mesh,index:i,matrix:m,arcError});
      });
      mesh.receiveShadow = true;
      this.add(mesh);
    }
    this.axes = lines.length / 6;
    this.profiles = data.members.length - this.axes;
    if (lines.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(lines,3));
      this.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color:0xbf976b })));
    }
  }

  inspect(id:number) {
    const member=this.data.members.find(m=>m.id===id);
    if (!member) return;
    const {sectionId,materialId}=member.attrs;
    const sec=sectionId==null ? undefined : this.data.sections[sectionId];
    const mat=materialId==null ? undefined : this.data.materials?.[materialId];
    const points=[member.start,member.end].map(p=>new THREE.Vector3(...p).applyMatrix4(this.matrixWorld));
    const profile=this.parts.has(id);
    return {member,points,profile,shape:sec?.name || sec?.shape || "Unknown section",
      material:mat?.name || mat?.gradeId || (materialId==null ? "Material missing" : "Material #"+materialId)};
  }

  highlight(id:number) {
    for (const [key,{mesh,index}] of this.parts) {
      mesh.setColorAt(index,key===id ? new THREE.Color(4,1.6,0.12) : new THREE.Color(1,1,1));
      mesh.instanceColor!.needsUpdate=true;
    }
  }

  profileError(id:number) {
    return this.parts.get(id)?.arcError ?? 0;
  }

  memberBoxes() {
    const result=[];
    for(const [id,{mesh,matrix,arcError}] of this.parts) {
      const m=matrix.clone().premultiply(this.matrixWorld);
      if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      result.push({id,box:mesh.geometry.boundingBox!.clone().applyMatrix4(m).expandByScalar(arcError)});
    }
    return result;
  }

  surface(id:number) {
    const part=this.parts.get(id);
    if (!part) return;
    const {mesh,matrix}=part;
    const m=matrix.clone().premultiply(this.matrixWorld);
    const contains=(p:THREE.Vector3)=>{
      const local=p.clone().applyMatrix4(m.clone().invert());
      if(local.z<=0 || local.z>=1) return false;
      const shape=(mesh.geometry as THREE.ExtrudeGeometry).parameters.shapes as THREE.Shape;
      const inside=(ring:THREE.Vector2[])=>{
        let result=false;
        for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
          const a=ring[i],b=ring[j];
          if((a.y>local.y)!==(b.y>local.y) && local.x<(b.x-a.x)*(local.y-a.y)/(b.y-a.y)+a.x) result=!result;
        }
        return result;
      };
      const rings=shape.extractPoints(curveSegments);
      return inside(rings.shape) && !rings.holes.some(inside);
    };
    const attr=mesh.geometry.getAttribute("position");
    const point=(i:number)=>new THREE.Vector3().fromBufferAttribute(attr,i).applyMatrix4(m);
    const triangles:THREE.Triangle[]=[];
    // ExtrudeGeometry is non-indexed. Test both the caps and the profile walls.
    for (let i=0;i<attr.count;i+=3) {
      const tri=new THREE.Triangle(point(i),point(i+1),point(i+2));
      if (tri.getArea()) triangles.push(tri);
    }
    return {triangles,contains};
  }

  approach(path:RunPath,id:number): Approach | undefined {
    const surface=this.surface(id);
    if(!surface) return;
    // A whole run can be embedded without ever intersecting a triangle.
    if(surface.contains(path.points[0])) return {a:path.points[0],b:path.points[0],distance:0};
    let best:Approach|undefined;
    for(const tri of surface.triangles) {
      for (let j=1;j<path.points.length;j++) {
        const hit=face(path.points[j-1],path.points[j],tri);
        if (!best || best.distance>hit.distance) best=hit;
      }
    }
    return best;
  }

  place({originM = [0,0,0], translationM = [0,0,0], rotationZDeg = 0}: StabileoPlacement = {}): void {
    // Inverse of the piping-to-structure placement used by the load sheet.
    this.rotation.z = -THREE.MathUtils.degToRad(rotationZDeg);
    this.position.set(...translationM).negate().applyQuaternion(this.quaternion).add(new THREE.Vector3(...originM));
    this.updateMatrixWorld(true);
    this.bounds.setFromObject(this);
  }

  setFaded(faded: boolean): void {
    for (const part of this.children) {
      if (part instanceof THREE.Mesh || part instanceof THREE.LineSegments) {
        part.material.transparent = faded;
        part.material.depthWrite = !faded;
        part.material.opacity = faded ? 0.22 : 1;
        part.material.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const part of this.children) {
      if (part instanceof THREE.InstancedMesh) part.dispose();
      if (part instanceof THREE.Mesh || part instanceof THREE.LineSegments) {
        part.geometry.dispose();
        part.material.dispose();
      }
    }
    this.removeFromParent();
  }
}

// Explicitly opt-in demonstration for the pump example. Never sent to the solver or load export.
export const EXAMPLE_RACK = `stabileo-model 1
mode 3d
section 1 shape="H" b=0.20 h=0.20 tw=0.009 tf=0.015
section 2 shape="I" b=0.14 h=0.24 tw=0.008 tf=0.012
section 3 shape="RHS" b=0.08 h=0.08 t=0.006
node 1 7 -1 0
node 2 7 1 0
node 3 11.5 -1 0
node 4 11.5 1 0
node 5 16 -1 0
node 6 16 1 0
node 7 7 -1 2.96
node 8 7 1 2.96
node 9 11.5 -1 2.96
node 10 11.5 1 2.96
node 11 16 -1 2.96
node 12 16 1 2.96
member 1 frame 1 7 sectionId=1
member 2 frame 2 8 sectionId=1
member 3 frame 3 9 sectionId=1
member 4 frame 4 10 sectionId=1
member 5 frame 5 11 sectionId=1
member 6 frame 6 12 sectionId=1
member 7 frame 7 8 sectionId=2
member 8 frame 9 10 sectionId=2
member 9 frame 11 12 sectionId=2
member 10 frame 7 9 sectionId=2
member 11 frame 9 11 sectionId=2
member 12 frame 8 10 sectionId=2
member 13 frame 10 12 sectionId=2
member 14 truss 3 11 sectionId=3
member 15 truss 4 12 sectionId=3
member 16 truss 5 9 sectionId=3
member 17 truss 6 10 sectionId=3`;
