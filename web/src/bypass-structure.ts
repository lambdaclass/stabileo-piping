import type { RouteRack, SeatSite } from "./bypass-rack.ts";
import type { RackReview } from "./rack-coupling.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

interface FrameNode { id:number; x:number; y:number; z:number }
interface Attachment { pipeNode:number; rackNode:number; offsetM?:Vec3 }
export interface RouteStudy {
  frame:{
    nodes:Record<string,FrameNode>;
    elements:Record<string,{id:number;nodeI:number;nodeJ:number}>;
  };
  attachments:Attachment[];
  memberScreen:{limits:unknown[];combinations?:{name:string}[]};
}
type Peak = NonNullable<RackReview["memberScreen"]>["cases"][number]["members"][number];
export type RackCheck = {status:"unavailable";reason:string} | {
  status:"within"|"above"|"lifted";
  critical:Peak & {condition:string; combination:string; label:string; cycle:number|null};
  attachments:Attachment[];
  reviews:RackReview[];
  lifted:number[];
};

export function parseRouteStudy(text:string, rack:RouteRack):RouteStudy {
  const raw=JSON.parse(text);
  const study=raw?.study??raw;
  if (!study?.frame?.nodes || !study.frame.elements || !Array.isArray(study.attachments)
      || !Array.isArray(study.memberScreen?.limits) || !study.memberScreen.limits.length)
    throw Error("Expected a rack study with frame, existing attachments and memberScreen limits.");
  if (study.placement) throw Error("Use a frame in plant coordinates without placement.");
  if (rack.omitted || !rack.beams.length) throw Error("Load a complete rack with horizontal beam profiles.");
  for (const beam of rack.beams) {
    // Endpoints are checked even on alternatives with no new rests.
    const ends=[nodeAt(study,beam.a,beam.id),nodeAt(study,beam.b,beam.id)];
    if (!connected(study,ends[0],ends[1])) throw Error("Frame does not span rack beam M"+beam.id+".");
  }
  return study;
}

function nodeAt(study:RouteStudy,[x,y,z]:Vec3,member:number) {
  const matches=Object.values(study.frame.nodes).filter(n=>Math.hypot(n.x-x,n.y-y,n.z-z)<=1e-6);
  if (matches.length!==1) throw Error("Need one frame node on M"+member+" at ["+[x,y,z].map(v=>+v.toFixed(6)).join(", ")+"] m.");
  return matches[0];
}

// The analysis beam may be subdivided at a shoe. A coincident point on a
// disconnected column or another line must never collect the pipe reaction.
function connected({frame}:RouteStudy,a:FrameNode,b:FrameNode) {
  const distance=(p:FrameNode,q:FrameNode)=>Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z);
  const span=distance(a,b);
  const onSpan=new Set(Object.values(frame.nodes).filter(n=>{
    const t=((n.x-a.x)*(b.x-a.x)+(n.y-a.y)*(b.y-a.y)+(n.z-a.z)*(b.z-a.z))/(span*span);
    return t>=0 && t<=1 && Math.hypot(n.x-a.x-t*(b.x-a.x),n.y-a.y-t*(b.y-a.y),n.z-a.z-t*(b.z-a.z))<=1e-6;
  }).map(n=>n.id));
  const edges=new Map<number,number[]>();
  for (const {nodeI,nodeJ} of Object.values(frame.elements)) {
    if (!onSpan.has(nodeI) || !onSpan.has(nodeJ)) continue;
    for (const [from,to] of [[nodeI,nodeJ],[nodeJ,nodeI]]) {
      if (!edges.has(from)) edges.set(from,[]);
      edges.get(from)!.push(to);
    }
  }
  const seen=new Set([a.id]);
  for (const id of seen) for (const other of edges.get(id)??[]) seen.add(other);
  return seen.has(b.id);
}

