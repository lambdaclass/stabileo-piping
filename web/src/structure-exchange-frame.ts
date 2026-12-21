import { solve_3d, version } from "./wasm/piping_wasm.js";
import { exchangeTemplate, type Exchange } from "./structure-exchange.ts";
import { fingerprint } from "./offline/snapshot.ts";
import type { Vec3 } from "./types.ts";

// This is deliberately a small, closed subset of Stabileo model code. Reject
// unfamiliar records and fields instead of silently dropping structural data.
export function bareFrame(text: string) {
  const nodes: Record<number,{id:number; x:number; y:number; z:number}> = {};
  const materials: Record<number,{id:number; e:number; nu:number}> = {};
  const sections: Record<number,{id:number; a:number; iy:number; iz:number; j:number}> = {};
  const elements: Record<number,{id:number; type:string; nodeI:number; nodeJ:number; materialId:number; sectionId:number}> = {};
  const supports: Record<number,{nodeId:number; rx:true; ry:true; rz:true; rrx:true; rry:true; rrz:true}> = {};
  const fixed = new Set<number>();
  let header = false, mode = false;
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    if (!header && line === "stabileo-model 1") { header = true; continue; }
    if (header && !mode && /^mode (3d|pro)$/.test(line)) { mode = true; continue; }
    const [kind, key, ...args] = line.split(/\s+/);
    const error = Error("Unsupported or invalid bare frame at line " + (i+1) + " (" + kind + "). Use the external return for other models.");
    if (!mode) throw error;
    const number = (s:string) => {
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s) || !Number.isFinite(+s)) throw error;
      return Number(s);
    };
    const index = (s:string) => {
      const n = number(s);
      if (!Number.isInteger(n) || n < 1 || n>0xffff_ffff) throw error;
      return n;
    };
    const id = index(key);
    function fields(tokens:string[], expected:string[]) {
      if (tokens.length !== expected.length) throw error;
      const data = new Map(tokens.map(t => {
        const [name, value, ...more] = t.split("=");
        if (!expected.includes(name) || more.length) throw error;
        return [name,value] as const;
      }));
      return expected.map(k => number(data.get(k)!));
    }
    if (kind==="node" && !nodes[id] && args.length===3) {
      const [x,y,z] = args.map(number);
      nodes[id] = {id,x,y,z};
    } else if (kind==="material" && !materials[id]) {
      const [e,nu] = fields(args,["e","nu"]);
      if (!(e>0 && nu>-1 && nu<0.5)) throw error;
      materials[id] = {id,e,nu};
    } else if (kind==="section" && !sections[id] && args.includes("declared=true")) {
      args.splice(args.indexOf("declared=true"),1);
      const [a,iy,iz,j] = fields(args,["a","iy","iz","j"]);
      // Equal bending inertias avoid any assumption about a section's roll.
      if (!(a>0 && iy>0 && iy===iz && j>0)) throw error;
      sections[id] = {id,a,iy,iz,j};
    } else if (kind==="member" && !elements[id] && args[0]==="frame") {
      const [materialId,sectionId] = fields(args.slice(3),["materialId","sectionId"]);
      elements[id] = {id,type:"frame",nodeI:index(args[1]),nodeJ:index(args[2]),materialId,sectionId};
    } else if (kind==="support" && !supports[id] && args.length===2 && args[1]==="fixed3d") {
      const nodeId = index(args[0]);
      if (fixed.has(nodeId)) throw error;
      fixed.add(nodeId);
      supports[id] = {nodeId,rx:true,ry:true,rz:true,rrx:true,rry:true,rrz:true};
    } else throw error;
  }
  if (!fixed.size || [...fixed].some(id=>!nodes[id]) || !Object.keys(elements).length)
    throw Error("Provide frame members and fixed3d restraints.");
  for (const e of Object.values(elements)) {
    if (!nodes[e.nodeI] || !nodes[e.nodeJ] || e.nodeI===e.nodeJ || !sections[e.sectionId] || !materials[e.materialId])
      throw Error("Unknown or invalid member reference at M"+e.id+".");
  }
  return {nodes, materials, sections, elements, supports};
}

type Action = {nodeId:number; fx:number; fy:number; fz:number; mx:number; my:number; mz:number};
type Output = {
  displacements:{nodeId:number;ux:number;uy:number;uz:number}[];
  reactions:Action[];
  structuredDiagnostics:{severity:string;message:string}[];
  equilibrium:{residualOk:boolean;equilibriumOk:boolean;relativeResidual:number};
};

