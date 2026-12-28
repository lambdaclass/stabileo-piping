import { meshEvidence, meshSummary } from "./surge-mesh.ts";
import { readModalDiagnostics, modalDiagnosticsSummary } from "./surge-diagnostics.ts";
import { recordingEvidence } from "./surge-recording.ts";
import type { SurgeRun } from "./surge-trace.ts";
import { supportHistories } from "./surge-support.ts";
import { modalHistory } from "./surge-refinement.ts";

// A smaller hydraulic step also changes the spatial mesh and the fitted wave speeds.
// Only compare peaks of complete structural series, never decimated node heads.
function readGrid(input: unknown, requested: number, original?: SurgeRun) {
  const h = modalHistory(input);
  const { timeStepS, steps, durationS, maxWaveSpeedAdjustment, pipes } = input as Record<string, unknown>;
  const { times, maxDisplacementM } = h.timeline;
  if (typeof timeStepS !== "number" || !Number.isFinite(timeStepS) || timeStepS <= 0 ||
      typeof durationS !== "number" || !Number.isFinite(durationS) || durationS <= 0 ||
      typeof maxWaveSpeedAdjustment !== "number" || !Number.isFinite(maxWaveSpeedAdjustment) ||
      maxWaveSpeedAdjustment < 0 || steps !== times.length - 1 ||
      times.some((t,i) => Math.abs(t - i*timeStepS) > 1e-12*t) ||
      times[steps] < durationS*(1-1e-12) || maxDisplacementM.some(v => v < 0) ||
      !Array.isArray(pipes) || !pipes.length || pipes.some(p => !Number.isSafeInteger(p?.reaches) || p.reaches < 1))
    throw Error("Incomplete grid or time history. Recheck the duration and recorded samples.");
  const split = h.separationTime;
  if (h.separation && (split === undefined || !Number.isFinite(split) || split < 0 || split > times[steps]))
    throw Error("Column separation has no valid onset time.");
  const { columnSeparation, cavities } = input as Record<string, Record<string, unknown> | null>;
  const edge = columnSeparation?.edgeId;
  const collapses = cavities?.collapses;
  const history = (input as {structuralHistory:Record<string,unknown>}).structuralHistory;
  const reactions = supportHistories(history,h.timeline.probes.map(p=>p.nodeId));
  const settings = original?.settings;
  const omissions = settings && recordingEvidence(input as Record<string,unknown>,history,
    settings.options.historyNodes,settings.stress);
  const missing = original?.requested_supports.find(id=>!reactions.has(id));
  if (missing !== undefined)
    throw Error("Missing requested support history at N"+missing+". Check recording limits before comparing grids.");
  const absent = settings?.stress.recordProbeMotion
    ? h.timeline.probes.filter(p=>!p.motion).map(p=>p.nodeId) : [];
  return { ...h, reactions, requested, timeStepS, durationS, maxWaveSpeedAdjustment,
    ...meshEvidence(history),
    modalDiagnostics:readModalDiagnostics(history.modalDiagnostics),
    ...(omissions ? {recordingOmissions:omissions} : {}),
    ...(absent.length ? {missingMotionNodes:absent} : {}),
    separationEdge:h.separation && typeof edge === "number" && Number.isSafeInteger(edge) ? edge : null,
    collapses:typeof collapses === "number" && Number.isSafeInteger(collapses) && collapses >= 0 ? collapses : null,
    shortest:pipes.reduce((n,p)=>Math.min(n,p.reaches),Infinity),
    totalReaches:pipes.reduce((n,p)=>n+p.reaches,0) };
}

type Grid = ReturnType<typeof readGrid>;

