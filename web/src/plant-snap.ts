import { Vector3 as V } from "three";
import { segments } from "./spatial.ts";
import type { ObstacleBox, PipingNetwork, SelectionTarget, Vec3 } from "./types.ts";

export type SnapBox = Pick<ObstacleBox,"min"|"max"|"name">;
type Segment = [Vec3,Vec3];
export type SnapMark = { point:Vec3; label:string; hover:boolean; guides:Segment[] };

// The viewer intersects the actual box. Use its nearest boundary plane even
// for a very thin obstacle, with a stable X/Y/Z tie break at an edge.
export function boxFace(box:SnapBox, hit:Vec3) {
  let nearest=Infinity, face="";
  for(let i=0;i<3;i++) for(const side of ["-","+"]) {
    const distance=Math.abs(hit[i]-(side==="-"?box.min:box.max)[i]);
    if(distance<nearest) {
      nearest=distance;
      face=side+"XYZ"[i];
    }
  }
  return face;
}

function faceOutline(box:SnapBox,axis:number,p:Vec3):Segment[] {
  const u=(axis+1)%3, v=(axis+2)%3;
  const corners=[box.min,box.max,box.max,box.min].map((bound,i)=>{
    const corner:Vec3=[...p];
    corner[u]=bound[u];
    corner[v]=(i<2?box.min:box.max)[v];
    return corner;
  });
  return corners.map((p,i)=>[p,corners[(i+1)%4]]);
}

export function snapPoint(net:PipingNetwork, ref:string, boxes:SnapBox[], guides?:Segment[]):Vec3 {
  const pos=(id:number)=>{
    const p=net.nodes.find(n=>n.id===id)?.position;
    if (!p?.every(Number.isFinite)) throw Error("Unknown station N"+id);
    return new V(...p);
  };
  const ends=(id:number)=>{
    const e=net.edges.find(e=>e.id===id);
    if(!e) throw Error("Unknown run E"+id);
    const a=pos(e.from), b=pos(e.to);
    guides?.push([a.toArray(),b.toArray()]);
    return [a,b] as const;
  };
  const input=ref.trim().toUpperCase();
  const node=/^N(\d+)$/.exec(input);
  if(node) return pos(+node[1]).toArray();
  const edge=/^E(\d+)(?:\s*[/, ]\s*E(\d+))?$/.exec(input);
  if(edge) {
    const [a,b]=ends(+edge[1]);
    if(!edge[2]) return a.lerp(b,.5).toArray();
    const [c,d]=ends(+edge[2]);
    if(b.clone().sub(a).normalize().cross(d.clone().sub(c).normalize()).length()<1e-9)
      throw Error("Parallel axes have no unique crossing.");
    const hit=segments(a,b,c,d);
    if(hit.distance>1e-8) throw Error("These centre lines do not intersect in 3D.");
    return hit.a.lerp(hit.b,.5).toArray();
  }
  const m=/^B(\d+)(?:\s*([+-])([XYZ]))?$/.exec(input);
  if(m && boxes[+m[1]-1]){
    const box=boxes[+m[1]-1], p=new V(...box.min).lerp(new V(...box.max),.5).toArray();
    if(m[2]) {
      const i="XYZ".indexOf(m[3]);
      p[i]=(m[2]==="+"?box.max:box.min)[i];
      if(guides) guides.push(...faceOutline(box,i,p));
    }
    return p;
  }
  throw Error("Enter N3, E7, E1/E2 or a listed box face.");
}

function snapKey(net:PipingNetwork, target:SelectionTarget, mode:string, hit?:Vec3) {
  if(!target) return "";
  if(mode==="crossing" && target.kind!=="edge") return "";
  if(mode==="face" && (target.kind!=="obstacle" || !hit)) return "";
  if(target.kind==="node") return "N"+target.id;
  if(target.kind==="edge") return "E"+target.id;
  const idx=net.obstacles.findIndex(b=>b.id===target.id);
  if(idx<0) return "";
  return "B"+(idx+1)+(mode==="face" && hit ? boxFace(net.obstacles[idx],hit) : "");
}

function snapLabel(key:string) {
  if(key.startsWith("N")) return "Node "+key;
  if(key.startsWith("E")) return (/^E\d+$/.test(key)?"Midpoint ":"Crossing ")+key;
  return (/[+-]/.test(key)?"Face ":"Centre ")+key;
}

