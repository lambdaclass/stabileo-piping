import { Camera, Raycaster, Vector2, Vector3 } from "three";
import { isArcPiece } from "./stress-data.ts";
import type { PipingNetwork, PipingNode, SelectionTarget, Vec3 } from "./types.ts";

const axes = ["X","Y","Z"];
const colors = ["#ff7468","#64e4a6","#71bdff"];
const basis = axes.map((_,i)=>new Vector3().setComponent(i,1));
const distance = (a: Vec3,b: Vec3) => Math.hypot(...a.map((v,i)=>v-b[i]));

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

  constructor(stage: HTMLElement, private camera:()=>Camera) {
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

  edit(net:PipingNetwork, selection:SelectionTarget, apply:(node:PipingNode,xyz:Vec3,gap?:number)=>void) {
    const nodes = new Map(net.nodes.map(n=>[n.id,n]));
    const edge = selection?.kind==="edge" ? net.edges.find(e=>e.id===selection.id) : undefined;
    const id = selection?.kind==="node" ? selection.id : edge?.to;
    if (id==null || !nodes.has(id) || (edge && edge.kind.kind!=="pipe")) return "Select a node or a straight pipe first.";
    const options = edge ? [edge.to,edge.from] : [id];
    const connected = (node:number) => net.edges.filter(e=>e.from===node || e.to===node);
    const editable = (node:number) => connected(node).every(e=>e.kind.kind==="pipe" && !isArcPiece(net,e.id));
    const initial = options.find(editable);
    if (initial==null) return "Pick a station away from equipment, valves and imported bend arcs.";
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
        if (!draft.every(Number.isFinite)) { svg.style.visibility="hidden"; handles.forEach(h=>h.hidden=true); return; }
        svg.style.visibility="visible";
        const w = this.host.clientWidth, h = this.host.clientHeight;
        const camera = this.camera();
        const project = (v:Vector3) => {
          v.project(camera);
          return new Vector2((v.x+1)*w/2,(1-v.y)*h/2);
        };
        const center = project(new Vector3(...draft));
        const segment = (l: SVGLineElement, end:Vector2) => {
          l.setAttribute("x1",String(center.x)); l.setAttribute("y1",String(center.y));
          l.setAttribute("x2",String(end.x)); l.setAttribute("y2",String(end.y));
        };
        neighbours.forEach((p,i)=>segment(links[i],project(new Vector3(...p))));
        handles.forEach((handle,i)=>{
          const axis = project(new Vector3(...draft).addScaledVector(basis[i],.01)).sub(center);
          handle.hidden = axis.lengthSq()<1e-10;
          const end = axis.normalize().multiplyScalar(74).add(center);
          segment(arms[i],end);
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
          if (e.button!==0) return;
          e.preventDefault();
          const start = new Vector3(...xyz());
          const camera = this.camera().clone();
          const rect = this.host.getBoundingClientRect();
          const axis = basis[i];
          // Closest point on the global axis to the cursor ray (also in perspective).
          const offset = (event:PointerEvent) => {
            const ray = new Raycaster();
            ray.setFromCamera(new Vector2(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height),camera);
            const {origin,direction} = ray.ray;
            const dot = direction.dot(axis);
            if (1-dot*dot < 1e-6) return undefined;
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
