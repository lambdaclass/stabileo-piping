import type {PipingNetwork} from "./types.ts";
import type {Accessory,VisualCatalog} from "./catalog.ts";
import {binaryStl,components,libraryAssignment,libraryFormat,librarySites,maxLibraryBytes,maxTriangles,
  meshBounds,parameters,parseLibrary,validateComponent,type ComponentTemplate} from "./catalog-library.ts";
import {preview} from "./catalog-library-preview.ts";
import "./catalog-library.css";

const storageKey="stabileo.component-library.v1";
const encode=(templates:ComponentTemplate[])=>JSON.stringify({format:libraryFormat,templates},null,2);

export function openLibrary(net:PipingNetwork,selected:number|undefined,current:VisualCatalog|undefined,
  apply:(items:Accessory[])=>Promise<void>) {
  const d=document.createElement("dialog");
  d.id="component-library";
  d.setAttribute("aria-labelledby","library-heading");
  d.innerHTML=`
  <header><strong id="library-heading">Component library</strong><button type="button" data-close aria-label="Close library">×</button></header>
  <form>
    <div class="lib-toolbar">
      <label>Template<select name="template"></select></label>
      <input type="file" accept=".json,.stl" hidden>
      <button type="button" data-import>Import JSON / STL</button>
      <button type="button" data-export>Export JSON</button>
    </div>
    <section>
      <div class="lib-figure">
        <canvas aria-label="Component preview"></canvas>
        <strong data-family></strong>
        <small data-note></small>
        <small>Screening includes the host pipe. Review expected mounting contacts separately.</small>
        <a target="_blank" rel="noopener noreferrer">Open data sheet ↗</a>
      </div>
      <div class="lib-editor">
        <div class="lib-grid">
          <label class="lib-wide">Template name<input name="name" required maxlength="120"></label>
          <label>Maker<input name="maker" required maxlength="120"></label>
          <label>Model<input name="model" required maxlength="120"></label>
          <label>Revision / sheet<input name="revision" required maxlength="120"></label>
          <label>Source URL<input name="url" type="url" maxlength="1024" placeholder="https://…"></label>
        </div>
        <strong>Dimensions · mm</strong>
        <div class="lib-grid" data-mm></div>
        <div class="lib-actions">
          <button type="button" data-save>Save locally</button>
          <button type="button" data-delete>Delete local</button>
          <small data-status></small>
        </div>
      </div>
    </section>
    <section class="lib-mount">
      <div class="lib-grid">
        <label>Tag prefix<input required name="prefix" maxlength="80"></label>
        <label>Yaw about Z (°)<input required name="angle" type="number" step="any" value="0"></label>
        <label class="lib-wide">Gauge extension from node (mm)<input required name="extension" type="number" step="any" value="150"></label>
        <small class="lib-wide">Tags end in the node ID. Use Ctrl / ⌘ or Shift to select several.</small>
      </div>
      <div class="lib-targets">
        <label>Compatible nodes<select name="nodes" required multiple size="4"></select></label>
        <div class="lib-actions"><button type="button" data-all>Select all</button><small data-count></small></div>
        <label class="lib-replace" hidden><input name="replace" type="checkbox">Replace existing accessories on selected nodes</label>
      </div>
    </section>
    <output role="alert"></output>
    <footer><small>Visual assignments · Export the catalog to keep them. No change to analysis.</small>
    <button type="submit">Apply to nodes</button></footer>
  </form>`;
  document.body.append(d);
  d.showModal();
  const form=d.querySelector("form")!;
  const button=(key:string)=>d.querySelector<HTMLButtonElement>("[data-"+key+"]")!;
  const input=(key:string)=>form.elements.namedItem(key) as HTMLInputElement;
  const status=d.querySelector<HTMLElement>("[data-status]")!;
  const error=d.querySelector("output")!;
  const message=(e:unknown)=>{error.textContent=e instanceof Error?e.message:String(e);};
  const menu=d.querySelector<HTMLSelectElement>("[name=template]")!;
  const nodes=d.querySelector<HTMLSelectElement>("[name=nodes]")!;
  const submit=d.querySelector<HTMLButtonElement>("[type=submit]")!;
  const link=d.querySelector("a")!;
  const canvas=d.querySelector("canvas")!;
  let renderer:ReturnType<typeof preview>|undefined;
  try { renderer=preview(canvas); } catch { canvas.hidden=true; }
  d.onclose=()=>{ renderer?.dispose(); d.remove(); };
  d.oncancel=e=>{if(d.inert)e.preventDefault();};
  button("close").onclick=()=>d.close();
  const site=librarySites(net);
  const byId=new Map(net.nodes.map(n=>[n.id,n]));
  const assigned=new Map(current?.accessories.map(a=>[a.node,a]));
  const existing=selected===undefined ? undefined : assigned.get(selected);
  let local:ComponentTemplate[]=[];
  let t:ComponentTemplate;
  let unsaved:ComponentTemplate[]=[];
  const fields=["name","maker","model","revision","url"] as const;
  const selectedIds=()=>Array.from(nodes.selectedOptions,o=>Number(o.value));

  function draft() {
    const next={...t,mm:{...t.mm}};
    for(const key of fields) next[key]=input(key).value.trim();
    for(const key of Object.keys(next.mm)) next.mm[key]=input(key).valueAsNumber;
    if(t.dn!==undefined) next.dn=input("dn").valueAsNumber;
    if(next.dn!==t.dn || Object.keys(next.mm).some(k=>next.mm[k]!==t.mm[k])) next.modified=true;
    return validateComponent(next);
  }
  function assignment(next:ComponentTemplate,id:number) {
    const angle=site(next,byId.get(id)!,input("angle").valueAsNumber);
    return libraryAssignment(next,id,input("prefix").value.trim()+"-"+id,angle,
      next.family==="gauge"?input("extension").valueAsNumber:0);
  }
  function count() {
    const ids=selectedIds(), replacements=ids.filter(id=>assigned.has(id)).length;
    d.querySelector("[data-count]")!.textContent=ids.length+" of "+nodes.length+" selected";
    const replace=input("replace");
    replace.parentElement!.hidden=!replacements;
    replace.required=!!replacements;
    replace.checked=false;
    submit.disabled=!ids.length;
  }
  function update(rebuild=false) {
    error.textContent=status.textContent="";
    link.hidden=true;
    try {
      const next=draft();
      status.textContent=next.modified?"Edited dimensions":"Declared dimensions";
      if(next.url){link.href=next.url; link.hidden=false;}
      const angle=next.dn!==undefined?0:input("angle").valueAsNumber;
      const sample=libraryAssignment(next,0,"preview",angle,next.family==="gauge"?input("extension").valueAsNumber:0);
      renderer?.draw(sample);
      if(rebuild) {
        const keep=new Set(selectedIds());
        nodes.replaceChildren();
        for(const node of net.nodes) {
          try {site(next,node,angle);} catch {continue;}
          const tag=assigned.get(node.id)?.tag;
          const option=new Option("N"+node.id+" · "+(node.name||node.support.kind)+(tag?" · "+tag:""),String(node.id));
          option.selected=keep.has(node.id);
          nodes.add(option);
        }
        if(!nodes.selectedOptions.length && selected!==undefined) nodes.value=String(selected);
      }
      count();
      if(!nodes.length) message(next.family==="pipeShoe"
        ? "No matching rest. Check both bare horizontal runs, DN, outside diameter and available length."
        : next.family==="splitClamp" || next.family==="fourBoltClamp" ? "Select an anchor between bare horizontal pipes. Check DN, outside diameter and available width."
        : "No compatible nodes. Check support, orientation, DN and bare OD.");
    } catch(e) { renderer?.clear(); submit.disabled=true; message(e); }
  }
  function choose() {
    const [group,index]=menu.value.split(":");
    t=({built:components,local,assigned:existing?.template?[existing.template]:[],import:unsaved})[group]![Number(index)];
    for(const key of fields) input(key).value=t[key];
    const mm=d.querySelector("[data-mm]")!;
    mm.replaceChildren();
    const add=(key:string,title:string,n:number)=>{
      const label=document.createElement("label"), control=document.createElement("input");
      label.textContent=title;
      control.name=key; control.type="number"; control.required=true; control.step="any"; control.value=String(n);
      label.append(control); mm.append(label);
    };
    if(t.dn) add("dn","Pipe DN",t.dn);
    for(const [key,title] of Object.entries(parameters[t.family])) add(key,title,t.mm[key]);
    if(t.trianglesMm) {
      const dims=document.createElement("small");
      dims.className="lib-wide";
      dims.textContent=meshBounds(t.trianglesMm).size.map(n=>n.toFixed(2)).join(" × ")+" mm · "+t.trianglesMm.length/9+" triangles";
      mm.append(dims);
    }
    const same=group==="assigned";
    input("prefix").value=same?existing!.tag.replace(/-\d+$/,""):({gauge:"PG",uBolt:"UB",pipeShoe:"SH",splitClamp:"CL",fourBoltClamp:"CL",trunnion:"TR",transmitter:"PT"})[t.family];
    input("extension").parentElement!.hidden=input("extension").disabled=t.family!=="gauge";
    input("angle").parentElement!.hidden=input("angle").disabled=t.dn!==undefined;
    input("extension").value=String(same?existing!.extensionMm:150);
    input("angle").value=String(same?existing!.rotationDeg:0);
    button("delete").disabled=group!=="local";
    const clampNote="Bare horizontal anchors only. Reach runs from the outer band to the bolt axis. Visual fasteners only. Confirm capacity and attachment to steel.";
    d.querySelector("[data-family]")!.textContent=({gauge:"Radial pressure gauge",uBolt:"Inverted U-bolt",pipeShoe:"Sliding shoe · welded web",splitClamp:"Split clamp · two bolts",fourBoltClamp:"Split clamp · four bolts",trunnion:"Trunnion with base",transmitter:"Transmitter · STL"})[t.family];
    d.querySelector("[data-note]")!.textContent=({
      gauge:"Lower mount. The extension is a project offset. Stem and dial details are schematic. Case and stem screened separately.",
      uBolt:"Bare rod, no nuts. Auto-aligned to a horizontal pipe at a support. The review box includes the opening.",
      splitClamp:clampNote, fourBoltClamp:clampNote,
      pipeShoe:"H runs from the bare pipe underside to the sliding face. Full-length web with continuous fillets on both sides at pad and base. Confirm pad attachment and capacity separately.",
      trunnion:"From support node down to plate. The review checks the cylindrical post and rectangular base separately.",
      transmitter:"Binary STL in mm, local Z up, origin at node. Review uses the rotated bounding box. Enter maker and source before saving."
    })[t.family];
    update(true);
  }
  function refresh(value:string) {
    menu.replaceChildren();
    const add=(entries:ComponentTemplate[],group:string,title:string)=>{
      if(!entries.length) return;
      const section=document.createElement("optgroup"); section.label=title;
      entries.forEach((item,i)=>section.append(new Option(item.name,group+":"+i)));
      menu.append(section);
    };
    add(components,"built","Reference & example");
    if(existing?.template) add([existing.template],"assigned","At N"+selected);
    add(local,"local","This browser");
    add(unsaved,"import","Imported · unsaved");
    menu.value=value;
    choose();
  }
  function persist(next:ComponentTemplate[]) {
    const text=encode(next);
    if(new Blob([text]).size>maxLibraryBytes) throw Error("Local library exceeds 4 MiB. Export separately.");
    if(next.length) parseLibrary(text);
    localStorage.setItem(storageKey,next.length?text:"");
    local=next;
  }
  button("save").onclick=()=>{
    try {
      const next=draft();
      const i=local.findIndex(entry=>entry.name===next.name);
      if(i>=0 && menu.value!=="local:"+i) throw Error("Local name already exists. Choose another name.");
      persist(i<0?[...local,next]:local.map((entry,j)=>j===i?next:entry));
      refresh("local:"+(i<0?local.length-1:i));
      status.textContent="Saved in this browser";
    } catch(e) {message(e);}
  };
  button("delete").onclick=()=>{
    try {
      if(!confirm("Delete this local template? Existing assignments will stay in the catalog.")) return;
      persist(local.filter(v=>v!==t));
      refresh("built:0");
    } catch(e) {message(e);}
  };
  button("export").onclick=()=>{
    try {
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([encode([draft()])],{type:"application/json"}));
      a.download="component-template.json"; a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    } catch(e) {message(e);}
  };
  const file=d.querySelector<HTMLInputElement>('[type=file]')!;
  button("import").onclick=()=>file.click();
  file.onchange=async()=>{
    const f=file.files?.[0]; file.value="";
    if(!f) return;
    try {
      d.inert=true;
      if(f.size>maxLibraryBytes) throw Error("Use a library up to 4 MiB.");
      if(/\.stl$/i.test(f.name)) {
        if(f.size>84+50*maxTriangles) throw Error("Use a binary STL up to "+maxTriangles+" triangles.");
        unsaved=[{name:f.name,family:"transmitter",maker:"Project",model:f.name,revision:"Local STL",url:"",mm:{},
          trianglesMm:binaryStl(await f.arrayBuffer())}];
      } else unsaved=parseLibrary(await f.text());
      if(d.open) refresh("import:0");
    } catch(e) {message(e);} finally {d.inert=false;}
  };
  nodes.onchange=count;
  button("all").onclick=()=>{for(const o of nodes.options) o.selected=true; count();};
  menu.onchange=choose;
  form.oninput=e=>{
    const el=e.target;
    if(el instanceof HTMLInputElement && !["checkbox","file"].includes(el.type)) update(!!el.closest("[data-mm]"));
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    try {
      d.inert=true;
      const next=draft(),ids=selectedIds();
      if(!ids.length || (ids.some(id=>assigned.has(id)) && !input("replace").checked)) throw Error("Select targets and review replacements.");
      if(!input("prefix").value.trim()) throw Error("Enter a tag prefix.");
      if((next.trianglesMm?.length??0)*ids.length>450000) throw Error("Limit the catalog to 50,000 imported triangles.");
      await apply(ids.map(id=>assignment(next,id)));
      d.close();
    } catch(err) {message(err);} finally {d.inert=false;}
  };
  let warning="";
  try {
    const text=localStorage.getItem(storageKey);
    if(text) local=parseLibrary(text);
  } catch {warning="Local library unavailable. Export a JSON copy.";}
  refresh(existing?.template?"assigned:0":"built:0");
  if(warning) message(warning);
}
