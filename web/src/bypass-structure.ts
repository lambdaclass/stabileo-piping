import {checkRackConnections} from "./bypass-contact.ts";
import type { RouteRack, SeatSite } from "./bypass-rack.ts";
import type { RackReview } from "./rack-coupling.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

interface FrameNode { id:number; x:number; y:number; z:number }
interface Attachment { pipeNode:number; rackNode:number; offsetM?:Vec3 }
export interface RouteStudy {
  frame:{
    nodes:Record<string,FrameNode>;
    sections:Record<string,{id:number}>;
    elements:Record<string,{id:number;nodeI:number;nodeJ:number;sectionId:number}>;
  };
  attachments:Attachment[];
  frictionStepsPerLeg?:number;
  frictionCycles?:number;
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

// Each checked cut must refer to one oriented member, one section and
// one capacity set. Reject conflicting input before starting a batch.
function checkFrame(study:RouteStudy) {
  const {nodes,elements,sections}=study.frame;
  const keys=["tensionKn","compressionKn","shearYKn","shearZKn","torsionKnm","bendingYKnm","bendingZKnm"] as const;
  const id=(key:string,n:number)=>Number.isSafeInteger(n) && n>=0 && key===String(n);
  if (!sections || !Object.keys(elements).length ||
      Object.entries(nodes).some(([k,n])=>!id(k,n.id) || ![n.x,n.y,n.z].every(Number.isFinite)) ||
      Object.entries(elements).some(([k,e])=>!id(k,e.id) || !nodes[e.nodeI] || !nodes[e.nodeJ] ||
        e.nodeI===e.nodeJ || !Number.isSafeInteger(e.sectionId) || sections[e.sectionId]?.id!==e.sectionId))
    throw Error("Check rack member IDs, node coordinates, endpoints and section references.");
  const remaining=new Set(Object.values(elements).map(e=>e.id));
  for (const item of study.memberScreen.limits) {
    const group=item as Limit;
    if (!Array.isArray(group?.members) || !group.members.length || group.members.some(n=>!remaining.delete(n)) ||
        keys.some(k=>!Number.isFinite(group[k]) || group[k]<=0))
      throw Error("Enter positive limits for each member exactly once.");
  }
  if (remaining.size) throw Error("Missing limits for rack member M"+remaining.values().next().value+".");
  const names=new Set(["Base"]);
  for (const {name} of study.memberScreen.combinations??[]) {
    if (typeof name!=="string" || !name.trim() || names.has(name.trim()))
      throw Error("Use distinct rack combination names. Base is reserved.");
    names.add(name.trim());
  }
}

// A batch can contain the same pipe layout on more than one frame. One
// solver ID cannot identify two different pipe inputs in that batch.
export function checkRackBatch(rows:{result:{networkSha256?:string};rackCheck?:RackCheck}[]) {
  const seen=new Map<string,string>(), conflicts=new Set<string>();
  for (const {result,rackCheck:check} of rows) {
    if (!check || check.status==="unavailable") continue;
    const key=check.reviews[0].networkFingerprint;
    if (!result.networkSha256 || (seen.has(key) && seen.get(key)!==result.networkSha256)) conflicts.add(key);
    else seen.set(key,result.networkSha256);
  }
  for (const row of rows) {
    const check=row.rackCheck;
    if (check && check.status!=="unavailable" && conflicts.has(check.reviews[0].networkFingerprint))
      row.rackCheck={status:"unavailable",reason:"Ambiguous pipe identity across rack alternatives. Repeat the study."};
  }
}

export function parseRouteStudy(text:string, rack:RouteRack):RouteStudy {
  const raw=JSON.parse(text);
  const study=raw?.study??raw;
  if (!study?.frame?.nodes || !study.frame.elements || !Array.isArray(study.attachments)
      || !Array.isArray(study.memberScreen?.limits) || !study.memberScreen.limits.length)
    throw Error("Expected a rack study with frame, existing attachments and memberScreen limits.");
  checkFrame(study);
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

// Check the current solver's return contract. The fingerprints are identifiers,
// not independent evidence that an external result belongs to this model.
const fingerprint=(s:string)=>typeof s==="string" && /^[0-9a-f]{16}$/.test(s);
const within=(v:number,limit:number)=>Number.isFinite(v) && v>=0 && v<=limit;
const six=(v:number[])=>Array.isArray(v) && v.length===6 && Array.from(v).every(Number.isFinite);
const ordered=(input:unknown)=>JSON.stringify(input,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);

type Limit=NonNullable<RackReview["memberScreen"]>["inputs"]["limits"][number];

// Check the six simultaneous actions at the reported cut. Finding that cut
// and solving each combination remain the responsibility of the engine.
function validPeak(frame:RouteStudy["frame"],m:Peak,limit?:Limit) {
  const e=frame.elements[m.member];
  if (!e || e.id!==m.member || !Number.isSafeInteger(m.section) || e.sectionId!==m.section ||
      e.nodeI!==m.nodeI || e.nodeJ!==m.nodeJ ||
      !limit || !six(m.actions) || !["left","right","interior"].includes(m.side)) return false;
  const a=frame.nodes[e.nodeI], b=frame.nodes[e.nodeJ];
  const length=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  if (!within(m.stationM,length*(1+4*Number.EPSILON))) return false;
  const [n,y,z,t,my,mz]=m.actions;
  const ratios={
    axialBending:Math.abs(n)/(n>=0?limit.tensionKn:limit.compressionKn)+
      Math.abs(my)/limit.bendingYKnm+Math.abs(mz)/limit.bendingZKnm,
    shearY:Math.abs(y)/limit.shearYKn, shearZ:Math.abs(z)/limit.shearZKn, torsion:Math.abs(t)/limit.torsionKnm
  };
  return Number.isFinite(m.ratio) && m.ratio===ratios[m.criterion] && m.ratio===Math.max(...Object.values(ratios));
}

export function checkRouteRack(study:RouteStudy,rack:RouteRack,net:PipingNetwork,nodes:number[],sites:SeatSite[],
  solve:(condition:string,input:RouteStudy)=>RackReview):RackCheck {
  try {
    checkFrame(study);
    const input=attachRoute(study,rack,net,nodes,sites);
    const ids=net.conditions.map(c=>c.id);
    if (!ids.length || ids.some(id=>!id.trim()) || new Set(ids).size!==ids.length)
      throw Error("Rack comparison requires distinct operating condition IDs.");
    const reviews:RackReview[]=[];
    let critical:Extract<RackCheck,{critical:unknown}>["critical"]|undefined;
    const lifted=new Set<number>();
    const combinations=["Base",...(input.memberScreen.combinations??[]).map(c=>c.name)];
    const expectedInputs=ordered({combinations:[],...input.memberScreen});
    const cycles=input.frictionStepsPerLeg==null ? 0 : input.frictionCycles??1;
    const endpoints:[string,number|null][]=[["SUS",null]];
    if (!Number.isInteger(cycles) || cycles<0 || cycles>4 || (!cycles && input.frictionStepsPerLeg!=null))
      throw Error("Invalid coupled cycle count.");
    if (!cycles) endpoints.push(["OPE",null]);
    for (let i=1;i<=cycles;i++) endpoints.push(["OPE",i],["RETURN",i]);
    const supports=new Map(net.nodes.map(n=>[n.id,n.support.kind]));
    for (const condition of ids) {
      const review=solve(condition,input);
      const screen=review.memberScreen;
      const warnings=(items:string[])=>Array.isArray(items) && items.every(m=>typeof m==="string");
      if (!screen || !warnings(review.warnings) || !warnings(screen.warnings) || review.conditionId!==condition || !fingerprint(review.studyFingerprint) ||
          !fingerprint(review.networkFingerprint) || reviews.some(r=>r.networkFingerprint!==review.networkFingerprint ||
            r.studyFingerprint===review.studyFingerprint) || ordered(screen.inputs)!==expectedInputs ||
          review.rackNodes.length!==input.attachments.length ||
          input.attachments.some((a,i)=>review.rackNodes[i]!==a.rackNode))
        throw Error("Missing or inconsistent rack results for "+condition+".");
      const limits=new Map<number,Limit>();
      for (const limit of screen.inputs.limits) for (const id of limit.members) limits.set(id,limit);
      if (review.cases.length!==endpoints.length || endpoints.some(([label,cycle])=>
            !review.cases.some(c=>c.label===label && (c.cycle??null)===cycle)) ||
          (review.frictionHistory?.cycles??0)!==cycles ||
          (cycles && review.frictionHistory?.stepsPerLeg!==input.frictionStepsPerLeg) ||
          screen.cases.length!==combinations.length*review.cases.length)
        throw Error("Incomplete coupled cases for "+condition+".");
      for (const c of review.cases) {
        if (!Number.isSafeInteger(c.iterations) || c.iterations<1 ||
            !within(c.maxForceResidualKn,1e-6) || !within(c.maxMomentResidualKnm,1e-6) ||
            !within(c.maxTranslationResidualM,1e-9) || !within(c.maxRotationResidualRad,1e-9))
          throw Error("Unresolved coupled equilibrium for "+condition+" · "+c.label+".");
        const ports=new Map(input.attachments.map(a=>[a.pipeNode,a.rackNode]));
        for (const p of c.connections) {
          const support=supports.get(p.pipeNode);
          const bearing=p.state==="seated" || p.state==="lifted";
          const validState=support==="anchor" ? p.state==="anchor" : support==="spring" || support==="flexible"
            ? p.state==="spring" : support==="rest" ? bearing
            : (support==="guide" || support==="lineStop") && (bearing || p.state==="guided");
          if (!ports.has(p.pipeNode) || ports.get(p.pipeNode)!==p.rackNode || !support || !validState ||
              !Number.isFinite(p.clearanceM) || ![p.onPipe,p.onRack,p.pipeMotion,p.seatMotion,p.rackMotion].every(six))
            throw Error("Unexpected rack connection at N"+p.pipeNode+".");
          ports.delete(p.pipeNode);
        }
        if (ports.size) throw Error("Missing rack connection in "+condition+".");
        checkRackConnections(net,input,review,c);
        for (const name of combinations)
          if (screen.cases.filter(s=>s.combination===name && s.label===c.label && s.cycle===(c.cycle??null)).length!==1)
            throw Error("Missing or ambiguous member screen for "+condition+" · "+name+" · "+c.label+".");
      }
      for (const {members,liftedPipeNodes,combination,label,cycle} of screen.cases) {
        if (!members.length || members.length!==Object.keys(study.frame.elements).length
            || new Set(members.map(m=>m.member)).size!==members.length)
          throw Error("Incomplete member results for "+condition+".");
        const base=review.cases.find(c=>c.label===label && (c.cycle??null)===cycle)!;
        const openings=new Set(liftedPipeNodes);
        if (openings.size!==liftedPipeNodes.length ||
            liftedPipeNodes.some(id=>!base.connections.some(p=>p.pipeNode===id && (p.state==="seated" || p.state==="lifted"))) ||
            (combination==="Base" && base.connections.some(p=>openings.has(p.pipeNode)!==(p.state==="lifted"))))
          throw Error("Inconsistent rack lift results for "+condition+" · "+combination+" · "+label+".");
        for (const id of liftedPipeNodes) lifted.add(id);
        for (const m of members) {
          if (!validPeak(study.frame,m,limits.get(m.member)))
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