// Use the viewer's existing hit test. Only the current reference is projected,
// even when the original model contains thousands of stations.
export function snapControl(host:HTMLElement, net:PipingNetwork, boxes:SnapBox[],
  set:(p:Vec3,axes:string)=>void, mark?:(target?:SnapMark)=>void) {
  const section=document.createElement("details");
  section.className="plant-snap";
  section.innerHTML=`<summary>Snap to geometry</summary>
    <small>Node N3 · midpoint E7 · crossing E1/E2<br>Untrimmed axes in 3D. Coordinates only.</small>
    <div><input type="text" placeholder="Target" aria-label="Snap target">
      <select aria-label="Snap axes"><option>XYZ</option><option>X</option><option>Y</option><option>Z</option><option>XY</option><option>XZ</option><option>YZ</option></select>
      <button type="button" class="btn btn-xs">Snap</button>
    </div><output></output>`;
  const ref=section.querySelector("input")!, out=section.querySelector("output")!;
  const axes=section.querySelector("select")!, submit=section.querySelector("button")!;
  const pick=document.createElement("button");
  pick.type="button";
  pick.className="btn btn-xs snap-pick";
  const mode=document.createElement("select");
  mode.setAttribute("aria-label","Pick mode");
  mode.add(new Option("Auto","auto"));
  if(boxes.length) mode.add(new Option("Box face","face"));
  mode.add(new Option("Crossing","crossing"));
  const hint=section.querySelector("small")!;
  const manualHint=hint.innerHTML;
  if(mark) {
    const row=document.createElement("div");
    row.className="snap-tools";
    row.append(mode,pick);
    hint.before(row);
  }
  let picking=false, hovering="", first="";
  const box=document.createElement("select");
  if(boxes.length) {
    box.setAttribute("aria-label","Box centre or face");
    box.add(new Option("Box centre or face…",""));
    boxes.forEach((b,i)=>{
      for(const side of ["","+X","-X","+Y","-Y","+Z","-Z"]) {
        const key="B"+(i+1)+side;
        box.add(new Option(key+" · "+b.name+(side?"":" · centre"),key));
      }
    });
    box.onchange=()=>{clear();ref.value=box.value;};
    ref.parentElement!.before(box);
  }
  const instructions=()=>{
    if(mode.value==="face") return "Pick a box face to use its centre.";
    if(mode.value==="crossing") return first ? first+" selected. Pick the second run." : "Pick the first of two intersecting runs.";
    return "Pick a node, run or box in the view.";
  };
  const setPicking=(active:boolean)=>{
    picking=active;
    first="";
    hovering="";
    pick.textContent=active?"Stop picking":"Pick in view";
    pick.setAttribute("aria-pressed",String(active));
    if(active) hint.textContent=instructions();
    else hint.innerHTML=manualHint;
  };
  const clearPreview=()=>{
    hovering="";
    out.textContent="";
    out.classList.remove("snap-error");
    mark?.();
  };
  const clear=()=>{
    if(picking || !pick.textContent) setPicking(false);
    if(hovering || out.textContent) clearPreview();
  };
  const show=(key:string, hover=false, firstRun=false)=>{
    try {
      const guides:Segment[]=[];
      const p=snapPoint(net,key,boxes,mark?guides:undefined);
      if(!hover) set(p,axes.value);
      const label=firstRun?"First run "+key:snapLabel(key);
      mark?.({point:p,label,hover,guides});
      out.classList.remove("snap-error");
      const heading=mark?label+" · "+axes.value+"\n":"Target · ";
      out.textContent=firstRun ? label : heading+p.map(v=>+v.toFixed(6)).join(", ")+" m";
      return true;
    } catch(e) {
      mark?.();
      out.classList.add("snap-error");
      out.textContent=e instanceof Error?e.message:String(e);
      return false;
    }
  };
  const snap=()=>{clear();show(ref.value.trim().toUpperCase());};
  pick.onclick=()=>{setPicking(!picking);clearPreview();};
  mode.onchange=()=>{setPicking(picking);clearPreview();};
  ref.oninput=()=>{clear();box.value="";};
  axes.onchange=clearPreview;
  ref.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();snap();}};
  submit.onclick=snap;
  section.ontoggle=()=>{if(!section.open) clear();};
  clear();
  host.append(section);
  return {
    section,clear,
    get filter(): "obstacle"|"edge"|undefined {
      if(!picking || !section.open) return;
      if(mode.value==="face") return "obstacle";
      if(mode.value==="crossing") return "edge";
    },
    hover(target:SelectionTarget, hit?:Vec3) {
      if(!picking || !section.open) return;
      const key=snapKey(net,target,mode.value,hit);
      if(key===hovering) return;
      hovering=key;
      if(first && (!key || key===first)) show(first,true,true);
      else if(key) show(first?first+"/"+key:key,true,mode.value==="crossing" && !first);
      else clearPreview();
    },
    pick(target:SelectionTarget, hit?:Vec3) {
      if(!picking || !section.open) return false;
      const key=snapKey(net,target,mode.value,hit);
      if(!key || key===first) {
        clearPreview();
        out.classList.add("snap-error");
        out.textContent=key?"Pick a different run.":"No target here. "+instructions();
      } else if(mode.value==="crossing" && !first) {
        if(show(key,true,true)) {
          first=key;
          hint.textContent=instructions();
        }
      } else {
        const reference=first?first+"/"+key:key;
        if(show(reference)) {
          ref.value=reference;
          box.value=reference.startsWith("B")?reference:"";
          setPicking(false);
        }
      }
      return true;
    }
  };
}
