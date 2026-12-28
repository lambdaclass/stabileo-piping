import {Vector3} from "three";
import {clampBounds, validateClamp} from "./split-clamp.ts";
import {pipeSpans} from "./bypass-pipe-clearance.ts";
import {exactPipeOdM, getPipeOdM} from "./pipe-od.ts";
import type {Accessory, EnvelopeSpec} from "./catalog.ts";
import type {PipingNetwork, PipingNode, Vec3} from "./types.ts";

const clampFields={od:"Bare OD",width:"Band width",band:"Band thickness",gap:"Split gap",lug:"Lug thickness",bolt:"Bolt Ø",reach:"Bolt reach"};
export const parameters = {
  splitClamp:clampFields,
  fourBoltClamp:{...clampFields,pitch:"Axial bolt pitch"},
  gauge:{diameter:"D · case Ø", depth:"b · depth", back:"a · back to axis", height:"h · centre", square:"SW · square"},
  uBolt:{rod:"A · rod Ø", clear:"B · clear width", drop:"D · tangent", thread:"E · thread"},
  trunnion:{diameter:"Post Ø", drop:"Post length", width:"Plate X", depth:"Plate Y", thickness:"Plate thickness"},
  pipeShoe:{od:"Bare OD",length:"L · length",width:"B · width",height:"H · under pipe",base:"Base plate",web:"Web",pad:"90° pad",weld:"Web fillet leg"},
  transmitter:{}
};
type Family = keyof typeof parameters;
export interface ComponentTemplate {
  name:string;
  maker:string;
  model:string;
  revision:string;
  url:string;
  modified?:boolean;
  family:Family;
  mm:Record<string,number>;
  dn?:number;
  // Triangle soup, local coordinates about the mounting point, Z up.
  trianglesMm?:number[];
}
export const libraryFormat="stabileo-component-library/1";
export const maxTriangles=5000;
export const maxLibraryBytes=4*1024*1024;

const gauges:ComponentTemplate[]=[
  [50,55,30,12,48,14],[63,68,32,13,54,14],[100,107,48,15.5,87,22]
].map(([ns,diameter,depth,back,height,square])=>({
  name:"WIKA · radial gauge NS "+ns, family:"gauge", maker:"WIKA",
  model:"213.53 NS "+ns+(ns===100?" G ½ B":" G ¼ B"), revision:"PM 02.12 · 11/2026 p. "+(ns===100?9:8),
  url:"https://www.wika.com/media/Data-sheets/Pressure/Pressure-gauges/ds_pm0212_en_co.pdf#page="+(ns===100?9:8),
  mm:{diameter,depth,back,height,square}
}));

// ASC Fig. 137 A, B, D and E in inches. C = A + B. Inverted, without nuts.
const bolts:ComponentTemplate[]=[
  [50,2,3/8,2+7/16,3.25,2.5],[65,2.5,.5,2+15/16,3.75,3],
  [80,3,.5,3+9/16,4,3],[100,4,.5,4+9/16,4.5,3],[125,5,.5,5+5/8,5,3],
  [150,6,5/8,6.75,6+1/8,3.5],[200,8,5/8,8.75,7+1/8,3.5],
  [250,10,.75,10+7/8,8+3/8,4],[300,12,7/8,12+7/8,9+5/8,4.25]
].map(([dn,nps,a,b,d,e])=>{
  const mm=(inch:number)=>Number((inch*25.4).toFixed(6));
  return {name:"Anvil · U-bolt DN "+dn, family:"uBolt", dn, maker:"ASC / Anvil",
    model:'Fig. 137 · '+nps+'" · bare', revision:"SS-SUB-137-137S-v01 20240306",
    url:"https://www.asc-es.com/resource/137%20and%20137S%20Standard%20U-Bolt%20Submittal",
    mm:{rod:mm(a),clear:mm(b),drop:mm(d),thread:mm(e)}};
});

