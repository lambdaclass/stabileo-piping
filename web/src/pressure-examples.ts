import riser from "../../docs/examples/pressure-bend.json";
import three from "../../docs/examples/pressure-three-rests.json";
import tee from "../../docs/examples/pressure-tee.json";
import lift from "../../docs/examples/pressure-tee-lift.json";
import header from "../../docs/examples/pressure-double-tee.json";

export interface WallFocus {
  node: number;
  step: number;
  opening?: boolean;
}

// The menu contains inputs and camera-independent cursor presets only.
// The current WASM engine computes the network and both contact histories.
export const pressureExamples = [
  {id:"pressure-tee-lift", label:"Inclined tee", detail:"Lift at peak pressure", network:lift.network, node:3, step:16, opening:true},
  {id:"pressure-double-tee", label:"Double tee", detail:"Sliding and sticking", network:header.network, node:6, step:18},
  {id:"pressure-tee", label:"Horizontal tee", detail:"Friction on two branches", network:tee.network, node:4, step:1},
  {id:"pressure-bend", label:"Two-elbow riser", detail:"Lower support reaction", network:riser.network, node:2, step:1},
  {id:"pressure-three-rests", label:"Three-rest riser", detail:"Contact on the return leg", network:three.network, node:5, step:29, opening:true},
];

export function addPressureExamples(menu: HTMLElement): void {
  const title = document.createElement("div");
  title.className = "pressure-examples-title";
  title.textContent = "Pressure cycles · 3D wall";
  menu.append(title);
  for (const sample of pressureExamples) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.example = sample.id;
    button.title = "Open this example as a new model and run the pressure cycle";
    button.setAttribute("aria-pressed", "false");
    const {nodes, edges, conditions} = sample.network;
    const points = new Map(nodes.map(({id,position:[x,y,z]})=>[id,[x+.52*y,.3*x-.49*y-z]]));
    const xs = Array.from(points.values(), p=>p[0]);
    const ys = Array.from(points.values(), p=>p[1]);
    const cx = (Math.max(...xs)+Math.min(...xs))/2;
    const cy = (Math.max(...ys)+Math.min(...ys))/2;
    const scale = Math.min(50/(Math.max(...xs)-Math.min(...xs)),28/(Math.max(...ys)-Math.min(...ys)));
    const at = (id:number) => {
      const [x,y] = points.get(id)!;
      return [32+(x-cx)*scale,20+(y-cy)*scale];
    };
    const path = edges.map(e=>"M"+at(e.from)+"L"+at(e.to)).join(" ");
    const marks = nodes.map(n=>{
      const [x,y] = at(n.id);
      if (n.support.kind==="anchor") return `<rect x="${x-2}" y="${y-5}" width="4" height="10" rx="1" fill="#334e68"/>`;
      return n.support.kind==="rest" ? `<circle cx="${x}" cy="${y}" r="3.4" fill="${n.id===sample.node?"#ce690e":"#008779"}" stroke="white"/>` : "";
    }).join("");
    button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 64 40">
      <path d="${path}" fill="none" stroke="#2573a0" stroke-width="3" stroke-linecap="round"/>${marks}</svg>
      <span><b>${sample.label}</b><small>${sample.detail} · N${sample.node}</small></span>
      <span>${conditions[1].pressurePa/1e6} MPa</span>`;
    menu.append(button);
  }
}
