import {accessContext,accessDirections,compareAccess,type AccessDirection,type AccessPart} from "./equipment-access.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import type { RouteRack } from "./bypass-rack.ts";
import {DEFAULT_CONSTRAINTS,type PipingNetwork,type ObstacleBox} from "./types.ts";
import {envelopeParts} from "./catalog.ts";
import "./equipment-access.css";

export function openAccess(net:PipingNetwork,id:number,viewer:PipingViewer3D,readRack:()=>RouteRack|undefined,
  current:()=>boolean,apply:(box:ObstacleBox)=>void) {
  const edge=net.edges.find(e=>e.id===id)!;
  const rack=readRack(), volumes=viewer.rackEnvelopes();
  const ctx=accessContext(net,id,volumes,rack);
  const pose=viewer.capturePose();
  const snapshot=JSON.stringify([net,rack,volumes.map(v=>v.spec)]);
  const dialog=document.createElement("dialog");
  dialog.id="equipment-access";
  dialog.className="modal-card";
  dialog.setAttribute("aria-labelledby","ea-title");
  dialog.innerHTML=`
    <header class="modal-head"><h2 id="ea-title">Maintenance access</h2><button class="icon-close" aria-label="Close access">×</button></header>
    <form>
      <section><strong id="ea-tag"></strong>
        <div id="ea-views" aria-label="Camera">${["Iso","Top","Front"].map(s=>'<button type="button">'+s+'</button>').join("")}</div>
      </section>
      <label id="ea-part-label" hidden>Access for<select id="ea-part"><option value="">Manual volume</option></select></label>
      <div>Removal direction · plant axes</div>
      <div id="ea-axis">${accessDirections.map(d=>'<button type="button" data-axis="'+d+'">'+d+'</button>').join("")}</div>
      <div class="ea-fields">
        <label>Start · mm<input required min="0" step="any" type="number" value="450"></label>
        <label>Travel · mm<input required min="50" step="any" type="number" value="1400"></label>
        <label><span>Width</span> · mm<input required min="50" step="any" type="number" value="950"></label>
        <label><span>Height</span> · mm<input required min="50" step="any" type="number" value="850"></label>
        <label hidden>Extra per side · mm<input required min="0" step="any" type="number" value="50" disabled></label>
      </div>
      <button type="button" class="btn btn-xs" id="ea-face">Start at catalog face</button>
      <small id="ea-source"></small>
      <div id="ea-read" role="status"></div>
      <button type="button" class="btn btn-xs" id="ea-compare">Compare all six directions</button>
      <div id="ea-options" hidden>
        <small>Clear travel up to the request · mm</small>
        <div id="ea-choices"></div>
        <small id="ea-method">Same start and spans in each view. Choose a direction to preview the full travel.</small>
      </div>
      <small id="ea-scope"></small>
      <small>This fixed box stays in plant coordinates if equipment moves. Verify dimensions against the vendor drawing.</small>
      <label id="ea-accept" hidden><input type="checkbox"> Reserve despite the listed conflicts</label>
      <footer><button type="button" class="btn">Cancel</button><button type="submit" class="btn btn-primary">Reserve space</button></footer>
    </form>`;
  const get=(s:string)=>dialog.querySelector<HTMLElement>(s)!;
  const [start,depth,width,height,padding]=dialog.querySelectorAll<HTMLInputElement>('input[type="number"]');
  const part=dialog.querySelector<HTMLSelectElement>("#ea-part")!;
  for (const key of ctx.parts.keys()) part.add(new Option(envelopeParts[key]+" · Catalog",key));
  get("#ea-part-label").hidden=!ctx.parts.size;
  const chosen=()=>part.value?part.value as AccessPart:undefined;
  const submit=dialog.querySelector<HTMLButtonElement>('[type=submit]')!;
  const consent=dialog.querySelector<HTMLInputElement>('[type=checkbox]')!;
  const face=dialog.querySelector<HTMLButtonElement>("#ea-face")!;
  const status=get("#ea-read");
  const buttons=dialog.querySelectorAll<HTMLButtonElement>("#ea-axis button");
  const views=dialog.querySelectorAll<HTMLButtonElement>("#ea-views button");
  get("#ea-tag").textContent="E"+id+" · "+(edge.name||edge.kind.kind);
  get("#ea-scope").textContent=[rack?rack.boxes.length+" visible rack profiles.":"Rack excluded.",...ctx.warnings].join(" ");
  let direction:AccessDirection=edge.kind.kind==="pump"?"-Y":"+Z";
  let view="Iso";
  let result:ReturnType<typeof ctx.inspect>|undefined;
  const settings=()=>({direction,part:chosen(),padding:padding.valueAsNumber/1000,start:start.valueAsNumber/1000,depth:depth.valueAsNumber/1000,
    width:width.valueAsNumber/1000,height:height.valueAsNumber/1000});
  function draw() {
    if (!dialog.open) return;
    const stage=document.getElementById("viewport-stage")!.getBoundingClientRect();
    const volume=ctx.parts.get(part.value as AccessPart)?.volume;
    viewer.previewAccess(result?.box,ctx.ends,!!result?.hits.length,Math.max(0,stage.right-dialog.getBoundingClientRect().left),view,volume,result?.shift);
  }
  const options=get("#ea-options");
  const choices=get("#ea-choices");
  function redraw(keepComparison=false) {
    if (!keepComparison) { options.hidden=true; choices.replaceChildren(); }
    for (const item of choices.querySelectorAll("button"))
      item.setAttribute("aria-pressed",String(item.dataset.side===direction));
    result=undefined;
    submit.disabled=true;
    consent.checked=false;
    get("#ea-accept").hidden=true;
    const [w,h]=[..."XYZ"].filter(a=>a!==direction[1]);
    const labels=dialog.querySelectorAll(".ea-fields span");
    labels[0].textContent="Span "+w;
    labels[1].textContent="Span "+h;
    for (const b of buttons) b.setAttribute("aria-pressed",String(b.dataset.axis===direction));
    const fromFace=ctx.face(direction);
    const key=chosen();
    for(const field of [start,width,height,padding]) {
      field.disabled=field===padding?!key:!!key;
      field.parentElement!.hidden=field.disabled;
    }
    face.hidden=fromFace==null || !!key;
    get("#ea-method").textContent=key?"Each direction starts at the part face and uses its projected spans.":
      "Same start and spans in each view. Choose a direction to preview the full travel.";
    get("#ea-source").textContent="Start from the midpoint of N"+edge.from+" and N"+edge.to+". "+
      (fromFace==null?"No catalog envelope. Dimensions are illustrative.":"Catalog extent along "+direction+" is "+Math.ceil(1000*fromFace)+" mm.");
    if (key) get("#ea-source").textContent="";
    status.dataset.level="warn";
    try {
      result=ctx.inspect(settings());
      const {hits,pipe,gap,box}=result;
      if(key) {
        const spans=box.max.map((x,i)=>Math.ceil((x-box.min[i])*1000-1e-8)).filter((_,i)=>i!=="XYZ".indexOf(direction[1]));
        get("#ea-source").textContent=envelopeParts[key]+" · "+w+" × "+h+" ≈ "+spans.join(" × ")+
          " mm. Checks new space beyond the catalog face. Dashed outline shows final position. Verify disassembly separately.";
      }
      const headline=document.createElement("strong");
      headline.textContent=hits.length ? "Check "+hits.length+" conflict"+(hits.length===1?"":"s") : "No conflicts in checked geometry";
      status.dataset.level=hits.length?"warn":"clear";
      const nearest=pipe==null?"No pipe spans checked.":"Nearest pipe E"+pipe+" · "+
        (gap<0?"overlap":Math.floor(gap*1000)+" mm gap")+" · "+1000*DEFAULT_CONSTRAINTS.minClearanceM+" mm required";
      status.replaceChildren(headline,nearest);
      if(hits.length) status.append(document.createElement("br"),hits.join(" · "));
      submit.disabled=!!hits.length;
      get("#ea-accept").hidden=!hits.length;
    } catch(e) { status.textContent=String(e); }
    draw();
  }
  for (const b of buttons) b.onclick=()=>{ direction=b.dataset.axis as AccessDirection;redraw(true); };
  for (const b of views) {
    b.setAttribute("aria-pressed",String(b.textContent===view));
    b.onclick=()=>{
      view=b.textContent!;
      for (const v of views) v.setAttribute("aria-pressed",String(v===b));
      draw();
    };
  }
  face.onclick=()=>{ start.value=String(Math.ceil(ctx.face(direction)!*1000)); redraw(); };
  part.onchange=()=>redraw();
  for (const field of [start,depth,width,height,padding]) field.oninput=()=>redraw();
  get("#ea-compare").onclick=()=>{
    if (!dialog.querySelector("form")!.reportValidity()) return;
    try {
      const input=settings();
      const rows=compareAccess(ctx,input);
      choices.replaceChildren();
      for (const {direction:side,requested,freeMm,first} of rows) {
        const row=document.createElement("button");
        row.type="button";
        row.dataset.side=side;
        row.setAttribute("aria-pressed",String(side===direction));
        const clear=!requested.hits.length;
        row.dataset.clear=String(clear);
        const bar=document.createElement("span");
        bar.style.width=(clear ? 100 : 100*(freeMm??0)/(input.depth*1000))+"%";
        const label=document.createElement("b");
        label.textContent=side;
        const blocker=document.createElement("span");
        blocker.textContent=clear ? "Full travel" : first.join(" · ");
        blocker.title=blocker.textContent;
        const distance=document.createElement("b");
        distance.textContent=clear ? depth.value : freeMm==null ? "<50" : String(freeMm);
        row.append(bar,label,blocker,distance);
        row.onclick=()=>{ direction=side; redraw(true); };
        choices.append(row);
      }
      options.hidden=false;
      draw();
    } catch(e) {
      options.hidden=true;
      status.dataset.level="warn";
      status.textContent=String(e);
    }
  };
  consent.onchange=()=>{submit.disabled=!result || !consent.checked;};
  function close() {dialog.close();}
  get(".icon-close").onclick=get("footer button").onclick=close;
  function dispose() {
    window.removeEventListener("resize",draw);
    viewer.previewAccess();
    if (current()) viewer.applyPose(pose.eye,pose.target,pose.orthographic,pose.zoom);
    dialog.remove();
  }
  dialog.onclose=dispose;
  dialog.querySelector("form")!.onsubmit=e=>{
    e.preventDefault();
    if (!result || submit.disabled) return;
    try {
      if (!current() || JSON.stringify([net,readRack(),viewer.rackEnvelopes().map(v=>v.spec)])!==snapshot)
        throw Error("Model or reference changed. Reopen access.");
      if (JSON.stringify(ctx.inspect(settings()))!==JSON.stringify(result)) {redraw();return;}
      // Commit in the same turn as the snapshot check. A close event is queued.
      dialog.onclose=null;
      close();
      dispose();
      apply(result.box);
    } catch(e) { status.textContent=String(e); submit.disabled=true; }
  };
  document.body.append(dialog);
  dialog.showModal();
  window.addEventListener("resize",draw);
  redraw();
}
