import { meshSummary } from "./surge-mesh.ts";
import { modalDiagnosticsSummary } from "./surge-diagnostics.ts";
import { projectionFlags } from "./surge-dampers.ts";
import { massSummary } from "./surge-mass.ts";
import { modalLoads } from "./surge-modal-loads.ts";
import { resolveSurgeRun, stressIssues, type SurgeTrace, type SurgeRun } from "./surge-trace.ts";
import { surgeTimeline } from "./surge-timeline.ts";

type Data = Record<string, unknown>;
export function modalHistory(input: unknown) {
  const data = input as Data;
  const h = data?.structuralHistory as Data;
  const frequencies = h?.frequenciesHz;
  const timeline = h && surgeTimeline(data,h);
  if (!timeline || !Array.isArray(frequencies) || !frequencies.length ||
      !frequencies.every(v => Number.isFinite(v) && v > 0) || timeline.governingRatio.some(r => r < 0))
    throw Error("Incomplete modal history. Check the retained modes and probe samples.");
  const warnings = [...new Set([data.warnings,h.warnings].flatMap(list =>
    Array.isArray(list) ? list.filter(v => typeof v === "string") : []))];
  const separation = data.columnSeparation as Data | undefined;
  return { timeline, frequencies, modes:frequencies.length, warnings,
    separation:!!separation && Object.keys(separation).length > 0,
    separationTime:typeof separation?.timeS === "number" ? separation.timeS : undefined,
    issues:stressIssues(h).split("|").join(", "),
    supports:h.supportModeCheck, dampers:h.damperModeCheck, hydraulics:data.pass === true };
}

// These two requests are made from the same captured inputs. Compare signed
// components simultaneously. Subtracting two peak magnitudes could miss an
// entire reversal. A different structural mesh is possible at higher mode counts.
export function compareModalRuns(base: unknown, refined: unknown) {
  const a = modalHistory(base), b = modalHistory(refined);
  if (b.modes <= a.modes) throw Error("The second solve did not retain more modes.");
  const x = a.timeline, y = b.timeline;
  const same = (l: number[], r: number[]) => l.length === r.length && l.every((v,i)=>v === r[i]);
  if (!same(x.times,y.times) || !same(x.probeSteps,y.probeSteps))
    throw Error("The solver clocks differ. No samples have been interpolated.");
  if (x.probes.length !== y.probes.length) throw Error("Different probe sets.");
  const probes = x.probes.map(p => {
    const q = y.probes.find(v => v.nodeId === p.nodeId);
    if (!q || q.motion?.point !== p.motion?.point) throw Error("Different physical probe locations.");
    if (!same(p.headM,q.headM)) throw Error("Recorded hydraulic heads changed between runs.");
    if (!p.motion || !q.motion) return;
    let peak = -1, time = 0, xyz = [0,0,0];
    for (const [i,v] of p.motion.translationM.entries()) {
      const w = q.motion.translationM[i];
      const delta = [(w[0]-v[0])*1000, (w[1]-v[1])*1000, (w[2]-v[2])*1000];
      const magnitude = Math.hypot(...delta);
      if (!Number.isFinite(magnitude)) throw Error("Probe motion exceeds the numeric range.");
      if (magnitude > peak) { peak = magnitude; xyz = delta; time = x.times[i]; }
    }
    return { id:p.nodeId, point:p.motion.point, peak, time, xyz };
  }).filter(v => v !== undefined);
  const summary = ({timeline,frequencies: _frequencies,...info}: ReturnType<typeof modalHistory>) => ({
    ...info, ratio:timeline.governingRatio.reduce((m,x)=>Math.max(m,x),0)
  });
  return {runs:[summary(a),summary(b)], samples:x.times.length, probes};
}

function repeatSettings(run: SurgeRun) {
  const { stress } = run.settings;
  return { ...run.settings, stress:{ ...stress, modes:2 * Number(stress.modes) } };
}

