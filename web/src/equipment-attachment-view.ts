import { Triangle, Vector3 } from "three";
import { attachmentGeometry, binding, equipmentDatums, equipmentKey, meshBounds, type EquipmentAttachment } from "./equipment-attachment.ts";
import { maxEquipmentGlbBytes, readEquipmentGlb } from "./equipment-glb.ts";
import { onFileReselection } from "./file-selection.ts";
import type { PlacedEquipment } from "./plant-equipment.ts";
import type { VisualCatalog } from "./catalog.ts";
import type { PipingNetwork, SelectionTarget, Vec3 } from "./types.ts";

// Orthographic view in plant axes. Include the selected face in the frame so
// that even a large placement error is visible before changing the catalog.
function preview(canvas: HTMLCanvasElement, item: EquipmentAttachment, face: PlacedEquipment) {
  const geometry = attachmentGeometry(item, face);
  const origin = new Vector3(...face.face);
  const eye = new Vector3(0.5,-1,0.5).normalize();
  const right = new Vector3().crossVectors(new Vector3(0,0,1),eye).normalize();
  const up = new Vector3().crossVectors(eye,right);
  const light = new Vector3(0.2,-0.45,1).normalize();
  const g = canvas.getContext("2d")!;
  g.clearRect(0,0,canvas.width,canvas.height);
  const points=geometry.getAttribute("position");
  let left=0, top=0, bottom=0, end=0;
  const project = (p: Vector3) => {
    p.sub(origin);
    const x = p.dot(right), y = -p.dot(up);
    left=Math.min(left,x); end=Math.max(end,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
    return {x, y, depth:p.dot(eye)};
  };
  const tri = new Triangle(), normal = new Vector3();
  const triangles=[];
  for(let i=0;i<points.count;i+=3) {
    tri.setFromAttributeAndIndices(points,i,i+1,i+2);
    tri.getNormal(normal);
    const shade=41+Math.round(28*normal.dot(light)+9*Math.abs(normal.dot(eye)));
    const a=project(tri.a), b=project(tri.b), c=project(tri.c);
    triangles.push({a,b,c,shade,depth:a.depth+b.depth+c.depth});
  }
  geometry.dispose();
  const scale=Math.min((canvas.width-90)/Math.max(1e-6,end-left),(canvas.height-52)/Math.max(1e-6,bottom-top));
  g.save();
  g.translate((canvas.width-(end+left)*scale)/2,(canvas.height-(bottom+top)*scale)/2);
  for(const {a,b,c,shade} of triangles.sort((a,b)=>a.depth-b.depth)) {
    g.beginPath();
    g.moveTo(a.x*scale,a.y*scale);
    g.lineTo(b.x*scale,b.y*scale);
    g.lineTo(c.x*scale,c.y*scale);
    g.closePath();
    g.fillStyle=g.strokeStyle="hsl(198 31% "+shade+"%)";
    g.fill();
    g.stroke();
  }
  g.beginPath();
  g.arc(0,0,9,0,2*Math.PI);
  g.fillStyle="#ef761f";
  g.fill();
  g.strokeStyle="#fff";
  g.lineWidth=3;
  g.stroke();
  g.restore();
}

export function openEquipmentAttachment(net:PipingNetwork, selection:SelectionTarget, current:VisualCatalog|undefined,
  apply:(items:EquipmentAttachment[], id:number)=>Promise<void>) {
  const placed = equipmentDatums(net);
  const items = current?.equipmentMeshes ?? [];
  const d=document.createElement("dialog");
  d.id="equipment-glb";
  d.setAttribute("aria-labelledby","eg-title");
  d.innerHTML=`<form>
    <header><strong id="eg-title">Equipment geometry</strong><span>GLB · visual only</span></header>
    <label>Reference nozzle · origin at face<select name="face"></select></label>
    <div class="eg-figure">
      <canvas width="900" height="364" role="img" aria-label="Equipment preview in plant axes"></canvas>
      <div data-empty>Choose a local GLB to preview the shell</div>
      <div data-metrics></div>
    </div>
    <label>Static GLB 2.0 · 10 MiB · 5,000 triangles<input type="file" name="glb" accept=".glb,model/gltf-binary"></label>
    <div class="eg-meta">
      <label>Source<input name="source" maxlength="120" required placeholder="Drawing or supplier"></label>
      <label>Revision<input name="revision" maxlength="120" required></label>
    </div>
    <div class="eg-position">
      <label>ΔX mm<input name="dx" type="number" step="any" required min="-10000" max="10000"></label>
      <label>ΔY mm<input name="dy" type="number" step="any" required min="-10000" max="10000"></label>
      <label>ΔZ mm<input name="dz" type="number" step="any" required min="-10000" max="10000"></label>
      <label>Turn Z °<input name="angle" type="number" step="any" required min="-360" max="360"></label>
    </div>
    <small>Metres, Y up → plant X, −Z, Y. Rotate about the GLB origin, then offset from the orange face marker. Use a shell without connecting necks. Registered nozzles remain visible.</small>
    <small>Geometry only. No images, links, materials, loads or clearance checks. Export the visual catalog separately to keep this mesh.</small>
    <output role="alert"></output>
    <footer><button type="button" data-remove>Remove</button><button type="button" data-cancel>Cancel</button><button type="submit">Attach GLB</button></footer>
  </form>`;
  const get=<T extends HTMLElement>(s:string)=>d.querySelector<T>(s)!;
  const input=(name:string)=>get<HTMLInputElement>('[name="'+name+'"]');
  const faces=get<HTMLSelectElement>("select"), file=input("glb"), canvas=get<HTMLCanvasElement>("canvas");
  const remove=get<HTMLButtonElement>("[data-remove]"), attach=get<HTMLButtonElement>("[type=submit]");
  const message=get("output"), metrics=get("[data-metrics]"), empty=get("[data-empty]");
  const offsets=["dx","dy","dz"].map(input), angle=input("angle");
  const selected=()=>placed.get(Number(faces.value));
  const previous=(e:PlacedEquipment)=>items.find(x=>x.tag===equipmentKey(e.tag));
  for(const e of placed.values()) {
    const label=e.tag+" · "+e.nozzle+" · N"+e.nodeId+(previous(e)?.nodeId===e.nodeId?" · attached":"");
    faces.add(new Option(label,String(e.nodeId)));
    if(selection?.kind==="node" && selection.id===e.nodeId) faces.value=String(e.nodeId);
  }
  let points:number[]|undefined, generation=0, busy=false;
  function assignment(face:PlacedEquipment):EquipmentAttachment {
    return {...binding(placed,face), source:input("source").value.trim(), revision:input("revision").value.trim(),
      offsetMm:offsets.map(x=>x.valueAsNumber) as Vec3, rotationDeg:angle.valueAsNumber, trianglesMm:points!};
  }
  function draw() {
    const face=selected();
    remove.disabled=busy || !face || !previous(face);
    const ready=face && points && offsets.concat(angle).every(el=>el.validity.valid);
    attach.disabled=busy || !ready;
    canvas.hidden=!ready;
    metrics.hidden=!ready;
    empty.hidden=!!ready;
    if(!ready || !points) return;
    const size=meshBounds(points).getSize(new Vector3()).toArray().map(n=>Number(n.toFixed(2)));
    metrics.textContent=size.join(" × ")+" mm local · "+points.length/9+" triangles";
    preview(canvas,assignment(face),face);
  }
  const reset=onFileReselection(file,()=>void read());
  function choose() {
    generation++;
    reset();
    const face=selected(), stored=face && previous(face);
    message.textContent=face?"":"Register a vessel or exchanger and repair unresolved nozzles first.";
    file.disabled=!face;
    points=stored?.trianglesMm;
    input("source").value=stored?.source ?? "";
    input("revision").value=stored?.revision ?? "";
    angle.value=String(stored?.rotationDeg ?? 0);
    offsets.forEach((el,i)=>el.value=String(stored?.offsetMm[i] ?? 0));
    if(stored && stored.nodeId!==face?.nodeId)
      message.textContent="Reassigning the shell from N"+stored.nodeId+". Check the offset against the new face.";
    attach.textContent=stored?"Update GLB":"Attach GLB";
    draw();
  }
  async function read() {
    const f=file.files?.[0];
    if(!f) return choose();
    const token=++generation;
    points=undefined;
    message.textContent="Reading local geometry…";
    draw();
    try {
      if (f.size>maxEquipmentGlbBytes) throw Error("GLB exceeds 10 MiB.");
      const data=await f.arrayBuffer();
      if(token!==generation || !d.open) return;
      const parsed=readEquipmentGlb(data);
      meshBounds(parsed);
      points=parsed;
      message.textContent="";
    } catch(e) {
      if(token===generation) message.textContent=(e as Error).message;
    }
    if(token===generation && d.open) draw();
  }
  async function save(deleting:boolean) {
    const face=selected();
    if(!face || busy || (deleting ? remove.disabled : attach.disabled)) return;
    const next=items.filter(x=>x!==previous(face));
    if(!deleting) next.push(assignment(face));
    busy=true;
    generation++;
    get("form").inert=true;
    try {
      await apply(next,face.nodeId);
      d.close();
    } catch(e) {
      message.textContent=(e as Error).message;
      get("form").inert=false;
      busy=false;
    }
  }
  d.oncancel=e=>{if(busy)e.preventDefault();};
  d.onclose=()=>{generation++; d.remove();};
  get("form").onsubmit=e=>{e.preventDefault();void save(false);};
  get("[data-cancel]").onclick=()=>d.close();
  remove.onclick=()=>void save(true);
  faces.onchange=choose;
  for(const el of offsets.concat(angle)) el.oninput=draw;
  file.onchange=()=>void read();
  document.body.append(d);
  choose();
  d.showModal();
}
