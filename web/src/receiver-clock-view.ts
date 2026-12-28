import { placementFields, placementPlot } from "./receiver-placement-view.ts";
import { placementReview } from "./receiver-placement.ts";
import { receiverClock, MAX_RECEIVER_STEPS } from "./receiver-clock.ts";
import { supportChecks, supportRecords, type Reaction } from "./surge-support.ts";
import type { SurgeTrace } from "./surge-trace.ts";

type Data = Record<string,unknown>;
const fmt=(x:number)=>String(Number(x.toPrecision(6)));
const ms=(x:number)=>fmt(x*1000)+" ms";
const percent=(x:number|null)=>x===null?"—":Math.abs(x)<1e-10?"0%":x<.01?"<0.01%":Number(x.toFixed(2))+"%";

export function offerReceiverClock(parent:HTMLElement,data:Data,h:Data,trace:SurgeTrace,
    download:(file:string,data:string,mime:string)=>void) {
  const panel=document.createElement("details");
  panel.className="receiver-clock";
  panel.innerHTML=`
    <summary>Check the structural time step</summary>
    <p class="rc-purpose"></p>
    <div>
      <label>Receiver steps <input type="number" min="1" max="${MAX_RECEIVER_STEPS}" step="1" required></label>
      <button class="btn btn-xs" type="button">Match count</button>
      <button class="btn btn-xs" type="button">Double count</button>
      <strong></strong>
    </div>
    <aside></aside>
    <p role="status" aria-live="polite"></p>
    <p class="ss-flag rc-signs"></p>
    <section>
      <p class="ss-flag rc-checks"></p>
      <article class="rc-placement"></article>
      <table aria-label="Structural input peaks">
        <thead><tr><th scope="col">Peak</th><th scope="col">Piping</th>
        <th scope="col">Receiver</th><th scope="col">Loss</th></tr></thead>
        <tbody></tbody>
      </table>
      <p>Each axis shows the sign at its largest magnitude. Peaks can occur at different times. The JSON retains all six simultaneous components at each peak.</p>
      <p class="rc-ends"></p>
      <p class="ss-flag">Review only · Stabileo omits static loads with force history. Check sustained loads separately. Verify the receiving node, axes, offset and units before use.</p>
      <button class="btn btn-xs" type="button">Export time step review JSON</button>
    </section>`;
  parent.append(panel);
  const input=panel.querySelector("input")!;
  const status=panel.querySelector<HTMLElement>("[role=status]")!;
  const body=panel.querySelector("tbody")!;
  const results=panel.querySelector("section")!;
  const [match,double,save]=panel.querySelectorAll("button");
  const reading=panel.querySelector("strong")!;
  const mapping=placementFields(panel.querySelector("aside")!,render);
  const plot=panel.querySelector<HTMLElement>(".rc-placement")!;
  const peakBasis=panel.querySelectorAll("thead th")[1];
  let row:Reaction;
  let record:ReturnType<typeof supportRecords>|undefined;

  // Run lazily. Editing a count always invalidates the previous review first.
  function render() {
    results.hidden=true;
    const signs=panel.querySelector(".rc-signs")!;
    signs.textContent="";
    save.onclick=null;
    body.replaceChildren();
    plot.replaceChildren();
    reading.textContent="";
    if (!panel.open || panel.hidden) return;
    panel.querySelector(".rc-purpose")!.textContent="N"+row.nodeId+" · Load on structure · "+
      row.timesS.length+" midpoint samples. Compare recorded loads with the input sampled by Stabileo at each Newmark step.";
    try {
      record??=supportRecords(data,h);
      const receipt=record.support_histories?.find(v=>v.node_id===row.nodeId);
      if (!receipt) throw Error("Support record incomplete. Repeat the event.");
      const times=h.timesS as number[];
      const placement=mapping.value();
      const duration=times[times.length-1];
      const mapped=placement && placementReview(row,placement,duration,input.valueAsNumber);
      const review=mapped ?? receiverClock(row,duration,input.valueAsNumber);
      peakBasis.textContent=mapped?"Mapped midpoints":"Piping";
      save.textContent=mapped?"Export placement review JSON":"Export time step review JSON";

      reading.textContent="Δt "+ms(review.stepS)+" · "+ms(review.durationS)+" total";
      status.className="";
      status.textContent=(mapped?"Receiving node N"+mapped.placement.nodeId+" · ":"")+"Peak loss at this step · |F| "+percent(review.metrics[0].lossPercent)+
        " · |M| "+percent(review.metrics[1].lossPercent)+". Check convergence of the source history separately.";
      const changes=review.metrics.filter(m=>m.oppositePeakSign).map(m=>m.label);
      if (changes.length) signs.textContent="Opposite sign at the largest magnitude for "+changes.join(", ")+". Inspect both instants.";
      for (const m of review.metrics) {
        const tr=body.insertRow();
        const th=document.createElement("th");
        th.scope="row";
        th.textContent=m.label;
        tr.append(th);
        const unit=document.createElement("small");
        unit.textContent=m.unit;
        th.append(unit);
        for(const peak of [m.source,m.receiver]) {
          const cell=tr.insertCell();
          cell.textContent=fmt(peak.value);
          if (m.oppositePeakSign) cell.className="ss-flag";
          const t=document.createElement("small");
          t.textContent=ms(peak.timeS);
          cell.append(t);
        }
        tr.insertCell().textContent=percent(m.lossPercent);
      }
      panel.querySelector(".rc-ends")!.textContent="Assumed input ramps from zero to "+ms(review.firstMidpointS)+
        ", interpolates linearly and holds the last load from "+ms(review.lastMidpointS)+" through the end.";
      const report={
        format:mapped?"piping-receiver-placement/v1":"piping-receiver-clock/v1",reviewOnly:true,transferApproved:false,
        trace,support:receipt,loadSide:"onStructure",axes:mapped?"receiverXYZ":"plantXYZ",scope:"dynamicOnly",
        components:["Fx_kN","Fy_kN","Fz_kN","Mx_kNm","My_kNm","Mz_kNm"],
        checks:supportChecks(data,h),
        assumptions:{start:"zeroRamp",between:"linear",end:"holdLast",receiver:"Newmark",
          staticLoadsIncluded:false,receiverMappingVerified:false,responseCalculated:false},
        ...review
      };
      const checks=report.checks;
      const onset=typeof checks.separationTimeS==="number" && checks.separationTimeS>=0?checks.separationTimeS:undefined;
      if(mapped) placementPlot(plot,row,mapped.placement.nodeId,mapped.samples,onset);
      panel.querySelector(".rc-checks")!.textContent=[
        checks.hydraulicPass?"":"Hydraulic checks failed",
        checks.columnSeparation?"Column separation"+(onset!==undefined?" from "+ms(onset)+(mapped?" (shaded)":""):""):"",
        checks.stressVerified?"":"Stress unverified",
        checks.modeCheck==="withinThreshold"?"":checks.modeCheck==="review"?"Review retained modes":"Modes not compared",
        mapped?"CSV exports remain in plant axes. The mapping is unverified.":""
      ].filter(Boolean).join(" · ");
      const file=mapped?"-to-N"+mapped.placement.nodeId+"-placement-":"-step-review-";
      save.onclick=()=>download("N"+row.nodeId+file+trace.run.slice(0,12)+".json",
        JSON.stringify(report,null,2),"application/json");
      results.hidden=false;
    } catch (e) {
      status.className="ss-flag";
      status.textContent=e instanceof Error ? e.message : "Invalid time step.";
    }
  }
  input.oninput=render;
  match.onclick=()=>{ input.value=String(row.timesS.length); render(); };
  double.onclick=()=>{ input.value=String(2*row.timesS.length); render(); };
  panel.ontoggle=render;
  return (selected:Reaction,structure:boolean)=>{
    if (!row) input.value=String(selected.timesS.length);
    // An arm is tied to one support and one direction. Re-enter it after a switch.
    if(!structure || row!==selected) mapping.reset();
    row=selected;
    match.disabled=row.timesS.length>MAX_RECEIVER_STEPS;
    double.disabled=row.timesS.length*2>MAX_RECEIVER_STEPS;
    panel.hidden=!structure;
    render();
  };
}
