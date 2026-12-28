import { modalDiagnosticsSummary } from "./surge-diagnostics.ts";
import { massSummary } from "./surge-mass.ts";
import { offerReceiverClock } from "./receiver-clock-view.ts";
import { peakIndex, supportHistories, supportHistoryCsv, type LoadSide, type Reaction, type Vector } from "./surge-support.ts";
import { nearestStep, plotIndices } from "./surge-timeline.ts";
import { stressVerified, type SurgeTrace } from "./surge-trace.ts";
import { atOrigin, groupSource } from "./support-group.ts";
import "./surge-support.css";

const fields = ["Fx","Fy","Fz","Mx","My","Mz"];
const fmt = (n:number) => n ? String(Number(n.toPrecision(5))) : "0";
const ms = (n:number) => fmt(n*1000)+" ms";

type Data = Record<string,unknown>;
function element<T extends keyof HTMLElementTagNameMap>(tag:T, parent:HTMLElement, text="") {
  const e = document.createElement(tag);
  e.textContent = text;
  parent.append(e);
  return e;
}

function button(parent:HTMLElement, text:string, action:()=>void) {
  const b = element("button",parent,text);
  b.type = "button";
  b.className = "btn btn-xs";
  b.onclick = action;
  return b;
}

// Each component has its own signed range so small reversals remain visible.
// The y range always includes zero. Only the path is downsampled.
function signal(body:HTMLElement,field:string,times:number[],values:number[],sep:number|undefined,seek:(i:number)=>void) {
  const row=element("tr",body);
  const th=element("th",row,field);
  th.scope="row";
  const unit=field[0]==="F" ? "kN" : "kN·m";
  element("span",th,unit);
  const reading=element("td",row);
  let min=0,max=0;
  for (let i=1;i<values.length;i++) {
    if (values[i]<values[min]) min=i;
    if (values[i]>values[max]) max=i;
  }
  const limit=(i:number,kind:string)=>{
    const b=button(element("td",row),fmt(values[i]),()=>seek(i));
    b.title="Go to "+kind+" "+field+" · "+fmt(values[i])+" "+unit+" at "+ms(times[i]);
    b.setAttribute("aria-label",b.title);
  };
  limit(min,"minimum");
  const cell=element("td",row);
  cell.className="ss-plot";
  const lo=Math.min(0,values[min]), hi=Math.max(0,values[max]);
  const x=(t:number)=>t/times[times.length-1]*1000;
  const y=(v:number)=>hi===lo?50:90-80*(v-lo)/(hi-lo);
  const path=plotIndices(times,values).map(i=>x(times[i]).toFixed(3)+","+y(values[i]).toFixed(3)).join(" ");
  const split=sep===undefined ? 1000 : Math.min(1000,x(sep));
  cell.innerHTML='<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">'+
    '<rect x="'+split+'" y="0" width="'+(1000-split)+'" height="100"></rect>'+
    '<line x1="0" y1="'+y(0)+'" x2="1000" y2="'+y(0)+'"></line>'+
    '<polyline points="'+path+'"></polyline></svg>';
  const cursor=element("i",cell), dot=element("b",cell);
  cell.title=field+" · Click to read all six components at the nearest sample";
  cell.onclick=ev=>{
    const rect=cell.getBoundingClientRect();
    seek(nearestStep(times,(ev.clientX-rect.left)/rect.width*times[times.length-1]));
  };
  limit(max,"maximum");
  return (i:number)=>{
    reading.textContent=fmt(values[i]);
    cursor.style.left=dot.style.left=x(times[i])/10+"%";
    dot.style.top=y(values[i])+"%";
  };
}

