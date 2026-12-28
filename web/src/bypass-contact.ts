import { measured } from "./coupled-motion.ts";
import type { RouteStudy } from "./bypass-structure.ts";
import type { RackReview } from "./rack-coupling.ts";
import type { PipingNetwork, StabileoPlacement, Vec3 } from "./types.ts";

type Case=RackReview["cases"][number];
type Contact=NonNullable<RackReview["frictionHistory"]>["steps"][number]["contacts"][number];
type Port=RouteStudy["attachments"][number] & {faceFriction?:number};
type Study=RouteStudy & {placement?:StabileoPlacement};
const action=1e-6, motion=1e-9; // rack_coupling.rs, kN / kN·m and m / rad
const zero:Vec3=[0,0,0], up:Vec3=[0,0,1];
const vector=(v:number[],n:number)=>Array.isArray(v) && v.length===n && Array.from(v).every(Number.isFinite);
const dot=(v:number[],w:number[])=>v.reduce((sum,x,i)=>sum+x*w[i],0);
const cross=([x,y,z]:number[],[a,b,c]:number[])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const add=(v:number[],w:number[])=>v.map((x,i)=>x+w[i]);
const near=(v:number[],w:number[],tol:number)=>v.every((x,i)=>Math.abs(x-w[i])<=tol);

// Keep the signed run direction used by the contact compiler. A riser has
// no vertical seat and its lateral guide acts separately along X and Y.
function runAt(net:PipingNetwork,id:number,points:Map<number,Vec3>) {
  const unit=(v:number[])=>{const len=Math.sqrt(dot(v,v)); return v.map(x=>x/len);};
  let first:number[]|undefined, sum:number[]=zero;
  for (const e of net.edges) if (e.from===id || e.to===id) {
    const d=unit(points.get(e.to)!.map((x,i)=>x-points.get(e.from)![i]));
    first??=d;
    sum=add(sum,dot(first,d)<0 ? d.map(x=>-x) : d);
  }
  const run=Math.sqrt(dot(sum,sum))>1e-6 ? unit(sum) : first!;
  const horizontal=Math.hypot(run[0],run[1]);
  return Math.abs(run[2])>0.95 ? up : [run[0]/horizontal,run[1]/horizontal,0];
}

// The frame node is in rack XYZ. The pipe and the displaced seat are in
// plant XYZ. Section roll changes local member cuts, never these vectors.
function mapped(study:Study,a:Port,position:Vec3,p:Case["connections"][number]) {
  const {originM=zero,translationM=zero,rotationZDeg=0}=study.placement??{};
  const arm=a.offsetM??zero;
  if (![originM,translationM,arm].every(v=>vector(v,3)) || !Number.isFinite(rotationZDeg)) return false;
  const rem=rotationZDeg%360, deg=rem<0 ? rem+360 : rem, rad=deg*(Math.PI/180);
  const cos=deg%90===0?[1,0,-1,0][deg/90]:Math.cos(rad);
  const sin=deg%90===0?[0,1,0,-1][deg/90]:Math.sin(rad);
  const rotate=([x,y,z]:number[],s=sin)=>[cos*x-s*y,s*x+cos*y,z];
  const n=study.frame.nodes[a.rackNode];
  const at=add(rotate(position.map((x,i)=>x-originM[i])),translationM);
  const force=rotate(p.onPipe);
  const moment=add(rotate(p.onPipe.slice(3)),cross(arm,force));
  const angle=p.rackMotion.slice(3);
  const seat=add(p.rackMotion.slice(0,3),cross(angle,arm));
  return near(at,add([n.x,n.y,n.z],arm),1e-6) &&
    near(p.onRack,[...force,...moment].map(x=>-x),action) &&
    near(p.seatMotion,[...rotate(seat,-sin),...rotate(angle,-sin)],motion);
}

