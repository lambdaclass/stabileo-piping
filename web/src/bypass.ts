import { inspectBoxes, roundRoute, type Witness } from "./bypass-clearance.ts";
import { seatSites, type RouteRack, type SeatSite, type StationRules } from "./bypass-rack.ts";
import { Vector3 } from "three";
import { pipeConflicts } from "./bypass-pipe-clearance.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { longRadiusM } from "./elbow-radius.ts";
import { studyPipes } from "./pipe-study.ts";
import type { ObstacleBox, PipingEdge, PipingNetwork, PipingNode, Vec3 } from "./types.ts";

export type Direction = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";
export type BypassOptions = { minimum: number; clearance: number; rests: boolean; maxRests?:number; stations?:StationRules; diameters?:number[]; rack?: RouteRack; maxGap?: number };
export type Bypass = {
  direction: Direction; offset: number; radius: number; path: Vec3[]; supports: number[];
  curve:Vec3[]; available:SeatSite[]; closest?:Witness;
  network: PipingNetwork; addedLength: number; runIds: number[]; conflicts: string[];
};
const vector = (v: Vec3) => new Vector3(...v);
const distance = (a: Vec3, b: Vec3) => vector(a).distanceTo(vector(b));
const at = (a: Vec3, b: Vec3, d: number): Vec3 => vector(a).lerp(vector(b), d / distance(a,b)).toArray();
const axes = [0,1,2];
function outer(edge: PipingEdge) {
  const od = exactPipeOdM(edge.kind.dn);
  if (!od) throw Error("Unknown outside diameter on E" + edge.id + ".");
  return od/2 + (edge.kind.kind === "pipe" ? edge.kind.insulationThicknessM ?? 0 : 0);
}
function bend(edge: PipingEdge) {
  return edge.kind.kind === "pipe" ? edge.kind.bendRadiusM ?? 0 : 0;
}

// The original orientation matters for hydraulic losses and the bend at "to".
export function corridor(net: PipingNetwork, ids: number[]) {
  const pipes = studyPipes(net,ids);
  const points = new Map(net.nodes.map(n => [n.id,n]));
  if (points.size !== net.nodes.length || new Set(net.edges.map(e => e.id)).size !== net.edges.length)
    throw Error("Resolve duplicate IDs first.");
  for (const [key,data] of Object.entries(net.stressData ?? {})) {
    if (key === "pumps" || key === "corrosionAllowanceM" || data == null ||
        (typeof data === "object" && !Object.keys(data).length)) continue;
    if (key==="sections")
      throw Error("Reroute replaces runs and cannot preserve recorded sections. This restriction applies to the entire model, even when the selected runs have no recorded section.");
    throw Error("Reroute cannot remap this model's stress data (" + key + ").");
  }
  const next = new Map(pipes.map(e => [e.from,e]));
  const ends = new Set(pipes.map(e => e.to));
  const starts = pipes.filter(e => !ends.has(e.from));
  const invalid = Error("Choose one continuous chain of pipes oriented from inlet to outlet.");
  if (starts.length !== 1 || ends.size !== ids.length || next.size !== ids.length) throw invalid;
  const chain = [starts[0]];
  while (chain.length < ids.length) {
    const edge = next.get(chain.at(-1)!.to);
    if (!edge) throw invalid;
    chain.push(edge);
  }
  const used = new Set<number>();
  for (const [index,e] of chain.entries()) {
    const a = points.get(e.from), b = points.get(e.to);
    if (!a || !b || !a.position.every(Number.isFinite) || !b.position.every(Number.isFinite)) throw invalid;
    const along = axes.filter(i => a.position[i] !== b.position[i]);
    if (along.length !== 1) throw Error("E" + e.id + " must follow a global axis.");
    used.add(along[0]);
    if (index && (a.support.kind !== "free" || a.hydraulic.kind !== "junction" || a.hydraulic.demandM3S ||
        a.externalLoadKn || a.imposedDisplacementM || net.edges.filter(other => other.from === a.id || other.to === a.id).length !== 2))
      throw Error("N" + a.id + " is fixed by a support, branch or load. End the selection there.");
    if (e.kind.dn !== chain[0].kind.dn) throw Error("End the selection at the change in diameter.");
    if (e.hydraulicData?.fittings?.length || e.hydraulicData?.pumpCurve)
      throw Error("E" + e.id + " has assigned fittings or a pump curve. Their positions must be preserved.");
  }
  const radius = longRadiusM(chain[0].kind.dn);
  if (!radius) throw Error("No long-radius elbow for this diameter.");
  const directions = axes.filter(i => !used.has(i)).flatMap(i => ["+","-"].map(sign => (sign+"XYZ"[i]) as Direction));
  if (!directions.length) throw Error("Select a planar portion of the route.");
  const path = [points.get(chain[0].from)!.position, ...chain.map(e => points.get(e.to)!.position)];
  return { chain, path, radius, directions };
}

