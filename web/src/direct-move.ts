import { Camera, Raycaster, Vector2, Vector3, Vector4 } from "three";
import { isArcPiece } from "./stress-data.ts";
import type { PipingNetwork, PipingNode, SelectionTarget, Vec3 } from "./types.ts";

const axes = ["X","Y","Z"];
const colors = ["#ff7468","#64e4a6","#71bdff"];
const basis = axes.map((_,i)=>new Vector3().setComponent(i,1));
const distance = (a: Vec3,b: Vec3) => Math.hypot(...a.map((v,i)=>v-b[i]));

// Below this angle a pixel can represent over ten times the normal travel.
// Use the same cutoff for showing the handle and accepting a drag.
const minSinSquared = .01;

// Clip the preview before perspective division. A neighbour can be behind
// the camera even if the edited point is visible.
export function clipDraftLink(a:Vector4, b:Vector4): [Vector4,Vector4] | undefined {
  let lo=0, hi=1;
  for (const axis of ["x","y","z"] as const) for (const sign of [-1,1]) {
    const from=a.w+sign*a[axis], to=b.w+sign*b[axis];
    if (from<0 && to<0) return;
    if (from<0) lo=Math.max(lo,from/(from-to));
    if (to<0) hi=Math.min(hi,from/(from-to));
    if (lo>hi) return;
  }
  return [a.clone().lerp(b,lo),a.clone().lerp(b,hi)];
}

function line(color: string, dashed=false) {
  const item = document.createElementNS("http://www.w3.org/2000/svg","line");
  item.setAttribute("stroke",color);
  item.setAttribute("stroke-width",dashed?"2":"3");
  if (dashed) item.setAttribute("stroke-dasharray","6 4");
  return item;
}

// The draft exists only in this overlay. Applying it goes through the ordinary
// model editing pipeline, including history, invalidation and solve errors.
export class DirectMove {
  private readonly host = document.createElement("div");
  private readonly trigger = document.getElementById("btn-move-node")!;
  private render?: () => void;
  get active() { return !this.host.hidden; }

  private readonly camera: () => Camera;
  constructor(stage: HTMLElement, camera: () => Camera) {
    this.camera = camera;
    this.host.className = "move-overlay";
    this.host.hidden = true;
    stage.append(this.host);
  }

  close() {
    this.host.hidden = true;
    this.host.replaceChildren();
    this.trigger.setAttribute("aria-pressed","false");
    this.render = undefined;
  }

  draw() { this.render?.(); }

