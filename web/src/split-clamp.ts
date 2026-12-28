import * as THREE from "three";

// Display proportions in bolt diameters. These are not a fastener specification.
const washerRadius = 1.05, washerHeight = .16, headHeight = .65, nutHeight = .8;
const projection = .32, endMargin = 1.35;
const fields = ["od", "width", "band", "gap", "lug", "bolt", "reach"];

export function validateClamp(mm: Record<string, number>): void {
  if (!mm || fields.some(key => !Number.isFinite(mm[key]) || mm[key] < .1 || mm[key] > 10000))
    throw Error("Enter all seven clamp dimensions in mm (0.1–10,000).");
  const {od, width, gap, lug, bolt, reach} = mm;
  if (gap / 2 + lug >= od / 2) throw Error("The gap and both lugs must fit below the pipe crown.");
  // Compare in tenths to admit exact decimal limits such as 25.2 and 13.2 for a 12 mm bolt.
  if (10 * width < (20 * washerRadius) * bolt) throw Error("Clamp width must accommodate the washers.");
  if (mm.pitch!==undefined && (!Number.isFinite(mm.pitch) || 10*mm.pitch<21*bolt || 10*width<10*mm.pitch+21*bolt))
    throw Error("Check bolt pitch, washer spacing and band width.");
  if (10 * reach < 11 * bolt) throw Error("Increase bolt reach to clear the band and lug root.");
}

/** Centred local XYZ box in mm. Extend both Z faces to include the longer nut end. */
export function clampBounds(mm: Record<string, number>): [number, number, number] {
  validateClamp(mm);
  const {od, width, band, gap, lug, bolt, reach} = mm;
  const outer = od / 2 + band;
  const hardware = gap / 2 + lug + (washerHeight + nutHeight + projection) * bolt;
  return [width, 2 * (outer + reach + endMargin * bolt), 2 * Math.max(outer, hardware)];
}

const yz = new THREE.Matrix4().makeBasis(
  new THREE.Vector3(0,1,0), new THREE.Vector3(0,0,1), new THREE.Vector3(1,0,0));

function extrude(shape: THREE.Shape, bottom: number, height: number, bevel = 0) {
  return new THREE.ExtrudeGeometry(shape, {
    depth: height - 2 * bevel, curveSegments: 12, bevelEnabled: bevel > 0,
    bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1,
  }).translate(0,0,bottom+bevel);
}

function bore(shape: THREE.Shape, y: number, radius: number, x=0) {
  const hole = new THREE.Path();
  hole.absarc(x,y,radius,0,2*Math.PI,true);
  shape.holes.push(hole);
}

/** Upper YZ section, including the curved transitions into both flat ears. */
function upperBand(r: number, outer: number, halfGap: number, lug: number, fillet: number, width: number) {
  const face = halfGap + lug, join = outer + fillet;
  // Each root fillet is tangent to the OD of the band and the top of the lug.
  const z = face + fillet, y = Math.sqrt(join * join - z * z);
  const phi = Math.atan2(z,y), start = Math.asin(halfGap/r);
  const shape = new THREE.Shape();
  shape.moveTo(join,halfGap);
  const inner = Math.sqrt(r*r - halfGap*halfGap);
  shape.lineTo(inner,halfGap);
  // Circumscribe the bare pipe so the chords of the mesh do not cut into it.
  const sweep = Math.PI - 2 * start;
  const stepLimit = Math.min(Math.PI/48, 2*Math.acos(r/(r+.2*(outer-r))));
  const segments = 2 * Math.ceil(sweep/(2*stepLimit));
  const step = sweep/segments, tangent = r/Math.cos(step/2);
  for (let i=0; i<segments; i++) {
    const a = start + (i+.5)*step;
    shape.lineTo(tangent*Math.cos(a),tangent*Math.sin(a));
  }
  shape.lineTo(-inner,halfGap);
  shape.lineTo(-join,halfGap);
  shape.lineTo(-join,face);
  const arc = (u:number,v:number,radius:number,a:number,b:number,n:number) => {
    for (let i=0;i<=n;i++) {
      const theta = a+(b-a)*i/n;
      shape.lineTo(u+radius*Math.cos(theta),v+radius*Math.sin(theta));
    }
  };
  arc(-y,z,fillet,-Math.PI/2,-phi,6);
  arc(0,0,outer,Math.PI-phi,phi,segments);
  arc(y,z,fillet,phi-Math.PI,-Math.PI/2,6);
  shape.lineTo(join,face);
  shape.closePath();
  return extrude(shape,-width/2,width).applyMatrix4(yz);
}