// Exact interval test for an axis-aligned leg against an expanded obstacle box.
// The expansion is conservative at corners. Keep the four new elbow envelopes clear.
function overlap(a: Vec3,b: Vec3,box: ObstacleBox,pad: number) {
  return axes.every(i => Math.max(a[i],b[i]) >= box.min[i]-pad && Math.min(a[i],b[i]) <= box.max[i]+pad);
}
function conflicts(net: PipingNetwork, runs: PipingEdge[], clearance: number) {
  const node = new Map(net.nodes.map(n => [n.id,n.position]));
  const result = new Set<string>();
  for (const e of runs) {
    const a = node.get(e.from)!, b = node.get(e.to)!;
    for (const box of net.obstacles) {
      if (overlap(a,b,box,outer(e)+clearance+(box.marginM ?? 0)))
        result.add("Obstacle " + (box.name || box.id));
    }
  }
  for (const issue of pipeConflicts(net,runs,clearance,outer)) result.add(issue);
  return [...result];
}

export function bypass(net: PipingNetwork, ids: number[], direction: Direction, options: BypassOptions, rests: number, sites:SeatSite[]=[]): Bypass {
  const {chain, path: old, radius, directions} = corridor(net,ids);
  if (!directions.includes(direction)) throw Error("Choose an axis normal to the selected route.");
  if (!Number.isFinite(options.minimum) || options.minimum <= 0 || !Number.isFinite(options.clearance) ||
      options.clearance < 0 || !Number.isInteger(rests) || rests<0 || rests>4) throw Error("Check the offset, clearance and rest count.");
  const axis = "XYZ".indexOf(direction[1]), sign = direction[0] === "+" ? 1 : -1;
  const start = chain[0], last = chain.at(-1)!;
  const incoming = net.edges.filter(e => e.to === start.from);
  const inTrim = Math.max(0, ...incoming.map(bend));
  const outTrim = bend(last);
  const lead = radius + inTrim + 0.10, tail = radius + outTrim + 0.10;
  const middle = old.map(p => [...p] as Vec3);
  middle[0] = at(old[0],old[1],lead);
  middle[chain.length] = at(old.at(-1)!,old.at(-2)!,tail);
  let longest = -1;
  for (const [i,edge] of chain.entries()) {
    const available = distance(old[i],old[i+1]) - (i === 0 ? lead+radius : bend(chain[i-1])) -
      (edge === last ? tail+radius : bend(edge));
    if (!(available > 0.05)) throw Error("E" + edge.id + " is too short for the elbow tangents.");
    if (old[i][2] === old[i+1][2] && (longest < 0 || distance(middle[i],middle[i+1]) > distance(middle[longest],middle[longest+1]))) longest = i;
  }
  if (rests && longest < 0) throw Error("No horizontal leg for new rests.");
  let offset = Math.max(options.minimum, 2*radius + 0.10);
  const shift = (point: Vec3): Vec3 => point.map((v,i) => i === axis ? v + sign*offset : v) as Vec3;
  // Move out to the far face of every box the translated middle would intersect.
  for (let pass = 0; pass <= net.obstacles.length; pass++) {
    const before = offset;
    for (const [i,e] of chain.entries()) for (const box of net.obstacles) {
      const pad = outer(e) + (box.marginM ?? 0) + options.clearance + radius;
      if (overlap(shift(middle[i]),shift(middle[i+1]),box,pad)) {
        const face = sign > 0 ? box.max[axis] : box.min[axis];
        offset = Math.max(offset, (face-old[0][axis])*sign + pad + 0.001);
      }
    }
    if (offset === before) break;
  }
  const available:SeatSite[]=[];
  if (options.rack && longest>=0) {
    const from=longest?bend(chain[longest-1]):radius;
    const to=chain[longest]===last?radius:bend(chain[longest]);
    if (!Number.isFinite(options.maxGap) || options.maxGap!<options.clearance)
      throw Error("The maximum gap above the beam must cover the required clearance.");
    available.push(...seatSites(shift(middle[longest]),shift(middle[longest+1]),from,to,
      outer(chain[longest]),options.rack,options.maxGap!));
  }
  if (options.rack && (sites.length!==rests || sites.some((s,i)=>
    (i>0 && s.alongM<=sites[i-1].alongM) ||
    !available.some(t=>t.member===s.member && t.alongM===s.alongM && t.gapM===s.gapM && t.coordinateM===s.coordinateM && t.axis===s.axis && t.topM===s.topM))))
    throw Error("The requested rest is not over an eligible beam.");
  const network = structuredClone(net);
  const points = new Map(network.nodes.map(n => [n.id,n]));
  let nid = network.nodes.reduce((m,n)=>Math.max(n.id,m),0);
  let eid = network.edges.reduce((m,e)=>Math.max(e.id,m),0);
  if (nid + 4 + rests > 0xffff_ffff || eid + 4 + rests > 0xffff_ffff) throw Error("No free IDs.");
  const supports: number[] = [];
  function add(position:Vec3, rest = false) {
    const n: PipingNode = {id:++nid, position, hydraulic:{kind:"junction",demandM3S:0},
      support:rest ? {kind:"rest",friction:0} : {kind:"free"}};
    if (rest) supports.push(n.id);
    network.nodes.push(n);
    points.set(n.id,n);
    return n.id;
  }
  const newBends = new Set<number>();
  const corner = (v: Vec3) => { const id = add(v); newBends.add(id); return id; };
  const first = corner(middle[0]), up = corner(shift(middle[0]));
  const down = corner(shift(middle.at(-1)!)), end = corner(middle.at(-1)!);
  const runs: PipingEdge[] = [];
  for (const [i,source] of chain.entries()) {
    const a = shift(middle[i]), b = shift(middle[i+1]);
    const route = i === 0 ? [source.from,first,up] : [source.from];
    if (i > 0) points.get(source.from)!.position = a;
    if (i === longest && rests) {
      const from = i ? bend(chain[i-1]) : radius;
      const to = source === last ? radius : bend(source);
      const len = distance(a,b)-from-to;
      for (let j=1; j<=rests; j++) {
        const station=options.rack ? sites[j-1].alongM : from+len*j/(rests+1);
        const point=at(a,b,station);
        // Preserve the actual structural station instead of round-tripping via a fraction.
        if (options.rack) point[sites[j-1].axis]=sites[j-1].coordinateM;
        route.push(add(point,true));
      }
    }
    route.push(...(source === last ? [down,end,source.to] : [source.to]));
    for (let j=1; j<route.length; j++) {
      const edge = structuredClone(source);
      if (edge.kind.kind !== "pipe") throw Error("Expected a pipe.");
      const originalEnd = j === route.length-1;
      edge.from = route[j-1];
      edge.to = route[j];
      if (!originalEnd) {
        edge.id = ++eid;
        edge.name = (source.name || "E" + source.id) + " · bypass " + edge.id;
        edge.kind.minorLossK = 0;
        delete edge.kind.bendRadiusM;
      }
      if (newBends.has(edge.to)) {
        edge.kind.bendRadiusM = radius;
        edge.hydraulicData = {...edge.hydraulicData, fittings:[{kind:"elbow90", radiusRatio:1.5}]};
      }
      runs.push(edge);
    }
  }
  const moved = new Set([...newBends, ...supports, ...chain.slice(1).map(e=>e.from)]);
  for (const id of moved) {
    const p = points.get(id)!.position;
    if (!p.every(Number.isFinite) || network.nodes.some(n => n.id !== id && distance(n.position,p) <= 1e-6))
      throw Error("A new station would coincide with another point.");
  }
  const selected = new Set(ids);
  network.edges = network.edges.flatMap(e => e.id === start.id ? runs : selected.has(e.id) ? [] : [e]);
  const path = [old[0],...runs.map(e=>points.get(e.to)!.position)];
  const sweep=roundRoute(path,runs.map(bend),runs.map(outer));
  const boxes=inspectBoxes(sweep,[...network.obstacles,...(options.rack?.boxes??[])],options.clearance);
  const issues=conflicts(network,runs,options.clearance);
  for (const name of boxes.conflicts) if (!issues.includes("Obstacle "+name)) issues.push("Sweep near "+name);
  return { direction, offset, radius, path, supports, runIds:runs.map(e=>e.id), network,
    available, closest:boxes.closest, curve:sweep.points, addedLength:2*offset, conflicts:issues };
}