function contact(net:PipingNetwork,points:Map<number,Vec3>,a:Port,p:Case["connections"][number],
  c:Case,condition:string,samples?:Contact[]) {
  const s=net.nodes.find(n=>n.id===p.pipeNode)!.support;
  const faces=p.restraints??[];
  const u=p.pipeMotion.map((x,i)=>x-p.seatMotion[i]);
  measured(p); // signed vertical opening and projected travel of every face
  if (s.kind==="anchor") return !faces.length && !samples?.length &&
    u.every((x,i)=>Math.abs(x)<=(i<3?c.maxTranslationResidualM:c.maxRotationResidualRad));

  const load=net.stressData?.cases?.[condition];
  const scale=load?.frictionMultiplier??1;
  const mu=("friction" in s ? s.friction??0 : 0)*scale;
  const run=s.kind==="guide" || s.kind==="lineStop" ? runAt(net,p.pipeNode,points) : undefined;
  const bearing=s.kind==="rest" || (run && run[2]===0);
  const sideMu=a.faceFriction==null ? (bearing?0:mu) : a.faceFriction*scale;
  const total=[0,0,0,0,0,0];
  // On a lifted guide the side face can still contribute vertical friction.
  // Only the bearing normal determines seating. Sum the faces afterwards.
  function include(kind:string,axis:number[],face:string,normal:number,coefficient:number) {
    const r=samples?.shift();
    if (!Number.isFinite(normal) || !Number.isFinite(coefficient)) return false;
    if (samples) {
      const open=face==="free" || face==="lifted", limit=Math.abs(normal)*coefficient;
      if (!r || r.kind!==kind || r.face!==face || !vector(r.axis,3) || !near(r.axis,axis,motion) ||
          r.normalKn!==normal || !vector(r.relativeM,3) || !near(r.relativeM,u,c.maxTranslationResidualM) ||
          !vector(r.tangentKn,3) || !(Math.abs(dot(r.tangentKn,axis))<=action) ||
          !(Math.abs(r.limitKn-limit)<=action) || !(Math.hypot(...r.tangentKn)<=limit+action)) return false;
      const shear=Math.hypot(...r.tangentKn);
      if (!(Number.isFinite(r.slidingWorkJ) && r.slidingWorkJ>=0) ||
          (r.state!=="slide" && r.slidingWorkJ!==0)) return false;
      if (open) {
        if (r.state!=="open" || shear>action) return false;
      } else if (kind==="spring" || !coefficient) {
        if (r.state!==(kind==="spring"?"elastic":"frictionless")) return false;
      } else if (face==="fixed" && Math.abs(normal)<=action && limit<=action) {
        if (r.state!=="unloaded") return false;
      } else if (r.state!=="stick" && !(r.state==="slide" && Math.abs(shear-limit)<=action)) return false;
    } else if (coefficient>0) return false;
    axis.forEach((x,i)=>total[i]+=x*normal+(r?.tangentKn[i]??0));
    return true;
  }
  if (bearing) {
    const f=samples ? samples[0]?.normalKn : p.onPipe[2];
    if (!(p.state==="seated" && f>action && Math.abs(u[2])<=c.maxTranslationResidualM ||
          p.state==="lifted" && Math.abs(f)<=action && u[2]>motion) ||
        !include("rest",up,p.state,f,mu)) return false;
  } else if (run && p.state!=="guided") return false;

  let index=0;
  function stop(kind:"guide"|"lineStop",axis:number[],gap:number) {
    const r=faces[index++];
    if (!r || r.kind!==kind || !near(r.axis,axis,motion) || r.clearanceM!==gap) return false;
    const f=r.forceKn, travel=r.relativeM;
    const state=gap===0 ? "fixed" : Math.abs(f)>action ? (f<0?"positive":"negative") : "free";
    const valid=state==="free" ? Math.abs(travel)<gap-motion :
      Math.abs(travel+Math.sign(f)*gap)<=c.maxTranslationResidualM;
    return valid && r.state===state && include(kind,axis,state,f,sideMu);
  }
  if (s.kind==="guide" && run) {
    const axes=run[2] ? [[1,0,0],[0,1,0]] : [[-run[1],run[0],0]];
    if (axes.some(axis=>!stop("guide",axis,s.clearanceM??0))) return false;
    const extra=(net.stressData?.guideStops as Record<number,number>|undefined)?.[p.pipeNode];
    if (extra!=null && !stop("lineStop",run,extra)) return false;
  }
  if (s.kind==="lineStop" && run && !stop("lineStop",run,s.clearanceM??0)) return false;
  if (s.kind==="spring" || s.kind==="flexible") {
    const rates=s.kind==="spring" ? [0,0,s.rateKnM] : s.kTransKnM;
    const release=c.label==="OPE" && (load as {withoutHangerPreset?:boolean})?.withoutHangerPreset;
    const preset=s.kind==="spring" && !release ? s.coldLoadKn??0 : 0;
    for (const [i,rate] of rates.entries()) if (rate>0) {
      const axis=zero.map((_,j)=>Number(i===j)), r=faces[index++];
      if (!r || r.kind!=="spring" || r.state!=="spring" || !near(r.axis,axis,motion) ||
          r.rateKnM!==rate || r.coldLoadKn!==preset ||
          !(Math.abs(r.forceKn-(preset-rate*r.relativeM))<=c.maxForceResidualKn) ||
          !include("spring",axis,"elastic",r.forceKn,0)) return false;
    }
  }
  return !samples?.length && index===faces.length && near(total,p.onPipe,action);
}