export function offerSupportHistory(parent:HTMLElement,payload:unknown,trace:SurgeTrace,
    requested:number[],nodeName:(id:number)=>string,download:(file:string,data:string,mime:string)=>void,snapshot:string) {
  const panel=document.createElement("section");
  panel.className="surge-support";
  panel.setAttribute("aria-label","Support load history");
  const summary=parent.querySelector(".surge-liquid") ?? parent.querySelector(".audit-summary");
  if (summary) summary.after(panel);
  else parent.append(panel);
  const data=payload as Data;
  const h=data.structuralHistory as Data|undefined;
  const header=element("header",panel);
  element("h4",header,"Support load history");
  let histories:Map<number,Reaction>;
  try { histories=supportHistories(h??{},requested); }
  catch (e) {
    element("p",panel,e instanceof Error?e.message:"Invalid support data.").className="ss-flag";
    return;
  }
  const missing=requested.filter(id=>!histories.has(id));
  if (missing.length) element("p",panel,"No recorded load for "+missing.map(id=>"N"+id).join(", ")+
    ". Check the restraints and solver warnings. A missing record is not a zero load.").className="ss-flag";
  // A partial set cannot be paired with a complete receipt or a receiver review.
  if (missing.length || !histories.size || !h) return;
  const select=element("select",header);
  select.setAttribute("aria-label","Recorded support");
  for (const id of requested) if (histories.has(id)) select.add(new Option("N"+id+" · "+nodeName(id),String(id)));
  const sense=element("select",header);
  sense.setAttribute("aria-label","Load direction");
  sense.add(new Option("On pipe","onPipe"));
  sense.add(new Option("On structure","onStructure"));
  const side=()=>sense.value as LoadSide;
  const row=()=>histories.get(Number(select.value))!;
  const scope=element("p",panel);
  const sep=data.columnSeparation as Data|undefined;
  const onset=typeof sep?.timeS==="number" && Number.isFinite(sep.timeS) && sep.timeS>=0 ? sep.timeS:undefined;
  const mass=massSummary(h.modalMass);
  const flags=[
    modalDiagnosticsSummary(h.modalDiagnostics).warning,
    mass.warning ? mass.warning + " · " + mass.text : "",
    data.pass===true?"":"Hydraulic checks failed",
    stressVerified(h)?"":"Stress unverified",
    h.supportModeCheck==="withinThreshold"?"":h.supportModeCheck==="review"?"Review retained modes":"Modes not compared",
    sep && Object.keys(sep).length ? "Column separation"+(onset===undefined?"":" from "+ms(onset)+" (shaded)"):""
  ].filter(Boolean);
  if (flags.length) element("p",panel,flags.join(" · ")).className="ss-flag";
  const duration=typeof data.durationS==="number" ? data.durationS : Infinity;
  const last=row().timesS.at(-1)!;
  const past=last>duration;
  const notice=element("p",panel);
  notice.className="ss-window ss-flag";
  notice.hidden=!past;
  if (past) {
    const count=row().timesS.length;
    notice.textContent="Last midpoint "+ms(last)+" exceeds the "+ms(duration)+" duration. "+
      (count===1 ? "No reaction sample falls inside the window." : (count-1)+" of "+count+" midpoints inside.")+
      " Peaks and CSV include the full final step.";
    notice.title="Duration "+duration+" s · Last midpoint "+last+" s";
  }
  const group=element("section",panel);
  group.className="ss-group";
  group.hidden=true;
  const bar=element("div",panel);
  const time=element("output",bar);
  const slider=element("input",bar);
  slider.type="range";
  slider.min="0";
  slider.max=String(row().timesS.length-1);
  slider.setAttribute("aria-label","Support load sample");
  const counter=element("span",bar);
  const outside=element("strong",bar,"After duration");
  outside.className="ss-outside ss-flag";
  outside.hidden=true;
  const table=element("table",panel);
  const head=table.createTHead().insertRow();
  for (const label of ["Axis","At cursor","Min","", "Max"]) element("th",head,label).scope="col";
  const clock=element("div",head.cells[3]);
  for (const label of ["0","Time (ms)",fmt(row().timesS.at(-1)!*1000)]) element("span",clock,label);
  const body=table.createTBody();
  const breakdown=element("section",panel);
  const footer=element("footer",panel);
  const index=()=>slider.valueAsNumber;
  let update:((i:number)=>void)[]=[];
  const seek=(i:number)=>{
    slider.value=String(i);
    time.textContent=ms(row().timesS[i]);
    time.title=row().timesS[i]+" s";
    outside.hidden=row().timesS[i]<=duration;
    slider.setAttribute("aria-valuetext",time.textContent+(outside.hidden?"":" · After duration"));
    counter.textContent=(i+1)+" / "+row().timesS.length;
    for (const fn of update) fn(i);
  };
  const force=button(footer,"Peak |F|",()=>{});
  const moment=button(footer,"Peak |M|",()=>{});
  function markPeak(b:HTMLButtonElement,t:number) {
    const after=t>duration;
    b.classList.toggle("ss-flag",after);
    b.title="Go to "+ms(t)+(after?" · After duration":"");
    if (after) b.textContent+=" · After duration";
  }
  const save=(i?:number)=>download("N"+row().nodeId+"-"+side()+"-"+trace.run.slice(0,12)+
    (i===undefined?"-history":"-sample-"+(i+1))+".csv",supportHistoryCsv(row(),side(),data,trace,i),"text/csv");
  const current=button(footer,"Export current row",()=>save(index()));
  const csv=button(footer,"Export support history CSV",()=>save());
  csv.classList.add("btn-primary");
  const downloads=element("section",panel);
  const record=parent.querySelector<HTMLButtonElement>(".surge-trace button");
  if (record) {
    const link=button(footer,"Save run record",()=>record.click());
    link.title="Keep the JSON separately to verify the signed samples and warnings at handoff.";
  }
  element("p",panel,"Select a minimum, maximum or peak to read all six values together. Each trace has its own scale. "+
    "Interval midpoints · Review only · Run "+trace.run.slice(0,12));
  const clockReview=offerReceiverClock(panel,data,h,trace,download);
  const draw=(i:number)=>{
    const r=row();
    const direction=side()==="onPipe"?"Support acting on pipe":"Pipe acting on support";
    scope.textContent=direction+" · Plant XYZ · Dynamic increment only · Sustained loads excluded";
    body.replaceChildren();
    const sign=side()==="onPipe"?1:-1;
    update=fields.map((field,k)=>signal(body,field,r.timesS,
      (k<3?r.forceKn:r.momentKnm).map(v=>v[k%3]*sign),onset,seek));
    for (const [b,label,v,u] of [[force,"|F|",r.forceKn,"kN"],[moment,"|M|",r.momentKnm,"kN·m"]] as const) {
      const peak=peakIndex(v);
      b.onclick=()=>seek(peak);
      b.textContent="Peak "+label+" "+fmt(Math.hypot(...v[peak]))+" "+u;
      markPeak(b,r.timesS[peak]);
    }
    clockReview(r,side()==="onStructure");
    seek(i);
  };
  if (past && row().timesS.length>1) {
    const jump=button(bar,"Last in window",()=>seek(row().timesS.length-2));
    jump.title="Last reaction sample within "+ms(duration);
  }
  slider.oninput=()=>seek(index());
  // Preserve the same physical time across supports and both load directions.
  select.onchange=sense.onchange=()=>draw(index());
  draw(peakIndex(row().forceKn));
  if (histories.size<2) return;

  // The two views share one cursor. Clear the previous chart and download
  // actions before reading a new selection, even on an incomplete edit.
  const toggle=button(header,"Combine supports",()=>{
    const combined=group.hidden;
    toggle.setAttribute("aria-pressed",String(combined));
    group.hidden=!combined;
    select.hidden=sense.hidden=current.hidden=csv.hidden=combined;
    if (combined) {
      clockReview(row(),false);
      refresh();
    } else {
      clear();
      bar.hidden=table.hidden=footer.hidden=false;
      draw(index());
    }
  });
  toggle.setAttribute("aria-pressed","false");
  const picks=element("div",group);
  element("strong",picks,"Include");
  const boxes=[...histories.keys()].map(id=>{
    const label=element("label",picks);
    const box=element("input",label);
    box.type="checkbox";
    box.checked=true;
    label.append("N"+id+" · "+nodeName(id));
    return {id,box};
  });
  const coords=element("div",group);
  element("strong",coords,"Moments about");
  const datum=element("select",coords);
  datum.setAttribute("aria-label","Moment reference");
  datum.add(new Option("Plant origin","plant"));
  for (const {id} of boxes) datum.add(new Option("N"+id,""+id));
  datum.add(new Option("Custom point","custom"));
  const point=element("span",coords);
  const custom=element("div",group);
  const inputs=["X","Y","Z"].map(axis=>{
    const field=element("input",element("label",custom,axis+" (mm)"));
    field.type="number";
    field.step="any";
    field.value="0";
    return field;
  });
  const message=element("p",group);
  message.setAttribute("role","status");
  const clear=()=>{
    update=[];
    body.replaceChildren();
    breakdown.replaceChildren();
    downloads.replaceChildren();
    bar.hidden=table.hidden=footer.hidden=true;
    force.onclick=moment.onclick=null;
  };
  let src:ReturnType<typeof groupSource>|undefined;
  function refresh() {
    if (group.hidden) return;
    clear();
    scope.textContent="On structure · Plant XYZ · Dynamic increment only · Sustained loads excluded";
    point.textContent="";
    custom.hidden=datum.value!=="custom";
    message.className="ss-flag";
    try {
      src??=groupSource(data,trace,snapshot);
      const origin=datum.value==="plant" ? [0,0,0] as Vector : datum.value==="custom" ?
        inputs.map(field=>field.valueAsNumber/1000) as Vector :
        src.sources.find(s=>s.row.nodeId===Number(datum.value))!.positionM;
      const {report,chosen}=src.review(boxes.filter(({box})=>box.checked).map(({id})=>id),origin);
      point.textContent="("+origin.map(v=>String(v)).join(", ")+") m";
      message.className="";
      message.textContent="Simultaneous sum at each midpoint. Moments include r × F, with r measured from the reference to each model node.";
      const times=chosen[0].row.timesS;
      update=fields.map((field,k)=>signal(body,field,times,report.samples.map(v=>v[k+1]),onset,seek));
      for (const [k,b] of [force,moment].entries()) {
        const peak=report.peaks[k];
        b.textContent="Peak "+peak.label+" "+fmt(peak.value)+" "+peak.unit;
        markPeak(b,peak.timeS);
        b.onclick=()=>seek(times.indexOf(peak.timeS));
      }
      const parts=element("table",breakdown);
      parts.className="ss-parts";
      const heading=parts.createTHead().insertRow();
      for (const name of ["At cursor",...fields]) element("th",heading,name).scope="col";
      const tbody=parts.createTBody();
      function line(label:string,get:(i:number)=>number[]) {
        const tr=tbody.insertRow();
        element("th",tr,label).scope="row";
        const cells=fields.map(()=>tr.insertCell());
        update.push(i=>{
          const values=get(i);
          cells.forEach((cell,k)=>cell.textContent=fmt(values[k]));
        });
      }
      for (const source of chosen) line("N"+source.row.nodeId,i=>atOrigin(source,origin,i));
      line("Total",i=>report.samples[i].slice(1));
      const tag=trace.run.slice(0,12);
      const links=element("div",downloads);
      button(links,"Save group JSON",()=>download("support-group-"+tag+".json",JSON.stringify(report),"application/json")).classList.add("btn-primary");
      for (const {row:r} of chosen) button(links,"N"+r.nodeId+" CSV",()=>
        download("N"+r.nodeId+"-onStructure-"+tag+"-history.csv",supportHistoryCsv(r,"onStructure",data,trace),"text/csv"));
      button(links,"Save source network",()=>download("source-network-"+tag+".json",snapshot,"application/json"));
      element("p",downloads,"For independent review, keep the run record, selected CSVs and full source network private.");
      bar.hidden=table.hidden=footer.hidden=false;
      seek(index());
    } catch (e) {
      clear();
      message.textContent=e instanceof Error?e.message:"Invalid group.";
    }
  }
  for (const {box} of boxes) box.onchange=refresh;
  datum.onchange=refresh;
  for (const input of inputs) input.oninput=refresh;
}
