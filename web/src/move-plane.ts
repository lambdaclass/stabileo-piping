import { Vector3 } from "three";
import { workPlane, setLocalCoordinate, toLocal, type WorkPlane } from "./work-plane.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

const plant = ["X","Y","Z"];
const local = ["U","V","N"];
const bad = (): Vec3 => [NaN,NaN,NaN];
const valid = (v:Vec3) => v.every(Number.isFinite);
const compact = (x:number) => Math.abs(x)<1e-12 ? 0 : Number(x.toPrecision(12));
const display = (v:Vec3) => v.map(x=>+x.toFixed(6)).join(" / ");

// Frames live in the Move draft. All downstream geometry and proof checks
// read plant coordinates. A displayed projection never becomes a new input
// just because a user switches from one set of axes to another.
export function movePlane(panel:HTMLElement, net:PipingNetwork, inputs:HTMLInputElement[],
    handles:HTMLButtonElement[], units:HTMLElement) {
  const d=document.createElement("details");
  d.className="move-plane";
  d.innerHTML=`<summary>Work plane · plant XYZ</summary>
    <div><label>Origin<select name="plane-origin"></select></label>
    <label>+U point<select name="plane-u"></select></label>
    <label>+V side<select name="plane-v"></select></label></div>
    <div><button type="button" class="btn btn-xs" data-plane-use>Use plane</button>
    <button type="button" class="btn btn-xs" data-plane-clear>Plant XYZ</button></div>
    <small role="alert"></small><small class="plane-frame"></small>`;
  units.before(d);
  const readout=document.createElement("small");
  readout.className="plane-world";
  panel.querySelector(".move-coords")!.after(readout);
  const summary=d.querySelector("summary")!, error=d.querySelector<HTMLElement>("[role=alert]")!;
  const hint=d.querySelector<HTMLElement>(".plane-frame")!;
  const use=d.querySelector<HTMLButtonElement>("[data-plane-use]")!;
  const clear=d.querySelector<HTMLButtonElement>("[data-plane-clear]")!;
  const selects=Array.from(d.querySelectorAll("select"));
  const nodes=new Map(net.nodes.map(n=>[n.id,n]));
  // active is frozen at the original three nodes. For a vector only, frame has a zero origin.
  let frame:WorkPlane|undefined;
  let reference="";
  let active:WorkPlane|undefined;
  let offset=false;
  let refresh=()=>{};
  let initial:Vec3=[0,0,0];
  let shown:Vec3=[0,0,0];
  const axes=()=>frame ? [frame.u,frame.v,frame.n].map(v=>new Vector3(...v)) :
    plant.map((_,i)=>new Vector3().setComponent(i,1));
  const fields=()=>inputs.map(el=>el.valueAsNumber) as Vec3;
  const world=():Vec3=>{
    const v=fields();
    if (!frame || !valid(v)) return v;
    let result=initial;
    try {
      for (const i of [0,1,2] as const) if (v[i]!==shown[i]) result=setLocalCoordinate(frame,result,i,v[i]);
      return [...result];
    } catch { return bad(); }
  };
  function write(value:Vec3) {
    initial=[...value];
    shown=frame ? toLocal(frame,value).map(compact) as Vec3 : [...value];
    inputs.forEach((el,i)=>el.value=String(shown[i]));
  }
  function labels() {
    const names=frame ? local : plant;
    summary.textContent=frame ? "Work plane · "+reference : "Work plane · plant XYZ";
    units.textContent=frame ? (offset ? "Offset in UVN · m" : "Local coordinates · m") :
      (offset ? "Offset along global axes · m" : "Global coordinates · m");
    inputs.forEach((input,i)=>{
      const name=names[i];
      input.parentElement!.firstChild!.textContent=name;
      input.setAttribute("aria-label",(offset?"Offset ":"Move ")+name+" (m)");
      handles[i].textContent=name;
      handles[i].title="Drag along "+name+" · 10 mm snap · Shift for 1 mm";
      handles[i].setAttribute("aria-label","Drag "+name);
    });
    hint.textContent=frame ? "Fixed for this move · U × V = N ("+display(frame.n)+"). Snap and clearance search use plant axes." :
      "Choose three different nodes. The last point sets the positive side of V.";
    clear.disabled=!frame && !error.textContent;
  }
  const change=(localMode:boolean)=>{
    const value=world();
    try {
      if (!valid(value)) throw Error("Complete all three coordinates first.");
      const refs=selects.map(el=>nodes.get(Number(el.value)));
      let next:WorkPlane|undefined;
      if (localMode) {
        if (selects.some(el=>!el.value) || refs.some(n=>!n)) throw Error("Choose origin, +U point and +V side.");
        next=workPlane(refs[0]!.position,refs[1]!.position,refs[2]!.position);
        toLocal(next,value);
      }
      active=next;
      frame=next && offset ? {...next,origin:[0,0,0]} : next;
      reference=localMode ? refs.map(n=>"N"+n!.id).join(" / ") : "";
      write(value);
      error.textContent="";
      labels();
      refresh();
    } catch(e) {
      clear.disabled=false;
      error.textContent=(e as Error).message;
      refresh();
    }
  };
  // A large model should not pay for three lists until the user asks for them.
  d.ontoggle=()=>{
    if(!d.open || selects[0].length) return;
    for (const select of selects) {
      const fragment=document.createDocumentFragment();
      fragment.append(new Option("Choose…",""));
      for (const n of nodes.values()) {
        const option=new Option("N"+n.id,String(n.id));
        option.title=(n.name ? n.name+" · " : "")+display(n.position)+" m";
        fragment.append(option);
      }
      select.append(fragment);
      select.onchange=()=>{error.textContent="Select Use plane or return to plant axes.";clear.disabled=false;refresh();};
      select.onkeydown=e=>{if(e.key==="Enter") {e.preventDefault(); change(true);}};
    }
  };
  use.onclick=()=>change(true);
  clear.onclick=()=>change(false);
  return {
    world, write, axes,
    issue:()=>error.textContent,
    start(value:Vec3,isOffset:boolean,locked:boolean,changed:()=>void) {
      frame=active && isOffset ? {...active,origin:[0,0,0]} : active;
      offset=isOffset;
      d.hidden=locked;
      refresh=changed;
      labels();
      write(value);
    },
    drag(value:Vec3,axis:0|1|2,step:number) {
      if (frame) {
        const dir=[frame.u,frame.v,frame.n][axis];
        write(value.map((x,i)=>x+step*dir[i]) as Vec3);
      } else inputs[axis].value=String(+(value[axis]+step).toFixed(10));
    },
    show(value:Vec3) {
      readout.hidden=!frame;
      readout.textContent=frame && valid(value) ? (offset?"ΔXYZ":"XYZ")+" m · "+display(value) : "";
    },
  };
}
