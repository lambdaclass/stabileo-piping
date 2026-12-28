import type { PipingNetwork, PipingEdge } from "./types.ts";
import { pastedNumbers, type PasteFormat } from "./sheet-decimal.ts";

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

export type PipeRange={top:number; left:number; bottom:number; right:number};
export function pipeRange(i:number,j:number,endRow=i,endColumn=j):PipeRange {
  return {top:Math.min(i,endRow),left:Math.min(j,endColumn),bottom:Math.max(i,endRow),right:Math.max(j,endColumn)};
}
export function checkSheetBounds(rowCount:number,columnCount:number,range:PipeRange) {
  const {top,left,bottom,right}=range;
  if(![top,left,bottom,right].every(Number.isSafeInteger) || top<0 || top>bottom || bottom>=rowCount ||
    left<0 || left>right || right>=columnCount)
    throw Error("Range exceeds the filtered rows or available columns.");
}

// A new map and new arrays for touched rows keep every undo snapshot immutable.
function writeBlock(rows:PipingEdge[],draft:EditMap,range:PipeRange,data:string[][]) {
  checkSheetBounds(rows.length,columns.length,range);
  const result=new Map(draft);
  for(let i=range.top;i<=range.bottom;i++){
    const row=rows[i], original=pipeCells(row), cells=[...draft.get(row.id)??original];
    const values=data.length===1?data[0]:data[i-range.top];
    values.forEach((v,j)=>cells[range.left+j]=v);
    if(cells.every((v,j)=>v===original[j])) result.delete(row.id);
    else result.set(row.id,cells);
  }
  return result;
}

export function fillRange(rows:PipingEdge[],draft:EditMap,range:PipeRange) {
  checkSheetBounds(rows.length,columns.length,range);
  const first=rows[range.top];
  const source=(draft.get(first.id)??pipeCells(first)).slice(range.left,range.right+1);
  return writeBlock(rows,draft,range,[source]);
}

export function parseSheetPaste(target:PipeRange,text:string,format?:PasteFormat) {
  const data=text.replace(/\r\n?/g,"\n").replace(/\n$/,"").split("\n").map(row=>row.split("\t"));
  const width=data[0].length;
  if(data.some(row=>row.length!==width)) throw Error("Paste a rectangular range of tab-separated cells.");
  // Excel quotes cells containing tabs and line breaks. Refuse those instead
  // of interpreting their contents as extra rows or columns.
  if(data.some(row=>row.some(value=>value.startsWith('"'))))
    throw Error("Paste plain cells without quotes, embedded tabs or line breaks.");
  const {top,left,bottom,right}=target;
  const range=pipeRange(top,left,top+data.length-1,left+width-1);
  if((bottom!==top || right!==left) && (range.bottom!==bottom || range.right!==right))
    throw Error("Paste a block matching the selection, or click a single starting cell.");
  if (format) pastedNumbers(data,left,format);
  return {range,data};
}
export function pasteRange(rows:PipingEdge[],draft:EditMap,target:PipeRange,text:string,decimal=".") {
  const {range,data}=parseSheetPaste(target,text,{sheet:"pipe",decimal});
  return {range,draft:writeBlock(rows,draft,range,data)};
}
export function pasteBlock(rows:PipingEdge[],draft:EditMap,start:number,column:number,text:string) {
  return pasteRange(rows,draft,pipeRange(start,column),text).draft;
}
export function typeCell(rows:PipingEdge[],draft:EditMap,i:number,j:number,value:string){
  return writeBlock(rows,draft,pipeRange(i,j),[[value]]);
}

type Area=(dn:number,sch:string)=>number|undefined;
export type CellErrors=Map<number,string>;
function inspectPipe(e:PipingEdge,row:string[],net:PipingNetwork,area:Area){
  if(row.length!==columns.length || e.kind.kind!=="pipe" || net.stressData?.sections?.[e.id] || net.stressData?.inlineComponents?.[e.id])
    throw Error("Not an editable pipe.");
  const original=pipeCells(e);
  const errors:CellErrors=new Map();
  function numeric(j:number,field:string){
    const raw=row[j].trim(), value=Number(raw);
    if(!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value) ||
      (value===0 && /[1-9]/.test(raw.split(/e/i)[0])) || ((j===4 || j===6) && value>0 && value/1000===0))
      errors.set(j,field+" needs a non-negative number. Use a decimal point, no units.");
    return value;
  }
  function pair(j:number,message:string){
    // For coupled fields point at what was changed, including both cells
    // when a paste supplied two changes that conflict.
    if(row[j]!==original[j] || row[j+1]===original[j+1]) errors.set(j,message);
    if(row[j+1]!==original[j+1]) errors.set(j+1,message);
  }
  const tag=row[0], dn=numeric(1,"DN"), schedule=row[2]===original[2]?row[2]:row[2].trim(), material=row[3];
  if(!errors.has(1)){
    if(!Number.isSafeInteger(dn) || dn<=0 || dn>0xffffffff) errors.set(1,"DN must be a positive integer.");
    else if(!((area(dn,schedule)??0)>0)) pair(1,"Unknown DN / schedule combination.");
  }
  if(!Object.hasOwn(net.materials,material)) errors.set(3,"Use an existing material ID.");
  if (e.strainer && dn !== e.kind.dn) errors.set(1,"Remove the strainer before changing DN.");
  const roughness=numeric(4,"Roughness"), loss=numeric(5,"Loss K");
  const thickness=numeric(6,"Insulation"), density=numeric(7,"Density");
  if((row[6]!==original[6] || row[7]!==original[7]) && !errors.has(6) && !errors.has(7) && (thickness>0)!==(density>0))
    pair(6,"Set insulation and density together, or both to zero.");
  return {errors,tag,dn,schedule,material,roughness,loss,thickness,density};
}

export function cellErrors(e:PipingEdge,row:string[],net:PipingNetwork,area:Area) {
  return inspectPipe(e,row,net,area).errors;
}

export function editPipe(e:PipingEdge,row:string[],net:PipingNetwork,area:Area) {
  const {errors,tag,dn,schedule,material,roughness,loss,thickness,density}=inspectPipe(e,row,net,area);
  if(errors.size) throw Error(errors.values().next().value);
  const original=pipeCells(e);
  const updated=structuredClone(e);
  if(updated.kind.kind!=="pipe") throw Error("Expected a pipe.");
  if(tag!==(e.name??"")) updated.name=tag||undefined;
  updated.material=material;
  const kind=updated.kind;
  kind.dn=dn;
  kind.schedule=schedule;
  // Keep untouched values at their original precision, even if the displayed
  // millimetres were rounded or the user supplied equivalent decimal text.
  if(roughness!==Number(original[4])) kind.roughnessM=roughness/1000;
  if(loss!==Number(original[5])) kind.minorLossK=loss;
  if(thickness!==Number(original[6])) kind.insulationThicknessM=thickness/1000;
  if(density!==Number(original[7])) kind.insulationDensityKgM3=density;
  return updated;
}
// Resolve the draft without requiring a change, so a preview shows the same
// network that Apply would create.
export function draftNetwork(net:PipingNetwork,draft:EditMap,area:Area){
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
export function applySheet(net:PipingNetwork,draft:EditMap,area:Area){
  const {changed,network}=draftNetwork(net,draft,area);
  if(!changed.size) throw Error("No changes.");
  return structuredClone(network);
}