function checkNext(a:Grid, b:Grid) {
  if (b.timeStepS >= a.timeStepS*(1-1e-12))
    throw Error("The time step did not decrease. The event or solver work limit may control the grid.");
  if (a.durationS !== b.durationS || a.modes !== b.modes || a.frequencies.some((f,i)=>f !== b.frequencies[i]))
    throw Error("The duration or retained vibration modes changed.");
  if (a.reactions.size !== b.reactions.size || [...a.reactions.keys()].some(id => !b.reactions.has(id)))
    throw Error("The recorded support loads changed location or are missing on a finer grid.");
  const next = b.timeline.probes;
  if (a.timeline.probes.length !== next.length || a.timeline.probes.some(p =>
    !next.some(q => q.nodeId === p.nodeId && q.motion?.point === p.motion?.point)))
    throw Error("The probe locations changed.");
}

// Retain each run's own instants, including those between recorded hydraulic heads.
// A ceiling step can exceed the requested duration. At the first cavity, clip all
// runs *before* onset, even if it belongs to the finest grid only.
function summarize(grids:Grid[], includeCavities = false) {
  const durationS = grids[0].durationS;
  const onset = Math.min(...grids.map(g => g.separationTime ?? Infinity));
  const clipped = !includeCavities && onset <= durationS;
  const pastWindow = (t:number) => t > durationS*(1+1e-12) || (clipped && t >= onset);
  const runs = grids.map(({ timeline, reactions:_reactions, frequencies: _frequencies, separation: _separation, ...run }) => {
    const { times } = timeline;
    const end = times.findIndex(pastWindow);
    const samples = end < 0 ? times.length : end;
    if (samples < 2) throw Error("Too few samples in the common window before column separation.");
    return { ...run, samples, lastTimeS:times[samples-1] };
  });
  function series(label:string, unit:string, values:(g:Grid)=>(i:number)=>number, clock=(g:Grid)=>g.timeline.times) {
    const peaks = grids.map(g => {
      const sample = values(g), times = clock(g);
      let value = sample(0), timeS = times[0];
      for (let i=1;i<times.length && !pastWindow(times[i]);i++) {
        const v = sample(i);
        if (v > value) { value = v; timeS = times[i]; }
      }
      return { value, timeS };
    });
    const changes = peaks.slice(1).map(({value},i) => {
      const absolute = Math.abs(peaks[i].value-value);
      const relative = absolute === 0 ? 0 : absolute / value;
      return { absolute, relative:Number.isFinite(relative) ? relative : null };
    });
    return {label,unit,peaks,changes};
  }
  const metrics = [
    series("Stress ratio","",g => i => g.timeline.governingRatio[i]),
    series("Network motion","mm",g => i => g.timeline.maxDisplacementM[i]*1000),
  ];
  for (const p of grids[0].timeline.probes) if (p.motion) {
    const station = p.motion.point === "node" ? "node" : "bend midpoint";
    metrics.push(series("N"+p.nodeId+" · "+station, "mm", g => {
      const motion = g.timeline.probes.find(q=>q.nodeId === p.nodeId)!.motion!;
      return i => Math.hypot(...motion.translationM[i])*1000;
    }));
  }
  // Midpoints can precede onset even when the right edge of their interval does not.
  for (const node of grids[0].reactions.keys()) {
    const history = (g:Grid) => g.reactions.get(node)!;
    for (const quantity of ["forceKn","momentKnm"] as const) {
      const force = quantity === "forceKn";
      metrics.push(series("N"+node+(force ? " · |F|" : " · |M|"),force ? "kN" : "kN·m",g => {
        const vectors = history(g)[quantity];
        return i => Math.hypot(...vectors[i]);
      },g => history(g).timesS));
    }
  }
  return { format:"piping-grid-review/v1", reviewOnly:true, durationS,
    beforeSeparationS:clipped ? onset : null, runs, metrics };
}

