import type { TemperatureMap } from "./types.ts";
import type { Units } from "./units.ts";

const colors = ["#508bff","#22bde5","#4ce1ba","#f4da60","#ff9747","#fc5045"];
type Field = "meanFluidC" | "outerSurfaceC";

/** Bucket the actual heat-transfer results. Never infer missing temperatures from
 * the mechanical inputs, the hydraulic fluid state or the hottest profile. */
export function thermalBands(map:TemperatureMap, field:Field, ids:number[]) {
  const values = new Map(map.edges.map(edge => [edge.edgeId, edge[field]]));
  let lo = Infinity, hi = -Infinity;
  for (const id of ids) {
    const t = values.get(id);
    if (t === undefined || !Number.isFinite(t)) continue;
    lo = Math.min(lo,t);
    hi = Math.max(hi,t);
  }
  const bands = colors.map(color => ({color, ids:[] as number[], lo:Infinity, hi:-Infinity}));
  const missing:number[] = [], paint = new Map<number,string>();
  for (const id of ids) {
    const t = values.get(id);
    if (t === undefined || !Number.isFinite(t)) { missing.push(id); continue; }
    const band = bands[hi-lo < 0.1 ? 2 : Math.min(colors.length-1, Math.floor((t-lo)/(hi-lo)*colors.length))];
    band.ids.push(id);
    band.lo = Math.min(band.lo,t);
    band.hi = Math.max(band.hi,t);
    paint.set(id,band.color);
  }
  return {lo,hi,paint,missing,values,bands:bands.filter(b=>b.ids.length)};
}

export function showTemperatures(root:HTMLElement, map:TemperatureMap | undefined, ids:number[],
    surface:boolean, units:Units, isolate:(ids:number[],label:string)=>void, toggle:()=>void, selected?:number) {
  const title = document.createElement("div");
  title.className = "legend-title";
  root.replaceChildren(title);
  if (!map || !map.converged) {
    title.textContent = map ? "Thermal solve did not converge · "+map.conditionId : "Choose a case with a single operating condition and thermal results";
    return new Map<number,string>();
  }
  const {lo,hi,paint,missing,values,bands}=thermalBands(map,surface ? "outerSurfaceC" : "meanFluidC",ids);
  const label = units.label("temperature");
  const digits = !paint.size || hi===lo ? 2 : Math.min(6,Math.max(1,Math.ceil(-Math.log10(hi-lo))+1));
  const fmt = (t:number) => units.fmt("temperature", t,digits);
  const range = (a:number,b:number) => fmt(a)===fmt(b) ? fmt(a) : fmt(a)+" – "+fmt(b);
  const field = surface ? "Outer surface" : "Mean fluid";
  title.textContent = field+" · "+map.conditionId+" · "+(paint.size ? range(lo,hi)+" "+label : "No temperatures")+
    (map.certified ? "" : " · Uncertified");
  const controls = document.createElement("div");
  controls.className="thermal-controls";
  for (const [name,active] of [["Mean fluid",!surface],["Outer surface",surface]] as const) {
    const b = document.createElement("button");
    b.type="button"; b.textContent=name;
    b.setAttribute("aria-pressed",String(active));
    b.onclick=()=>{if (!active) toggle();};
    controls.append(b);
  }
  const reading = document.createElement("span");
  const value = selected===undefined ? undefined : values.get(selected);
  const stagnant=map.edges.filter(e=>e.stagnant).length;
  reading.textContent = selected!==undefined ?
    "E"+selected+" · "+(value!==undefined && Number.isFinite(value) ? fmt(value)+" "+label : "No data")+
      (map.edges.some(e=>e.edgeId===selected && e.stagnant) ? " · Zero flow" : "") :
    stagnant ? stagnant+" runs with zero flow" : "Steady state";
  const different = map.edges.filter(e => e.stressTemperatureC !== undefined && e.stressTemperatureC !== e.meanFluidC);
  const focus = map.edges.find(e=>e.edgeId===selected);
  if (different.length) {
    const temps = new Set(different.map(e=>e.stressTemperatureC));
    const stress = focus?.stressTemperatureC ?? (temps.size===1 ? different[0].stressTemperatureC : undefined);
    title.textContent += " · Stress input differs from fluid on "+different.length+" of "+map.edges.length+" runs";
    if (stress!==undefined) reading.textContent += " · "+(focus?"Stress input":"Affected runs use")+" "+fmt(stress)+" "+label;
  }
  controls.append(reading);
  const items=document.createElement("div");
  items.className="legend-items";
  function item(color:string,name:string,runs:number[]) {
    const b=document.createElement("button");
    b.type="button"; b.className="legend-item";
    b.title="Isolate "+name+" · "+runs.slice(0,10).map(id=>"E"+id).join(", ")+(runs.length>10?" …":"");
    const chip=document.createElement("span");
    chip.className="swatch"; chip.style.background=color;
    const count=document.createElement("span");
    count.className="legend-count"; count.textContent=String(runs.length);
    b.append(chip,name,count);
    b.onclick=()=>isolate(runs,field+" · "+name+" "+label);
    items.append(b);
  }
  bands.forEach(b=>item(b.color,range(b.lo,b.hi),b.ids));
  if (missing.length) item("#8c949c","No data",missing);
  root.append(controls,items);
  return paint;
}
