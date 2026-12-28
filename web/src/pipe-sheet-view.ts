import { sheetHistory } from "./sheet-history.ts";
import { pasteDecimalControl } from "./sheet-decimal.ts";
import { geometryNotice } from "./worksheet-geometry.ts";
import { lineAssignments } from "./line-assignment-view.ts";
import { assignLine, withLineChanges, type LineChanges } from "./line-spec.ts";
import { pipePreview, pipeSchedulePreview } from "./pipe-sheet-preview.ts";
import { cellErrors, columns, draftNetwork, editablePipes, fillRange, pasteRange, pipeCells, pipeRange, typeCell,
  type CellErrors, type EditMap, type PipeRange } from "./pipe-sheet.ts";
import { pipe_metal_area_m2 as area } from "./wasm/piping_wasm.js";
import { scheduleMatches, type LineSchedule, type ScheduleRow } from "./line-schedule.ts";
import { exportSchedule, scheduleHead, scheduleRows, scheduleSummary } from "./line-schedule-view.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import type { PipingNetwork } from "./types.ts";

export function pipeSheet(net:PipingNetwork,current:()=>boolean,apply:(network:PipingNetwork)=>Promise<boolean>,
  { revision, historyLabel, warnings = [], selected, isolate, geometryOnly }: { revision?: string; historyLabel?: string; warnings?: string[]; geometryOnly?: boolean;
    selected?: Set<number>; isolate?: (ids:number[], name:string)=>void } = {}) {
  const all=editablePipes(net);
  if(!net.edges.length) throw Error("No runs in this line.");
  const snapshot=JSON.stringify(net), byId=new Map(all.map(e=>[e.id,e]));
  const dialog=document.createElement("dialog");
  dialog.id="pipe-sheet";
  dialog.className="modal-card";
  dialog.innerHTML=`<header class="modal-head"><h2>Pipe worksheet</h2><div class="sub-pills" role="group" aria-label="Worksheet view">
      <button type="button" class="sub-pill active" data-view="edit" aria-pressed="true">Edit pipes</button>
      <button type="button" class="sub-pill" data-view="schedule" aria-pressed="false">Line schedule</button></div><button aria-label="Close worksheet" class="icon-close">×</button></header>
    <section><input type="search" aria-label="Filter pipes" placeholder="Filter by tag, E# or material">
    <button class="btn btn-xs" data-action="fill-range" title="Copy the first row down the selected columns">Fill range</button>
    <button class="btn btn-xs" data-action="fill" title="Copy the active cell through the last filtered pipe">Fill column down</button>
    <button class="btn btn-xs" data-action="undo">Undo edit</button>
      <button class="btn btn-xs" data-action="redo">Redo edit</button>
      ${pasteDecimalControl}
    <span></span><button class="btn btn-xs" data-action="prev">Previous</button><button class="btn btn-xs" data-action="next">Next</button>
    <button class="btn btn-xs" data-action="export" hidden>Export CSV</button></section>
    <p class="sheet-help">Paste tab-separated cells in the units shown, without headers, run IDs or thousands separators. Type and review with decimal points. Shift+click or Shift+arrows selects a range. Fill range copies the top row down.</p>
    <div class="ls-lines" hidden></div>
    <div class="ls-summary" hidden></div>
    <div class="ls-revision" hidden><span></span><code></code></div>
    <details class="ls-source" hidden><summary></summary><ul></ul></details>
    <div class="sheet-selection" aria-live="polite" hidden></div>
    <div class="sheet-scroll"><table><thead><tr><th>Run</th>${columns.map(c=>'<th>'+c+'</th>').join("")}</tr></thead><tbody></tbody></table></div>
    <details class="sheet-preview" hidden></details>
    <p class="sheet-material"></p>
    <p class="sheet-review">All edited rows apply together, including hidden rows. Review size transitions, bend radii, nozzle sizes and catalogue assignments after resizing.</p>
    <footer><strong role="status"></strong><button class="btn btn-sm">Cancel</button><button class="btn btn-sm btn-primary" disabled>Apply &amp; solve</button></footer>`;
  const get=(s:string)=>dialog.querySelector<HTMLElement>(s)!;
  const decimal = dialog.querySelector<HTMLSelectElement>("[data-paste-decimal]")!;
  const [fillSelected,fill,undo,redo,prev,next,save,cancel,commit]=Array.from(dialog.querySelectorAll<HTMLButtonElement>("button.btn"));
  if (geometryOnly) geometryNotice(dialog, commit);
  const filter=dialog.querySelector<HTMLInputElement>("input")!;
  const body=get("tbody"), head=get("thead"), summary=get(".ls-summary"), scroll=get(".sheet-scroll"), status=get("strong");
  const help=get(".sheet-help"), editHead=head.innerHTML, editHelp=help.textContent;
  get(".sheet-material").textContent="Material IDs · "+Object.entries(net.materials).map(([id,m])=>id+" ("+m.name+")").join("  ·  ");
  const source=get(".ls-source");
  const identity=get(".ls-revision"), hash=get(".ls-revision code");
  const networkSha256 = sha256Hex(new TextEncoder().encode(snapshot));
  get(".ls-revision span").textContent = "Report revision " + (revision || "unassigned") + "  ·  " + (historyLabel || "Unrecorded state");
  hash.title = networkSha256;
  if (warnings.length) {
    get(".ls-source summary").textContent = warnings.length + " original import warning" + (warnings.length === 1 ? "" : "s") +
      " · Check source assumptions separately from run data gaps.";
    source.addEventListener("toggle", () => {
      const list=get(".ls-source ul");
      if (!source.hasAttribute("open") || list.childElementCount) return;
      for (const message of warnings) {
        const item=document.createElement("li");
        item.textContent=message;
        list.append(item);
      }
    });
  }
  let rows=all,page=0,draft:EditMap=new Map(),active:[number,number]|undefined;
  let lines:LineChanges=new Map();
  const limit=60;
  const editCount=()=>new Set([...draft.keys(),...lines.keys()]).size;
  const failures=new Map<number,CellErrors>();
  const panel=dialog.querySelector<HTMLDetailsElement>(".sheet-preview")!;
  const preview=pipePreview(panel,byId,locate);
  const selection=get(".sheet-selection");
  let anchor:[number,number]|undefined;
  const selectedRange=()=>anchor && active?pipeRange(...anchor,...active):undefined;
  // Each view keeps its own filter, page and scroll position.
  let listing=false, other={query:"",page:0,top:0};
  let schedule:LineSchedule|undefined, listed:ScheduleRow[]=[], changed=new Set<number>(), gapsOnly=false;
  const stale=()=>!current() || snapshot!==JSON.stringify(net);
  const prepareSchedule=pipeSchedulePreview(net,stale,area);
  const assignments=lineAssignments(get(".ls-lines"),()=>navigate(0),(selected,spec)=>{
    try{
      if(stale()) throw Error("Model changed. Reopen the worksheet.");
      const updated=assignLine(net,lines,selected,spec);
      remember();
      lines=updated;
      assignments.reset();
      navigate(0);
    }catch(e){show(e instanceof Error?e.message:String(e));}
  },()=>download(true),line=>{
    if(stale()) return show("Model changed. Reopen the worksheet.");
    if(editCount() || !isolate) return;
    dialog.close();
    isolate(line.rows.map(r=>r.id),line.name);
  },line=>download(false,line));
  const show=(message?:string)=>{
    const count=editCount();
    const issue=failures.entries().next().value;
    const error=message || (issue?"E"+issue[0]+" · "+issue[1].values().next().value:"");
    status.textContent=error || count+" edited  ·  "+(net.edges.length-all.length)+" locked or equipment";
    status.dataset.error=String(!!error);
    commit.disabled=!!error || !count;

    hash.textContent = (count ? "Draft based on " : "Network ") + networkSha256.slice(0,12);
    save.disabled=!!error || !schedule || count>0;
    assignments.lock(save.disabled);
    if(listing && !error) status.textContent=count
      ? count+" unapplied edit"+(count===1?"":"s")+". Apply or undo to export."
      : "Export CSV includes all "+schedule!.rows.length+" runs." + (get("[data-one]").hidden ? "" : " Export line CSV includes the selected line.");
  };
  function check(id:number){
    failures.delete(id);
    const row=draft.get(id);
    if(row){
      const errors=cellErrors(byId.get(id)!,row,net,area);
      if(errors.size) failures.set(id,errors);
    }
  }
  function review(expand=false){
    failures.clear();
    for(const id of draft.keys()) check(id);
    preview(draft,failures,expand);
    render();
  }
  function block(range:PipeRange,text?:string){
    try{
      if(stale()) throw Error("Model changed. Reopen the worksheet.");
      const result=text===undefined?{range,draft:fillRange(rows,draft,range)}:pasteRange(rows,draft,range,text,decimal.value);
      remember();
      draft=result.draft;
      anchor=[result.range.top,result.range.left];
      active=[result.range.bottom,result.range.right];
      review(true);
      // A render replaces all inputs. Keep keyboard undo inside this dialog
      // without jumping to the final page of a large paste.
      if (Math.floor(active[0]/limit)===page) focusCell(...active,true);
      else undo.focus({preventScroll:true});
    }catch(e){show(e instanceof Error?e.message:String(e));}
  }
  function highlight(){
    const rect=selectedRange();
    fillSelected.disabled=!rect || rect.top===rect.bottom;
    fill.disabled=!rect || rect.top!==rect.bottom || rect.left!==rect.right || rect.top===rows.length-1;
    if(listing) return;
    selection.hidden=!rect;
    if(rect){
      const {top,left,bottom,right}=rect;
      selection.textContent="E"+rows[top].id+(bottom===top?"":" → E"+rows[bottom].id)+"   ·   "+columns[left]+
        (left===right?"":" → "+columns[right])+"   ·   "+(bottom-top+1)+" × "+(right-left+1);
    }
    body.querySelectorAll("tr").forEach((tr,index)=>{
      const i=page*limit+index;
      tr.querySelectorAll("input").forEach((input,j)=>{
        input.toggleAttribute("data-selected",!!rect && i>=rect.top && i<=rect.bottom && j>=rect.left && j<=rect.right);
      });
    });
  }
  function focusCell(i:number,j:number,extend=false){
    if(!rows[i] || !columns[j]) return;
    if(Math.floor(i/limit)!==page){page=Math.floor(i/limit);render();}
    const input=body.querySelectorAll("tr")[i%limit].querySelectorAll("input")[j];
    const start=anchor;
    input.focus();
    input.scrollIntoView({block:"nearest",inline:"nearest"});
    if(extend && start){
      anchor=start;
      active=[i,j];
      highlight();
    }
  }
  function markErrors(tr:HTMLTableRowElement,id:number){
    const errors=failures.get(id);
    tr.dataset.invalid=String(!!errors);
    tr.querySelectorAll("input").forEach((input,j)=>{
      const problem=errors?.get(j);
      input.setAttribute("aria-invalid",String(!!problem));
      input.title=problem??"";
      input.setCustomValidity(problem??"");
    });
  }
  function range(count:number){
    get("section span").textContent=(count?page*limit+1:0)+"–"+Math.min(count,(page+1)*limit)+" / "+count;
    prev.disabled=!page;next.disabled=(page+1)*limit>=count;
  }
  function renderSchedule(){
    schedule=undefined;listed=[];
    summary.replaceChildren();
    let error:string|undefined;
    if(!failures.size) try{
      ({schedule,changed}=prepareSchedule(draft,lines));
      const scope=assignments.scope(schedule);
      if(!scope.gaps) gapsOnly=false;
      listed=scope.rows.filter(r=>(!gapsOnly || r.gaps.length) && scheduleMatches(r,filter.value));
      page=Math.min(page,Math.max(0,Math.ceil(listed.length/limit)-1));
      scheduleSummary(summary,scope,gapsOnly,()=>{
        gapsOnly=!gapsOnly;assignments.clear();navigate(0);
        summary.querySelector("button")?.focus();
      });
      scheduleRows(body,scope,listed.slice(page*limit,(page+1)*limit),changed,id=>byId.has(id)?()=>locate(id):undefined);
      assignments.mark(body,listed);
    }catch(e){error=e instanceof Error?e.message:String(e);}
    range(listed.length);
    show(error);
  }
  function render(){
    body.replaceChildren();
    if(listing) return renderSchedule();
    range(rows.length);
    rows.slice(page*limit,(page+1)*limit).forEach((edge,index)=>{
      const i=page*limit+index, id=edge.id, base=pipeCells(edge);
      const tr=document.createElement("tr");
      tr.insertCell().textContent="E"+id;
      (draft.get(id)??base).forEach((value,j)=>{
        const input=document.createElement("input");
        input.setAttribute("aria-label","E"+id+" "+columns[j]);
        input.value=value;
        input.dataset.change=String(value!==base[j]);
        input.spellcheck=false;
        input.onfocus=()=>{anchor=active=[i,j];highlight();input.select();};
        input.onmousedown=e=>{
          if(e.shiftKey && anchor){e.preventDefault();focusCell(i,j,true);}
          else if(input===document.activeElement){anchor=active=[i,j];highlight();}
        };
        let editing=false;
        input.onblur=()=>editing=false;
        input.oninput=()=>{
          if(!editing){remember();editing=true;}
          draft=typeCell(rows,draft,i,j,input.value);
          anchor=active=[i,j];
          highlight();
          input.dataset.change=String(input.value!==base[j]);
          check(id);
          markErrors(tr,id);
          preview(draft,failures,false);
          show();
        };
        input.onpaste=e=>{
          if(!e.clipboardData) return;
          e.preventDefault();
          const text=e.clipboardData.getData("text/plain");
          if(!text) return show("Paste plain text from a spreadsheet.");
          const target=active?.[0]===i && active[1]===j?selectedRange():undefined;
          block(target??pipeRange(i,j),text);
        };
        input.onkeydown=e=>{
          if(e.shiftKey && e.key.startsWith("Arrow")){
            e.preventDefault();
            const di=e.key==="ArrowUp"?-1:e.key==="ArrowDown"?1:0;
            const dj=e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:0;
            focusCell(i+di,j+dj,true);
            return;
          }
          if(!["Enter","ArrowDown","ArrowUp"].includes(e.key)) return;
          e.preventDefault();
          focusCell(i+(e.key==="ArrowUp"||e.shiftKey?-1:1),j);
        };
        tr.insertCell().append(input);
      });
      markErrors(tr,id);
      body.append(tr);
    });
    highlight();
    show();
  }
  function navigate(p:number){
    page=p; anchor=active=undefined;
    scroll.scrollTop=0;render();
  }
  function view(on:boolean){
    if(listing===on) return;
    const saved={query:filter.value,page,top:scroll.scrollTop};
    listing=on;anchor=active=undefined;
    panel.hidden=on || !draft.size;
    selection.hidden=true;
    filter.value=other.query;page=other.page;
    const top=other.top;
    other=saved;
    filter.placeholder=on?"Tag, E#, N#, material, service or class":"Filter by tag, E# or material";
    head.innerHTML=on?scheduleHead:editHead;
    help.textContent=on?"Lengths run node to node on the centreline. Straight deducts the bend tangents only, not tees, reducers, flanges or weld gaps. Elevations are centreline Z.":editHelp;
    dialog.classList.toggle("ls-open",on);
    fillSelected.hidden=fill.hidden=get(".sheet-material").hidden=get(".sheet-review").hidden=on;
    get(".ls-lines").hidden=identity.hidden=save.hidden=summary.hidden=!on;
    assignments.clear();
    source.hidden=!on || !warnings.length;
    for(const b of dialog.querySelectorAll<HTMLButtonElement>("[data-view]")){
      const pressed=(b.dataset.view==="schedule")===on;
      b.classList.toggle("active",pressed);
      b.setAttribute("aria-pressed",String(pressed));
    }
    render();
    scroll.scrollTop=top;
  }
  // Return from a schedule row to the pipe's editable cells.
  function locate(id:number,column=0){
    view(false);
    if(!rows.some(e=>e.id===id)){filter.value="";rows=all;}
    const i=rows.findIndex(e=>e.id===id);
    navigate(Math.floor(i/limit));
    focusCell(i,column);
  }
  dialog.querySelectorAll<HTMLButtonElement>("[data-view]").forEach(b=>b.onclick=()=>view(b.dataset.view==="schedule"));
  save.onclick=()=>download(false);
  function download(list:boolean,line?:LineSchedule){
    if(stale()) return show("Model changed. Reopen the worksheet.");
    if(schedule && !editCount() && !save.disabled) exportSchedule(line??schedule, {
      revision, historyLabel, warningCount: warnings.length, networkSha256,
    },list);
  }
  filter.oninput=()=>{
    if(listing) {assignments.clear();return navigate(0);}
    const q=filter.value.trim().toLowerCase();
    rows=all.filter(e=>/^e\d+$/.test(q)?q==="e"+e.id:[e.name,e.material].some(s=>s?.toLowerCase().includes(q)));
    navigate(0);
  };
  next.onclick=()=>navigate(page+1);
  prev.onclick=()=>navigate(page-1);
  fillSelected.onclick=()=>{
    const rect=selectedRange();
    if(rect) block(rect);
  };
  fill.onclick=()=>{
    if(!active) return;
    const [i,j]=active;
    block(pipeRange(i,j,rows.length-1,j));
  };
  const remember=sheetHistory(dialog,undo,redo,()=>({draft,lines}),state=>{
    const cell=document.activeElement;
    const focus=cell && body.contains(cell) ? cell.getAttribute("aria-label") : null;
    ({draft,lines}=state);
    assignments.reset();
    anchor=active=undefined;
    review();
    if(listing) panel.hidden=true;
    else if(focus) body.querySelector<HTMLInputElement>('input[aria-label="'+CSS.escape(focus)+'"]')?.focus();
  });
  cancel.onclick=get(".icon-close").onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  commit.onclick=async()=>{
    try{
      if(stale()) throw Error("Model changed. Reopen the worksheet.");
      const result=draftNetwork(net,draft,area);
      if(!result.changed.size && !lines.size) throw Error("No changes.");
      const network=structuredClone(withLineChanges(result.network,lines));
      if(await apply(network)) dialog.close();
      else show();
    }catch(e){show(String(e));}
  };
  document.body.append(dialog);
  if(all.length) render();
  else {
    // Imported sections can lock every run. Their schedule remains useful.
    const edit=dialog.querySelector<HTMLButtonElement>("[data-view=edit]")!;
    edit.disabled=true;
    edit.title="No editable pipes. Equipment and recorded sections stay locked.";
    view(true);
  }
  if(selected?.size){ view(true);assignments.selectGroup(selected); }
  dialog.showModal();
}
