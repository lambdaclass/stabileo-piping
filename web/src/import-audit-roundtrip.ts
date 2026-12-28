import { findSegments } from "./import-audit-roundtrip-segments.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import type { StressModelData, Vec3 } from "./types.ts";

// Both sides here are in the Rust wire format, including the snake_case keys
// inside tagged unions. IDs are labels only. PCF can reorder or split runs.
type Node = { id: number; position: Vec3; support: unknown; hydraulic: unknown; externalLoadKn?: unknown; imposedDisplacementM?: unknown; name?: string };
type Edge = { id: number; from: number; to: number; name?: string; kind: Record<string, unknown>; material: string; hydraulicData?: unknown };
export type Wire = { nodes: Node[]; edges: Edge[]; conditions: {id:string}[]; installTemperatureC: number;
  stressData?: Pick<StressModelData, "inlineComponents" | "branches" | "pendingBranchSifs" | "joints" | "sections" | "miterBends" | "ciiReducerMidpoints" | "snubbers" | "lineStopStiffnessKnM" | "bilinearStops"> & {
    ciiBends?: {chords:number[]}[];
    nodeLinks?: {a:number;b:number;dofs?:boolean[]}[];
    guideStops?: Record<string,number>;
    fixedDofs?: Record<string,boolean[]>;
    oneWayDofs?: Record<string,number[]>;
    cases?: Record<string,{loads?:Record<string,number[]>; movements?:Record<string,(number|null)[]>; edges?:Record<string,unknown>}>;
    pumps?: Record<string,{centerM?:Vec3; shaftAxis?:Vec3}>
  }; materials:unknown; fluid:unknown; obstacles?:{id:string;min:Vec3;max:Vec3}[] };
export type Transfer = "pcf" | "cii";
type Category = "Topology" | "Components" | "Fittings" | "Supports" | "Loads" | "Properties" | "Labels";
export type Change = { group:Category; field:string; before:unknown; after:unknown; source?:string; returned?:string };
const toleranceM = 1e-5; // 0.01 mm, deliberately tighter than PCF keypoint merging.

function unique(items: {id:number}[], label:string) {
  if (new Set(items.map(x=>x.id)).size !== items.length || items.some(x=>!Number.isSafeInteger(x.id)))
    throw Error("Ambiguous " + label + " IDs.");
}

function same(a:unknown,b:unknown):boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  // UI normalization inserts optional fields with value undefined. They
  // disappear in JSON, unlike explicit nulls or recorded zero values.
  const entries = (o:object) => Object.entries(o).filter(([,v]) => v !== undefined);
  const left = entries(a);
  return left.length === entries(b).length && left.every(([k,v]) =>
    Object.hasOwn(b,k) && same(v,(b as Record<string,unknown>)[k]));
}

function indexNodes(nodes:Node[]) {
  const cells = new Map<string,Node[]>();
  for (const n of nodes) {
    if (n.position.length !== 3 || !n.position.every(Number.isFinite)) throw Error("Invalid node position.");
    const key = n.position.map(v=>Math.floor(v/toleranceM)).join(",");
    if (!cells.has(key)) cells.set(key,[]);
    cells.get(key)!.push(n);
  }
  return ({position:p}:Node) => {
    const [x,y,z] = p.map(v=>Math.floor(v/toleranceM));
    const hits:Node[] = [];
    for (const dx of [-1,0,1]) for (const dy of [-1,0,1]) for (const dz of [-1,0,1])
      for (const n of cells.get([x+dx,y+dy,z+dz].join(",")) ?? [])
        if (Math.hypot(...p.map((v,i)=>v-n.position[i])) <= toleranceM) hits.push(n);
    return hits;
  };
}

const pair = (a:number,b:number) => Math.min(a,b) + "/" + Math.max(a,b);
function indexEdges(edges:Edge[]) {
  const groups = new Map<string,Edge[]>();
  for (const e of edges) {
    const key = pair(e.from,e.to);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(e);
  }
  return groups;
}

function recordDifferences(changes:Change[]) {
  return function(group:Category,field:string,before:unknown,after:unknown,source?:string,returned?:string) {
    if (!same(before,after)) changes.push({group,field,before:before??null,after:after??null,source,returned});
  }
}