export const components:ComponentTemplate[]=[
  ...gauges,...bolts,
  {name:"Trunnion · example",family:"trunnion",maker:"Project",model:"Post and plate",revision:"Example A",
    url:"",mm:{diameter:88.9,drop:350,width:200,depth:250,thickness:16}},
  {name:"Sliding shoe · DN 100 · example",family:"pipeShoe",dn:100,maker:"Project",model:"Welded web and 90° pad",revision:"Example A",
    url:"",mm:{od:114.3,length:300,width:170,height:100,base:12,web:8,pad:6,weld:5}},
  {name:"Split clamp · 2 bolts · DN 100",family:"splitClamp",dn:100,maker:"Project",model:"Two-bolt clamp",revision:"Example A",
    url:"",mm:{od:114.3,width:44,band:6,gap:8,lug:9,bolt:12,reach:22}},
  {name:"Split clamp · 4 bolts · DN 100",family:"fourBoltClamp",dn:100,maker:"Project",model:"Four-bolt clamp",revision:"Example A",
    url:"",mm:{od:114.3,width:88,band:6,gap:8,lug:9,bolt:12,reach:22,pitch:44}}
];

export function meshBounds(points:number[]) {
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  points.forEach((v,i)=>{const j=i%3; min[j]=Math.min(min[j],v); max[j]=Math.max(max[j],v);});
  return {size:min.map((v,i)=>max[i]-v),center:min.map((v,i)=>(max[i]+v)/2)};
}
function checkedMesh(points:number[]) {
  if(!Array.isArray(points) || !points.length || points.length%9 || points.length>9*maxTriangles ||
     points.some(v=>!Number.isFinite(v) || Math.abs(v)>10000) || meshBounds(points).size.some(v=>v<.1))
    throw Error("Use a 3D mesh in mm, within ±10 m, up to "+maxTriangles+" triangles.");
  return points;
}
export function binaryStl(buffer:ArrayBuffer) {
  const view=new DataView(buffer);
  const count=buffer.byteLength>=84 ? view.getUint32(80,true) : 0;
  if(!count || count>maxTriangles || 84+count*50!==buffer.byteLength)
    throw Error("Expected binary STL in mm, 1–"+maxTriangles+" triangles.");
  const points:number[]=[];
  for(let i=0;i<count;i++) for(let j=0;j<9;j++) points.push(view.getFloat32(84+50*i+12+4*j,true));
  return checkedMesh(points);
}

