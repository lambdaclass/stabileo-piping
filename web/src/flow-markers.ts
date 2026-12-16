import * as THREE from "three";

export interface FlowMarker {
  key: string;
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  radius: number;
  spacing: number;
}

// Camera-facing chevrons sit just above the pipe skin. Projecting the signed
// tangent keeps the arrow readable as the user orbits or reverses the view.
export class FlowMarkers extends THREE.InstancedMesh {
  private projection = new THREE.Matrix4();
  private eye = new THREE.Matrix4();
  private height = 0;
  private readonly markers: FlowMarker[];
  constructor(markers: FlowMarker[]) {
    const geometry = new THREE.BufferGeometry();
    const vertices: number[] = [], colors: number[] = [], indices: number[] = [];
    for (const offset of [-.5,.5]) {
      for (const outline of [true,false]) {
        const base = vertices.length/3;
        const c = new THREE.Color(outline ? 0x102332 : 0xffd450);
        const a = outline ? .7 : .5, b = outline ? 1 : .79, w = outline ? .78 : .42;
        for (const [x,y] of [[a,0],[0,b],[-w,b],[a-w,0],[-w,-b],[0,-b]]) {
          vertices.push(offset+x,y,outline ? 0 : .025);
          colors.push(c.r,c.g,c.b);
        }
        for (const i of [0,1,2,0,2,3,0,3,4,0,4,5]) indices.push(base+i);
      }
    }
    geometry.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
    geometry.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
    geometry.setIndex(indices);
    super(geometry,new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,toneMapped:false}),markers.length);
    this.markers = markers;
    this.frustumCulled=false;
    this.count=0;
  }

  invalidate() { this.height=0; }

  orient(camera: THREE.Camera, height: number, isolated: Set<string>|null) {
    if (this.height===height && this.projection.equals(camera.projectionMatrix) && this.eye.equals(camera.matrixWorld)) return;
    this.height=height;
    this.projection.copy(camera.projectionMatrix);
    this.eye.copy(camera.matrixWorld);
    const m=new THREE.Matrix4(), dir=new THREE.Vector3(), up=new THREE.Vector3();
    const normal=new THREE.Vector3().setFromMatrixColumn(this.eye,2), p=new THREE.Vector3();
    let count=0;
    for (const {key,point,tangent,radius,spacing} of this.markers) {
      if (isolated && !isolated.has(key)) continue;
      const distance=camera instanceof THREE.PerspectiveCamera ? p.subVectors(camera.position,point).dot(normal) : 1;
      const pixel=2*distance/(height*this.projection.elements[5]);
      if (pixel<=0) continue;
      dir.copy(tangent).projectOnPlane(normal);
      const projection=dir.length();
      // End-on runs do not have a reliable direction in screen space.
      if (projection<.18 || spacing*projection/pixel < 26) continue;
      dir.normalize();
      up.crossVectors(normal,dir);
      const size=8*pixel;
      m.makeBasis(dir,up,normal).scale(p.setScalar(size));
      m.setPosition(p.copy(point).addScaledVector(normal,radius/projection+size*.16));
      this.setMatrixAt(count++,m);
    }
    this.count=count;
    this.instanceMatrix.needsUpdate=true;
  }
}
