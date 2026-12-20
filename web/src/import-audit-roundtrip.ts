import type { Vec3 } from "./types.ts";

// Both sides here are in the Rust wire format, including the snake_case keys
// inside tagged unions. IDs are labels only. PCF can reorder or split runs.
type Node = { id: number; position: Vec3; support: unknown; hydraulic: unknown; externalLoadKn?: unknown; imposedDisplacementM?: unknown; name?: string };
type Edge = { id: number; from: number; to: number; name?: string; kind: Record<string, unknown>; material: string; hydraulicData?: unknown };
type Wire = { nodes: Node[]; edges: Edge[]; conditions: {id:string}[]; installTemperatureC: number;
  stressData?: {sections?:Record<string,unknown>}; materials:unknown; fluid:unknown; obstacles:unknown };
export type Transfer = "pcf" | "cii";
type Category = "Topology" | "Components" | "Supports" | "Loads" | "Properties" | "Labels";
export type Change = { group:Category; field:string; before:unknown; after:unknown; source?:string; returned?:string };
const toleranceM = 1e-5; // 0.01 mm, deliberately tighter than PCF keypoint merging.

function unique(items: {id:number}[], label:string) {
  if (new Set(items.map(x=>x.id)).size !== items.length || items.some(x=>!Number.isSafeInteger(x.id)))
    throw Error("Ambiguous " + label + " IDs.");
}

function same(a:unknown,b:unknown):boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k,v]) =>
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

export function compareWire(a:Wire, b:Wire) {
  for (const net of [a,b]) {
    unique(net.nodes,"node");
    unique(net.edges,"edge");
    const ids = new Set(net.nodes.map(n=>n.id));
    if (net.edges.some(e=>!ids.has(e.from) || !ids.has(e.to) || e.from===e.to)) throw Error("Invalid run endpoints.");
  }
  const changes:Change[] = [];
  function check(group:Category,field:string,before:unknown,after:unknown,source?:string,returned?:string) {
    if (!same(before,after)) changes.push({group,field,before:before??null,after:after??null,source,returned});
  }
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
    check("Supports","Restraint",n.support,mate.support,...ids);
    check("Loads","Hydraulic boundary",n.hydraulic,mate.hydraulic,...ids);
    check("Loads","External load · kN, kN·m",n.externalLoadKn,mate.externalLoadKn,...ids);
    check("Loads","Imposed motion · m",n.imposedDisplacementM,mate.imposedDisplacementM,...ids);
    check("Labels","Node tag",n.name,mate.name,...ids);
  }
  const usedNodes = new Set(nodes.values());
  for (const n of b.nodes) if (!usedNodes.has(n.id))
    check("Topology","Unpaired return node · m",null,n.position,undefined,"N"+n.id);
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
    const mate = matches[0], ids = [item,"E"+mate.id] as const;
    edges.set(e.id,mate.id);
    if (mate.from !== u) check("Topology","Direction","Forward","Reversed",...ids);
    for (const k of new Set([...Object.keys(e.kind),...Object.keys(mate.kind)])) {
      check("Components", k==="kind" ? "Component type" : k, e.kind[k],mate.kind[k],...ids);
    }
    check("Components","Material ID",e.material,mate.material,...ids);
    check("Components","Recorded section",a.stressData?.sections?.[e.id],b.stressData?.sections?.[mate.id],...ids);
    check("Loads","Hydraulic data",e.hydraulicData,mate.hydraulicData,...ids);
    check("Labels","Run tag",e.name,mate.name,...ids);
  }
  const used = new Set(edges.values());
  for (const e of b.edges) if (!used.has(e.id))
    check("Topology","Unpaired return run",null,[e.from,e.to],undefined,"E"+e.id);
  check("Loads","Operating conditions",a.conditions,b.conditions);
  check("Loads","Installation · °C",a.installTemperatureC,b.installTemperatureC);
  check("Properties","Fluid",a.fluid,b.fluid);
  check("Properties","Materials",a.materials,b.materials);
  check("Properties","Obstacles",a.obstacles,b.obstacles);
  const order = ["Topology","Components","Supports","Loads","Properties","Labels"];
  const rank = (r:Change) => r.field==="Component type" ? -1 : order.indexOf(r.group);
  changes.sort((x,y)=>rank(x)-rank(y));
  return {toleranceM, nodePairs:[...nodes], edgePairs:[...edges], changes,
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
