import type { Change, Wire } from "./import-audit-roundtrip.ts";
import type { Vec3 } from "./types.ts";

type Edge = Wire["edges"][number];
type Node = Wire["nodes"][number];
type Path = { nodes: Node[]; edges: Edge[] };
type Trace = {
  nodeIds: number[];
  edgeIds: number[];
  stationsM: number[];
  reversedEdgeIds: number[];
  lengthM: number;
  maxOffsetM: number;
};
export type Segment = {
  kind: "split" | "merge" | "resegmented";
  source: Trace;
  returned: Trace;
  evidence: Change[];
};

// Stop at the first uniquely paired node. Degree counts include every run,
// including non-pipes and direct pairs. Keep competing paths until after the
// uniqueness check, even when only one of them is straight.
function paths(net: Wire, anchors: Map<number,number>) {
  const nodes = new Map(net.nodes.map(n => [n.id,n]));
  const incident = new Map(net.nodes.map(n => [n.id,[] as Edge[]]));
  for (const e of net.edges) {
    incident.get(e.from)!.push(e);
    incident.get(e.to)!.push(e);
  }
  const found = new Map<string, Path | null>();
  for (const [start,first] of anchors) {
    for (const initial of incident.get(start)!) {
      let at = start, edge = initial;
      const path: Path = {nodes:[nodes.get(start)!], edges:[]};
      while (true) {
        path.edges.push(edge);
        at = at === edge.from ? edge.to : edge.from;
        path.nodes.push(nodes.get(at)!);
        const last = anchors.get(at);
        if (last !== undefined) {
          // Both sides use ascending *source* endpoint IDs, so a reversed
          // transfer or a renumbered chain still has the same traversal.
          if (last > first) {
            const key = first+"/"+last;
            found.set(key, found.has(key) ? null : path);
          }
          break;
        }
        const next = incident.get(at)!;
        if (next.length !== 2) break;
        edge = next[0] === edge ? next[1] : next[0];
      }
    }
  }
  return found;
}

const subtract = (a:Vec3,b:Vec3) => a.map((v,i)=>v-b[i]);
function chord(path:Path,tolerance:number) {
  const start=path.nodes[0].position;
  const delta=subtract(path.nodes.at(-1)!.position,start);
  const span=Math.hypot(...delta);
  if (!(span>tolerance)) return;
  const axis=delta.map(d=>d/span);
  return (position:Vec3) => {
    const v=subtract(position,start);
    const station=v.reduce((d,x,j)=>d+x*axis[j],0);
    const offset=Math.hypot(...v.map((x,j)=>x-station*axis[j]));
    return {station,offset};
  };
}
type Projection = NonNullable<ReturnType<typeof chord>>;
function inspector(net: Wire, clear: (n:Node)=>boolean, tolerance: number) {
  const stress = net.stressData;
  const reducers = new Set(stress?.ciiReducerMidpoints);
  const bends = new Set(stress?.ciiBends?.flatMap(b=>b.chords));
  return ({nodes,edges}: Path, current:Projection, received:Projection) => {
    const reversedEdgeIds: number[] = [], stations: number[] = [];
    let lengthM = 0, maxOffsetM = 0;
    for (const [i,n] of nodes.entries()) {
      if (i && i < edges.length && (!clear(n) || reducers.has(n.id) || stress?.branches?.[n.id])) return;
      const point = current(n.position);
      const station = point.station;
      const offset = Math.max(point.offset,received(n.position).offset);
      if (!Number.isFinite(station) || !(offset <= tolerance)) return;
      maxOffsetM = Math.max(maxOffsetM,offset);
      stations.push(station);
      if (!i) continue;
      const e = edges[i-1], section = stress?.sections?.[e.id];
      if (station - stations[i-1] <= tolerance || e.kind.kind !== "pipe" || e.kind.bend_radius_m != null ||
          stress?.miterBends?.[e.id] || stress?.pumps?.[e.id] || bends.has(e.id) ||
          stress?.inlineComponents?.[e.id] || section?.rigidMassKg != null || section?.bendArc || section?.bendFlangedEnds ||
          section?.bendFlexibilityFactor != null) return;
      if (e.to !== n.id) reversedEdgeIds.push(e.id);
      lengthM += Math.hypot(...subtract(n.position,nodes[i-1].position));
    }
    return {nodeIds:nodes.map(n=>n.id),edgeIds:edges.map(e=>e.id),stationsM:stations,reversedEdgeIds,lengthM,maxOffsetM};
  };
}

