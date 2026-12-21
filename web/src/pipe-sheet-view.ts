import { applySheet, columns, editPipe, editablePipes, pasteBlock, pipeCells, type EditMap } from "./pipe-sheet.ts";
import { pipe_metal_area_m2 as area } from "./wasm/piping_wasm.js";
import type { PipingNetwork } from "./types.ts";

export function pipeSheet(net:PipingNetwork,current:()=>boolean,apply:(network:PipingNetwork)=>void) {
  const all=editablePipes(net);
  if(!all.length) throw Error("No editable pipes. Equipment and recorded sections stay locked.");
  const snapshot=JSON.stringify(net), byId=new Map(all.map(e=>[e.id,e]));
  const dialog=document.createElement("dialog");
  dialog.id="pipe-sheet";
  dialog.className="modal-card";
  dialog.innerHTML=`<header class="modal-head"><h2>Pipe worksheet</h2><button aria-label="Close worksheet" class="icon-close">×</button></header>
    <section><input type="search" aria-label="Filter pipes" placeholder="Filter by tag, E# or material">
    <button class="btn btn-xs" data-action="fill">Fill column down</button>
    <button class="btn btn-xs" data-action="undo">Undo edit</button>
    <span></span><button class="btn btn-xs" data-action="prev">Previous</button><button class="btn btn-xs" data-action="next">Next</button></section>
    <p>Paste a rectangular range from a spreadsheet. Fill runs from the active cell through the last filtered pipe, across pages.</p>
    <div class="sheet-scroll"><table><thead><tr><th>Run</th>${columns.map(c=>'<th>'+c+'</th>').join("")}</tr></thead><tbody></tbody></table></div>
    <p class="sheet-material"></p>
    <p>All edited rows apply together, including hidden rows. Review size transitions, bend radii, nozzle sizes and catalogue assignments after resizing.</p>
    <footer><strong role="status"></strong><button class="btn btn-sm">Cancel</button><button class="btn btn-sm btn-primary" disabled>Apply &amp; solve</button></footer>`;
  const get=(s:string)=>dialog.querySelector<HTMLElement>(s)!;
  const [fill,undo,prev,next,cancel,commit]=Array.from(dialog.querySelectorAll<HTMLButtonElement>("button.btn"));
  const filter=dialog.querySelector<HTMLInputElement>("input")!;
  const body=get("tbody"), status=get("strong");
  get(".sheet-material").textContent="Material IDs · "+Object.entries(net.materials).map(([id,m])=>id+" ("+m.name+")").join("  ·  ");
  let rows=all,page=0,draft:EditMap=new Map(),active:[number,number]|undefined;
  const limit=60, history:EditMap[]=[];
  const failures=new Map<number,string>();
  const show=(message?:string)=>{
    const issue=failures.entries().next().value;
    const error=message || (issue?"E"+issue[0]+" · "+issue[1]:"");
    status.textContent=error || draft.size+" edited  ·  "+(net.edges.length-all.length)+" locked or equipment";
    status.dataset.error=String(!!error);
    commit.disabled=!!error || !draft.size;
    undo.disabled=!history.length;
    fill.disabled=!active;
  };
  function check(id:number){
    failures.delete(id);
    const row=draft.get(id);
    if(row) try {editPipe(byId.get(id)!,row,net,area);}
    catch(e){failures.set(id,e instanceof Error?e.message:String(e));}
  }
  const remember=()=>{
    if(history.length>=40) history.shift();
    history.push(draft);
  };
  function block(start:number,j:number,data:string){
    try{
      const changed=pasteBlock(rows,draft,start,j,data);
      remember();
      draft=changed;
      failures.clear();
      for(const id of draft.keys()) check(id);
      render();
    }catch(e){show(e instanceof Error?e.message:String(e));}
  }
  function render(){
    body.replaceChildren();
    get("section span").textContent=(rows.length?page*limit+1:0)+"–"+Math.min(rows.length,(page+1)*limit)+" / "+rows.length;
    prev.disabled=!page;next.disabled=(page+1)*limit>=rows.length;
    rows.slice(page*limit,(page+1)*limit).forEach((edge,index)=>{
      const i=page*limit+index, id=edge.id, base=pipeCells(edge);
      const tr=document.createElement("tr");
      tr.insertCell().textContent="E"+id;
      tr.dataset.invalid=String(failures.has(id));
      (draft.get(id)??base).forEach((value,j)=>{
        const input=document.createElement("input");
        input.setAttribute("aria-label","E"+id+" "+columns[j]);
        input.value=value;
        input.dataset.change=String(value!==base[j]);
        input.spellcheck=false;
        input.onfocus=()=>{active=[i,j];fill.disabled=false;input.select();};
        let editing=false;
        input.onblur=()=>editing=false;
        input.oninput=()=>{
          if(!editing){remember();editing=true;}
          draft=pasteBlock(rows,draft,i,j,input.value);
          input.dataset.change=String(input.value!==base[j]);
          check(id);
          tr.dataset.invalid=String(failures.has(id));
          show();
        };
        input.onpaste=e=>{
          if(!e.clipboardData) return;
          e.preventDefault();
          block(i,j,e.clipboardData.getData("text/plain"));
        };
        input.onkeydown=e=>{
          if(!["Enter","ArrowDown","ArrowUp"].includes(e.key)) return;
          e.preventDefault();
          const to=i+(e.key==="ArrowUp"||e.shiftKey?-1:1);
          if(!rows[to]) return;
          if(Math.floor(to/limit)!==page){page=Math.floor(to/limit);render();}
          body.querySelectorAll("tr")[to%limit].querySelectorAll("input")[j].focus();
        };
        tr.insertCell().append(input);
      });
      body.append(tr);
    });
    show();
  }
  function navigate(p:number){
    page=p; active=undefined;
    get(".sheet-scroll").scrollTop=0;render();
  }
  filter.oninput=()=>{
    const q=filter.value.trim().toLowerCase();
    rows=all.filter(e=>/^e\d+$/.test(q)?q==="e"+e.id:[e.name,e.material].some(s=>s?.toLowerCase().includes(q)));
    navigate(0);
  };
  next.onclick=()=>navigate(page+1);
  prev.onclick=()=>navigate(page-1);
  fill.onclick=()=>{
    if(!active) return;
    const [i,j]=active;
    const source=(draft.get(rows[i].id)??pipeCells(rows[i]))[j];
    block(i,j,Array(rows.length-i).fill(source).join("\n")+"\n");
  };
  undo.onclick=()=>{
    draft=history.pop()!;
    failures.clear();for(const id of draft.keys())check(id);
    render();
  };
  cancel.onclick=get(".icon-close").onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  commit.onclick=()=>{
    try{
      if(!current() || snapshot!==JSON.stringify(net)) throw Error("Model changed. Reopen the worksheet.");
      const network=applySheet(net,draft,area);
      dialog.close();
      apply(network);
    }catch(e){show(String(e));}
  };
  document.body.append(dialog);
  render();
  dialog.showModal();
}