const label=(v:unknown)=>typeof v==="string" && v.trim().length && v.length<=120;
export function validateComponent(t:ComponentTemplate) {
  if(!t || ![t.name,t.maker,t.model,t.revision].every(label) || typeof t.family!=="string" || !Object.hasOwn(parameters,t.family) ||
    (t.modified!==undefined && typeof t.modified!=="boolean")) throw Error("Enter name, maker, model, revision and a supported family.");
  if(typeof t.url!=="string" || t.url.length>1024 || (!t.url && t.maker!=="Project") ||
    (t.url && (!/^https:\/\//i.test(t.url) || !URL.canParse(t.url) || new URL(t.url).username || new URL(t.url).password)))
    throw Error("Provide an HTTPS source URL. Use maker Project for local designs.");
  const allowed=["name","maker","model","revision","url","modified","family","mm","dn","trianglesMm"];
  if(Object.keys(t).some(k=>!allowed.includes(k))) throw Error("Unexpected template field.");
  const m=t.mm, keys=Object.keys(parameters[t.family]);
  if(!m || typeof m!=="object" || Array.isArray(m) || Object.keys(m).length!==keys.length ||
    keys.some(k=>!Number.isFinite(m[k]) || m[k]<.1 || m[k]>10000))
    throw Error("Use the indicated dimensions in mm (0.1–10,000).");
  if(t.family==="uBolt") {
    if(!Number.isInteger(t.dn) || !t.dn || t.dn<1 || t.dn>5000 || m.thread>m.drop || m.clear<m.rod || 2*m.drop<m.clear)
      throw Error("Check DN, rod, clear width, tangent and thread length.");
  } else if(t.family==="pipeShoe") {
    if(!Number.isInteger(t.dn) || !t.dn || t.dn<1 || t.dn>5000) throw Error("Enter the nominal pipe DN.");
    if(m.height<=m.base+m.pad+2*m.weld) throw Error("Height under pipe must clear the plate, pad and both web fillets.");
    if(m.web+2*m.weld>m.width || m.web+2*m.weld >= (m.od+2*m.pad)*Math.SQRT1_2)
      throw Error("The web and fillets must fit both the base and the 90° pad.");
  } else if(t.family==="splitClamp" || t.family==="fourBoltClamp") {
    if(!Number.isInteger(t.dn) || !t.dn || t.dn<1 || t.dn>5000) throw Error("Enter the nominal pipe DN.");
    validateClamp(m);
  } else if(t.dn!==undefined) throw Error("This component has no DN field.");
  if(t.family==="gauge" && (m.height<=m.diameter/2 || m.back>=m.depth || m.square>=m.diameter))
    throw Error("Check gauge centre height, case depth and square.");
  if(t.family==="trunnion" && Math.min(m.width,m.depth)<m.diameter) throw Error("Plate must cover the post.");
  if(t.family==="transmitter") checkedMesh(t.trianglesMm!);
  else if(t.trianglesMm!==undefined) throw Error("Only transmitter templates accept a mesh.");
  return t;
}
export function parseLibrary(text:string):ComponentTemplate[] {
  const file=JSON.parse(text);
  if(file?.format!==libraryFormat || !Array.isArray(file.templates) || !file.templates.length || file.templates.length>250)
    throw Error("Expected "+libraryFormat+" with 1–250 templates.");
  const entries:ComponentTemplate[]=file.templates.map(validateComponent);
  if(new Set(entries.map(t=>t.name)).size!==entries.length) throw Error("Duplicate template name.");
  return entries;
}

// Compute the mounting direction once per target. Recheck it on network edits.
export function librarySites(net:PipingNetwork) {
  const locations=new Map(net.nodes.map(n=>[n.id,new Vector3(...n.position)]));
  const ends=new Map<number,typeof net.edges>();
  for(const edge of net.edges) for(const id of [edge.from,edge.to]) {
    if(!ends.has(id)) ends.set(id,[]);
    ends.get(id)!.push(edge);
  }
  let straight:Map<number,number> | undefined;
  return (t:ComponentTemplate,node:PipingNode,rotationDeg:number)=>{
    if(t.family==="gauge" || t.family==="transmitter") return rotationDeg;
    if(node.support.kind==="free") throw Error("Requires a support.");
    if(t.family==="trunnion") return rotationDeg;
    const incident=ends.get(node.id)??[];
    if(!incident.length || incident.length>2) throw Error("Requires a single horizontal run.");
    const shoe=t.family==="pipeShoe";
    if (t.family!=="uBolt") {
      if (node.support.kind!==(shoe?"rest":"anchor") || incident.length!==2)
        throw Error(shoe ? "Select a rest between two straight pipes." : "Select an anchor between two straight pipes.");
      if (!straight) {
        straight = new Map();
        for(const {edge,points,bendNode} of pipeSpans(net,[],0,()=>0))
          if (bendNode==null) straight.set(edge.id,points[0].distanceTo(points[points.length-1]));
      }
    }
    let axis:Vector3|undefined;
    for(const edge of incident) {
      const section=net.stressData?.sections?.[edge.id];
      const v=locations.get(edge.from===node.id?edge.to:edge.from)!.clone().sub(locations.get(node.id)!).normalize();
      if(edge.kind.kind!=="pipe" || section?.bendArc || (edge.to===node.id && edge.kind.bendRadiusM) ||
         edge.kind.dn!==t.dn || v.lengthSq()<.99 || Math.abs(v.z)>1e-6 || (axis && axis.dot(v)>-.999999))
        throw Error("Requires a straight horizontal DN "+t.dn+" pipe.");
      if (t.family!=="uBolt") {
        const od=section?.odM??exactPipeOdM(edge.kind.dn);
        if (!od || Math.abs(od*1000-t.mm.od)>1e-6) throw Error("The component must match both bare outside diameters.");
        if (section?.rigidMassKg!=null || net.stressData?.inlineComponents?.[edge.id] || edge.strainer ||
            (section?.insulationThicknessM??edge.kind.insulationThicknessM??0)>0)
          throw Error("A bare straight pipe is required on both sides of the component.");
        if ((straight?.get(edge.id)??0)*2000<(shoe?t.mm.length:t.mm.width)) throw Error("The component extends beyond the straight pipe.");
      } else if((section?.odM??getPipeOdM(edge.kind.dn))*1000>t.mm.clear+1e-6) throw Error("Bare pipe exceeds clear width.");
      axis=v;
    }
    return Math.atan2(axis!.y,axis!.x)*180/Math.PI;
  };
}

export function libraryAssignment(t:ComponentTemplate,node:number,tag:string,rotationDeg:number,extensionMm=0):Accessory {
  validateComponent(t);
  if(!Number.isFinite(rotationDeg) || Math.abs(rotationDeg)>360 || !Number.isFinite(extensionMm) ||
     extensionMm<0 || extensionMm>10000 || (t.family!=="gauge" && extensionMm!==0))
    throw Error("Check mounting rotation (±360°) and gauge extension (0–10,000 mm).");
  const m=t.mm;
  let width:number,span:number;
  switch(t.family) {
    case "transmitter":{
      const {size}=meshBounds(t.trianglesMm!);
      width=Math.max(size[0],size[1]); span=size[2]; break;
    }
    case "uBolt": width=m.clear+2*m.rod; span=m.drop; break;
    case "gauge": width=m.diameter; span=m.height+extensionMm; break;
    case "splitClamp": case "fourBoltClamp": [,width,span]=clampBounds(m); break;
    case "pipeShoe": width=m.width; span=m.height; break;
    case "trunnion": width=m.diameter; span=m.drop+m.thickness; break;
  }
  return {node,tag,family:t.family,template:t,rotationDeg,extensionMm,diameterM:width/1000,heightM:span/1000};
}

export function libraryVolumes(item:Accessory):EnvelopeSpec[] {
  const t=item.template!,m=t.mm, angle=item.rotationDeg!, a=angle*Math.PI/180;
  const common={anchor:"node" as const,id:item.node,rotationDeg:[0,0,angle] as Vec3,
    templateSource:{maker:t.maker,model:t.model,revision:t.revision,url:t.url,modified:!!t.modified}};
  const offset=(x:number,y:number,z:number):Vec3=>[(x*Math.cos(a)-y*Math.sin(a))/1000,(x*Math.sin(a)+y*Math.cos(a))/1000,z/1000];
  const box=(part:EnvelopeSpec["part"],size:number[],center:Vec3):EnvelopeSpec=>({
    ...common,part,shape:"box",sizeM:size.map(n=>n/1000) as Vec3,offsetM:center
  });
  switch(t.family) {
    case "gauge":{
      const h=m.height+item.extensionMm!;
      return [{...common,part:"instrument",shape:"cylinderY",lengthM:m.depth/1000,diameterM:item.diameterM,
        offsetM:offset(0,m.back-m.depth/2,h)},box("stem",[m.square,m.square,h],offset(0,0,h/2))];
    }
    case "uBolt":{
      const top=m.clear/2+m.rod;
      return [box("support",[m.rod,top*2,top+m.drop],offset(0,0,(top-m.drop)/2))];
    }
    case "splitClamp": case "fourBoltClamp": return [box("support",clampBounds(m),[0,0,0])];
    case "pipeShoe":{
      const bottom=-m.od/2-m.height, top=-m.od/2*Math.SQRT1_2, plate=bottom+m.base;
      return [box("base",[m.length,m.width,m.base],offset(0,0,bottom+m.base/2)),
        box("support",[m.length,(m.od+2*m.pad)*Math.SQRT1_2,top-plate],offset(0,0,(top+plate)/2))];
    }
    case "trunnion":
      return [{...common,part:"support",shape:"cylinderZ",lengthM:m.drop/1000,diameterM:item.diameterM,
        offsetM:offset(0,0,-m.drop/2)},box("base",[m.width,m.depth,m.thickness],offset(0,0,-m.drop-m.thickness/2))];
    case "transmitter":{
      const {center,size}=meshBounds(t.trianglesMm!);
      return [box("instrument",size,offset(center[0],center[1],center[2]))];
    }
  }
}
