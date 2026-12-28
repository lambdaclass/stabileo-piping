import { validateAttachments, type EquipmentAttachment } from "./equipment-attachment.ts";
import { libraryAssignment, librarySites, libraryVolumes, type ComponentTemplate } from "./catalog-library.ts";
import { getPipeOdM } from "./pipe-od.ts";
import { Vector3 } from "three";
import type { PipingEdge, PipingNetwork, Vec3 } from "./types.ts";

export const valveFamilies=["gate","globe","ball","butterfly","check","control"] as const;
export const nodeFamilies=["blindFlange","gauge","transmitter","flowmeter","tank","vessel","exchanger","uBolt","trunnion","constantHanger","variableHanger"] as const;
export interface Handwheel {
  odM:number;
  heightM:number; // Pipe centreline to the centre plane of the round rim.
  rimM:number;
  rollDeg?:number;
}
export interface ValveSpec {
  handwheel?:Handwheel;
  edge:number;
  dn:number;
  family:typeof valveFamilies[number];
  actuator:"manual"|"electric"|"pneumatic"|"none";
  connection:"weldNeck"|"slipOn"|"weld"|"union";
  faceM:number;
  native?:boolean;
  pressureClass:string;
}
const dimensioned = {pipeShoe:"Sliding shoe", splitClamp:"2-bolt clamp", fourBoltClamp:"4-bolt clamp"};
export function accessoryLabel(item:Accessory) {
  const name=Object.hasOwn(dimensioned,item.family) ? dimensioned[item.family as keyof typeof dimensioned] : item.family;
  return item.tag+" · "+name;
}

export interface Accessory {
  template?:ComponentTemplate;
  extensionMm?:number;
  tag:string;
  node:number;
  // A sliding shoe needs a complete library template, beyond the generic diameter and height.
  family:typeof nodeFamilies[number] | keyof typeof dimensioned;
  diameterM:number;
  heightM:number;
  rotationDeg?:number;
}
export interface LineSpec { edge:number; system:string; line:string; dn:number }
export interface ReducerSpec {
  edge:number;
  family:"eccentric"|"concentric";
  inletOdM:number;
  outletOdM:number;
  axis:[number,number,number];
}
export const envelopeParts = {
  body:"Body", inletFlange:"Inlet flange", outletFlange:"Outlet flange", actuator:"Actuator",
  stem:"Stem", equipment:"Equipment", support:"Support", instrument:"Instrument", accessory:"Accessory",
  bonnet:"Bonnet", coupling:"Coupling", motor:"Motor", base:"Base"
} as const;
export type EnvelopeSpec = {
  templateSource?:Pick<ComponentTemplate,"maker"|"model"|"revision"|"url"|"modified">;
  anchor:"edge"|"node";
  id:number;
  dn?:number;
  edgeKind?:string;
  part:keyof typeof envelopeParts;
  offsetM:Vec3;
  rotationDeg:Vec3;
} & ({shape:"box"; sizeM:Vec3} | {shape:"cylinderX"|"cylinderY"|"cylinderZ"; diameterM:number; lengthM:number});

export interface VisualCatalog {
  equipmentMeshes?: EquipmentAttachment[];
  envelopes:EnvelopeSpec[];
  reducers:ReducerSpec[];
  spec:string;
  source:string;
  revision:string;
  valves:ValveSpec[];
  accessories:Accessory[];
  lines:LineSpec[];
}

function validText(v:unknown) { return typeof v==="string" && v.trim().length>0 && v.length<=120; }
function dimension(v:number) { return Number.isFinite(v) && v>=0.0001 && v<=1000; }

