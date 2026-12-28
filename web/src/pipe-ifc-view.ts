import { pipeIfc, type AxisReview } from "./pipe-ifc.ts";
import type { PipingNetwork } from "./types.ts";
import { sha256Hex } from "./offline/snapshot.ts";

type SaveFile = (filename: string, content: string, mime: string) => void;

/** Save exactly the selection reviewed. No key is persisted in the model or browser storage. */
export function ifcPanel(d: HTMLDialogElement, net: PipingNetwork, download: SaveFile,
    current: () => boolean, closeDxf: () => void) {
  const toggle=d.querySelector<HTMLButtonElement>("[data-ifc]")!;
  const panel=d.querySelector<HTMLElement>("#ld-ifc-panel")!;
  panel.innerHTML=`
    <div><b></b>
      <p>Node-to-node axes · plant XYZ in metres · Z up. Axes continue to bend vertices.
        No solids, connections or fabrication lengths.</p>
      <p>Keep the same project key and run IDs across revisions. Each line number names a system.
        Open overlapping files separately.</p>
    </div>
    <form>
      <label>Project key <input required maxlength="255" autocomplete="off" placeholder="Stable project ID"></label>
      <button class="btn btn-sm" type="submit">Review axes</button>
      <button class="btn btn-sm btn-primary" type="button" data-save-ifc disabled>Save IFC4</button>
    </form>
    <div class="ifc-coverage" aria-live="polite"></div>`;
  const form=panel.querySelector("form")!;
  const key=form.querySelector("input")!;
  const save=panel.querySelector<HTMLButtonElement>("[data-save-ifc]")!;
  const coverage=panel.querySelector<HTMLElement>(".ifc-coverage")!;
  function invalidate(){
    save.disabled=true;
    save.onclick=null;
    coverage.replaceChildren();
  }
  function close(){
    invalidate();
    panel.hidden=true;
    toggle.setAttribute("aria-expanded","false");
  }
  toggle.onclick=()=>{
    if(!panel.hidden) return close();
    if(!current()) return;
    closeDxf();
    panel.hidden=false;
    toggle.setAttribute("aria-expanded","true");
    key.focus();
  };
  key.oninput=invalidate;
  function reset(hidden:boolean){
    close();
    toggle.hidden=hidden;
    toggle.disabled=true;
    form.onsubmit=null;
  }
  function show(ids:number[], review:AxisReview) {
    toggle.disabled=false;
    panel.querySelector("b")!.textContent=review.scope+" · "+ids.length+" runs"+
      (review.draft ? " · Unsaved draft" : "")+" · "+review.warningCount+" import warnings";
    form.onsubmit=e=>{
      e.preventDefault();
      invalidate();
      if(toggle.disabled || panel.hidden || !current()) return;
      try {
        const project=key.value;
        const result=pipeIfc(net,project,ids,review);
        const {text,exported,skipped,systems,unassigned}=result;
        const summary=document.createElement("strong");
        summary.textContent=exported.length+" of "+ids.length+" axes · "+systems.length+
          (systems.length===1 ? " system" : " systems")+" · "+unassigned.length+" unassigned · "+skipped.length+" omitted";
        coverage.append(summary);
        const list=(title:string, group:number[])=>{
          const line=document.createElement("span");
          line.textContent=title+"  "+group.map(id=>"E"+id).join(", ");
          coverage.append(line);
        };
        for(const s of systems) list(s.number,s.ids);
        if(unassigned.length) list("Without system",unassigned);
        const reasons=new Map<string,number[]>();
        for(const {id,reason} of skipped){
          if(!reasons.has(reason)) reasons.set(reason,[]);
          reasons.get(reason)!.push(id);
        }
        for(const [reason,group] of reasons) list("Omitted · "+reason,group);
        if(!text) return;
        const trace=sha256Hex(new TextEncoder().encode(JSON.stringify([project,review,ids]))).slice(0,12);
        const name=["axes",review.scope.slice(0,72),review.draft?"draft":"",trace]
          .filter(Boolean).join("-").replace(/[^a-zA-Z0-9_.-]+/g,"-");
        save.disabled=false;
        save.onclick=()=>{
          if(!current()) return;
          if(panel.hidden || project!==key.value) return invalidate();
          download(name+".ifc",text,"application/x-step");
        };
      } catch(err) {
        coverage.textContent=(err as Error).message;
      }
    };
  }
  return {close,reset,show};
}