export function compareWire(a:Wire, b:Wire) {
  for (const net of [a,b]) {
    unique(net.nodes,"node");
    unique(net.edges,"edge");
    const ids = new Set(net.nodes.map(n=>n.id));
    if (net.edges.some(e=>!ids.has(e.from) || !ids.has(e.to) || e.from===e.to)) throw Error("Invalid run endpoints.");
  }
  const changes:Change[] = [];
  const check = recordDifferences(changes);
  const left = a.stressData, right = b.stressData;
  const names=new Set([...Object.keys(left?.cases??{}),...Object.keys(right?.cases??{})]);
  const oldReducers = new Set(left?.ciiReducerMidpoints), newReducers = new Set(right?.ciiReducerMidpoints);
  const oldNodes = indexNodes(a.nodes), newNodes = indexNodes(b.nodes);
  const nodes = new Map<number,number>();
  for (const n of a.nodes) {
    const candidates = newNodes(n);
    const item = "N"+n.id;
    if (candidates.length !== 1 || oldNodes(candidates[0]).length !== 1) {
      check("Topology",candidates.length ? "Ambiguous node · m" : "Unpaired node · m",n.position,null,item);
      continue;
    }
    const mate = candidates[0];
    nodes.set(n.id,mate.id);
    const ids = [item,"N"+mate.id] as const;
    check("Fittings","Branch type",left?.branches?.[n.id],right?.branches?.[mate.id],...ids);
    check("Fittings","Unverified branch SIF",left?.pendingBranchSifs?.[n.id],right?.pendingBranchSifs?.[mate.id],...ids);
    check("Fittings","Pipe joint",left?.joints?.[n.id],right?.joints?.[mate.id],...ids);
    check("Fittings","CII reducer midpoint",oldReducers.has(n.id),newReducers.has(mate.id),...ids);
    check("Supports","Restraint",n.support,mate.support,...ids);
    check("Loads","Hydraulic boundary",n.hydraulic,mate.hydraulic,...ids);
    check("Loads","External load · kN, kN·m",n.externalLoadKn,mate.externalLoadKn,...ids);
    check("Loads","Imposed motion · m",n.imposedDisplacementM,mate.imposedDisplacementM,...ids);
    for(const [key,label] of [["snubbers","Snubbers"],["bilinearStops","Bilinear stops"],["lineStopStiffnessKnM","Axial stop stiffness · kN/m"],
      ["oneWayDofs","One-way DOFs"],["fixedDofs","Fixed DOFs"],["guideStops","Guide stop · m"]] as const)
      check("Supports",label,left?.[key]?.[n.id],right?.[key]?.[mate.id],...ids);
    for(const name of names){
      const x=left?.cases?.[name],y=right?.cases?.[name];
      check("Loads",name+" · Load · kN, kN·m",x?.loads?.[n.id],y?.loads?.[mate.id],...ids);
      check("Loads",name+" · Motion · m, rad",x?.movements?.[n.id],y?.movements?.[mate.id],...ids);
    }
    check("Labels","Node tag",n.name,mate.name,...ids);
  }
  const usedNodes = new Set(nodes.values());
  // Compare links in the received ID space only when BOTH endpoints
  // matched. An ambiguous pair is a topology issue, not a changed support.
  const links=(net:Wire,source:boolean)=>{
    const pairs:string[]=[];
    for(const {a,b,dofs} of net.stressData?.nodeLinks??[]){
      const x=source?nodes.get(a):usedNodes.has(a)?a:undefined;
      const y=source?nodes.get(b):usedNodes.has(b)?b:undefined;
      if(x===undefined||y===undefined) {
        const link={a,b,dofs};
        check("Topology","Unpaired linked nodes",source?link:null,source?null:link);
      } else pairs.push(JSON.stringify([Math.min(x,y),Math.max(x,y),dofs]));
    }
    return pairs.sort();
  };
  check("Supports","Linked node pairs · returned IDs",links(a,true),links(b,false));
  for (const n of b.nodes) if (!usedNodes.has(n.id))
    check("Topology","Unpaired return node · m",null,n.position,undefined,"N"+n.id);
  function edgeChanges(e:Edge,mate:Edge,opposite:boolean) {
    const ids = ["E"+e.id,"E"+mate.id] as const;
    const rows: Change[] = [];
    const check = recordDifferences(rows);
    if (opposite) check("Topology","Direction","Forward","Reversed",...ids);
    for (const k of new Set([...Object.keys(e.kind),...Object.keys(mate.kind)])) {
      check("Components", k==="kind" ? "Component type" : k, e.kind[k],mate.kind[k],...ids);
    }
    check("Components","Material ID",e.material,mate.material,...ids);
    check("Components","Inline dry mass",a.stressData?.inlineComponents?.[e.id],b.stressData?.inlineComponents?.[mate.id],...ids);
    check("Components","Recorded section",a.stressData?.sections?.[e.id],b.stressData?.sections?.[mate.id],...ids);
    const pump = left?.pumps?.[e.id], other = right?.pumps?.[mate.id];
    check("Fittings","Pump centre · m",pump?.centerM,other?.centerM,...ids);
    check("Fittings","Pump shaft axis",pump?.shaftAxis,other?.shaftAxis,...ids);
    const miter = left?.miterBends?.[e.id], otherMiter = right?.miterBends?.[mate.id];
    check("Fittings","Miter joints",miter?.joints,otherMiter?.joints,...ids);
    // A miter belongs to the downstream node of its carrying edge. The
    // same count on a reversed edge would put it at the opposite end.
    if (miter && otherMiter && opposite)
      check("Fittings","Miter location","At source end N"+e.to,"At opposite end N"+mate.to,...ids);
    check("Loads","Hydraulic data",e.hydraulicData,mate.hydraulicData,...ids);
    check("Labels","Run tag",e.name,mate.name,...ids);
    for(const name of names)
      check("Loads",name+" · Run conditions",left?.cases?.[name]?.edges?.[e.id],right?.cases?.[name]?.edges?.[mate.id],...ids);
    return rows;
  }
  const oldEdges = indexEdges(a.edges), newEdges = indexEdges(b.edges);
  const edges = new Map<number,number>();
  for (const e of a.edges) {
    const u = nodes.get(e.from), v = nodes.get(e.to);
    const matches = u===undefined || v===undefined ? [] : newEdges.get(pair(u,v)) ?? [];
    const item = "E"+e.id;
    if (matches.length !== 1 || oldEdges.get(pair(e.from,e.to))!.length !== 1) {
      check("Topology",matches.length ? "Ambiguous run" : "Unpaired run", [e.from,e.to],null,item);
      continue;
    }
    const mate = matches[0];
    edges.set(e.id,mate.id);
    changes.push(...edgeChanges(e,mate,mate.from !== u));
  }
  const used = new Set(edges.values());
  for (const e of b.edges) if (!used.has(e.id))
    check("Topology","Unpaired return run",null,[e.from,e.to],undefined,"E"+e.id);
  check("Loads","Operating conditions",a.conditions,b.conditions);
  check("Loads","Installation · °C",a.installTemperatureC,b.installTemperatureC);
  check("Properties","Fluid",a.fluid,b.fluid);
  check("Properties","Materials",a.materials,b.materials);
  const before=a.obstacles??[], after=b.obstacles??[];
  const previous=new Map(before.map(o=>[o.id,o])), returned=new Map(after.map(o=>[o.id,o]));
  const missingObstacleIds:string[]=[];
  if (previous.size!==before.length || returned.size!==after.length)
    throw Error("Ambiguous obstacle IDs.");
  for (const box of before) {
    if (!returned.has(box.id)) missingObstacleIds.push(box.id);
    check("Properties","Obstacle · "+box.id,box,returned.get(box.id));
  }
  for (const box of after) if (!previous.has(box.id))
    check("Properties","Obstacle · "+box.id,null,box);
  const order = ["Fittings","Topology","Components","Supports","Loads","Properties","Labels"];
  const rank = (r:Change) => r.field==="Component type" ? -1 : order.indexOf(r.group);
  changes.sort((x,y)=>rank(x)-rank(y));
  // Suggestions never turn an unpaired run into a unique match. Interior
  // points must be isolated in their own file and absent in the other.
  const segments = edges.size === a.edges.length && edges.size === b.edges.length ? []
    : findSegments(a,b,nodes,toleranceM,n=>oldNodes(n).length + newNodes(n).length===1,
      (x,y,opposite)=>edgeChanges(x,y,opposite));
  return {toleranceM, segments, missingObstacleIds, nodePairs:[...nodes], edgePairs:[...edges], changes,
    counts:{sourceNodes:a.nodes.length, returnedNodes:b.nodes.length, sourceEdges:a.edges.length, returnedEdges:b.edges.length}};
}

