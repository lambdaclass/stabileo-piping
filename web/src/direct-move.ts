import { snapControl } from "./plant-snap.ts";
import { Camera, Raycaster, Vector2, Vector3, Vector4 } from "three";
import { isArcPiece } from "./stress-data.ts";
import type { RouteRack } from "./bypass-rack.ts";
import { clearanceTrials, clearSearch } from "./direct-move-search.ts";
import { moveClearance } from "./move-clearance.ts";
import { previewRunMove, runMoveLock } from "./direct-move-run.ts";
import { DEFAULT_CONSTRAINTS, type PipingNetwork, type SelectionTarget, type Vec3 } from "./types.ts";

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

function showClearance(panel: HTMLElement, candidate: PipingNetwork, moving: Set<number>, rack?:RouteRack) {
  const {conflicts,warnings} = moveClearance(candidate,moving,rack);
  const heading = document.createElement("strong");
  heading.textContent = conflicts.length ? `${conflicts.length} potential clash${conflicts.length===1?"":"es"}` :
    warnings.length ? "Incomplete clearance check" : "No clash found";
  panel.append(heading);
  for (const message of [...conflicts.map(c=>c.message),...warnings]) {
    const row = document.createElement("div");
    row.textContent = message;
    panel.append(row);
  }
  const scope = document.createElement("div");
  const steel = rack ? `${rack.name} · ${rack.boxes.length} rack profile boxes` : "Rack excluded";
  scope.textContent = `Pipes and obstacles · ${DEFAULT_CONSTRAINTS.minClearanceM*1000} mm at destination. ${steel}.`;
  panel.append(scope);
  panel.hidden = false;
  const issue = !!(conflicts.length || warnings.length);
  panel.classList.toggle("has-issue",issue);
  return {issue,clashes:new Set(conflicts.flatMap(c=>c.ids))};
}

