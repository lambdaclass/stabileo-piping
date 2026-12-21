import { Vector3 as V } from "three";
import { segments } from "./spatial.ts";
import type { ObstacleBox, PipingNetwork, Vec3 } from "./types.ts";

export type SnapBox = Pick<ObstacleBox,"min"|"max"|"name">;
export function snapPoint(net:PipingNetwork, ref:string, boxes:SnapBox[]):Vec3 {
  const pos=(id:number)=>{
    const p=net.nodes.find(n=>n.id===id)?.position;
    if (!p?.every(Number.isFinite)) throw Error("Unknown station N"+id);
    return new V(...p);
  };
  const ends=(id:number)=>{
    const e=net.edges.find(e=>e.id===id);
    if(!e) throw Error("Unknown run E"+id);
    return [pos(e.from),pos(e.to)] as const;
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
    }
    return p;
  }
  throw Error("Enter N3, E7, E1/E2 or a listed box face.");
}

// Read a target by ID without populating the DOM with every pipe in a plant.
export function snapControl(host:HTMLElement, net:PipingNetwork, boxes:SnapBox[], set:(p:Vec3,axes:string)=>void) {
  const section=document.createElement("details");
  section.className="plant-snap";
  section.innerHTML='<summary>Snap to geometry</summary><small>Node N3 · midpoint E7 · crossing E1/E2<br>Untrimmed axes in 3D. Coordinates only.</small><div><input type="text" placeholder="Target" aria-label="Snap target"><select aria-label="Snap axes"><option>XYZ</option><option>X</option><option>Y</option><option>Z</option><option>XY</option><option>XZ</option><option>YZ</option></select><button type="button" class="btn btn-xs">Snap</button></div><output></output>';
  const ref=section.querySelector("input")!, out=section.querySelector("output")!;
  const axes=section.querySelector("select")!;
  if(boxes.length) {
    const box=document.createElement("select");
    box.setAttribute("aria-label","Box centre or face");
    box.add(new Option("Box centre or face…",""));
    boxes.forEach((b,i)=>{
      for(const side of ["","+X","-X","+Y","-Y","+Z","-Z"]) {
        const key="B"+(i+1)+side;
        box.add(new Option(key+" · "+b.name+(side?"":" · centre"),key));
      }
    });
    box.onchange=()=>{ref.value=box.value;};
    section.querySelector("div")!.before(box);
  }
  const snap=()=>{
    try{
      const p=snapPoint(net,ref.value,boxes);
      set(p,axes.value);
      out.textContent="Target · "+p.map(v=>+v.toFixed(6)).join(", ")+" m";
    }catch(e){out.textContent=String(e);}
  };
  ref.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();snap();}};
  section.querySelector("button")!.onclick=snap;
  host.append(section);
  return section;
}
