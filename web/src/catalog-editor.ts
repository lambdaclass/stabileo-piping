import { openEquipmentAttachment } from "./equipment-attachment-view.ts";
import { openLibrary } from "./catalog-library-view.ts";
import { envelopeParts, nodeFamilies, valveFamilies, type VisualCatalog } from "./catalog.ts";
import type { PipingNetwork, SelectionTarget } from "./types.ts";

type Section = "valves" | "lines" | "accessories" | "reducers" | "envelopes";
const sections: Record<Section, string> = {
  valves: "Valve", accessories: "Accessory", reducers: "Reducer", lines: "Line", envelopes:"Envelope"
};

export function catalogFile(data: VisualCatalog) {
  return { ...data, envelopes:data.envelopes.filter(v=>!v.templateSource), valves: data.valves.map(({native, ...v}) => native ? {...v, faceM:"native"} : v) };
}

export function editCatalog(network: PipingNetwork, selection: SelectionTarget, current: VisualCatalog | undefined,
  apply: (data: unknown, target: SelectionTarget) => Promise<void>, download: () => void) {
  const dialog = document.createElement("dialog");
  dialog.id = "catalog-editor";
  dialog.setAttribute("aria-labelledby", "catalog-heading");
  dialog.innerHTML = `
    <header><strong id="catalog-heading">Visual catalog</strong><button type="button" data-library>Library…</button><button type="button" aria-label="Close">×</button></header>
    <form>
      <button type="button" data-equipment-glb>Equipment geometry · GLB…</button>
      <div class="catalog-meta"></div>
      <nav aria-label="Assignment type"></nav>
      <label>Assign to<select name="target"></select></label>
      <div class="catalog-fields"></div>
      <output role="alert"></output>
      <small>Session only · Export to reuse. Analysis model unchanged.</small>
      <footer><button type="button" data-export>Export</button><button type="button" data-remove>Remove</button>
        <button type="button" data-cancel>Cancel</button><button type="submit">Apply</button></footer>
    </form>`;
  const form = dialog.querySelector("form")!;
  const meta = form.querySelector(".catalog-meta")!;
  const fields = form.querySelector(".catalog-fields")!;
  const target = form.querySelector("select")!;
  const error = form.querySelector("output")!;
  const remove = form.querySelector<HTMLButtonElement>("[data-remove]")!;
  const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const save = form.querySelector<HTMLButtonElement>("[data-export]")!;
  save.disabled = !current;
  save.onclick = download;
  dialog.querySelectorAll<HTMLButtonElement>("header [aria-label=Close],[data-cancel]").forEach(b => b.onclick = () => dialog.close());
  dialog.onclose = () => dialog.remove();
  dialog.querySelector<HTMLButtonElement>("[data-library]")!.onclick=()=>{
    const id=section==="accessories" ? Number(target.value) : lastNode;
    openLibrary(network,id,current,async(items)=>{
      const data=current ? catalogFile(current) : {
        spec:"Component library",source:"Per component",revision:"1",accessories:[]
      };
      const assigned=new Set(items.map(item=>item.node));
      data.accessories=[...data.accessories.filter(a=>!assigned.has(a.node)),...items];
      await apply(data,{kind:"node",id:items[0].node});
      dialog.close();
    });
  };

  const glb = form.querySelector<HTMLButtonElement>("[data-equipment-glb]")!;
  glb.hidden = !network.plantEquipment?.length;
  glb.onclick = () => openEquipmentAttachment(network, selection, current, async (items, nodeId) => {
    const data = current ? catalogFile(current) : {
      spec:"Equipment geometry", source:"Per attachment", revision:"1",
      accessories:[], lines:[], valves:[], reducers:[], envelopes:[],
    };
    const empty = !items.length && ![data.lines,data.accessories,data.valves,data.reducers,data.envelopes].some(a=>a.length);
    await apply(empty ? undefined : {...data, equipmentMeshes:items}, { kind:"node", id:nodeId });
    dialog.close();
  });

  function control(parent: Element, title: string, input: HTMLInputElement | HTMLSelectElement, name: string, value?: string | number) {
    const label = document.createElement("label");
    label.textContent = title;
    input.name = name;
    input.required = true;
    if (value !== undefined) input.value = String(value);
    label.append(input);
    parent.append(label);
  }
  function field(title: string, name: string, value?: string | number, numeric = false, parent = fields) {
    const input = document.createElement("input");
    input.maxLength = 120;
    if (numeric) { input.type = "number"; input.step = "any"; }
    control(parent, title, input, name, value);
    return input;
  }
  function choice(title: string, name: string, options: readonly string[], value?: string) {
    const select = document.createElement("select");
    for (const v of options) select.add(new Option(v.replace(/([a-z])([A-Z])/g, "$1 $2"), v));
    control(fields, title, select, name, value);
    return select;
  }
  field("Specification", "spec", current?.spec, false, meta);
  field("Source", "source", current?.source, false, meta);
  field("Revision", "revision", current?.revision, false, meta);
  const selected = selection?.kind === "edge" ? network.edges.find(e => e.id === selection.id) : undefined;
  let section: Section = selection?.kind === "node" ? "accessories" : selected?.kind.kind === "valve" ? "valves"
    : current?.reducers.some(v => v.edge === selected?.id) ? "reducers" : "lines";
  const mm = (n?: number) => n === undefined ? undefined : Number((n*1000).toPrecision(12));
  const findRow = (key: Exclude<Section,"envelopes">, id: number) => current?.[key].find(r => ("node" in r ? r.node : r.edge) === id);
  function envelopeFields(part?: string) {
    const [anchor,raw]=target.value.split(":");
    const rows=current?.envelopes.filter(e=>e.anchor===anchor && e.id===Number(raw)) ?? [];
    const selected=part ?? rows[0]?.part ?? (anchor==="node"?"support":"body");
    const row=rows.find(e=>e.part===selected);
    remove.disabled=!row || !!row.templateSource;
    submit.disabled=!!row?.templateSource;
    const parts=choice("Component","part",Object.keys(envelopeParts),selected);
    for(const option of parts.options) {
      const key=option.value as keyof typeof envelopeParts;
      option.textContent=(rows.some(e=>e.part===key)?"✓ ":"")+envelopeParts[key];
    }
    parts.onchange=()=>populate(parts.value);
    if(row?.templateSource) {
      const note=document.createElement("small");
      note.textContent="Generated from "+row.templateSource.model+". Edit in Library or remove its Accessory. Review expected host pipe contact.";
      fields.append(note);
      return;
    }
    const shape=choice("Envelope","shape",["box","cylinderX","cylinderY","cylinderZ"],row?.shape ?? "box");
    const desc=document.createElement("small");
    desc.className="envelope-help";
    desc.textContent=anchor==="node" ? "Centre offsets from the node in global XYZ." :
      "Centre offsets from the edge midpoint. X follows From → To. Z points up or toward Y on vertical edges.";
    fields.append(desc);
    const triple=(label:string,key:string,values?:number[],angle=false)=>{
      const group=document.createElement("fieldset");
      group.className="envelope-coords";
      const legend=document.createElement("legend");
      legend.textContent=label;
      group.append(legend);
      for(const [i,axis] of ["X","Y","Z"].entries()) {
        const n=values?.[i];
        field(axis,key+axis,angle?n:mm(n),true,group);
      }
      fields.append(group);
      return group;
    };
    const size=triple("Box dimensions (mm)","size",row?.shape==="box"?row.sizeM:undefined);
    const dia=field("Outside Ø (mm)","diameter",mm(row && row.shape!=="box"?row.diameterM:undefined),true);
    const length=field("Axial length (mm)","length",mm(row && row.shape!=="box"?row.lengthM:undefined),true);
    triple("Centre offsets (mm)","offset",row?.offsetM ?? [0,0,0]);
    triple("Rotation X → Y → Z (°)","angle",row?.rotationDeg ?? [0,0,0],true);
    const sync=()=>{
      size.hidden=size.disabled=shape.value!=="box";
      for(const input of [dia,length]) input.parentElement!.hidden=input.disabled=shape.value==="box";
    };
    shape.onchange=sync;
    sync();
  }

  function populate(part?:string) {
    fields.replaceChildren();
    error.textContent = "";
    if(section==="envelopes" && target.value) {
      submit.disabled=false;
      envelopeFields(part);
      return;
    }
    const id = Number(target.value);
    remove.disabled = !target.value || section==="envelopes" || !findRow(section,id);
    submit.disabled = !target.value;
    if (!target.value) { error.textContent = "No compatible targets in this network."; return; }
    if (section === "valves") {
      const v = current?.valves.find(r => r.edge === id);
      const family = choice("Family","family",valveFamilies,v?.family);
      field("Pressure class","pressureClass",v?.pressureClass);
      const actuator = choice("Actuator","actuator",["manual","electric","pneumatic","none"],v?.actuator);
      choice("Connection","connection",["weldNeck","slipOn","weld","union"],v?.connection);
      const mode = choice("Face length","mode",["declared","built-in"],v?.native ? "built-in" : "declared");
      const face = field("Face to face (mm)","face",mm(v?.faceM),true);
      const geometry = choice("Handwheel","wheel",["schematic","dimensioned"],v?.handwheel ? "dimensioned" : "schematic");
      const wheel = document.createElement("fieldset");
      wheel.className = "wheel-fields";
      wheel.innerHTML = "<legend>Round rim · rack review</legend><small>Height from pipe axis to wheel centre. Roll about the From → To axis.</small>";
      fields.append(wheel);
      field("Outside Ø (mm)","wheelOD",mm(v?.handwheel?.odM),true,wheel);
      field("Centre height (mm)","wheelHeight",mm(v?.handwheel?.heightM),true,wheel);
      field("Rim section Ø (mm)","wheelRim",mm(v?.handwheel?.rimM),true,wheel);
      field("Roll (°)","wheelRoll",v?.handwheel?.rollDeg ?? 0,true,wheel);
      const sync = () => {
        actuator.disabled = family.value === "check";
        if (actuator.disabled) actuator.value = "none";
        geometry.disabled = actuator.value !== "manual";
        geometry.parentElement!.hidden = geometry.disabled;
        wheel.hidden = wheel.disabled = geometry.disabled || geometry.value !== "dimensioned";
        face.disabled = mode.value === "built-in";
        face.placeholder = face.disabled ? "From table" : "";
        if (face.disabled) face.value = "";
      };
      family.onchange = mode.onchange = actuator.onchange = geometry.onchange = sync;
      sync();
    } else if (section === "lines") {
      const line = current?.lines.find(r => r.edge === id);
      field("System","system",line?.system);
      field("Line ID","line",line?.line);
    } else if (section === "accessories") {
      const a = current?.accessories.find(r => r.node === id);
      if(a?.template) {
        const note=document.createElement("small");
        note.className="envelope-help";
        note.textContent=a.tag+" · "+a.template.name+". Edit via Library or remove here.";
        fields.append(note);
        submit.disabled=true;
        return;
      }
      choice("Family","family",nodeFamilies,a?.family ?? "gauge");
      field("Tag","tag",a?.tag);
      field("Diameter (mm)","diameter",mm(a?.diameterM),true);
      field("Height (mm)","height",mm(a?.heightM),true);
      field("Rotation (°)","rotation",a?.rotationDeg ?? 0,true);
    } else {
      const r = current?.reducers.find(r => r.edge === id);
      choice("Family","family",["concentric","eccentric"],r?.family);
      field("Inlet OD (mm)","inlet",mm(r?.inletOdM),true);
      field("Outlet OD (mm)","outlet",mm(r?.outletOdM),true);
      for (const [i,axis] of ["X","Y","Z"].entries()) field("Unit axis "+axis,axis,r?.axis[i],true);
    }
  }
  let lastEdge = selected?.id;
  let lastNode = selection?.kind === "node" ? selection.id : undefined;
  let lastAnchor=selection?.kind==="node" ? "node" : "edge";
  function show(key: Section) {
    section = key;
    for (const b of form.querySelectorAll("nav button")) b.setAttribute("aria-pressed",String(b.textContent === sections[key]));
    target.replaceChildren();
    if(key==="envelopes") {
      const marked=new Set(current?.envelopes.map(v=>v.anchor+":"+v.id));
      const entry=(value:string,label:string)=>target.add(new Option((marked.has(value)?"✓ ":"")+label,value));
      for(const e of network.edges) entry("edge:"+e.id,"E"+e.id+" · "+(e.name || e.kind.kind)+" · DN"+e.kind.dn);
      for(const n of network.nodes) entry("node:"+n.id,"N"+n.id+" · "+(n.name || n.hydraulic.kind));
      const value=lastAnchor+":"+(lastAnchor==="node"?lastNode:lastEdge);
      if(Array.from(target.options).some(o=>o.value===value)) target.value=value;
      populate();
      return;
    }
    const add=(id: number, label: string)=>{
      target.add(new Option((findRow(key,id) ? "✓ " : "") + label,String(id)));
    }
    if (key === "accessories") {
      for (const n of network.nodes) add(n.id, "N"+n.id+" · "+(n.name || n.hydraulic.kind));
    } else for (const e of network.edges) {
      if ((key === "valves" && e.kind.kind !== "valve") || (key === "reducers" && e.kind.kind !== "pipe")) continue;
      add(e.id,"E"+e.id+" · "+(e.name || e.kind.kind)+" · DN"+e.kind.dn);
    }
    const last = key === "accessories" ? lastNode : lastEdge;
    if (Array.from(target.options).some(o => o.value === String(last))) target.value = String(last);
    populate();
  }
  for (const key of Object.keys(sections) as Section[]) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = sections[key];
    b.dataset.section=key;
    b.onclick = () => show(key);
    form.querySelector("nav")!.append(b);
  }
  target.onchange = () => {
    lastAnchor=section==="envelopes" ? target.value.split(":")[0] : section==="accessories" ? "node" : "edge";
    const id=Number(target.value.split(":").at(-1));
    if(lastAnchor==="node") lastNode=id;
    else lastEdge=id;
    populate();
  };
  async function commit(deleting: boolean) {
    const f = new FormData(form);
    const val = (name: string) => String(f.get(name) ?? "").trim();
    const num = (name: string) => Number(val(name));
    const id=Number(val("target").split(":").at(-1));
    const anchor=section==="accessories" || val("target").startsWith("node:") ? "node" : "edge";
    const edge = {edge:id,dn:network.edges.find(e => e.id === id)?.kind.dn};
    const data = current ? catalogFile(current) : {spec:"",source:"",revision:"",lines:[],accessories:[],valves:[],reducers:[],envelopes:[]};
    const remaining: unknown[] = data[section].filter(r => "anchor" in r ?
      r.anchor!==anchor || r.id!==id || r.part!==val("part") : ("node" in r ? r.node : r.edge) !== id);
    if (!deleting) {
      Object.assign(data,{spec:val("spec"),source:val("source"),revision:val("revision")});
      const family = val("family");
      switch (section) {
        case "envelopes": {
          const shape=val("shape");
          const triple=(name:string,scale=1000)=>["X","Y","Z"].map(axis=>num(name+axis)/scale);
          const kind=network.edges.find(e=>e.id===id)?.kind;
          remaining.push({anchor,id,...(anchor==="edge"?{dn:kind?.dn,edgeKind:kind?.kind}:{}),
            part:val("part"),shape,offsetM:triple("offset"),rotationDeg:triple("angle",1),
            ...(shape==="box"?{sizeM:triple("size")}:{diameterM:num("diameter")/1000,lengthM:num("length")/1000})});
          break;
        }
        case "lines": remaining.push({...edge,system:val("system"),line:val("line")}); break;
        case "valves": remaining.push({...edge,family,pressureClass:val("pressureClass"),actuator:val("actuator") || "none",
          ...(val("wheel")==="dimensioned" ? {handwheel:{odM:num("wheelOD")/1000,heightM:num("wheelHeight")/1000,
            rimM:num("wheelRim")/1000,rollDeg:num("wheelRoll")}} : {}),
          connection:val("connection"),faceM:val("mode") === "built-in" ? "native" : num("face")/1000}); break;
        case "accessories": remaining.push({node:id,family,tag:val("tag"),diameterM:num("diameter")/1000,
          heightM:num("height")/1000,rotationDeg:num("rotation")}); break;
        case "reducers": remaining.push({...edge,family,inletOdM:num("inlet")/1000,outletOdM:num("outlet")/1000,
          axis:[num("X"),num("Y"),num("Z")]}); break;
      }
    }
    Object.assign(data,{[section]:remaining});
    const empty = !("equipmentMeshes" in data && data.equipmentMeshes?.length) && !data.lines.length && !data.accessories.length && !data.valves.length && !data.reducers.length && !data.envelopes.length;
    dialog.inert = true;
    try {
      await apply(empty ? undefined : data,{kind:anchor,id});
      dialog.close();
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : String(e);
    } finally { dialog.inert = false; }
  }
  dialog.oncancel = e => { if (dialog.inert) e.preventDefault(); };
  remove.onclick = () => void commit(true);
  form.onsubmit = e => { e.preventDefault(); void commit(false); };
  show(section);
  document.body.append(dialog);
  dialog.showModal();
}