// The draft exists only in this overlay. Applying it goes through the ordinary
// model editing pipeline, including history, invalidation and solve errors.
export class DirectMove {
  private readonly host = document.createElement("div");
  private readonly trigger = document.getElementById("btn-move-node")!;
  private render?: () => void;
  private refreshRack?: () => void;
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
    this.refreshRack = undefined;
  }

  draw() { this.render?.(); }
  rackChanged() { this.refreshRack?.(); }

  edit(current:()=>PipingNetwork, selection:SelectionTarget, onOpen:()=>void, apply:(network:PipingNetwork)=>void, group?:ReadonlySet<number>, readRack?:()=>RouteRack|undefined) {
    const net = current();
    const nodes = new Map(net.nodes.map(n=>[n.id,n]));
    const grouped = group ? net.edges.filter(e=>group.has(e.id)) : undefined;
    if (group && (!grouped?.length || grouped.length!==group.size))
      return "Select existing pipes before moving a group.";
    const edge = grouped?.[0] ?? (selection?.kind==="edge" ? net.edges.find(e=>e.id===selection.id) : undefined);
    const id = !group && selection?.kind==="node" ? selection.id : edge?.to;
    if (id==null || !nodes.has(id) || (edge && edge.kind.kind!=="pipe")) return "Select a node or a straight pipe first.";
    const options = edge ? [edge.to,edge.from] : [id];
    const connected = (node:number) => net.edges.filter(e=>e.from===node || e.to===node);
    const editable = (node:number) => connected(node).every(e=>e.kind.kind==="pipe" && !isArcPiece(net,e.id));
    const initial = group ? id : options.find(editable);
    if (initial==null) return "Pick a station away from equipment, valves and imported bend arcs.";
    onOpen();
    this.close();
    const snapshot = JSON.stringify(net);
    this.host.hidden = false;
    this.trigger.setAttribute("aria-pressed","true");
    const panel = document.createElement("form");
    panel.className = "move-draft";
    panel.innerHTML = `<header><b>Move point</b><select aria-label="Moving node"></select></header>
      <label class="move-whole">Whole run<input type="checkbox" style="width:auto;appearance:auto"></label>
      <small class="move-units"></small>
      <div class="move-coords">${axes.map(a=>`<label>${a}<input type="number" step="any" required aria-label="Move ${a} (m)"></label>`).join("")}</div>
      <label class="move-length">Run length (m)<input type="number" min="0.000001" step="any"></label>
      <label class="move-gap" title="Clearance on each side of the guide or stop">Gap (mm)<input type="number" min="0" step="any"></label>
      <div class="move-connections"></div>
      <small class="move-note" role="status"></small>
      <div class="move-clearance" role="status" hidden></div>
      <section class="move-search" hidden></section>
      <label class="move-consent" hidden><input type="checkbox"><span></span></label>
      <footer><button type="button" class="btn btn-xs">Cancel</button><button type="submit" class="btn btn-xs btn-primary">Apply &amp; solve</button></footer>`;
    const choose = panel.querySelector("select")!;
    const whole = panel.querySelector<HTMLInputElement>(".move-whole input")!;
    whole.parentElement!.hidden = !edge || !!group;
    whole.checked = !!group;
    const clearance = panel.querySelector<HTMLElement>(".move-clearance")!;
    const consent = panel.querySelector<HTMLElement>(".move-consent")!;
    const accept = consent.querySelector("input")!;
    const changes = panel.querySelector<HTMLElement>(".move-connections")!;
    const units = panel.querySelector<HTMLElement>(".move-units")!;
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
    let search: ReturnType<typeof clearSearch> | undefined;
    const reset = () => {
      search?.(false);
      const node = nodes.get(Number(choose.value))!;
      const runs = grouped ?? (whole.checked && edge ? [edge] : []);
      const run = runs[0];
      const ids = new Set(runs.map(e=>e.id));
      const lock = run && runMoveLock(net,ids);
      choose.hidden = !!run;
      panel.querySelector("b")!.textContent = group ? `Move group · ${runs.length} pipe${runs.length===1?"":"s"}` :
        run ? `Move E${run.id} · N${run.from} – N${run.to}` : "Move point";
      units.textContent = run ? "Offset along global axes · m" : "Global coordinates · m";
      const moving = new Set(run ? runs.flatMap(e=>[e.from,e.to]) : [node.id]);
      const edges = net.edges.filter(e=>moving.has(e.from) || moving.has(e.to));
      const pos = (id:number)=>nodes.get(id)!.position;
      // Shared nodes contribute once, regardless of the order of selection.
      const midpoint = run && [0,1,2].map(i=>[...moving].reduce((sum,id)=>sum+pos(id)[i]/moving.size,0)) as Vec3;
      const fixed = edge && !run ? pos(edge.to===node.id?edge.from:edge.to) : undefined;
      const dir = fixed && new Vector3(...node.position).sub(new Vector3(...fixed)).normalize();
      length.parentElement!.hidden = length.disabled = !fixed;
      length.required = !!fixed;
      const hasGap = !run && (node.support.kind==="guide" || node.support.kind==="lineStop");
      gap.parentElement!.hidden = gap.disabled = !hasGap;
      gap.required = hasGap;
      const originalGap = "clearanceM" in node.support ? (node.support.clearanceM??0)*1000 : 0;
      gap.value = String(originalGap);
      inputs.forEach((input,i)=>{
        input.setAttribute("aria-label", (run ? "Offset " : "Move ")+axes[i]+" (m)");
        input.value = String(run ? 0 : node.position[i]);
        input.disabled = !!lock;
      });
      const xyz = () => inputs.map(input=>input.valueAsNumber) as Vec3;
      const shifted = (p:Vec3,offset:Vec3) => p.map((x,i)=>x+offset[i]) as Vec3;
      const pivot = (value:Vec3) => midpoint ? shifted(midpoint,value) : value;
      const draftPos = (id:number,value:Vec3) => !moving.has(id) ? pos(id) : run ? shifted(pos(id),value) : value;
      const links = edges.map(e=>{
        const selected = ids.has(e.id);
        const l = line(selected ? "#69f1fd" : "#ffd277",!selected);
        if (selected) {
          l.setAttribute("stroke-width","5");
          l.setAttribute("stroke-linecap","round");
        }
        l.dataset.edge = String(e.id);
        return l;
      });
      changes.replaceChildren();
      const adjacent = run ? edges.filter(e=>!ids.has(e.id)).map(e=>{
        const row = document.createElement("div");
        changes.append(row);
        return {e,row,original:distance(pos(e.from),pos(e.to))};
      }) : [];
      const arms = colors.map(color=>line(color));
      svg.replaceChildren(...links,...arms);
      this.render = () => {
        const value = xyz(), draft = pivot(value);
        const w = this.host.clientWidth, h = this.host.clientHeight;
        const camera = this.camera();
        const clip = (p:Vec3) => new Vector4(...p,1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
        const screen = (v:Vector4) => new Vector2((v.x/v.w+1)*w/2,(1-v.y/v.w)*h/2);
        const point = clip(draft);
        if (lock || !draft.every(Number.isFinite) || !(point.w>0 && Math.abs(point.z)<=point.w)) {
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
        edges.forEach((e,i)=>{
          const visible = clipDraftLink(clip(draftPos(e.from,value)),clip(draftPos(e.to,value)));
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
      // Cache placed profile boxes for pointer events. Any file, visibility or
      // placement change rebuilds the boxes and cancels the prior confirmation.
      let rack:RouteRack|undefined, rackIssue="";
      const refresh = (fromLength=false, keepConsent=false) => {
        if (!keepConsent) {
          accept.checked=false;
          search?.(false);
        }
        clearance.hidden=consent.hidden=true;
        clearance.replaceChildren();
        const value = xyz();
        const valid = value.every(Number.isFinite);
        if (fixed && !fromLength) length.value = valid ? String(+distance(value,fixed).toFixed(8)) : "";
        let problem = lock || rackIssue || (!valid ? "Enter all three coordinates." :
          hasGap && !(gap.valueAsNumber>=0) ? "Enter a non-negative gap." :
          fixed && !(length.valueAsNumber>0) ? "Enter a positive length." : "");
        let candidate: PipingNetwork | undefined;
        const snap = "Drag axes in 10 mm steps (Shift 1 mm). Preview only.";
        if (run) {
          let clashes = new Set<number>();
          if (!problem && value.some(v=>v!==0)) {
            try {
              candidate = previewRunMove(net,ids,value);
              const check = showClearance(clearance,candidate,moving,rack);
              clashes = check.clashes;
              if (!keepConsent && clashes.size) search?.(true);
              consent.hidden = !check.issue && !(group && adjacent.length);
              consent.querySelector("span")!.textContent = check.issue ?
                "Apply with open clearance checks" : "Accept changes to adjacent pipes";
            } catch (error) {
              problem = error instanceof Error ? error.message : String(error);
            }
          }
          for (const {e,row,original} of adjacent) {
            const next = distance(draftPos(e.from,value),draftPos(e.to,value));
            row.textContent = valid && !lock ? `E${e.id} · ${original.toFixed(3)} → ${next.toFixed(3)} m` : "";
          }
          links.forEach((l,i)=>l.setAttribute("stroke",problem || clashes.has(edges[i].id) ? "#ff7468" : ids.has(edges[i].id) ? "#69f1fd" : "#ffd277"));
          const summary = group ? moving.size+" points" : "Run length "+distance(pos(run.from),pos(run.to)).toFixed(3)+" m";
          const impact = adjacent.length ? `Applying also moves the connected ends of ${adjacent.length} adjacent run${adjacent.length===1?"":"s"}.` : "No adjacent runs.";
          note.textContent = problem || `${summary} · ${impact} ${snap}`;
          submit.disabled = !!problem || !candidate || (!consent.hidden && !accept.checked);
        } else {
          if (!problem && net.nodes.some(n=>n.id!==node.id && distance(n.position,value)<1e-6))
            problem = "Move would merge distinct stations.";
          if (!problem && edges.some(e=>distance(pos(e.from===node.id?e.to:e.from),value)<1e-6))
            problem = "Move would collapse a connected run.";
          note.textContent = problem || edges.length+" connected · "+snap;
          submit.disabled = !!problem || (distance(value,node.position)===0 && gap.valueAsNumber===originalGap);
        }
        note.style.color = problem ? "var(--warn)" : "";
        this.draw();
        return candidate;
      };
      panel.querySelector(".plant-snap")?.remove();
      const snap=snapControl(panel,net,net.obstacles,(point,dims)=>{
        inputs.forEach((input,i)=>{
          if(dims.includes(axes[i])) input.value=String(point[i]-(midpoint?midpoint[i]:0));
        });
        refresh();
      });
      changes.before(snap);
      snap.hidden=!!lock;
      const unchanged=()=>current()===net && JSON.stringify(net)===snapshot;
      search=clearSearch(panel.querySelector(".move-search")!,{
        trials:(direction,step,travel)=>clearanceTrials(net,ids,xyz(),rack,direction,step,travel),
        draft:xyz,
        current:unchanged,
        busy:active=>{
          accept.checked=false;
          accept.disabled=active;
          submit.disabled=true;
        },
        preview:offset=>{
          inputs.forEach((input,i)=>input.value=String(offset[i]));
          refresh();
        }
      });
      inputs.forEach(input=>{ input.oninput = ()=>refresh(); });
      gap.oninput = ()=>refresh();
      accept.onchange = ()=>refresh(false,true);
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
          const initial = xyz();
          const start = new Vector3(...pivot(initial));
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
            inputs[i].value = String(+(initial[i]+Math.round((t-zero)/snap)*snap).toFixed(10));
            refresh();
          };
          handle.onlostpointercapture = ()=>{ handle.onpointermove = null; };
        };
      });
      panel.onsubmit = event => {
        event.preventDefault();
        if (submit.disabled || !this.active || !panel.isConnected) return;
        if (!unchanged()) {
          note.textContent = "Model changed. Reopen Move.";
          submit.disabled = true;
          return;
        }
        const candidate = refresh(false,true);
        if (submit.disabled) return;
        const network = candidate ?? structuredClone(net);
        if (!run) {
          const edited = network.nodes.find(n=>n.id===node.id)!;
          edited.position = xyz();
          if (hasGap && (edited.support.kind==="guide" || edited.support.kind==="lineStop"))
            edited.support.clearanceM = gap.valueAsNumber/1000;
        }
        this.close();
        apply(network);
      };
      this.refreshRack = ()=>{
        rack=undefined;
        rackIssue="";
        if (run) {
          try { rack=readRack?.(); }
          catch (e) { rackIssue=String(e); }
        }
        refresh();
      };
      this.refreshRack();
    };
    whole.onchange = choose.onchange = reset;
    reset();
  }
}
