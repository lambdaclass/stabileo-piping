import type { PipingNetwork, PipingEdge } from "./types.ts";

export const columns=["Tag","DN","Schedule","Material ID","Roughness · mm","Loss K","Insulation · mm","Density · kg/m³"];
export type EditMap=Map<number,string[]>;
export function pipeCells(e:PipingEdge){
  const k=e.kind;
  if(k.kind!=="pipe") throw Error("Select pipes only.");
  return [e.name??"",String(k.dn),k.schedule,e.material,String(+(k.roughnessM*1000).toPrecision(14)),
    String(k.minorLossK??0),String(+((k.insulationThicknessM??0)*1000).toPrecision(14)),String(k.insulationDensityKgM3??0)];
}
export function editablePipes(net:PipingNetwork) {
  if(new Set(net.edges.map(e=>e.id)).size!==net.edges.length) throw Error("Resolve duplicate run IDs before editing.");
  return net.edges.filter(e=>e.kind.kind==="pipe" && !net.stressData?.sections?.[e.id] && !net.stressData?.inlineComponents?.[e.id]);
}

// The order is frozen at paste time. Validate the entire rectangle before
// touching the draft, including rows beyond the visible page.
export function pasteBlock(rows:PipingEdge[],draft:EditMap,start:number,column:number,text:string) {
  const data=text.replace(/\r\n?/g,"\n").replace(/\n$/,"").split("\n").map(row=>row.split("\t"));
  if(!data.length || data.some(row=>row.length!==data[0].length)) throw Error("Paste a rectangular range of tab-separated cells.");
  if(start<0 || column<0 || start+data.length>rows.length || column+data[0].length>columns.length)
    throw Error("Paste exceeds the filtered rows or available columns.");
  const result=new Map(draft);
  data.forEach((block,i)=>{
    const row=rows[start+i], original=pipeCells(row), cells=[...draft.get(row.id)??original];
    block.forEach((v,j)=>cells[column+j]=v);
    if(cells.every((v,j)=>v===original[j])) result.delete(row.id);
    else result.set(row.id,cells);
  });
  return result;
}
function numeric(raw:string,field:string){
  if(!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw)))
    throw Error(field+" must be a non-negative number.");
  return Number(raw);
}

export function editPipe(e:PipingEdge,row:string[],net:PipingNetwork,area:(dn:number,sch:string)=>number|undefined) {
  if(row.length!==columns.length || e.kind.kind!=="pipe" || net.stressData?.sections?.[e.id] || net.stressData?.inlineComponents?.[e.id])
    throw Error("Not an editable pipe.");
  const original=pipeCells(e);
  const [tag,d,schedule,material,r,k,t,rho]=row.map((x,i)=>
    i===0 || i===3 || (i===2 && x===original[2]) ? x : x.trim());
  const dn=numeric(d,"DN");
  if(!Number.isSafeInteger(dn)||dn<=0||dn>0xffffffff || !((area(dn,schedule)??0)>0))
    throw Error("Unknown DN / schedule combination.");
  if(!Object.hasOwn(net.materials,material)) throw Error("Use an existing material ID.");
  const updated=structuredClone(e);
  if(updated.kind.kind!=="pipe") throw Error("Expected a pipe.");
  if(tag!==(e.name??"")) updated.name=tag||undefined;
  updated.material=material;
  const kind=updated.kind;
  kind.dn=dn;
  kind.schedule=schedule;
  if(r!==original[4]) kind.roughnessM=numeric(r,"Roughness")/1000;
  if(k!==original[5]) kind.minorLossK=numeric(k,"Loss K");
  if(t!==original[6]||rho!==original[7]){
    const thickness=numeric(t,"Insulation"), density=numeric(rho,"Density");
    if((thickness>0)!==(density>0)) throw Error("Set insulation and density together, or both to zero.");
    kind.insulationThicknessM=thickness/1000;
    kind.insulationDensityKgM3=density;
  }
  return updated;
}
// Resolve the draft without requiring a change, so a preview shows the same
// network that Apply would create.
export function draftNetwork(net:PipingNetwork,draft:EditMap,area:(dn:number,sch:string)=>number|undefined){
  const pipes=new Map(editablePipes(net).map(e=>[e.id,e]));
  const changes=new Map<number,PipingEdge>();
  for(const [id,row] of draft){
    const edge=pipes.get(id);
    if(!edge) throw Error("Missing or locked E"+id);
    const next=editPipe(edge,row,net,area);
    if(JSON.stringify(next)!==JSON.stringify(edge)) changes.set(id,next);
  }
  return {changed:new Set(changes.keys()),network:{...net,edges:net.edges.map(e=>changes.get(e.id)??e)}};
}
export function applySheet(net:PipingNetwork,draft:EditMap,area:(dn:number,sch:string)=>number|undefined){
  const {changed,network}=draftNetwork(net,draft,area);
  if(!changed.size) throw Error("No changes.");
  return structuredClone(network);
}