export function modalReview(base: unknown, refined: unknown, run: SurgeRun, original: SurgeTrace, second: SurgeTrace) {
  if (original.run === second.run || [original,second].some(t => t.revision !== original.revision ||
      t.condition !== original.condition || t.event !== run.settings.event.kind || t.edge !== run.settings.event.edgeId))
    throw Error("Run identities or model revisions do not match this comparison.");
  const a = resolveSurgeRun(run,base);
  const b = resolveSurgeRun({settings:repeatSettings(run), requested_supports:run.requested_supports},refined);
  const result = compareModalRuns(base,refined);
  if (a.resolved.durationS !== b.resolved.durationS) throw Error("The two run durations differ.");
  for (const r of result.runs) {
    if (r.separation && (r.separationTime === undefined || !Number.isFinite(r.separationTime) ||
        r.separationTime < 0 || r.separationTime > a.resolved.lastSampleS))
      throw Error("Column separation has no valid onset time.");
  }
  if (result.runs[0].separationTime !== result.runs[1].separationTime)
    throw Error("Column separation changed between hydraulic runs.");
  const changes = modalLoads(base,refined,a);
  return {
    format:"piping-mode-refinement/v1", verdict:null, ...result,
    scope:"Sensitivity only. Structural mesh may change. Includes the final solver interval and any separated flow.",
    runs:result.runs.map((summary,i) => ({...summary, trace:i ? second : original, ...(i ? b : a)})),
    motionUnits:"mm", timeUnits:"s",
    reactions:{side:"onPipe", axes:"global XYZ", operation:"second - original",
      clock:"interval midpoint", forceUnits:"kN", momentUnits:"kN·m", changes}
  };
}

