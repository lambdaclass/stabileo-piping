import { Box3, Vector3 as V } from "three";
import { segments } from "./spatial.ts";
import type { PipingEdge, PipingNetwork } from "./types.ts";

type Leg = {
  edge: PipingEdge;
  start: V;
  end: V;
  outer: number | undefined;
  selected: boolean;
};

// A span is either a trimmed straight or half a bend. Each half belongs to
// its own leg so that immediate neighbours still meet without a clash.
type Span = {
  edge: PipingEdge;
  selected: boolean;
  points: V[];
  pad: number;
  bounds: Box3;
  bendNode?: number;
};

function collide(a: Span, b: Span, clearance: number) {
  const limit = a.pad + b.pad + clearance;
  for (let i = 1; i < a.points.length; i++) {
    for (let j = 1; j < b.points.length; j++) {
      if (segments(a.points[i-1], a.points[i], b.points[j-1], b.points[j]).distance < limit) return true;
    }
  }
  return false;
}

// Keep omitted legs in the incidence graph. Dropping an equipment connection
// or a pipe of unknown diameter could turn a tee into a fictitious elbow.
export function pipeSpans(net: PipingNetwork, runs: PipingEdge[], clearance: number, outer: (e: PipingEdge) => number | undefined) {
  const ids = new Set(runs.map(e => e.id));
  const positions = new Map(net.nodes.map(n => [n.id, new V(...n.position)]));
  const incident = new Map(net.nodes.map(n => [n.id, [] as Leg[]]));
  const legs = net.edges.map(edge => {
    const start = positions.get(edge.from), end = positions.get(edge.to);
    if (!start || !end || !Number.isFinite(start.distanceTo(end)) || start.equals(end))
      throw Error("Invalid pipe geometry on E" + edge.id + ".");
    if (edge.kind.kind === "pipe") {
      const insulation = edge.kind.insulationThicknessM ?? 0, radius = edge.kind.bendRadiusM ?? 0;
      if (![insulation, radius].every(x => Number.isFinite(x) && x >= 0))
        throw Error("Check the insulation and bend radius on E" + edge.id + ".");
    }
    const leg = {edge, start, end, outer: outer(edge), selected: ids.has(edge.id)};
    incident.get(edge.from)!.push(leg);
    incident.get(edge.to)!.push(leg);
    return leg;
  });
  const spans: Span[] = [];
  function add(leg: Leg, points: V[], pad: number, selected: boolean, bendNode?:number) {
    const bounds = new Box3().setFromPoints(points).expandByScalar(pad + clearance/2);
    spans.push({edge: leg.edge, points, pad, selected, bounds, bendNode});
  }

  // Match piping-stress/compiler.rs for the catalogue networks admitted by
  // corridor(). Earlier corners consume tangent length, in node ID order.
  for (const node of [...net.nodes].sort((a,b) => a.id - b.id)) {
    const here = incident.get(node.id)!;
    if (here.length !== 2 || here.some(l => l.edge.kind.kind !== "pipe") ||
        node.support.kind !== "free" || node.externalLoadKn || node.imposedDisplacementM) continue;
    const incoming = here.filter(l => l.edge.to === node.id && l.edge.kind.kind === "pipe" && l.edge.kind.bendRadiusM)
      .sort((a,b) => a.edge.id - b.edge.id)[0];
    if (!incoming || incoming.edge.kind.kind !== "pipe") continue;
    const other = here[0] === incoming ? here[1] : here[0];
    const radius = incoming.edge.kind.bendRadiusM!;
    const p = positions.get(node.id)!;
    function side(leg: Leg) {
      const atStart = leg.edge.from === node.id;
      const far = positions.get(atStart ? leg.edge.to : leg.edge.from)!;
      const used = far.distanceTo(atStart ? leg.end : leg.start);
      return {dir: far.clone().sub(p).normalize(), available: 0.98 * far.distanceTo(p) - used};
    }
    const a = side(incoming), b = side(other);
    const theta = Math.acos(Math.max(-1, Math.min(1, a.dir.dot(b.dir))));
    const turn = Math.PI - theta;
    if (theta <= 1e-3 || turn <= 1e-3) continue;
    const trim = radius * Math.tan(turn/2);
    if (!(trim > 1e-6 && trim < a.available && trim < b.available)) continue;
    const t1 = p.clone().addScaledVector(a.dir, trim), t2 = p.clone().addScaledVector(b.dir, trim);
    incoming.end = t1;
    if (other.edge.from === node.id) other.start = t2;
    else other.end = t2;

    if (incoming.outer===undefined || other.outer===undefined) continue;
    // Local frame at the first tangency, including non-orthogonal 3D turns.
    const inward = b.dir.clone().addScaledVector(a.dir, -a.dir.dot(b.dir)).normalize();
    const half = Math.ceil(turn * 48 / Math.PI);
    const arc = [t1];
    for (let k = 1; k < 2*half; k++) {
      const phi = turn * k / (2*half);
      arc.push(t1.clone().addScaledVector(a.dir, -radius * Math.sin(phi))
        .addScaledVector(inward, radius * (1 - Math.cos(phi))));
    }
    arc.push(t2);
    // Inflate both operands by their own sagitta. Check the whole elbow at
    // the route endpoints, even when the incoming pipe is outside the edit.
    const pad = Math.max(incoming.outer, other.outer) + radius * (1 - Math.cos(turn / (4*half)));
    const selected = incoming.selected || other.selected;
    add(incoming, arc.slice(0,half+1), pad, selected, node.id);
    add(other, arc.slice(half), pad, selected, node.id);
  }
  for (const leg of legs) if (leg.outer!==undefined) add(leg, [leg.start, leg.end], leg.outer, leg.selected);
  return spans;
}

export function closePipePairs(spans: Span[], clearance: number) {
  const conflicts = new Map<string,[number,number]>();
  for (const [i, a] of spans.entries()) {
    if (!a.selected) continue;
    for (const [j, b] of spans.entries()) {
      if ((b.selected && j <= i) || !a.bounds.intersectsBox(b.bounds)) continue;
      const e = a.edge, f = b.edge;
      if (e.from === f.from || e.from === f.to || e.to === f.from || e.to === f.to) continue;
      // Different spans of the same pair can be visited in opposite order.
      const key = Math.min(e.id,f.id)+"/"+Math.max(e.id,f.id);
      if (!conflicts.has(key) && collide(a, b, clearance)) conflicts.set(key,[e.id,f.id]);
    }
  }
  return [...conflicts.values()];
}

export function pipeConflicts(net: PipingNetwork, runs: PipingEdge[], clearance: number, outer: (e: PipingEdge) => number) {
  return closePipePairs(pipeSpans(net,runs,clearance,outer),clearance).map(([a,b])=>"E"+a+" near E"+b);
}