export function roundTrip(network:Wire, format:Transfer, execute:(s:string)=>string) {
  function run(command:string,args:object) {
    const reply = JSON.parse(execute(JSON.stringify({command,...args})));
    if (reply.status!=="ok") throw Error(command + " · " + (reply.message || "Unavailable"));
    return reply.data;
  }
  const suffix = format==="pcf" ? "Pcf" : "Cii";
  const out = run("export"+suffix,{network});
  const content:string = out[format];
  const back = run("import"+suffix,{content});
  return {content, audit:{format, scope:"Internal export and reimport of the current model. Unique geometry pairs only. No third-party check or design verdict.",
    exportWarnings:out.warnings ?? [], importWarnings:back.warnings ?? [], ...compareWire(network,back.network)}};
}

// This path never exports the open network. Read only the supplied bytes with
// the selected importer, retaining their hash even when decoding removes a BOM.
export type TiePoint={current:number;received:number};
function translateReturn(network:Wire,original:Wire,tie:TiePoint) {
  function point(net:Wire,id:number) {
    const node=net.nodes.find(n=>n.id===id);
    if (!node || indexNodes(net.nodes)(node).length!==1)
      throw Error("Missing or ambiguous reference node N"+id+".");
    return node.position;
  }
  const currentM=point(network,tie.current),receivedM=point(original,tie.received);
  const translationM=currentM.map((v,i)=>v-receivedM[i]) as Vec3;
  const move=(point:Vec3)=>point.map((v,i)=>v+translationM[i]) as Vec3;
  const aligned=structuredClone(original);
  for (const node of aligned.nodes) node.position=move(node.position);
  for (const pump of Object.values(aligned.stressData?.pumps??{}))
    if (pump.centerM) pump.centerM=move(pump.centerM);
  for(const box of aligned.obstacles??[]) {
    box.min=move(box.min);
    box.max=move(box.max);
  }
  const comparison=compareWire(network,aligned);
  if (!comparison.nodePairs.some(([a,b])=>a===tie.current && b===tie.received))
    throw Error("Alignment did not uniquely recover the reference pair.");
  return {...comparison,alignment:{...tie,currentM,receivedM,translationM}};
}

