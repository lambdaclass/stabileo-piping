import { fingerprint } from "./offline/snapshot.ts";
import type { PressureCycle } from "./pressure-cycle.ts";
import { toWasmNetwork } from "./engine.ts";
import type { PipingNetwork } from "./types.ts";
import fixture from "./pressure-riser.json";
import { differences, readings, riserPair, template, type Readings, type Signal } from "./pressure-reference.ts";

const fmt=(n:number)=>String(Number(n.toPrecision(5)));
const signed=(n:number)=>(n>0?"+":"")+fmt(n);
type FileData = {name:string; data:Readings};

export function referenceView(root:HTMLElement, data:PressureCycle, network:PipingNetwork, face:HTMLSelectElement,
  changeFace:(j:number)=>void, go:(i:number)=>void, download:(name:string,text:string,mime:string)=>void) {
  const host=document.createElement("section");
  host.className="pressure-ref";
  host.innerHTML=`<header><strong>Compare readings</strong>
    <button type="button" class="btn btn-xs">CSV template</button>
    <button type="button" class="btn btn-xs">Open reference CSV…</button>
    <button type="button" class="btn btn-xs" hidden>Open trial CSV…</button>
    <button type="button" class="btn btn-xs" hidden>Clear readings</button></header>
    <small class="ref-help">Enter matching gauge pressure in Pa and normal force in kN or opening in mm. Leave missing values blank.</small>
    <div role="alert"></div>
    <div class="ref-panel" hidden>
      <div class="ref-controls">
        <select aria-label="Reference contact"></select>
        <select aria-label="Reference quantity"><option value="normal">Normal force · kN</option><option value="opening">Opening · mm</option></select>
        <span></span>
        <button type="button" class="btn btn-xs" aria-pressed="false">Plot trial only</button>
      </div>
      <div class="ref-body"></div>
      <small></small>
    </div>`;
  root.append(host);
  const [save,load,add,clear]=host.querySelectorAll("button");
  const [contact,quantity]=host.querySelectorAll("select");
  for (const option of face.options) contact.add(new Option(option.text,option.value));
  const panel=host.querySelector<HTMLElement>(".ref-panel")!;
  const help=host.querySelector<HTMLElement>(".ref-help")!;
  const alert=host.querySelector<HTMLElement>('[role="alert"]')!;
  const count=panel.querySelector("span")!;
  const focus=panel.querySelector("button")!;
  const body=panel.querySelector<HTMLElement>(".ref-body")!;
  const note=panel.querySelector("small")!;
  let digest:Promise<string>|undefined, trialOnly=false;
  const hash=()=>digest??=fingerprint(JSON.stringify(data,null,2));
  let ref:FileData|undefined, trial:FileData|undefined, token=0, frame=0, active=-1;
  let cursor:((i:number)=>void)|undefined;
  const refresh=()=>{
    panel.hidden=clear.hidden=add.hidden=!ref;
    focus.hidden=!trial;
    if (!trial) trialOnly=false;
    focus.setAttribute("aria-pressed",String(trialOnly));
    focus.textContent=trialOnly?"Plot all models":"Plot trial only";
    help.hidden=!!ref;
    active=-1;
    render(frame,face.selectedIndex);
  };
  if (network.nodes.length===fixture.network.nodes.length && network.edges.length===fixture.network.edges.length) {
    const pair=riserPair(data,toWasmNetwork(network),fixture);
    if (pair) {
      const demo=document.createElement("button");
      demo.type="button";
      demo.className="btn btn-xs btn-primary";
      demo.textContent="Load riser benchmark";
      demo.onclick=()=>{
        token++;
        alert.textContent="";
        trialOnly=false;
        ref={name:"CalculiX · 4,608 elements",data:pair.reference};
        trial={name:"Fourier · order 6 · 24 elements per bend",data:pair.trial};
        quantity.value="normal";
        changeFace(0);
        refresh();
      };
      save.before(demo);
    } else {
      help.append(" The riser benchmark requires the original two-elbow model and contacts, LOW to HIGH, 16 steps per leg and two cycles.");
    }
  }
  save.onclick=async()=>{
    const id=await hash();
    if (host.isConnected) download("pressure-readings.csv",template(data,id),"text/csv");
  };
  function pick(extra:boolean) {
    const input=document.createElement("input");
    input.type="file";
    input.accept=".csv,text/csv";
    input.onchange=async()=>{
      const file=input.files?.[0];
      if (!file) return;
      const generation=++token;
      alert.textContent="";
      try {
        if (file.size>16*1024*1024) throw new Error("CSV exceeds 16 MiB.");
        const [csv,id]=await Promise.all([file.text(),hash()]);
        if (generation!==token || !host.isConnected) return;
        const next={name:file.name,data:readings(data,id,csv)};
        if (extra) trial=next;
        else {ref=next; trial=undefined;}
        refresh();
      } catch(error) {
        if (generation!==token || !host.isConnected) return;
        if (!extra) ref=undefined;
        trial=undefined;
        refresh();
        alert.textContent=String(error);
      }
    };
    input.click();
  }
  load.onclick=()=>pick(false);
  add.onclick=()=>pick(true);
  clear.onclick=()=>{
    token++;
    ref=trial=undefined;
    alert.textContent="";
    body.replaceChildren();
    refresh();
  };
  contact.onchange=()=>changeFace(contact.selectedIndex);
  quantity.onchange=refresh;
  focus.onclick=()=>{trialOnly=!trialOnly; refresh();};

  function render(i:number,j:number) {
    frame=i;
    if (!ref) return;
    if (active===j) {cursor?.(i); return;}
    active=contact.selectedIndex=j;
    const signal=quantity.value as Signal;
    const unit=signal==="normal"?"kN":"mm";
    const {samples,matched,peaks}=differences(data,ref.data,trial?.data,j,signal);
    const last=samples.length-1;
    const labels=["Base",...(data.bendOpeningStudy?["Rotation"]:[]),...(trial?["Trial"]:[])];
    count.textContent=`${matched.length} / ${samples.length} shared samples`;
    note.textContent=`Reference · ${ref.name}`+(trial?`   |   Trial · ${trial.name}`:"")+"   |   Exact pressure pairing · No design verdict";
    cursor=undefined;
    body.replaceChildren();
    if (!matched.length) {
      body.textContent="No shared readings for this contact and quantity.";
      return;
    }
    const chart=document.createElement("div");
    const peak=Math.max(...peaks.map((p,k)=>Math.abs(p.delta[k])).slice(trialOnly?-1:0));
    const x=(k:number)=>600*k/last, y=(d:number)=>70-58*(d/(peak||1));
    const series=labels.map((_,m)=>{
      if (trialOnly && m!==labels.length-1) return "";
      const paths=matched.map(s=>(samples[s.i-1]?"L":"M")+x(s.i)+","+y(s.delta[m])).join("");
      const dots=matched.map(s=>"M"+x(s.i)+","+y(s.delta[m])+"h0").join("");
      return `<g class="ref-${m}"><path d="${paths}"/><path class="ref-points" d="${dots}"/></g>`;
    }).join("");
    chart.className="ref-chart";
    chart.innerHTML=`<strong>${trialOnly?"Trial only":"Model"} − reference · ${unit}</strong><svg viewBox="0 0 600 140" preserveAspectRatio="none" role="img" aria-label="Signed differences by step">
      <path d="M0 12H600M0 128H600" stroke="var(--border)"/>
      <path d="M0 70H600" stroke="var(--border-strong)"/>
      ${Array.from({length:data.cycles*2-1},(_,k)=>`<path d="M${x((k+1)*data.stepsPerLeg)} 7V133" stroke="var(--border)" stroke-dasharray="4 4"/>`).join("")}
      ${series}<line y1="4" y2="136" stroke="var(--text)" stroke-dasharray="3 3"/></svg>
      <div><small>Step 0</small><small>Scale ±${fmt(peak)} ${unit}</small><small>Step ${last}</small></div>`;
    const line=chart.querySelector("line")!;
    const svg=chart.querySelector("svg")!;
    svg.onclick=e=>{
      const rect=svg.getBoundingClientRect();
      go(Math.round(last*Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))));
    };
    const right=document.createElement("div");
    right.innerHTML=`<strong></strong><table><thead><tr><th>Model</th><th>Reading</th><th>Δ</th><th>Max |Δ|</th><th>Step</th></tr></thead><tbody></tbody></table>`;
    if (matched.length < samples.length) {
      const caption=right.querySelector("table")!.createCaption();
      caption.textContent=`Maxima use only ${matched.length} of ${samples.length} steps shared by all models.`;
    }
    const status=right.querySelector("strong")!;
    const rows=labels.map((label,m)=>{
      const row=right.querySelector("tbody")!.insertRow();
      row.className="ref-"+m;
      row.insertCell().textContent=label;
      const reading=row.insertCell(), delta=row.insertCell();
      const peak=peaks[m];
      row.insertCell().textContent=fmt(Math.abs(peak.delta[m]));
      const jump=document.createElement("button");
      jump.className="btn btn-xs";
      jump.type="button";
      jump.textContent=String(peak.i);
      jump.setAttribute("aria-label",`${label} maximum difference at step ${peak.i}`);
      jump.onclick=()=>go(peak.i);
      row.insertCell().append(jump);
      return {reading,delta};
    });
    body.append(chart,right);
    cursor=k=>{
      const sample=samples[k];
      line.setAttribute("x1",String(x(k))); line.setAttribute("x2",String(x(k)));
      status.textContent=`Step ${k} · ${fmt(data.steps[k].pressurePa/1e6)} MPa · `+(sample?`Reference ${fmt(sample.observed)} ${unit}`:"No paired reading");
      rows.forEach(({reading,delta},m)=>{
        reading.textContent=sample?fmt(sample.values[m]):"—";
        delta.textContent=sample?signed(sample.delta[m]):"—";
      });
    };
    cursor(i);
  }
  return render;
}