  edit(net:PipingNetwork, selection:SelectionTarget, onOpen:()=>void, apply:(node:PipingNode,xyz:Vec3,gap?:number)=>void) {
    const nodes = new Map(net.nodes.map(n=>[n.id,n]));
    const edge = selection?.kind==="edge" ? net.edges.find(e=>e.id===selection.id) : undefined;
    const id = selection?.kind==="node" ? selection.id : edge?.to;
    if (id==null || !nodes.has(id) || (edge && edge.kind.kind!=="pipe")) return "Select a node or a straight pipe first.";
    const options = edge ? [edge.to,edge.from] : [id];
    const connected = (node:number) => net.edges.filter(e=>e.from===node || e.to===node);
    const editable = (node:number) => connected(node).every(e=>e.kind.kind==="pipe" && !isArcPiece(net,e.id));
    const initial = options.find(editable);
    if (initial==null) return "Pick a station away from equipment, valves and imported bend arcs.";
    onOpen();
    this.close();
    this.host.hidden = false;
    this.trigger.setAttribute("aria-pressed","true");
    const panel = document.createElement("form");
    panel.className = "move-draft";
    panel.innerHTML = `<header><b>Move point</b><select aria-label="Moving node"></select></header>
      <small>Global coordinates · m</small>
      <div class="move-coords">${axes.map(a=>`<label>${a}<input type="number" step="any" required aria-label="Move ${a} (m)"></label>`).join("")}</div>
      <label class="move-length">Run length (m)<input type="number" min="0.000001" step="any"></label>
      <label class="move-gap" title="Clearance on each side of the guide or stop">Gap (mm)<input type="number" min="0" step="any"></label>
      <small class="move-note" role="status"></small>
      <footer><button type="button" class="btn btn-xs">Cancel</button><button type="submit" class="btn btn-xs btn-primary">Apply &amp; solve</button></footer>`;
    const choose = panel.querySelector("select")!;
    for (const n of options) {
      const option = new Option("N"+n+(edge?(edge.to===n?" · To":" · From"):""),String(n));
      option.disabled = !editable(n);
      choose.add(option);
    }
    choose.value = String(initial);
    const inputs = Array.from(panel.querySelectorAll<HTMLInputElement>(".move-coords input"));
    const length = panel.querySelector<HTMLInputElement>(".move-length input")!;
    const gap = panel.querySelector<HTMLInputElement>(".move-gap input")!;
    const note = panel.querySelector<HTMLElement>(".move-note")!;
    const submit = panel.querySelector<HTMLButtonElement>("[type=submit]")!;
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    this.host.append(svg,panel);
    panel.querySelector<HTMLButtonElement>("[type=button]")!.onclick = ()=>this.close();
    const handles = axes.map((axis,i)=>{
      const handle = document.createElement("button");
      handle.textContent = axis;
      handle.type = "button";
      handle.className = "move-handle";
      handle.style.color = colors[i];
      handle.title = "Drag along "+axis+" · 10 mm snap · Shift for 1 mm";
      handle.setAttribute("aria-label","Drag "+axis);
      this.host.append(handle);
      return handle;
    });
    const reset = () => {
      const node = nodes.get(Number(choose.value))!;
      const edges = connected(node.id);
      const neighbours = edges.map(e=>nodes.get(e.from===node.id?e.to:e.from)!.position);
      const fixed = edge ? nodes.get(edge.to===node.id?edge.from:edge.to)!.position : undefined;
      const dir = fixed && new Vector3(...node.position).sub(new Vector3(...fixed)).normalize();
      length.parentElement!.hidden = !fixed;
      length.required = !!fixed;
      const hasGap = node.support.kind==="guide" || node.support.kind==="lineStop";
      gap.parentElement!.hidden = !hasGap;
      gap.required = hasGap;
      const originalGap = "clearanceM" in node.support ? (node.support.clearanceM??0)*1000 : 0;
      gap.value = String(originalGap);
      inputs.forEach((input,i)=>{ input.value = String(node.position[i]); });
      const xyz = () => inputs.map(input=>input.valueAsNumber) as Vec3;
      const links = neighbours.map(()=>line("#ffd277",true));
      const arms = colors.map(color=>line(color));
      svg.replaceChildren(...links,...arms);
      this.render = () => {
        const draft = xyz();
        const w = this.host.clientWidth, h = this.host.clientHeight;
        const camera = this.camera();
        const clip = (p:Vec3) => new Vector4(...p,1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
        const screen = (v:Vector4) => new Vector2((v.x/v.w+1)*w/2,(1-v.y/v.w)*h/2);
        const point = clip(draft);
        if (!draft.every(Number.isFinite) || !(point.w>0 && Math.abs(point.z)<=point.w)) {
          svg.style.visibility="hidden";
          handles.forEach(handle=>handle.hidden=true);
          return;
        }
        svg.style.visibility="visible";
        const center = screen(point);
        const segment = (l: SVGLineElement, start:Vector2, end:Vector2) => {
          l.setAttribute("x1",String(start.x)); l.setAttribute("y1",String(start.y));
          l.setAttribute("x2",String(end.x)); l.setAttribute("y2",String(end.y));
        };
        neighbours.forEach((p,i)=>{
          const visible = clipDraftLink(point,clip(p));
          links[i].style.display = visible ? "" : "none";
          if (visible) segment(links[i],screen(visible[0]),screen(visible[1]));
        });
        const ray = new Raycaster();
        ray.setFromCamera(new Vector2(point.x/point.w,point.y/point.w),camera);
        handles.forEach((handle,i)=>{
          const dot = ray.ray.direction.dot(basis[i]);
          handle.hidden = 1-dot*dot < minSinSquared;
          arms[i].style.display = handle.hidden ? "none" : "";
          if (handle.hidden) return;
          // Project the derivative at the station without stepping past the eye.
          const v = new Vector4(...basis[i].toArray(),0).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
          const axis = new Vector2((v.x*point.w-point.x*v.w)*w, (point.y*v.w-v.y*point.w)*h);
          const end = axis.normalize().multiplyScalar(74).add(center);
          segment(arms[i],center,end);
          handle.style.transform = "translate("+end.x+"px,"+end.y+"px)";
        });
        panel.classList.toggle("at-left",center.x>w-350 && w>610);
      };
      const refresh = (fromLength=false) => {
        const value = xyz();
        const valid = value.every(Number.isFinite);
        if (fixed && !fromLength) length.value = valid ? String(+distance(value,fixed).toFixed(8)) : "";
        const problem = !valid ? "Enter all three coordinates." :
          hasGap && !(gap.valueAsNumber>=0) ? "Enter a non-negative gap." :
          fixed && !(length.valueAsNumber>0) ? "Enter a positive length." :
          neighbours.some(p=>distance(p,value)<1e-6) ? "Move would collapse a connected run." : "";
        note.textContent = problem || edges.length+" connected · Drag axes in 10 mm steps (Shift 1 mm). Preview only.";
        submit.disabled = !!problem || (distance(value,node.position)===0 && gap.valueAsNumber===originalGap);
        this.draw();
      };
      inputs.forEach(input=>{ input.oninput = ()=>refresh(); });
      gap.oninput = ()=>refresh();
      length.oninput = () => {
        if (fixed && dir && length.valueAsNumber>0) {
          const pos = new Vector3(...fixed).addScaledVector(dir,length.valueAsNumber);
          inputs.forEach((input,i)=>input.value=String(+pos.getComponent(i).toFixed(10)));
        }
        refresh(true);
      };
      handles.forEach((handle,i)=>{
        handle.onpointerdown = e => {
          if (e.button!==0 || handle.hidden) return;
          e.preventDefault();
          const start = new Vector3(...xyz());
          const camera = this.camera().clone();
          const rect = this.host.getBoundingClientRect();
          const axis = basis[i];
          // The button is offset from the station. Track the cursor delta at
          // the projected station, so pressing the button cannot move the point.
          const anchor = start.clone().project(camera);
          // Closest point on the global axis to the cursor ray (also in perspective).
          const offset = (event:PointerEvent) => {
            const ray = new Raycaster();
            ray.setFromCamera(new Vector2(anchor.x+2*(event.clientX-e.clientX)/rect.width,anchor.y-2*(event.clientY-e.clientY)/rect.height),camera);
            const {origin,direction} = ray.ray;
            const dot = direction.dot(axis);
            if (1-dot*dot < minSinSquared) return undefined;
            const v = origin.sub(start);
            return (v.dot(axis)-dot*v.dot(direction))/(1-dot*dot);
          };
          const zero = offset(e);
          if (zero==null) return;
          handle.setPointerCapture(e.pointerId);
          handle.onpointermove = ev => {
            if (!handle.hasPointerCapture(ev.pointerId)) return;
            const t = offset(ev);
            if (t==null) return;
            const snap = ev.shiftKey ? .001 : .01;
            inputs[i].value = String(+(start.getComponent(i)+Math.round((t-zero)/snap)*snap).toFixed(10));
            refresh();
          };
          handle.onlostpointercapture = ()=>{ handle.onpointermove = null; };
        };
      });
      panel.onsubmit = event => {
        event.preventDefault();
        if (submit.disabled || !this.active) return;
        const value = xyz();
        this.close();
        apply(node,value,hasGap ? gap.valueAsNumber/1000 : undefined);
      };
      refresh();
    };
    choose.onchange = reset;
    reset();
  }
}
