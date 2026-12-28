import { modalDiagnosticsSummary } from "./surge-diagnostics.ts";
import { massSummary } from "./surge-mass.ts";
import type { SurgeTrace } from "./surge-trace.ts";
import { nearestStep, plotIndices, surgeTimeline, timelineCsv } from "./surge-timeline.ts";
import { measurementControls } from "./surge-measurements-view.ts";
import "./surge-timeline.css";

const fmt = (value: number) => String(Number(value.toPrecision(6)));
type Download = (name: string, content: string, mime: string) => void;

export function renderTimeline(out: HTMLElement, data: Record<string, unknown>, history: Record<string, unknown>,
  nodeName: (id: number) => string, verified: boolean, issues: string, trace: SurgeTrace | undefined, download?: Download) {
  const model = surgeTimeline(data, history);
  if (!model) {
    const warning = document.createElement("p");
    warning.className = "issue-row warn";
    warning.textContent = "Shared timeline unavailable. Check the saved probe IDs, samples and time grids.";
    out.append(warning);
    return;
  }
  const { times, probes, probeSteps, probeIndex, maxDisplacementM, governingRatio } = model;
  const last = times.length - 1;
  const sparse = probeSteps.length !== times.length;
  const section = document.createElement("section");
  section.className = "surge-timeline";
  section.setAttribute("aria-label","Synchronized surge history");
  // Only fixed markup. All solver values and node names are inserted as text.
  section.innerHTML = `<header><h4>Hydraulic &amp; structural history</h4>
      <label>Probe <select aria-label="Timeline head probe"></select></label>
      <label>Motion <select aria-label="Timeline motion component">
        <option>|u|</option><option>X</option><option>Y</option><option>Z</option>
      </select></label>
      <button type="button" class="btn btn-xs">Export timeline CSV</button></header>
    <div class="st-control"><output></output><input type="range" min="0" step="1" aria-label="Shared history cursor">
      <label><input type="checkbox"> Shared steps only</label></div>
    <table aria-label="Probe and network readings">
      <thead><tr><th>Signal</th><th>At cursor</th><th>Time (s)</th><th>Jump to peak</th></tr></thead>
      <tbody></tbody><tfoot><tr><td colspan="2"></td><td><div></div></td><td></td></tr></tfoot>
    </table>
    <p class="st-scope"><span></span> Max |u| and stress use (SUS + transient) are network maxima.
      The governing node or pipe may change.</p><p class="st-grid"></p>`;
  out.append(section);
  const select = section.querySelector("select")!;
  const component = section.querySelectorAll("select")[1];
  const save = section.querySelector("button")!;
  const range = section.querySelector<HTMLInputElement>("input[type=range]")!;
  const shared = section.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  const time = section.querySelector("output")!;
  const body = section.querySelector("tbody")!;
  const ticks = section.querySelector("tfoot div")!;
  const scope = section.querySelector<HTMLElement>(".st-scope")!;
  const grid = section.querySelector<HTMLElement>(".st-grid")!;
  for (const {nodeId} of probes) {
    const id = "N" + nodeId, label = nodeName(nodeId);
    select.add(new Option(!label || label === id ? id : id + " · " + label,String(nodeId)));
  }
  shared.parentElement!.hidden = !sparse;
  const location = scope.querySelector("span")!;
  const duration = typeof data.durationS==="number" ? data.durationS : Infinity;
  const outside = document.createElement("strong");
  outside.className = "st-outside";
  outside.textContent = "After duration";
  outside.hidden = true;
  time.after(outside);
  if (times[last]>duration) {
    const notice = document.createElement("p");
    notice.className = "st-window";
    notice.textContent = "Final step ends at "+fmt(times[last]*1000)+" ms, after the "+fmt(duration*1000)+
      " ms duration. Peaks and CSV include the full step.";
    notice.title = "Duration "+duration+" s · Last boundary "+times[last]+" s";
    section.querySelector(".st-control")!.before(notice);
  }
  const warnings = [massSummary(history.modalMass).warning, modalDiagnosticsSummary(history.modalDiagnostics).warning];
  for (const warning of warnings) if (warning) {
    const message = document.createElement("strong");
    message.className = "issue-row warn";
    message.textContent = warning + ". ";
    scope.prepend(message);
  }
  if (Array.isArray(history.warnings)) {
    for (const message of history.warnings) {
      if (typeof message !== "string" || !/probe motion/i.test(message)) continue;
      const warning = document.createElement("p");
      warning.className = "issue-row warn";
      warning.textContent = message;
      section.append(warning);
    }
  }
  if (!verified) {
    const alert = document.createElement("strong");
    alert.textContent = "Unverified structural estimate. ";
    scope.prepend(alert);
  }
  grid.textContent = probeSteps.length + " head samples · " + times.length + " structural samples · independent vertical scales." +
    (sparse ? " Head peak uses saved samples only. A dash marks an unsaved head. No interpolation." : "");
  for (const f of [0,0.5,1]) {
    const tick = document.createElement("span");
    tick.textContent = fmt(f*times[last]);
    ticks.append(tick);
  }
  save.hidden = !download;
  save.onclick = () => download?.("surge-timeline-N" + select.value + ".csv",
    timelineCsv(model,select.selectedIndex,verified,issues,trace), "text/csv;charset=utf-8");

  const headTimes = probeSteps.map(i => times[i]);
  const updates: ((i:number)=>void)[] = [];
  let step = 0;
  function seek(i: number) {
    // Peak buttons must always reveal the actual peak, even in a gap between probes.
    if (probeIndex[i] < 0) shared.checked = false;
    step = i;
    range.max = String(shared.checked ? probeSteps.length-1 : last);
    range.value = String(shared.checked ? probeIndex[i] : i);
    time.textContent = fmt(times[i]) + " s";
    time.title = times[i] + " s · step " + i;
    outside.hidden = times[i]<=duration;
    range.setAttribute("aria-valuetext",time.title+(outside.hidden?"":" · After duration"));
    for (const update of updates) update(i);
  }
  function seekTime(t: number) {
    seek(shared.checked ? probeSteps[nearestStep(headTimes,t)] : nearestStep(times,t));
  }
  shared.onchange = () => seekTime(times[step]);
  range.oninput = () => seek(shared.checked ? probeSteps[range.valueAsNumber] : range.valueAsNumber);

  function signal(name: string, unit: string, factor: number, values: number[],
    kind: "head" | "motion" | "network" | "stress") {
    const row = body.insertRow();
    row.className = "st-" + kind;
    const local = kind === "head";
    const loaded = comparison?.current();
    const paired = loaded && (local ? loaded.axis === 0 : kind === "motion" && loaded.axis > 0)
      ? loaded : undefined;
    const signed = kind === "motion" && component.selectedIndex > 0;
    const label = document.createElement("th");
    label.scope = "row";
    label.textContent = name + " · " + unit;
    row.append(label);
    const reading = row.insertCell(), chart = row.insertCell(), button = document.createElement("button");
    const simulated = document.createTextNode("");
    reading.append(simulated);
    let min = 0, max = 0;
    for (let i=1; i<values.length; i++) {
      if (values[i] < values[min]) min = i;
      if (values[i] > values[max]) max = i;
    }
    const at = (j:number) => local ? probeSteps[j] : j;
    const lo = values[min];
    // A constrained axis can carry modal roundoff even at a large bend.
    // Preserve the values but avoid magnifying sub-picometre residuals.
    const tiny = kind === "motion" && Math.max(Math.abs(lo),Math.abs(values[max])) < 1e-12;
    let bottom = lo, top = values[max];
    if (paired) {
      for (const value of paired.values) {
        bottom = Math.min(bottom, value);
        top = Math.max(top, value);
      }
    }
    const flat = tiny && !paired;
    const span = flat ? 0 : top - bottom;
    if (flat && lo !== values[max]) location.append(" Trace flattened below 10⁻¹² m.");
    const x = (i:number) => 640 * (times[i]/times[last]);
    const y = (v:number) => span > 0 ? 60 - 52*((v-bottom)/span) : 34;
    const display = (v:number) => fmt(v*factor);
    // Preserve the sign at the largest excursion. On ties select the earliest.
    const peak = signed && (Math.abs(lo) > Math.abs(values[max]) ||
      (Math.abs(lo) === Math.abs(values[max]) && min < max)) ? min : max;
    button.type = "button";
    button.textContent = display(values[peak]);
    button.title = "Peak " + name + " at " + fmt(times[at(peak)]) + " s";
    if (times[at(peak)]>duration) {
      button.classList.add("st-late-peak");
      button.title += " · After duration";
    }
    button.setAttribute("aria-label",button.title);
    button.onclick = () => seek(at(peak));
    row.insertCell().append(button);
    chart.innerHTML = `<svg viewBox="0 0 640 68" preserveAspectRatio="none" aria-hidden="true"><path/><line y1="0" y2="68"/></svg><i></i>`;
    const svg = chart.querySelector("svg")!, path = chart.querySelector("path")!;
    const cursor = chart.querySelector("line")!, dot = chart.querySelector("i")!;
    if (signed && !flat && bottom < 0 && top > 0) {
      const zero = document.createElementNS("http://www.w3.org/2000/svg","line");
      zero.setAttribute("x2","640");
      zero.setAttribute("y1",String(y(0)));
      zero.setAttribute("y2",String(y(0)));
      zero.classList.add("st-zero");
      svg.prepend(zero);
    }
    const points = plotIndices(times,values,local ? probeSteps : undefined);
    // Show sparse heads as individual samples rather than a continuous signal.
    path.setAttribute("d",points.map((j,k) =>
      (k && !(local && sparse) ? "L" : "M") + x(at(j)).toFixed(2) + "," + y(values[j]).toFixed(2)
      + (local && sparse ? "v0.1" : "")).join(""));
    if (local && sparse) path.classList.add("st-points");
    if (paired) {
      const dots = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const indices = plotIndices(times, paired.values, paired.steps);
      dots.setAttribute("d", indices.map(j => "M" + x(paired.steps[j]).toFixed(2) +
        "," + y(paired.values[j]).toFixed(2) + "v0.1").join(""));
      dots.classList.add("st-observations");
      svg.insertBefore(dots, cursor);
      const caption = document.createElement("small");
      caption.textContent = paired.synthetic ? "Synthetic dots" : "Field dots";
      label.append(caption);
      const delta = document.createElement("small");
      reading.append(delta);
      const index = new Map(paired.steps.map((index, j) => [index, j]));
      updates.push(i => {
        const j = index.get(i);
        delta.textContent = j === undefined ? "Δ —" : "Δ " + display(paired.residuals[j]);
        delta.title = j === undefined ? "No reading at this step" : "Reading " + display(paired.values[j]) + " " + unit;
      });
    }
    chart.title = "Min " + display(lo) + " · Max " + display(values[max]) + " " + unit + " · Click to seek";
    const point = (e: PointerEvent) => {
      const rect = svg.getBoundingClientRect();
      if (rect.width) seekTime((e.clientX - rect.left)/rect.width*times[last]);
    };
    svg.onpointerdown = e => {
      if (e.button !== 0) return;
      svg.setPointerCapture(e.pointerId);
      point(e);
    };
    svg.onpointermove = e => { if (svg.hasPointerCapture(e.pointerId)) point(e); };
    updates.push(i => {
      const j = local ? probeIndex[i] : i;
      const px = x(i);
      cursor.setAttribute("x1",String(px));
      cursor.setAttribute("x2",String(px));
      dot.hidden = j < 0;
      simulated.data = j < 0 ? "—" : display(values[j]);
      reading.title = j < 0 ? "No head recorded at this time" : values[j]*factor + " " + unit;
      if (j < 0) return;
      dot.style.left = (100*px/640) + "%";
      dot.style.top = (100*y(values[j])/68) + "%";
    });
    return at(peak);
  }
  function draw(initial: boolean) {
    body.replaceChildren();
    updates.length = 0;
    const {nodeId,headM,motion} = probes[select.selectedIndex];
    const peak = signal("Head","m",1,headM,"head");
    component.parentElement!.hidden = !motion;
    if (motion) {
      const axis = component.selectedIndex - 1;
      const values = motion.translationM.map(v => axis < 0 ? Math.hypot(...v) : v[axis]);
      location.textContent = "N" + nodeId + (motion.point === "bendMidpoint" ? " · Bend midpoint" : "") +
        " · Dynamic motion in plant axes." + (axis < 0 ? "" : " Peak keeps the sign of the largest excursion.");
      signal("N" + nodeId + " " + (axis < 0 ? "|u|" : "u" + component.value),"mm",1000,values,"motion");
    } else {
      location.textContent = "Head only at N" + nodeId + ". Local motion unavailable.";
    }
    signal("Max |u|","mm",1000,maxDisplacementM,"network");
    signal("Stress use","%",100,governingRatio,"stress");
    seek(initial ? peak : step);
  }
  const comparison = trace && download
    ? measurementControls(section, model, trace, select, component, download, () => draw(false), seek)
    : undefined;
  select.onchange = () => { comparison?.changeProbe(); draw(false); };
  component.onchange = () => { comparison?.changeAxis(); draw(false); };
  draw(true);
}
