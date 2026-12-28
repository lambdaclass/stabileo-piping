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
  const issues = Array.isArray(h.verificationIssues) ? h.verificationIssues : undefined;
  const warnings = [...new Set([data.warnings,h.warnings].flatMap(list =>
    Array.isArray(list) ? list.filter(v => typeof v === "string") : []))];
  const separation = data.columnSeparation as Data | undefined;
  return { timeline, frequencies, modes:frequencies.length, warnings,
    separation:!!separation && Object.keys(separation).length > 0,
    separationTime:typeof separation?.timeS === "number" ? separation.timeS : undefined,
    issues:h.verified === true && issues?.length === 0 ? "" : issues?.join(", ") || "unverified",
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

export function offerRefinement(parent: HTMLElement, data: unknown, requested: number, run: () => Promise<unknown>) {
  const trace = parent.querySelector(".surge-trace");
  if (!trace || !Number.isSafeInteger(requested) || requested < 1) return;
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
    ["modeSensitive","Sensitive to mode count"], ["spanMeshLimit","Mesh limit"],
    ["sustainedContactFallback","Contact unverified"], ["coarseTimeStep","Coarse time step"],
  ]);
  const describe = (issues:string) => issues ? issues.split(", ").map(i=>issueNames.get(i) ?? i).join(" · ") : "No flags";
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = "Repeating the captured event…";
    try {
      const second = await run();
      if (!panel.isConnected) return;
      const result = compareModalRuns(data,second);
      button.hidden = true;
      status.textContent = result.samples + " shared steps · Same saved heads. Original results and exports are unchanged.";
      const table = document.createElement("table");
      body.append(table);
      const row = (caption:string, ...values:string[]) => {
        const tr = table.insertRow();
        add("th",caption,tr);
        for (const text of values) tr.insertCell().textContent = text;
        return tr.cells;
      };
      const [a,b] = result.runs;
      row("Retained modes",String(a.modes),String(b.modes));
      const peaks = row("Peak stress ratio",fmt(a.ratio),fmt(b.ratio));
      const flags = row("Stress checks",describe(a.issues),describe(b.issues));
      row("Support checks",check(a.supports),check(b.supports));
      row("Damper checks",check(a.dampers),check(b.dampers));
      row("Hydraulics",...result.runs.map(r=>r.hydraulics ? "No failure" : "Review"));
      for (const [i,run] of result.runs.entries()) {
        if (run.ratio > 1) peaks[i+1].className = "sr-flag";
        if (run.issues) {
          flags[i+1].className = "sr-flag";
          flags[i+1].title = run.issues;
        }
      }
      const separated = result.runs.find(r=>r.separation);
      if (separated) {
        const time = separated.separationTime;
        add("p","Column separation" + (time === undefined ? "" : " at " + fmt(time) + " s") +
          ". Comparison includes later samples. Check the cavity model and warnings before using these values.").className="issue-row warn";
      }
      if (result.probes.length) {
        add("strong","Largest simultaneous change · second − original");
        for (const p of result.probes) {
          const point = p.point === "node" ? "node" : "bend midpoint";
          add("p","N"+p.id+" · "+point+" · "+fmt(p.peak)+" mm at "+fmt(p.time)+" s · ΔXYZ ("+p.xyz.map(fmt).join(", ")+") mm");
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