export function attachRoute(study:RouteStudy,rack:RouteRack,net:PipingNetwork,nodes:number[],sites:SeatSite[]) {
  if (nodes.length!==sites.length) throw Error("Each new rest needs a rack beam.");
  const attachments=nodes.map((pipeNode,i):Attachment=>{
    const beam=rack.beams.find(b=>b.id===sites[i].member);
    const pipe=net.nodes.find(n=>n.id===pipeNode);
    if (!beam || pipe?.support.kind!=="rest") throw Error("Missing beam or rest for N"+pipeNode+".");
    const [x,y,z]=pipe.position;
    const target=nodeAt(study,[x,y,beam.a[2]],beam.id);
    if (![beam.a,beam.b].every(p=>connected(study,target,nodeAt(study,p,beam.id))))
      throw Error("N"+pipeNode+" needs a connected frame node on M"+beam.id+".");
    return {pipeNode,rackNode:target.id,offsetM:[0,0,z-target.z]};
  });
  return {...study,attachments:[...study.attachments,...attachments]};
}

export function checkRouteRack(study:RouteStudy,rack:RouteRack,net:PipingNetwork,nodes:number[],sites:SeatSite[],
  solve:(condition:string,input:RouteStudy)=>RackReview):RackCheck {
  try {
    const input=attachRoute(study,rack,net,nodes,sites);
    const ids=net.conditions.map(c=>c.id);
    if (!ids.length || ids.some(id=>!id.trim()) || new Set(ids).size!==ids.length)
      throw Error("Rack comparison requires distinct operating condition IDs.");
    const reviews:RackReview[]=[];
    let critical:Extract<RackCheck,{critical:unknown}>["critical"]|undefined;
    const lifted=new Set<number>();
    for (const condition of ids) {
      const review=solve(condition,input);
      const screen=review.memberScreen;
      if (review.conditionId!==condition || !screen || !review.studyFingerprint || !review.networkFingerprint)
        throw Error("Missing rack results for "+condition+".");
      const combinations=["Base",...(input.memberScreen.combinations??[]).map(c=>c.name)];
      if (!["SUS","OPE"].every(label=>review.cases.some(c=>c.label===label))
          || screen.cases.length!==combinations.length*review.cases.length)
        throw Error("Incomplete coupled cases for "+condition+".");
      for (const c of review.cases) {
        const ports=new Map(input.attachments.map(a=>[a.pipeNode,a.rackNode]));
        for (const p of c.connections) {
          if (!ports.has(p.pipeNode) || ports.get(p.pipeNode)!==p.rackNode)
            throw Error("Unexpected rack connection at N"+p.pipeNode+".");
          ports.delete(p.pipeNode);
        }
        if (ports.size) throw Error("Missing rack connection in "+condition+".");
        for (const name of combinations)
          if (screen.cases.filter(s=>s.combination===name && s.label===c.label && (s.cycle??0)===(c.cycle??0)).length!==1)
            throw Error("Missing or ambiguous member screen for "+condition+" · "+name+" · "+c.label+".");
      }
      for (const {members,liftedPipeNodes,combination,label,cycle} of screen.cases) {
        if (!members.length || members.length!==Object.keys(study.frame.elements).length
            || new Set(members.map(m=>m.member)).size!==members.length)
          throw Error("Incomplete member results for "+condition+".");
        for (const id of liftedPipeNodes) if (nodes.includes(id)) lifted.add(id);
        for (const m of members) {
          if (!study.frame.elements[m.member] || !Number.isFinite(m.ratio) || m.ratio<0)
            throw Error("Invalid member result for "+condition+".");
          if (!critical || m.ratio>critical.ratio) critical={...m,condition,combination,label,cycle};
        }
      }
      reviews.push(review);
    }
    if (!critical) throw Error("No rack member results.");
    return {status:critical.ratio>1?"above":lifted.size?"lifted":"within",critical,attachments:input.attachments,reviews,lifted:[...lifted]};
  } catch (error) {
    return {status:"unavailable",reason:String(error)};
  }
}