/** Punched ear on the +Y side. Round only the two outboard corners. */
function ear(width:number, join:number, axis:number, gap:number, lug:number, d:number, rows:number[]) {
  const shape = new THREE.Shape(), end = axis+endMargin*d, half = width/2, corner = .48*d;
  shape.moveTo(-half,join);
  shape.lineTo(half,join);
  shape.lineTo(half,end-corner);
  shape.quadraticCurveTo(half,end,half-corner,end);
  shape.lineTo(-half+corner,end);
  shape.quadraticCurveTo(-half,end,-half,end-corner);
  shape.closePath();
  for(const x of rows) bore(shape,axis,.56*d,x);
  return extrude(shape,gap/2,lug);
}

function hex(d:number, from:number, height:number, nut:boolean) {
  const shape = new THREE.Shape();
  for (let i=0;i<6;i++) {
    const a = (i+.5)*Math.PI/3, x = .88*d*Math.cos(a), y = .88*d*Math.sin(a);
    if (!i) shape.moveTo(x,y);
    else shape.lineTo(x,y);
  }
  shape.closePath();
  if (nut) bore(shape,0,.56*d);
  return extrude(shape,from,height,.04*d);
}

/**
 * Visual hardware only. Input dimensions are mm. Baked local vertices are in
 * metres, centred on the bare pipe, with +X axial, +Z up and the split at Z=0.
 * Each call transfers one independent geometry to the viewer's support batch.
 */
export function splitClamp(mm: Record<string, number>, add: (geometry: THREE.BufferGeometry, color: number) => void): void {
  validateClamp(mm);
  const {od,width,band,gap,lug,bolt:d,reach} = mm;
  const outer = od/2 + band, axis = outer + reach, face = gap/2 + lug;
  const fillet = Math.min(.45*lug, .25*(outer-face), .5*(reach-washerRadius*d));
  const send = (part:string,g:THREE.BufferGeometry,color:number) => {
    g.name = part;
    g.clearGroups();
    add(g.scale(.001,.001,.001),color);
  };
  const arch = upperBand(od/2,outer,gap/2,lug,fillet,width);
  const rows = mm.pitch===undefined ? [0] : [-mm.pitch/2,mm.pitch/2];
  const tab = ear(width,outer+fillet,axis,gap,lug,d,rows);
  const washer = new THREE.Shape();
  washer.absarc(0,0,washerRadius*d,0,2*Math.PI,false);
  bore(washer,0,.56*d);
  const ring = extrude(washer,face,washerHeight*d);
  const seat = face + washerHeight*d;
  const nutFace = seat + nutHeight*d;
  const head = hex(d,seat,headHeight*d,false);
  const nut = hex(d,-nutFace,nutHeight*d,true);
  const end = nutFace + projection*d;
  const shank = new THREE.CylinderGeometry(.5*d,.5*d,seat+end,24)
    .rotateX(Math.PI/2).translate(0,0,(seat-end)/2);

  // Construct just one of each repeated part. Clone before passing the
  // original to the sink, which may immediately transform or dispose of it.
  send("band",arch.clone().rotateX(Math.PI),0x387c88);
  send("band",arch,0x387c88);
  for (const side of [-1,1]) {
    const y = side*axis;
    const plate = side<0 ? tab.clone().rotateZ(Math.PI) : tab;
    send("lug",plate.clone().rotateY(Math.PI),0x387c88);
    send("lug",plate,0x387c88);
    for(const x of rows) {
      const copy=(part:THREE.BufferGeometry)=>side<0 || x!==rows.at(-1) ? part.clone() : part;
      send("washer",ring.clone().rotateX(Math.PI).translate(x,y,0),0x557084);
      send("washer",copy(ring).translate(x,y,0),0x557084);
      send("bolt",copy(shank).translate(x,y,0),0x627f94);
      send("head",copy(head).translate(x,y,0),0xb2c6d3);
      send("nut",copy(nut).translate(x,y,0),0x9cb3bf);
    }
  }
}