export async function refineTimeGrid(input:unknown, requested:number, solve:(n:number)=>Promise<unknown>,
    active:()=>boolean, original?:SurgeRun) {
  if (!Number.isSafeInteger(requested*4) || !Number.isInteger(requested) || requested < 1)
    throw Error("Check the minimum reach count.");
  const grids = [readGrid(input,requested,original)];
  for (const level of [2,4]) {
    if (!active()) return;
    const result = await solve(level*requested);
    if (!active()) return;
    const grid = readGrid(result,level*requested,original);
    checkNext(grids[grids.length-1],grid);
    grids.push(grid);
  }
  const initial = summarize(grids);
  const withCavities = grids.filter(g => g.separationTime !== undefined && g.separationTime <= g.durationS);
  // Never silently mix separated and unseparated flow in the long-window check.
  const samePipe = grids[0].separationEdge !== null && grids.every(g=>g.separationEdge === grids[0].separationEdge);
  const fullWindow = samePipe && withCavities.length === grids.length ? summarize(grids,true) : undefined;
  return { ...initial, separationMismatch:withCavities.length > 0 && !fullWindow,
    includingCavities:fullWindow && {metrics:fullWindow.metrics,
      samples:fullWindow.runs.map(r=>({count:r.samples,lastTimeS:r.lastTimeS}))} };
}

type Report = NonNullable<Awaited<ReturnType<typeof refineTimeGrid>>>;
const fmt = (x:number) => String(Number(x.toPrecision(5)));
const percent = (x:number) => String(Number((x*100).toPrecision(3)))+"%";
function add(parent:HTMLElement, tag:string, label:string) {
  const el = document.createElement(tag);
  el.textContent = label;
  parent.append(el);
  return el;
}

function gridTable(parent:HTMLElement) {
  const table = document.createElement("table");
  parent.append(table);
  return (label:string, values:string[]) => {
    const row = table.insertRow();
    add(row,"th",label).setAttribute("scope","row");
    for (const value of values) row.insertCell().textContent=value;
    return row;
  };
}

function showPeaks(parent:HTMLElement, result:Report, metrics:Report["metrics"]) {
  const row = gridTable(parent);
  row("Peak", [...result.runs.map(g=>"×"+g.requested/result.runs[0].requested),"Δ last pair"]);
  for (const m of metrics) {
    const change = m.changes[1];
    const tr = row(m.label+(m.unit?" ("+m.unit+")":""),[
      ...m.peaks.map(p=>fmt(p.value)), change.relative === null ? "Zero final peak" : percent(change.relative)
    ]);
    for (const [i,p] of m.peaks.entries()) add(tr.cells[i+1],"small",fmt(p.timeS*1000)+" ms");
    if (change.relative === null || change.relative > 0.05) tr.cells[4].className="sr-flag";
  }
}