// Uniform load over the true member length. The local axes follow Stabileo's
// compute_local_axes_3d with no roll or orientation override. Local z is the
// projection of global Z normal to the member (global X near vertical).
export function rackGravity(frame:ReturnType<typeof bareFrame>, densityKgM3:number) {
  if (!Number.isFinite(densityKgM3) || densityKgM3<=0)
    throw Error("Rack density must be a positive number in kg/m³.");
  const gravityMPerS2 = 9.80665;
  // Independently sum each physical weight at its midpoint in global axes.
  let totalWeightKN=0, mx=0, my=0;
  const loads = Object.values(frame.elements).map(e=>{
    const i=frame.nodes[e.nodeI], j=frame.nodes[e.nodeJ];
    const dx=j.x-i.x, dy=j.y-i.y, dz=j.z-i.z;
    const length=Math.sqrt(dx*dx+dy*dy+dz*dz);
    const q=-densityKgM3*frame.sections[e.sectionId].a*gravityMPerS2/1000;
    const weight=-q*length;
    if (!Number.isFinite(weight) || weight<=0)
      throw Error("Invalid length or self-weight at M"+e.id+".");
    totalWeightKN+=weight;
    mx-=weight*(i.y+j.y)/2;
    my+=weight*(i.x+j.x)/2;
    const x=dx/length, y=dy/length, z=dz/length;
    const vertical=Math.abs(z)>0.999;
    const norm=vertical ? Math.hypot(y,z) : Math.hypot(x,y);
    const qx=q*z, qy=vertical ? q*y/norm : 0, qz=vertical ? -q*x*z/norm : q*norm;
    return {type:"distributed",data:{elementId:e.id,qXI:qx,qXJ:qx,qYI:qy,qYJ:qy,qZI:qz,qZJ:qz}};
  });
  const resultant=[0,0,-totalWeightKN,mx,my,0];
  if (!resultant.every(Number.isFinite)) throw Error("Rack self-weight exceeds numeric range.");
  return {densityKgM3,gravityMPerS2,totalWeightKN,resultant,loads};
}

// Check all six resultants about one origin, including the force lever arms.
// A sum of free moments alone would not test the structural moment balance.
function balance(nodes:ReturnType<typeof bareFrame>["nodes"], actions:Action[], gravity?:number[]) {
  const net = gravity?.slice() ?? [0,0,0,0,0,0];
  for (const {nodeId,fx,fy,fz,mx,my,mz} of actions) {
    const {x,y,z} = nodes[nodeId];
    [fx,fy,fz,mx+y*fz-z*fy,my+z*fx-x*fz,mz+x*fy-y*fx].forEach((v,i)=>net[i]+=v);
  }
  if (!net.every(v=>Math.abs(v)<=1e-6)) throw Error("Global force or moment imbalance in the structural solution.");
  return net;
}

type Entry = Exchange["entries"][number];

// Use just one set of *total* references at a time. Never superpose the
// categories appended to the placed model on a reference total. Rack axes.
export function caseLoads(frame:ReturnType<typeof bareFrame>, e:Entry) {
  const angle = ((e.placement.rotationZDeg ?? 0)%360)*Math.PI/180;
  const c = Math.cos(angle), s = Math.sin(angle);
  return e.supports.map(({target,referenceLoad,pipe})=>{
    if (target.kind!=="node" || !(target.distanceM<=1e-6) || !frame.nodes[target.modelNodeId])
      throw Error("N"+pipe+" needs a coincident structural node for the local solve.");
    const [x,y,z,u,v,w] = referenceLoad;
    return {type:"nodal" as const,data:{nodeId:target.modelNodeId,
      fx:c*x-s*y,fy:s*x+c*y,fz:z,mx:c*u-s*v,my:s*u+c*v,mz:w}};
  });
}

export async function prepareFrame(text:string, exchange:Exchange, densityKgM3?:number) {
  if (await fingerprint(text)!==exchange.rackSha256) throw Error("Structural model changed.");
  const frame = bareFrame(text);
  const selfWeight = densityKgM3===undefined ? null : rackGravity(frame,densityKgM3);
  return {frame,selfWeight};
}

export async function solveFrame(text:string, exchange:Exchange, densityKgM3?:number) {
  const {frame,selfWeight} = await prepareFrame(text,exchange,densityKgM3);
  const template = exchangeTemplate(exchange);
  const evidence = exchange.entries.map(e=>{
    const loads = caseLoads(frame,e);
    const out:Output = solve_3d({...frame,loads:selfWeight ? [...loads,...selfWeight.loads] : loads});
    const eq = out.equilibrium;
    if (!eq?.equilibriumOk || !eq.residualOk || !(eq.relativeResidual<=1e-6) ||
        out.structuredDiagnostics.some(d=>d.severity==="error"))
      throw Error("Unresolved structural equilibrium for "+e.caseKey+".");
    const resultant = balance(frame.nodes,[...loads.map(l=>l.data),...out.reactions],selfWeight?.resultant);
    const motion = new Map(out.displacements.map(d=>[d.nodeId,d]));
    const rows = e.rackNodes.map(node=>{
      const d = motion.get(node);
      if (!d) throw Error("Missing structural result at N"+node+".");
      const xyz:Vec3 = [d.ux*1000,d.uy*1000,d.uz*1000];
      if (!xyz.every(Number.isFinite)) throw Error("Invalid displacement at N"+node+".");
      return {node,xyz};
    });
    const resultCase = "Stabileo linear 3D · "+e.caseKey+
      (selfWeight ? " total + rack self-weight ("+selfWeight.densityKgM3+" kg/m³)" : " total only");
    const warnings = out.structuredDiagnostics.filter(d=>d.severity!=="info").map(d=>d.message);
    return {caseKey:e.caseKey,resultCase,rows,loads,reactions:out.reactions,resultant,relativeResidual:eq.relativeResidual,warnings};
  });
  const cases = template.cases.map((entry,i)=>({...entry,...evidence[i]}));
  return {...template, cases, version:version(), frame, selfWeight,
    scope:"Linear rack without piping feedback. Case loads are pipe totals. Nodal loads and reactions in rack axes, kN and kN·m. Resultants about rack origin. "+
      (selfWeight ? "Each case also includes selfWeight.loads once, in member axes (kN/m), gravity in rack −Z." : "No rack self-weight.")};
}
