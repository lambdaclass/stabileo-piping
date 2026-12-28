import { columns, draftNetwork, pipeCells, type CellErrors, type EditMap } from "./pipe-sheet.ts";
import type { PipingEdge, PipingNetwork } from "./types.ts";
import { lineSchedule, type LineSchedule } from "./line-schedule.ts";
import { withLineChanges, type LineChanges } from "./line-spec.ts";
import type { MetalArea } from "./revision-quantities.ts";

// One entry per worksheet. Edits and line assignments replace their maps;
// Undo restores a previous pair. Filters and pagination only read the result.
export function pipeSchedulePreview(net:PipingNetwork,stale:()=>boolean,area:MetalArea) {
  let last:{draft:EditMap;lines:LineChanges;schedule:LineSchedule;changed:Set<number>}|undefined;
  return (draft:EditMap,lines:LineChanges)=>{
    if(stale()) throw Error("Model changed. Reopen the worksheet.");
    if(last && last.draft===draft && last.lines===lines) return last;
    const result=draftNetwork(net,draft,area);
    const changed=new Set([...result.changed,...lines.keys()]);
    const schedule=lineSchedule(withLineChanges(result.network,lines),area);
    last={draft,lines,schedule,changed};
    return last;
  };
}

interface Change {
  id:number;
  column:number;
  before:string;
  after:string;
  error?:string;
}

// The edit grid is paginated and filtered. Review the entire draft by run
// ID, with errors first so even a bad last row is immediately reachable.
export function pipePreview(panel:HTMLDetailsElement,byId:Map<number,PipingEdge>,locate:(id:number,column:number)=>void) {
  panel.innerHTML=`<summary></summary>
    <div class="sheet-diff">
      <div class="sheet-diff-head"><span>Run</span><span>Field</span><span>Original</span><span>Draft</span><span>Check</span></div>
      <div class="sheet-diff-list"></div>
    </div>
    <div class="sheet-diff-nav"><button class="btn btn-xs">Earlier changes</button><span></span><button class="btn btn-xs">More changes</button></div>`;
  const summary=panel.querySelector("summary")!;
  const check=panel.querySelector(".sheet-diff-head span:last-child")!;
  const list=panel.querySelector<HTMLElement>(".sheet-diff-list")!;
  const nav=panel.querySelector<HTMLElement>(".sheet-diff-nav")!;
  const [prev,next]=Array.from(nav.querySelectorAll("button"));
  let page=0, entries:Change[]=[];
  const limit=40;
  const render=()=>{
    const first=page*limit;
    prev.disabled=!page;
    next.disabled=first+limit>=entries.length;
    nav.hidden=entries.length<=limit;
    nav.querySelector("span")!.textContent=(first+1)+"–"+Math.min(first+limit,entries.length)+" / "+entries.length;
    list.replaceChildren();
    for(const {id,column,before,after,error} of entries.slice(first,first+limit)){
      const button=document.createElement("button");
      button.type="button";
      button.dataset.invalid=String(!!error);
      button.title="Go to E"+id+" "+columns[column];
      button.onclick=()=>locate(id,column);
      const note=panel.dataset.invalid==="true"?error:byId.get(id)?.name;
      for(const label of ["E"+id,columns[column],before||"(blank)",after||"(blank)",note??""]){
        const span=document.createElement("span");
        span.textContent=label;
        button.append(span);
      }
      list.append(button);
    }
    list.scrollTop=0;
  };
  prev.onclick=()=>{page--;render();};
  next.onclick=()=>{page++;render();};
  return (draft:EditMap,failures:Map<number,CellErrors>,expand:boolean)=>{
    panel.hidden=!draft.size;
    if(panel.hidden){panel.open=false;return;}
    const problems:Change[]=[], valid:Change[]=[];
    for(const [id,row] of draft){
      const base=pipeCells(byId.get(id)!);
      const errors=failures.get(id);
      row.forEach((after,column)=>{
        const error=errors?.get(column), before=base[column];
        if(error || after!==before) (error?problems:valid).push({id,column,before,after,error});
      });
    }
    page=0;
    entries=problems.concat(valid);
    const count=(n:number,unit:string)=>n+" "+unit+(n===1?"":"s");
    summary.textContent="Draft preview  ·  "+count(entries.length,"cell")+" across "+count(draft.size,"pipe")+
      "  ·  "+(problems.length?count(problems.length,"error"):"No cell errors")+"  ·  All pages and filters";
    panel.dataset.invalid=String(!!problems.length);
    check.textContent=problems.length?"Check":"Original tag";
    if(expand) panel.open=true;
    render();
  };
}