// Unpaired interior nodes can carry restraints, operating loads or joints.
// Record the actual side only. A missing node does not prove the data were lost.
function interior(net:Wire, nodes:Node[], source:boolean, evidence:Change[]) {
  const s = net.stressData;
  for (const n of nodes.slice(1,-1)) {
    const id = n.id;
    function record(group:Change["group"],field:string,value:unknown) {
      if (value == null) return;
      evidence.push({group,field,...(source ? {source:"N"+id,before:value,after:null}
        : {returned:"N"+id,before:null,after:value})});
    }
    if ((n.support as {kind?:string})?.kind !== "free") record("Supports","Restraint",n.support);
    record("Supports","Guide stop · m",s?.guideStops?.[id]);
    record("Supports","Fixed DOFs",s?.fixedDofs?.[id]);
    record("Supports","One-way DOFs",s?.oneWayDofs?.[id]);
    record("Supports","Axial stop stiffness · kN/m",s?.lineStopStiffnessKnM?.[id]);
    record("Supports","Bilinear stops",s?.bilinearStops?.[id]);
    record("Supports","Snubbers",s?.snubbers?.[id]);
    for (const link of s?.nodeLinks ?? []) if (link.a===id || link.b===id) record("Supports","Node link",link);
    record("Loads","External load · kN, kN·m",n.externalLoadKn);
    record("Loads","Imposed motion · m",n.imposedDisplacementM);
    const hydraulic = n.hydraulic as {kind?:string;demand_m3_s?:number};
    if (hydraulic?.kind !== "junction" || hydraulic.demand_m3_s !== 0)
      record("Loads","Hydraulic boundary",hydraulic);
    for (const [name,c] of Object.entries(s?.cases ?? {})) {
      record("Loads",name+" · Load · kN, kN·m",c.loads?.[id]);
      record("Loads",name+" · Motion · m, rad",c.movements?.[id]);
    }
    record("Fittings","Pipe joint",s?.joints?.[id]);
    record("Labels","Node tag",n.name);
  }
}

export function findSegments(a:Wire,b:Wire,pairs:Map<number,number>,tolerance:number,
  clear:(n:Node)=>boolean, compare:(x:Edge,y:Edge,opposite:boolean)=>Change[]) {
  const result: Segment[] = [];
  if (pairs.size < 2) return result;
  const left = paths(a,new Map([...pairs.keys()].map(n=>[n,n])));
  const right = paths(b,new Map([...pairs].map(([x,y])=>[y,x])));
  const source = inspector(a,clear,tolerance), returned = inspector(b,clear,tolerance);
  for (const [key,x] of left) {
    const y = right.get(key);
    if (!x || !y || (x.edges.length===1 && y.edges.length===1)) continue;
    const current = chord(x,tolerance), received = chord(y,tolerance);
    if (!current || !received) continue;
    const l = source(x,current,received), r = returned(y,current,received);
    if (!l || !r || Math.abs(l.lengthM-r.lengthM)>2*tolerance) continue;
    const evidence: Change[] = [];
    interior(a,x.nodes,true,evidence);
    interior(b,y.nodes,false,evidence);
    // Compare only overlapping intervals. A shifted cut can place two
    // different materials on the same portion of the centreline.
    let i=0,j=0;
    while (i<x.edges.length && j<y.edges.length) {
      const u=x.edges[i], v=y.edges[j];
      const opposite = (u.from===x.nodes[i].id) !== (v.from===y.nodes[j].id);
      evidence.push(...compare(u,v,opposite));
      const end = l.stationsM[i+1]-r.stationsM[j+1];
      if (end<=0) i++;
      if (end>=0) j++;
    }
    const kind = x.edges.length===1 ? "split" : y.edges.length===1 ? "merge" : "resegmented";
    result.push({kind,source:l,returned:r,evidence});
  }
  return result;
}