export function offerRefinement(parent: HTMLElement, data: unknown, submission: SurgeRun, original: SurgeTrace,
    run: (settings: SurgeRun["settings"]) => Promise<{ secondTrace: SurgeTrace; second: unknown }>,
    download: (report: ReturnType<typeof modalReview>) => void) {
  const requested = Number(submission.settings.stress.modes);
  const trace = parent.querySelector(".surge-trace");
  if (!trace || !Number.isSafeInteger(requested) || !Number.isSafeInteger(2*requested) || requested < 1) return;
  const panel = document.createElement("section");
  panel.className = "surge-refine";
  panel.setAttribute("aria-label","Mode refinement");
  panel.innerHTML = '<header><strong>Mode refinement</strong><button type="button" class="btn btn-xs"></button></header>' +
    '<p role="status">Repeat this event with twice the requested modes. The structural mesh may also change.</p><div></div>';
  const status = panel.querySelector("p")!, button = panel.querySelector("button")!;
  const body = panel.querySelector("div")!;
  button.textContent = "Compare with " + requested*2 + " modes";
  trace.after(panel);
  const fmt = (x:number) => String(Number(x.toPrecision(5)));
  const add = (tag:string, text:string, target:HTMLElement = body) => {
    const el = document.createElement(tag);
    el.textContent = text;
    target.append(el);
    return el;
  };
  const check = (status:unknown) => status === "withinThreshold" ? "Within threshold"
    : status === "notCompared" ? "Not compared" : status === "review" ? "Review" : "Unknown";
  const issueNames = new Map([
    ["modeNotCompared","No smaller modal basis"], ["bilinearInitialStiffness","Initial stop stiffness only"],
    ["ignoredBend","Check ignored bend radii"],
    ["unverifiedSif","Check stress intensification factors"],
    ["modeSensitive","Sensitive to mode count"], ["spanMeshLimit","Mesh limit"],
    ["sustainedContactFallback","Contact unverified"], ["coarseTimeStep","Coarse time step"],
  ]);
  const describe = (issues:string) => issues ? issues.split(", ").map(i=>issueNames.get(i) ?? i).join(" · ") : "No flags";
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = "Repeating the captured event…";
    try {
      const {second,secondTrace} = await run(repeatSettings(submission));
      if (!panel.isConnected) return;
      const result = modalReview(data,second,submission,original,secondTrace);
      button.hidden = true;
      status.textContent = result.samples + " structural samples · Same saved heads. Original results and exports are unchanged.";
      const table = document.createElement("table");
      const save = document.createElement("button");
      save.type = "button";
      save.className = "btn btn-xs";
      save.textContent = "Export mode comparison JSON";
      save.onclick = () => download(result);
      panel.querySelector("header")!.append(save);
      body.append(table);
      const row = (caption:string, ...values:string[]) => {
        const tr = table.insertRow();
        add("th",caption,tr);
        for (const text of values) tr.insertCell().textContent = text;
        return tr.cells;
      };
      const [a,b] = result.runs;
      row("Run","Original · "+original.run.slice(0,8),"Second · "+secondTrace.run.slice(0,8));
      row("Requested modes",String(requested),String(2*requested));
      row("Retained modes",String(a.modes),String(b.modes));
      const mesh = result.runs.map(r=>meshSummary(r.resolved.meshRefinement));
      const meshRow = row("Modal mesh",...mesh.map(m=>m.text));
      mesh.forEach((m,i)=>{ if (m.limited) meshRow[i+1].className = "sr-flag"; });
      const basis = result.runs.map(r=>modalDiagnosticsSummary(r.resolved.modalDiagnostics));
      const basisRow = row("Modal basis",...basis.map(d=>d.text));
      basis.forEach((d,i)=>{ if (d.warning) basisRow[i+1].className = "sr-flag"; });
      const mass = result.runs.map(r=>massSummary(r.resolved.modalMass));
      const massRow = row("Cumulative modal mass",...mass.map(m=>[m.text,m.warning].filter(Boolean).join(" · ")));
      mass.forEach((m,i)=>{ if (m.warning) massRow[i+1].className = "sr-flag"; });
      const peaks = row("Peak stress ratio",fmt(a.ratio),fmt(b.ratio));
      const flags = row("Stress checks",describe(a.issues),describe(b.issues));
      const loads = row("Support checks",check(a.supports),check(b.supports));
      const damperFlags = result.runs.map(r => projectionFlags(r.settings.stress.dampers, r.resolved.damperMotion));
      const deviceChecks = row("Damper checks", ...result.runs.map((r,i) =>
        damperFlags[i].length ? "Review · " + damperFlags[i].join(" · ") : check(r.dampers)));
      result.runs.forEach((r,i) => {
        if (damperFlags[i].length || r.dampers === "review") deviceChecks[i+1].className = "sr-flag";
      });
      row("Hydraulics",...result.runs.map(r=>r.hydraulics ? "No failure" : "Review"));
      for (const [i,run] of result.runs.entries()) {
        if (run.supports === "review") loads[i+1].className = "sr-flag";
        if (run.ratio > 1) peaks[i+1].className = "sr-flag";
        if (run.issues) {
          flags[i+1].className = "sr-flag";
          flags[i+1].title = run.issues;
        }
      }
      add("p","Stress and load checks compare each run against its own smaller basis. The structural mesh may change.");
      const separated = result.runs.find(r=>r.separation);
      if (separated) {
        const time = separated.separationTime;
        add("p","Column separation" + (time === undefined ? "" : " at " + fmt(time) + " s") +
          ". Comparison includes later samples. Check the cavity model and warnings before using these values.").className="issue-row warn";
      }
      const {changes} = result.reactions;
      if (changes.length) {
        const {durationS,lastSampleS,steps} = a.resolved;
        const section = document.createElement("section");
        section.className = "modal-loads";
        section.setAttribute("aria-label","Support reaction changes");
        body.append(section);
        add("strong","Peak reaction changes on pipe · second − original",section);
        const {supportMidpoints,lastMidpointS} = a.resolved.sampleWindow;
        if (supportMidpoints<steps) add("p",supportMidpoints+" of "+steps+
          " midpoints inside the nominal duration. The comparison includes the last midpoint at "+
          fmt(lastMidpointS)+" s.",section).className="issue-row warn";
        add("p",steps+" interval midpoints · Global XYZ · Duration "+fmt(durationS)+
          " s · Last step ends at "+fmt(lastSampleS)+" s",section);
        for (const {nodeId,forceKn,momentKnm} of changes) {
          const card = document.createElement("div");
          section.append(card);
          add("b","N"+nodeId,card);
          for (const [label,d,unit] of [["ΔF",forceKn,"kN"],["ΔM",momentKnm,"kN·m"]] as const) {
            const line = document.createElement("div");
            card.append(line);
            add("span",label+" · "+fmt(d.magnitude)+" "+unit+" at "+fmt(d.timeS)+" s",line);
            add("span","ΔXYZ ("+d.delta.map(fmt).join(", ")+") "+unit,line);
            if (d.timeS > durationS) add("b","After nominal duration",line).className="issue-row warn";
          }
        }
      } else add("p","No support histories requested. Record support loads to compare reactions.");
      if (result.probes.length) {
        add("strong","Largest motion change · second − original");
        for (const p of result.probes) {
          const point = p.point === "node" ? "node" : "bend midpoint";
          const line = add("p","N"+p.id+" · "+point+" · "+fmt(p.peak)+" mm at "+fmt(p.time)+
            " s · ΔXYZ ("+p.xyz.map(fmt).join(", ")+") mm");
          if (p.time>a.resolved.durationS) add("b"," · After nominal duration",line).className="issue-row warn";
        }
      } else add("p","No signed probe motion was recorded.");
      for (const [i,r] of result.runs.entries()) if (r.warnings.length) {
        const details=document.createElement("details");
        add("summary",(i ? "Second" : "Original")+" run warnings ("+r.warnings.length+")", details);
        for (const message of r.warnings) add("p",message,details);
        body.append(details);
      }
      add("p","Sensitivity check only. Close results do not establish convergence or field accuracy.");
    } catch(e) {
      status.textContent = e instanceof Error ? e.message : "No comparison available.";
      button.disabled = false;
    }
  };
}
