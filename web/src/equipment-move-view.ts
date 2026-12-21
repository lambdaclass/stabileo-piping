import { relocate } from "./equipment-move.ts";
import { relocationClearance } from "./relocation-clearance.ts";
import { snapControl } from "./plant-snap.ts";
import type { RouteRack } from "./bypass-rack.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import type { VisualCatalog } from "./catalog.ts";
import "./industrial-edit.css";

export function moveEquipment(net:PipingNetwork,id:number,viewer:PipingViewer3D,catalog:VisualCatalog|undefined,
  readRack:()=>RouteRack|undefined,current:()=>boolean,apply:(network:PipingNetwork)=>void) {
  const unit=net.edges.find(e=>e.id===id)!;
  const a=net.nodes.find(n=>n.id===unit.from)!.position, b=net.nodes.find(n=>n.id===unit.to)!.position;
  const middle=a.map((x,i)=>(x+b[i])/2);
  const rack=readRack(), volumes=viewer.rackEnvelopes();
  const pose=viewer.capturePose();
  const snapshot=JSON.stringify([net,catalog,rack]);
  const dialog=document.createElement("dialog");
  dialog.id="relocate";
  dialog.className="modal-card";
  dialog.innerHTML=`
    <header class="modal-head"><h2>Move equipment</h2><button class="icon-close" aria-label="Close move">×</button></header>
    <form>
      <section><b></b><select aria-label="Preview camera"><option>Iso</option><option>Top</option><option>Front</option></select></section>
      <div>Plant offset · mm</div>
      <div class="shift">${["X","Y","Z"].map(s=>'<label>Δ'+s+'<input type="number" step="any" required value="0"></label>').join("")}</div>
      <label>Reconnect<select name="elbow"><option value="">Free angle</option><option value="45">45° pair</option><option value="90">90° pair</option></select></label>
      <label>Bend radius · mm<input name="radius" type="number" step="any" value="${1.5*unit.kind.dn}" required></label>
      <div id="relocate-target"><label>Snap from<select name="port"><option>Midpoint</option><option>N${unit.from}</option><option>N${unit.to}</option></select></label></div>
      <div class="move-result" role="status"></div>
      <small>Teal shows the proposed position and pipe axes. Elbows are rounded on apply. Standard pairs include new fitting losses. Check losses for free angles, supports and clearances.</small>
      <label class="signoff"><input type="checkbox"> I reviewed the connections and warnings</label>
      <footer><button type="button" class="btn btn-sm">Cancel</button><button type="submit" class="btn btn-sm btn-primary" disabled>Apply &amp; solve</button></footer>
    </form>`;
  const form=dialog.querySelector("form")!;
  const inputs=Array.from(form.querySelectorAll<HTMLInputElement>(".shift input"));
  const camera=form.querySelector("select")!, port=form.querySelector<HTMLSelectElement>("[name=port]")!;
  const consent=form.querySelector<HTMLInputElement>("[type=checkbox]")!;
  const submit=form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const status=form.querySelector<HTMLElement>(".move-result")!;
  form.querySelector("b")!.textContent="E"+id+" · "+(unit.name||unit.kind.kind);
  const boxes=[...net.obstacles,...rack?.boxes??[],...volumes.map(v=>({
    name:v.spec.part+" "+(v.spec.anchor==="edge"?"E":"N")+v.spec.id+" bounds",
    min:v.bounds.min.toArray(),max:v.bounds.max.toArray()
  }))];
  snapControl(form.querySelector("#relocate-target")!,net,boxes,(p,axes)=>{
    const origin=[middle,a,b][port.selectedIndex];
    inputs.forEach((el,i)=>{if(axes.includes("XYZ"[i])) el.value=String(+((p[i]-origin[i])*1000).toFixed(8));});
    update();
  });
  let draft:ReturnType<typeof relocate>|undefined;
  let offset:Vec3;
  function draw() {
    if(!draft || !dialog.open) return viewer.previewAccess();
    const pos=new Map(draft.network.nodes.map(n=>[n.id,n.position]));
    const paths=draft.routes.map(r=>{
      const edges=r.ids.map(i=>draft!.affected.find(e=>e.id===i)!);
      return [pos.get(edges[0].from)!,...edges.map(e=>pos.get(e.to)!)];
    });
    const inset=document.getElementById("viewport-stage")!.getBoundingClientRect().right-dialog.getBoundingClientRect().left;
    viewer.previewRelocation(id,offset,paths,Math.max(0,inset),camera.value);
  }
  function update(){
    consent.checked=false;
    submit.disabled=true;
    draft=undefined;
    try {
      offset=inputs.map(el=>el.valueAsNumber/1000) as Vec3;
      const angle=Number(form.querySelector<HTMLSelectElement>("[name=elbow]")!.value);
      const pattern=angle===45||angle===90 ? {angle:angle as 45|90,inletFraction:.5,outletFraction:.5} : undefined;
      const result=relocate(net,id,offset,form.querySelector<HTMLInputElement>("[name=radius]")!.valueAsNumber/1000,pattern);
      const split=new Set(result.routes.filter(r=>r.ids.length>1).map(r=>r.source));
      if(catalog?.lines.some(l=>split.has(l.edge)) || catalog?.reducers.some(l=>split.has(l.edge)) ||
        catalog?.envelopes.some(v=>v.anchor==="edge" && result.routes.some(r=>r.source===v.id)))
        throw Error("Review the catalogue assignments on the reconnecting runs before changing their geometry.");
      const {hits:conflicts,warnings}=relocationClearance(result,offset,volumes,rack);
      const lines=result.routes.map(r=>"E"+r.source+"  ·  "+(r.ids.length===1?"Axial resize":r.ids.map(i=>"E"+i).join(" → ")+"  ·  2 × "+r.turn.toFixed(1)+"°"));
      if(result.restraints.length) lines.push("Moving with unit · "+result.restraints.join(", "));
      if(result.access.length) warnings.push("Reserved access stays fixed. Review "+result.access.map(o=>o.id).join(", ")+".");
      lines.push("Clearance · "+conflicts.length+" conflicts",...conflicts,...warnings);
      status.dataset.warn=String(conflicts.length>0);
      status.textContent=lines.join("\n");
      draft=result;
      draw();
    }catch(e){
      draft=undefined;
      viewer.previewAccess();
      status.dataset.warn="true";
      status.textContent=e instanceof Error?e.message:String(e);
    }
    consent.disabled=!draft;
  }
  inputs.forEach(el=>el.oninput=update);
  form.querySelector<HTMLInputElement>("[name=radius]")!.oninput=update;
  form.querySelector<HTMLSelectElement>("[name=elbow]")!.onchange=update;
  camera.onchange=draw;
  consent.onchange=()=>submit.disabled=!draft||!consent.checked;
  const close=()=>dialog.close();
  dialog.querySelector<HTMLButtonElement>(".icon-close")!.onclick=form.querySelector<HTMLButtonElement>("footer button")!.onclick=close;
  const dispose=()=>{
    window.removeEventListener("resize",draw);
    viewer.previewAccess();
    if(current()) viewer.applyPose(pose.eye,pose.target,pose.orthographic,pose.zoom);
    dialog.remove();
  };
  dialog.onclose=dispose;
  form.onsubmit=e=>{
    e.preventDefault();
    if(!draft||submit.disabled||!consent.checked) return;
    try {
      if(!current()||snapshot!==JSON.stringify([net,catalog,readRack()])) throw Error("Model or reference changed. Reopen Move equipment.");
      dialog.onclose=null;
      close();
      dispose();
      apply(draft.network);
    }catch(e){status.textContent=String(e);submit.disabled=true;}
  };
  document.body.append(dialog);
  dialog.showModal();
  window.addEventListener("resize",draw);
  update();
}