export async function compareReceived(network: Wire, file: File, execute: (s:string)=>string,tie?:TiePoint) {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (!file.name.includes(".") || (extension !== "pcf" && extension !== "cii" && extension !== "xml"))
    throw Error("Choose a PCF, CII neutral or CAESAR II input XML file.");
  if (!file.size || file.size>32*1024*1024)
    throw Error("The return file must contain data and be at most 32 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let content: string;
  try { content = new TextDecoder("utf-8",{fatal:true}).decode(bytes); }
  catch { throw Error("Return file is not valid UTF-8. Export as UTF-8 text."); }
  if (!content.trim() || content.includes("\0")) throw Error("Expected a nonempty text return file.");
  const command = {pcf:"importPcf",cii:"importCii",xml:"importCaesarXml"}[extension];
  const reply = JSON.parse(execute(JSON.stringify({command,content})));
  if (reply.status!=="ok") throw Error(command+" · "+(reply.message || "File rejected."));
  if (!reply.data.network?.edges?.length) throw Error("The return file has no runs to compare.");
  const raw=compareWire(network,reply.data.network);
  const placed=tie?translateReturn(network,reply.data.network,tie):undefined;
  return {
    format:extension, command, fileName:file.name, fileBytes:bytes.length, fileSha256:sha256Hex(bytes),
    scope:"User-supplied return compared locally after import. No external program was run. File origin, engineering equivalence and design acceptance are unverified.",
    importWarnings:reply.data.warnings ?? [],
    // These assignments refer to the original neutral file. A landmark
    // translation must never move or renumber this evidence.
    ...(reply.data.sourceRecords ? {sourceRecords:reply.data.sourceRecords} : {}),
    ...(placed??raw),
    alignment:placed && {...placed.alignment,originalPairedNodes:raw.nodePairs.length,originalPairedRuns:raw.edgePairs.length,
      originalChanges:raw.changes.length,scope:"User-selected translation of received points into current axes. No rotation or unit conversion. Check a second landmark."},
  };
}