function showReport(body:HTMLElement, result:Report) {
  const {runs,metrics,beforeSeparationS:split} = result;
  if (runs[0].missingMotionNodes?.length)
    add(body,"p","Motion history unavailable at "+runs[0].missingMotionNodes.map(id=>"N"+id).join(", ")+
      ". These probes have no movement comparison.").className="issue-row warn";
  const row = gridTable(body);
  row("Requested minimum reaches", runs.map(g=>String(g.requested)));
  row("Actual minimum / total", runs.map(g=>g.shortest+" / "+g.totalReaches));
  row("Time step (ms)", runs.map(g=>fmt(g.timeStepS*1000)));
  row("Max. wave speed adjustment", runs.map(g=>percent(g.maxWaveSpeedAdjustment)));
  row("Samples in comparison", runs.map(g=>String(g.samples)));
  row("Last sample (ms)", runs.map(g=>fmt(g.lastTimeS*1000)));
  const mesh = runs.map(g=>meshSummary(g.meshRefinement));
  const meshRow = row("Modal mesh",mesh.map(m=>m.text));
  mesh.forEach((m,i)=>{ if (m.limited) meshRow.cells[i+1].className="sr-flag"; });
  const basis = runs.map(g=>modalDiagnosticsSummary(g.modalDiagnostics));
  const diagnostics = row("Modal basis",basis.map(d=>d.text));
  basis.forEach((d,i)=>{ if (d.warning) diagnostics.cells[i+1].className="sr-flag"; });
  const issues = row("Full run · stress",runs.map(g=>g.issues?"Review":"No flags"));
  for (const [i,g] of runs.entries()) if (g.issues) issues.cells[i+1].className="sr-flag";
  row("Full run · hydraulics",runs.map(g=>g.hydraulics?"No failure":"Review"));
  if (split !== null) {
    row("First separation",runs.map(g=>g.separationTime === undefined ? "None" :
      (g.separationEdge === null ? "Unknown pipe" : "E"+g.separationEdge)+" · "+fmt(g.separationTime*1000)+" ms"));
    row("Full run · cavity collapses",runs.map(g=>String(g.collapses ?? "Unavailable")));
    const note = result.separationMismatch ? " Separation on one common pipe is unconfirmed. Later peaks withheld." : "";
    add(body,"p","Column separation starts at "+fmt(split*1000)+" ms on the earliest grid. "+
      "Only earlier samples enter this table."+note).className="issue-row warn";
  }
  add(body,"strong", split !== null ? "Before column separation" : "Through "+fmt(result.durationS)+" s");
  showPeaks(body,result,metrics);
  add(body,"p","Δ compares the last two peaks relative to the finest grid. Changes above 5% or with no usable denominator are highlighted for review.");
  if (result.includingCavities) {
    const extra = add(body,"details","");
    add(extra,"summary","Include cavity response · through "+fmt(result.durationS)+" s");
    add(extra,"p","Cavity collapses are sensitive to discretization. These values include events after column separation.").className="issue-row warn";
    showPeaks(extra,result,result.includingCavities.metrics);
  }
  for (const r of runs) {
    const messages = [...r.warnings];
    if (r.issues) messages.unshift("Stress checks · "+r.issues);
    if (!messages.length) continue;
    const details=add(body,"details","");
    add(details,"summary","Requested "+r.requested+" · warnings ("+messages.length+")");
    for (const w of messages) add(details,"p",w);
  }
  add(body,"p","Each grid uses its own sample times. Pipe spacing and wave speeds can also change. Similar peaks do not establish convergence.");
}

export function offerTimeGrid(parent:HTMLElement, data:unknown, requested:number,
    solve:(n:number)=>Promise<unknown>, download:(report:Report)=>void, original:SurgeRun) {
  const anchor = parent.querySelector(".surge-refine") ?? parent.querySelector(".surge-trace");
  if (!anchor) return;
  const panel = document.createElement("section");
  panel.className = "surge-grid";
  panel.setAttribute("aria-label","Time grid refinement");
  panel.innerHTML = '<header><strong>Time grid refinement</strong><button type="button" class="btn btn-xs">Compare three grids</button></header>' +
    '<p role="status"></p><div></div>';
  const button = panel.querySelector("button")!, status = panel.querySelector("p")!;
  status.textContent = "Repeat with "+requested*2+" and "+requested*4+" requested reaches. Keep the event, probes and modes fixed.";
  anchor.after(panel);
  button.onclick = async () => {
    button.disabled=true;
    try {
      const report = await refineTimeGrid(data,requested,n=>{
        status.textContent="Solving grid "+(n===requested*2?2:3)+" of 3 · "+n+" requested reaches…";
        return solve(n);
      },()=>panel.isConnected,original);
      if (!report || !panel.isConnected) return;
      showReport(panel.querySelector("div")!,report);
      status.textContent=report.runs[0].modes+" modes · "+fmt(report.durationS)+" s requested · Original results and exports unchanged.";
      button.textContent="Export grid JSON";
      button.onclick=()=>download(report);
    } catch(e) {
      status.textContent=e instanceof Error ? e.message : "No comparison available.";
    } finally {
      button.disabled=false;
    }
  };
}
