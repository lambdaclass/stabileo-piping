import type { PressureCycle } from "./pressure-cycle.ts";

const fmt = (value:number) => String(Number(value.toPrecision(5)));
const radial = (v:number[]) => "Radial XYZ ["+v.map(x=>Number(x.toFixed(4))).join(", ")+"]";
type Download = (name:string, text:string, mime:string)=>void;

export function stressInspector(host:HTMLElement, data:PressureCycle, seek:(i:number)=>void, select:(id:number)=>void) {
  const {steps,stressRanges}=data;
  const card = document.createElement("section");
  card.className="cycle-stress";
  host.append(card);
  if (!steps[0].stresses.length) {
    card.textContent="Nominal stresses unavailable. See pressure warnings.";
    return () => {};
  }
  card.innerHTML=`<div><select aria-label="Pressure stress pipe"></select>
    <span>Peak at step <strong></strong></span></div>
    <div class="cycle-pair"><span>History max range <strong></strong></span>
    <button type="button" class="btn btn-xs"></button>→<button type="button" class="btn btn-xs"></button></div>
    <small></small>
    <span class="cycle-initial" hidden>Includes step 0 · Initial loading from zero slip</span>`;
  const pipes=card.querySelector("select")!;
  const [peak,maximum]=card.querySelectorAll("strong");
  const [from,to]=card.querySelectorAll("button");
  const pairRow=card.querySelector<HTMLElement>(".cycle-pair")!;
  const initial=card.querySelector<HTMLElement>(".cycle-initial")!;
  const where=card.querySelector("small")!;
  const ranges=new Map(stressRanges.map(s=>[s.edgeId,s]));
  let governing=stressRanges[0];
  for (const s of stressRanges) if (s.rangeMpa>governing.rangeMpa) governing=s;
  for (const s of steps[0].stresses) pipes.add(new Option("E"+s.edgeId,String(s.edgeId)));
  if (governing) pipes.value=String(governing.edgeId);
  let current=0;
  const render=(i:number)=>{
    current=i;
    const id=Number(pipes.value);
    const s=steps[i].stresses.find(s=>s.edgeId===id);
    peak.textContent=s ? fmt(s.vonMisesMpa)+" MPa" : "Unavailable";
    peak.title=s ? `Nominal von Mises · Element ${s.elementId} · ${s.end} · ${s.surface} · ${fmt(s.angleDeg)}° · ${radial(s.radialDirection)}` : "";
    const pair=ranges.get(id);
    pairRow.hidden=!pair;
    initial.hidden=!pair?.involvesInitialState;
    if (!pair) {
      where.textContent="Pairwise range unavailable. See pressure warnings.";
      return;
    }
    maximum.textContent=fmt(pair.rangeMpa)+" MPa";
    maximum.title="Largest von Mises equivalent of the tensor difference at one point, over all recorded pairs.";
    where.textContent=`Range · Element ${pair.elementId} · ${pair.end} · ${pair.surface} wall · ${fmt(pair.angleDeg)}° · ${radial(pair.radialDirection)}`;
    for (const [button,j] of [[from,pair.fromStep],[to,pair.toStep]] as const) {
      button.textContent="Step "+j;
      button.title=fmt(steps[j].pressurePa/1e6)+" MPa";
      button.setAttribute("aria-current",String(j===i));
      button.onclick=()=>seek(j);
    }
  };
  pipes.onchange=()=>{ render(current); select(Number(pipes.value)); };
  select(Number(pipes.value));
  return render;
}

export function stressExports(data:PressureCycle, download:Download, quote:(value:string)=>string) {
  const host=document.createElement("div");
  host.className="cycle-exports";
  const conditions=quote(data.fromCondition)+","+quote(data.toCondition);
  const scope="Nominal diagnostic only - no code or fatigue verdict";
  const save=(kind:string,columns:string,rows:()=>string[])=>{
    const button=document.createElement("button");
    button.className="btn btn-xs";
    button.type="button";
    button.textContent="Export "+kind+" CSV";
    button.onclick=()=>download("pressure-"+kind+".csv",
      [columns+",from_condition,to_condition,scope",...rows().map(row=>row+","+conditions+","+scope)].join("\r\n"),"text/csv");
    host.append(button);
  };
  const where="edge,element,end,surface,angle_deg";
  const direction=",radial_x,radial_y,radial_z";
  if (data.steps[0].stresses.length) save("stresses","step,pressure_Pa,"+where+",peak_von_mises_MPa"+direction,()=>
    data.steps.flatMap((step,i)=>step.stresses.map(s=>
      [i,step.pressurePa,s.edgeId,s.elementId,s.end,s.surface,s.angleDeg,s.vonMisesMpa,...s.radialDirection].join(","))));
  if (data.stressRanges.length) save("ranges",where+",from_step,to_step,from_pressure_Pa,to_pressure_Pa,same_point_range_MPa,involves_initial_state"+direction,()=>
    data.stressRanges.map(s=>[s.edgeId,s.elementId,s.end,s.surface,s.angleDeg,s.fromStep,s.toStep,
      data.steps[s.fromStep].pressurePa,data.steps[s.toStep].pressurePa,s.rangeMpa,s.involvesInitialState,...s.radialDirection].join(",")));
  save("motions","step,pressure_Pa,node,dx_m,dy_m,dz_m",()=>data.steps.flatMap((s,i)=>
    s.motions.map(m=>[i,s.pressurePa,m.nodeId,...m.displacementM].join(","))));
  const note=document.createElement("span");
  note.textContent="Nominal von Mises at pipe ends. Range compares tensors at one wall point over the full history. Cycle stabilization is unverified. No code or fatigue verdict.";
  host.append(note);
  return host;
}
