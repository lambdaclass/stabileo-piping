import {Box3} from "three";
import {tree,candidates} from "./box-index.ts";
import {betweenEnvelopes,pathToEnvelope,type Envelope} from "./envelopes.ts";
import {between,status,type RunPath} from "./spatial.ts";
import type {PipingNetwork} from "./types.ts";
import type {VisualCatalog} from "./catalog.ts";
import {signature} from "./view-signature.ts";

type Anchor={kind:"node"|"edge";id:number};
type PathItem={part:"pipe"|"rim";path:RunPath;error:number;target:Anchor;volume?:never};
type VolumeItem={part:Envelope["spec"]["part"];volume:Envelope;target:Anchor;error:number;path?:never};
export type PipingItem=PathItem|VolumeItem;
export type PipingSettings={scope:string;marginM:number;insulation:boolean;includeJoints:boolean};

export function pipingItems(net:PipingNetwork,scope:string,
  run:(id:number)=>(RunPath & {arcError?:number})|undefined,
  rims:Map<number,RunPath & {chordError:number}>,volumes:Envelope[]) {
  const items:PipingItem[]=[],omittedPipes:number[]=[];
  if(scope==="all" || scope==="volumes") for(const volume of volumes) {
    const {anchor:kind,id,part}=volume.spec;
    items.push({part,volume,error:volume.error,target:{kind,id}});
  }
  if(scope==="all" || scope==="pipes") for(const edge of net.edges) {
    if(edge.kind.kind!=="pipe") continue;
    const path=run(edge.id);
    if(!path) { omittedPipes.push(edge.id); continue; }
    items.push({part:"pipe",path,error:path.arcError??0,target:{kind:"edge",id:edge.id}});
  }
  if(scope==="all" || scope==="rims") for(const [id,path] of rims)
    items.push({part:"rim",path,error:path.chordError,target:{kind:"edge",id}});
  return {items,omittedPipes};
}

const tolerance=1e-6;
function compare(a:PipingItem,b:PipingItem,insulation:boolean) {
  let hit, overlap=false;
  if(a.path && b.path) hit=between(a.path,b.path);
  else if(a.volume && b.volume) ({hit,overlap}=betweenEnvelopes(a.volume,b.volume));
  else if(a.path) hit=pathToEnvelope(a.path.points,b.volume!);
  else {
    const reverse=pathToEnvelope(b.path!.points,a.volume!);
    hit={a:reverse.b,b:reverse.a,distance:reverse.distance};
  }
  const bare=hit.distance-(a.path?.radius??0)-(b.path?.radius??0);
  const insulated=bare-(a.path?.insulation??0)-(b.path?.insulation??0);
  const gap=insulation?insulated:bare;
  const error=a.error+b.error;
  const state:"Overlap"|"Contact"|"Review"|"Clear"=overlap ? "Overlap" : error && Math.abs(gap)<=error+tolerance ? "Review" : status(gap);
  return {hit,overlap,bare,insulated,gap,state,error};
}

export async function scanPiping(net:PipingNetwork,items:PipingItem[],settings:PipingSettings,progress:(done:number)=>boolean) {
  const {marginM,insulation,includeJoints}=settings;
  if(!Number.isFinite(marginM) || marginM<0) throw Error("Use a non-negative review distance.");
  const edges=new Map(net.edges.map(e=>[e.id,e]));
  const boxes=items.map((item,id)=>{
    const box=item.path ? new Box3().setFromPoints(item.path.points)
      .expandByScalar(item.path.radius+(insulation?item.path.insulation:0)) : item.volume.bounds.clone();
    return {id,box:box.expandByScalar(item.error)};
  });
  // tree sorts its input. Preserve the order of the item IDs for unique pairs.
  const index=tree(boxes.slice());
  const findings:(ReturnType<typeof compare> & {i:number;j:number;joint?:string})[]=[];
  let last=performance.now();
  const excluded={sameAnchor:0,connectedPipes:0};
  for(const {id:i,box} of boxes) {
    const a=items[i];
    for(const j of candidates(index,box.clone().expandByScalar(marginM+tolerance))) {
      if(j<=i) continue;
      if(performance.now()-last>16) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(!progress(i)) return;
        last=performance.now();
      }
      const b=items[j];
      let joint:keyof typeof excluded|undefined;
      if(a.target.kind===b.target.kind && a.target.id===b.target.id) joint="sameAnchor";
      else if(a.part==="pipe" && b.part==="pipe") {
        const x=edges.get(a.target.id)!,y=edges.get(b.target.id)!;
        if(x.from===y.from || x.from===y.to || x.to===y.from || x.to===y.to) joint="connectedPipes";
      }
      if(joint && !includeJoints) { excluded[joint]++; continue; }
      const pair=compare(a,b,insulation);
      if(pair.gap<=marginM+pair.error+tolerance) findings.push({i,j,joint,...pair});
    }
  }
  const rank={Overlap:0,Contact:1,Review:2,Clear:3};
  findings.sort((a,b)=>rank[a.state]-rank[b.state] || a.gap-b.gap || a.i-b.i || a.j-b.j);
  return {items,settings,findings,excluded};
}

export type PipingReview=NonNullable<Awaited<ReturnType<typeof scanPiping>>> & {omittedPipes:number[]};

export function pipingReport(scan:PipingReview,net:PipingNetwork,catalog?:VisualCatalog) {
  const {settings,excluded,omittedPipes,items,findings}=scan;
  const covered=new Set(items.filter(item=>item.target.kind==="edge").map(item=>item.target.id));
  return {
    format:"stabileo-piping-review/1",model:{name:net.name,signature:signature(net)},
    basis:"Original model including hidden elements. Metres. Points on swept axes or declared volumes. Pair indices start at zero.",
    limitations:"Only listed geometry is screened. Swept paths have round ends. Negative gaps are estimates. Null gaps mean intersecting volumes without a penetration depth.",
    settings,excludedCandidates:excluded,omittedPipes,
    edgesWithoutGeometryInScope:net.edges.filter(e=>!covered.has(e.id)).map(e=>e.id),
    catalog:catalog && {spec:catalog.spec,revision:catalog.revision,source:catalog.source,signature:signature(catalog)},
    items:items.map(({part,target,path,volume,error})=>({
      part,target,arcDeviationM:error,
      ...(path ? {radiusM:path.radius,insulationM:path.insulation,pointsM:path.points.map(p=>p.toArray())}
        : {envelope:volume.spec,worldMatrixColumnMajor:volume.frame.elements})
    })),
    pairs:findings.map(({i,j,joint,state,hit,gap,overlap,error,bare,insulated})=>({
      i,j,joint,state,arcDeviationM:error,gapM:overlap?null:gap,bareM:overlap?null:bare,
      insulatedM:overlap?null:insulated,pointsM:[hit.a.toArray(),hit.b.toArray()]
    }))
  };
}