export function parseCatalog(text:string,net:PipingNetwork):VisualCatalog {
  const data=JSON.parse(text);
  if(!data || ![data.spec,data.source,data.revision].every(validText)) throw Error("Expected spec, source and revision.");
  const {valves=[],accessories=[],lines=[],reducers=[],envelopes=[],equipmentMeshes=[]}=data;
  if(![valves,accessories,lines,reducers,envelopes,equipmentMeshes].every(Array.isArray) || !(equipmentMeshes.length+envelopes.length+reducers.length+valves.length+accessories.length+lines.length))
    throw Error("Expected at least one catalog assignment.");
  const nodes=new Map(net.nodes.map(n=>[n.id,n]));
  const edges=new Map(net.edges.map(e=>[e.id,e]));
  const generated:EnvelopeSpec[]=[];
  let triangles=0;
  if(accessories.some((a:Accessory)=>a?.template!==undefined)) {
    const site=librarySites(net);
    const mountLengths=new Map<number,number>();
    for(const item of accessories as Accessory[]) {
      if(item?.template===undefined) continue;
      const node=nodes.get(item.node);
      if(!node) throw Error("Unknown library node.");
      const t=item.template;
      const expected=libraryAssignment(t,node.id,item.tag,item.rotationDeg!,item.extensionMm);
      if(item.family!==t.family || item.diameterM!==expected.diameterM || item.heightM!==expected.heightM ||
         site(t,node,item.rotationDeg!)!==item.rotationDeg || item.extensionMm!==expected.extensionMm)
        throw Error("N"+item.node+" · inconsistent library dimensions or changed mounting. Reapply the template.");
      if(t.family==="splitClamp" || t.family==="fourBoltClamp") mountLengths.set(node.id,t.mm.width);
      triangles+=(t.trianglesMm?.length??0)/9;
      if(triangles>50000) throw Error("Limit the catalog to 50,000 imported triangles.");
      if(t.family==="pipeShoe") mountLengths.set(node.id,t.mm.length);
      generated.push(...libraryVolumes(item));
    }
    if(mountLengths.size>1) for(const {id,from,to} of net.edges) {
      const left=mountLengths.get(from), right=mountLengths.get(to);
      if(left===undefined || right===undefined) continue;
      const spacing=new Vector3(...nodes.get(from)!.position).distanceTo(new Vector3(...nodes.get(to)!.position));
      if((left+right)/2000>spacing) throw Error("E"+id+" · adjacent mounts overlap. Check lengths at N"+from+" and N"+to+".");
    }
  }
  // The in-memory catalog is also revalidated by the history manager. Its
  // derived volumes must still match. Exported files store the template only.
  const previous=envelopes.filter((e:EnvelopeSpec)=>e?.templateSource!==undefined);
  if(previous.length && JSON.stringify(previous)!==JSON.stringify(generated))
    throw Error("Inconsistent library envelopes. Reapply the templates.");
  const allVolumes=[...envelopes.filter((e:EnvelopeSpec)=>e?.templateSource===undefined),...generated];
  const volumes=new Set<string>();
  const triple=(a:unknown,valid:(n:number)=>boolean)=>Array.isArray(a) && a.length===3 && a.every(valid);
  for(const v of allVolumes as EnvelopeSpec[]) {
    if(!v || !Number.isInteger(v.id) || !["node","edge"].includes(v.anchor) ||
       typeof v.part!=="string" || !Object.hasOwn(envelopeParts,v.part)) throw Error("Invalid envelope anchor or part.");
    const key=v.anchor+":"+v.id+":"+v.part;
    const e=edges.get(v.id);
    if(v.anchor==="edge" ? !e || e.kind.dn!==v.dn || e.kind.kind!==v.edgeKind ||
      new Vector3(...nodes.get(e.from)!.position).distanceTo(new Vector3(...nodes.get(e.to)!.position))<1e-5
      : !nodes.has(v.id)) throw Error(key+" · missing anchor, changed type, DN or zero-length edge.");
    if(volumes.has(key)) throw Error(key+" · duplicate envelope.");
    volumes.add(key);
    if(!triple(v.offsetM,n=>Number.isFinite(n) && Math.abs(n)<=1000) || !triple(v.rotationDeg,n=>Number.isFinite(n) && Math.abs(n)<=360) ||
      !(v.shape==="box" ? triple(v.sizeM,dimension) : ["cylinderX","cylinderY","cylinderZ"].includes(v.shape)
        && dimension(v.diameterM) && dimension(v.lengthM))) throw Error(key+" · invalid envelope dimensions, position or rotation.");
  }
  const assigned=new Set<number>(), tags=new Set<string>();
  for(const row of lines as LineSpec[]) {
    if(!row || !edges.has(row.edge) || edges.get(row.edge)?.kind.dn!==row.dn || assigned.has(row.edge) ||
      !validText(row.system) || !validText(row.line)) throw Error("Invalid system, line, DN or duplicate edge.");
    assigned.add(row.edge);
  }
  assigned.clear();
  for(const v of valves as ValveSpec[]) {
    const edge=edges.get(v?.edge);
    if(!edge || edge.kind.kind!=="valve" || edge.kind.dn!==v.dn || assigned.has(v.edge))
      throw Error("Unknown valve, duplicate or DN mismatch.");
    if(net.stressData?.sections?.[v.edge]?.rigidMassKg!==undefined && !edge.kind.control) throw Error("Cannot replace imported rigid geometry.");
    const length=new Vector3(...nodes.get(edge.from)!.position).distanceTo(new Vector3(...nodes.get(edge.to)!.position));
    if(!valveFamilies.includes(v.family) || !["manual","electric","pneumatic","none"].includes(v.actuator) ||
      !["weldNeck","slipOn","weld","union"].includes(v.connection) ||
      (v.family==="check" && v.actuator!=="none") || !validText(v.pressureClass) || !dimension(v.faceM) || v.faceM>length+1e-9)
      throw Error("E"+v.edge+" · invalid valve specification or face length.");
    if (v.handwheel!==undefined) {
      const w=v.handwheel;
      if (!w || v.actuator!=="manual" || ![w.odM,w.rimM,w.heightM].every(dimension) ||
          w.odM<=2*w.rimM || w.heightM<=(getPipeOdM(v.dn)+w.rimM)/2 ||
          (w.rollDeg!==undefined && (!Number.isFinite(w.rollDeg) || Math.abs(w.rollDeg)>360)))
        throw Error("E"+v.edge+" · use a manual drive, OD > twice the rim diameter, a rim above the pipe and roll within ±360°.");
    }
    assigned.add(v.edge);
  }
  for(const spec of reducers as ReducerSpec[]) {
    const edge=edges.get(spec?.edge);
    if(!edge || edge.kind.kind!=="pipe" || edge.kind.bendRadiusM || net.stressData?.sections?.[edge.id]?.bendArc ||
      assigned.has(edge.id) || !["eccentric","concentric"].includes(spec.family) ||
      !dimension(spec.inletOdM) || !dimension(spec.outletOdM) || spec.inletOdM===spec.outletOdM ||
      !Array.isArray(spec.axis) || spec.axis.length!==3 || !spec.axis.every(Number.isFinite)) throw Error("Invalid reducer.");
    const axis=new Vector3(...spec.axis);
    const point=(id:number)=>new Vector3(...nodes.get(id)!.position);
    const delta=point(edge.to).sub(point(edge.from));
    const offset=spec.family==="eccentric" ? Math.abs(spec.inletOdM-spec.outletOdM)/2 : 0;
    if(Math.abs(axis.length()-1)>1e-8 || delta.dot(axis)<=1e-5 || Math.abs(delta.projectOnPlane(axis).length()-offset)>1e-6)
      throw Error("Reducer axis or offset inconsistent with connection centres.");
    for(const [id,od,sign] of [[edge.from,spec.inletOdM,-1],[edge.to,spec.outletOdM,1]]) {
      const adjacent=net.edges.filter(e=>e!==edge && (e.from===id || e.to===id));
      const run=adjacent[0];
      if(adjacent.length!==1 || run.kind.kind!=="pipe" || (run.to===id && run.kind.bendRadiusM) ||
        net.stressData?.sections?.[run.id]?.bendArc) throw Error("Expected a straight pipe at each reducer face.");
      const dir=point(run.from===id?run.to:run.from).sub(point(id)).normalize();
      const nominal=getPipeOdM(run.kind.dn), imported=net.stressData?.sections?.[run.id]?.odM;
      const resolved=imported && Math.abs(imported-nominal)<=.3*nominal ? imported : nominal;
      if(dir.dot(axis)*sign<.999999 || Math.abs(resolved-od)>1e-6) throw Error("Reducer face does not match adjoining pipe.");
    }
    assigned.add(edge.id);
  }
  const anchors=new Set<number>();
  for(const item of accessories as Accessory[]) {
    const node=nodes.get(item?.node);
    if(!node || anchors.has(item.node) || !validText(item.tag) || tags.has(item.tag) ||
      (!Object.hasOwn(dimensioned,item.family) && !(nodeFamilies as readonly string[]).includes(item.family)) || !dimension(item.diameterM) || !dimension(item.heightM) ||
      (item.rotationDeg!==undefined && !Number.isFinite(item.rotationDeg))) throw Error("Invalid accessory, dimensions or duplicate tag/node.");
    if(Object.hasOwn(dimensioned,item.family) && !item.template) throw Error("Use a dimensioned support from the library.");
    if(item.family==="blindFlange") {
      const ends=net.edges.filter(e=>e.from===item.node || e.to===item.node);
      if(ends.length!==1 || ends[0].kind.kind!=="pipe" || item.diameterM<=getPipeOdM(ends[0].kind.dn))
        throw Error("Blind flange requires a pipe terminal and a larger plate diameter.");
    }
    if(item.family.endsWith("Hanger") && node.support.kind!=="spring") throw Error("Hanger requires a spring support.");
    if(["trunnion","uBolt"].includes(item.family) && node.support.kind==="free") throw Error("Hardware requires a support.");
    if(["vessel","tank","exchanger"].includes(item.family) && node.hydraulic.kind==="tank") throw Error("Tank already defined.");
    anchors.add(item.node);
    tags.add(item.tag);
  }
  if(triangles + validateAttachments(equipmentMeshes,net,anchors)>50000)
    throw Error("Limit the catalog to 50,000 imported triangles.");
  return {...(equipmentMeshes.length ? {equipmentMeshes} : {}),spec:data.spec,source:data.source,revision:data.revision,valves,accessories,lines,reducers,envelopes:allVolumes};
}

// A hydraulic loss has no pressure class or actuator. Only use the family when
// an unambiguous fitting is attached to a valve element, never to a pipe.
export function fittingFamily(edge:PipingEdge):ValveSpec["family"] | undefined {
  if(edge.kind.kind!=="valve" || edge.kind.control) return;
  const fittings=edge.hydraulicData?.fittings;
  if(fittings?.length!==1) return;
  switch(fittings[0].kind) {
    case "gateValve": case "gateValveReduced": return "gate";
    case "globeValve": return "globe";
    case "ballValve": return "ball";
    case "checkValveSwing": return "check";
    case "butterflyValve": return "butterfly";
  }
}
