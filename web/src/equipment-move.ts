import { strainerFrame } from "./strainer.ts";
import { Vector3 as V } from "three";
import { pipeSpans } from "./bypass-pipe-clearance.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

export type Fabrication = {angle:45|90; inletFraction:number; outletFraction:number};

export function relocate(net:PipingNetwork,id:number,offset:Vec3,radius:number,pattern?:Fabrication) {
  if(pattern && (![45,90].includes(pattern.angle) ||
    ![pattern.inletFraction,pattern.outletFraction].every(x=>x>0 && x<1)))
    throw Error("Invalid elbow pattern.");
  if(offset.length!==3 || !offset.every(Number.isFinite) || Math.hypot(...offset)<1e-6)
    throw Error("Enter a displacement of at least 0.001 mm.");
  if(!Number.isFinite(radius)||radius<=0) throw Error("Enter a positive bend radius.");
  const network=structuredClone(net);
  const unit=network.edges.find(e=>e.id===id);
  if(!unit || unit.kind.kind==="pipe") throw Error("Select a pump or valve.");
  const nodes=new Map(network.nodes.map(n=>[n.id,n]));
  if(nodes.size!==network.nodes.length || new Set(network.edges.map(e=>e.id)).size!==network.edges.length)
    throw Error("Resolve duplicate IDs first.");
  const ports=new Set([unit.from,unit.to]);
  const links=network.edges.filter(e=>e!==unit && (ports.has(e.from)||ports.has(e.to)));
  if(!links.length || ports.size!==2 || links.some(e=>e.kind.kind!=="pipe"||ports.has(e.from) && ports.has(e.to)) ||
     [...ports].some(n=>links.filter(e=>e.from===n||e.to===n).length>1))
    throw Error("Resolve shared equipment or branched ports before moving.");
  for(const [key,value] of Object.entries(network.stressData??{})) {
    if(value==null || ["corrosionAllowanceM","pumps"].includes(key) || typeof value==="object"&&!Object.keys(value).length) continue;
    if(key==="sections" && [unit,...links].every(e=>!network.stressData?.sections?.[e.id])) continue;
    throw Error("Cannot safely transfer stress data ("+key+").");
  }
  const shift=new V(...offset);
  const move=(p:Vec3)=>{
    const q=new V(...p).add(shift);
    if(!q.toArray().every(Number.isFinite)||q.clone().sub(new V(...p)).distanceTo(shift)>1e-8)
      throw Error("Translation loses coordinate precision.");
    return q.toArray();
  };
  const pump=(network.stressData?.pumps as Record<string,{centerM?:Vec3}>|undefined)?.[id];
  if(pump?.centerM) pump.centerM=move(pump.centerM);
  const before=new Map(net.nodes.map(n=>[n.id,new V(...n.position)]));
  const contacts=new Set(ports);
  const restraints:string[]=[];
  for(const port of ports){
    const node=nodes.get(port);
    if(!node || node.hydraulic.kind!=="junction" || node.hydraulic.demandM3S ||
       node.externalLoadKn?.some(Boolean) || node.imposedDisplacementM?.some(Boolean))
      throw Error("Keep boundary conditions and loads fixed at N"+port+".");
    if(node.support.kind!=="free") restraints.push("N"+port+" "+node.support.kind);
    node.position=move(node.position);
  }
  const pos=(n:number)=>new V(...nodes.get(n)!.position);
  const oldSpan=before.get(unit.to)!.clone().sub(before.get(unit.from)!);
  if(oldSpan.distanceTo(pos(unit.to).sub(pos(unit.from)))>1e-8)
    throw Error("Translation would distort the equipment.");
  let nextNode=Math.max(0,...nodes.keys()), nextEdge=Math.max(0,...net.edges.map(e=>e.id));
  function insert(p:V) {
    const id=++nextNode;
    const node={id,position:p.toArray(),support:{kind:"free"},hydraulic:{kind:"junction",demandM3S:0}} as const;
    network.nodes.push(node);
    nodes.set(id,node);
    contacts.add(id);
    return id;
  }
  const routes:{source:number;ids:number[];turn:number}[]=[];
  const affected=[unit];
  // Work from the original 'from' to 'to'. Preserve both end tangents.
  // Free move uses thirds. A standard dogleg uses exactly the transverse
  // offset as axial travel for 45° elbows and none for 90° elbows.
  for(const link of links) {
    if(link.kind.kind!=="pipe") throw Error("Expected a pipe.");
    const {from,to}=link;
    const axis=before.get(to)!.clone().sub(before.get(from)!).normalize();
    const a=pos(from), b=pos(to), d=b.clone().sub(a);
    const along=d.dot(axis), across=d.clone().addScaledVector(axis,-along).length();
    if(along<=1e-6) throw Error("Move would collapse or reverse E"+link.id+".");
    const advance=pattern ? (pattern.angle===45 ? across : 0) : along/3;
    const turn=across<=1e-9 ? 0 : Math.atan2(across,advance);
    if(!Number.isFinite(along+across)) throw Error("Invalid pipe geometry.");
    if(link.kind.bendRadiusM && ports.has(to)) throw Error("Check bend placement at N"+to+".");
    const ids=[link.id];
    affected.push(link);
    if(across>1e-9) {
      if(link.strainer) throw Error("Remove the strainer on E"+link.id+" before splitting this pipe.");
      if(pattern && link.hydraulicData?.fittings?.length)
        throw Error("Locate existing hydraulic fittings before splitting E"+link.id+".");
      if(turn<=1e-3) throw Error("Offset too shallow for two distinct bends on E"+link.id+".");
      const spare=along-advance;
      if(spare<=1e-6) throw Error("Insufficient axial space for 45° elbows on E"+link.id+".");
      const nozzle=ports.has(from)?from:to;
      const fraction=pattern ? (nozzle===unit.from?pattern.inletFraction:pattern.outletFraction) : 0.5;
      const startM=spare*(nozzle===from?fraction:1-fraction);
      const first=insert(a.addScaledVector(axis,startM)), last=insert(b.addScaledVector(axis,startM-spare));
      const {bendRadiusM,minorLossK:_,...kind}=link.kind;
      const {fittings:__,...fluid}=link.hydraulicData??{};
      link.to=first;
      link.kind.bendRadiusM=radius;
      for(const [start,end,r] of [[first,last,radius],[last,to,bendRadiusM]] as const){
        const leg={id:++nextEdge,from:start,to:end,material:link.material,
          ...(link.lineSpec ? {lineSpec:{...link.lineSpec}} : {}),kind:{...kind,bendRadiusM:r},
          ...(Object.keys(fluid).length?{hydraulicData:{...fluid}}:{})};
        network.edges.push(leg);
        affected.push(leg);
        ids.push(leg.id);
      }
      if(pattern) {
        // One catalogue loss per new elbow. Keep manual K on the original run.
        const ratio=radius*1000/link.kind.dn;
        if(!(ratio>=1-1e-9 && ratio<=1.5+1e-9)) throw Error("Elbow radius must be 1 to 1.5 × DN.");
        for(const e of [link,network.edges.at(-2)!]) {
          // A tie-in may share the original override object with another run.
          e.hydraulicData={...e.hydraulicData, fittings:[{
            kind:pattern.angle===90?"elbow90":"elbow45",radiusRatio:Math.min(1.5,Math.max(1,ratio))
          }]};
        }
      }
    }
    routes.push({source:link.id,ids,turn:turn*180/Math.PI});
  }
  if(nextNode>0xffffffff||nextEdge>0xffffffff) throw Error("No available IDs.");
  for(const n of contacts) for(const other of network.nodes)
    if(n!==other.id && pos(n).distanceTo(new V(...other.position))<=1e-6)
      throw Error("Move would merge N"+n+" with N"+other.id+".");
  const arcs=(model:PipingNetwork)=>new Set(pipeSpans(model,[],0,()=>0).map(s=>s.bendNode));
  const rounded=arcs(network);
  for(const node of [...arcs(net),...contacts]) if(node!=null && !ports.has(node) && !rounded.has(node))
    throw Error("Insufficient tangent for the bend at N"+node+". Reduce radius or travel.");
  for(const edge of links) if(edge.strainer) strainerFrame(network,edge,edge.strainer);
  const access=network.obstacles.filter(o=>o.id.startsWith("ACCESS-E"+id+"-"));
  return {network,ports,affected,contacts,routes,restraints,access};
}