export function checkRackConnections(net:PipingNetwork,study:Study,review:RackReview,c:Case) {
  const history=review.frictionHistory, n=review.rackNodes.length*6;
  const leg=c.label==="SUS" ? 0 : 2*c.cycle!-(c.label==="OPE"?1:0);
  const step=history?.steps[leg*history.stepsPerLeg];
  const {stiffness:k,condensedLoad:f}=review as RackReview & {stiffness:number[];condensedLoad:number[]};
  if (c.secondOrder!==undefined || !vector(k,n*n) || !vector(f,n) ||
      (history && (!step || history.steps.length!==1+2*history.stepsPerLeg*history.cycles ||
        step.factor!==leg%2 || !Array.isArray(step.contacts))))
    throw Error("Missing linear rack equilibrium or contact endpoint.");
  const points=new Map(net.nodes.map(p=>[p.id,p.position]));
  const ports=new Map(c.connections.map(p=>[p.pipeNode,p]));
  const ordered=study.attachments.map(a=>{
    const p=ports.get(a.pipeNode)!;
    const contacts=step?.contacts.filter(r=>r.pipeNode===p.pipeNode);
    if (!mapped(study,a,points.get(a.pipeNode)!,p) || !contact(net,points,a,p,c,review.conditionId,contacts))
      throw Error("Inconsistent rack actions or contact at N"+p.pipeNode+".");
    return p;
  });
  if (step?.contacts.some(r=>!ports.has(r.pipeNode))) throw Error("Unknown rack contact.");
  // The engine tests K q - f - W with interface motion q. Only recovered
  // rack motions u are returned. Bound |K(u-q)| from the reported residuals.
  const u=ordered.flatMap(p=>p.rackMotion), w=ordered.flatMap(p=>p.onRack);
  for (let i=0;i<n;i++) {
    let value=0, bound=action;
    for (let j=0;j<n;j++) {
      value+=k[i*n+j]*u[j];
      bound+=Math.abs(k[i*n+j])*(j%6<3 ? c.maxTranslationResidualM : c.maxRotationResidualRad);
    }
    if (!Number.isFinite(bound) || !(Math.abs(value-f[i]-w[i])<=bound))
      throw Error("Rack forces do not balance at node "+review.rackNodes[Math.floor(i/6)]+".");
  }
}
