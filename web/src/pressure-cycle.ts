import type { WallFocus } from "./pressure-examples.ts";
import { wallPanel } from "./pressure-wall.ts";
import { stressInspector, stressExports } from "./pressure-stress.ts";
import { referenceView } from "./pressure-reference-view.ts";
import { bendComparison } from "./pressure-cycle-bends.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import { pressurePlayback, type PressurePlayback } from "./pressure-playback.ts";
import type { Issue, PipingNetwork } from "./types.ts";
import "./pressure-cycle.css";

interface Contact {
  nodeId: number;
  gapId: number;
  state: string;
  normal: number[];
  normalKn: number;
  frictionKn: number[];
  relativeM: number[];
  openingM: number;
  limitKn: number;
}
interface Location {
  edgeId: number;
  elementId: number;
  end: "start" | "end";
  surface: "inner" | "outer";
  angleDeg: number;
  radialDirection: [number,number,number];
}
export interface PressureCycle {
  fromCondition: string;
  toCondition: string;
  stepsPerLeg: number;
  cycles: number;
  steps: {
    factor: number;
    pressurePa: number;
    contacts: Contact[];
    motions: {nodeId:number; displacementM:number[]}[];
    stresses: (Location & {vonMisesMpa:number})[];
  }[];
  stressRanges: (Location & {rangeMpa:number; fromStep:number; toStep:number; involvesInitialState:boolean})[];
  cycleSummaries: {
    cycle: number;
    contacts: { gapId: number; nodeId: number; residualM: number[]; frictionChangeKn: number[] }[];
  }[];
  stepSensitivity?: {
    coarserStepsPerLeg: number;
    comparedSteps: number;
    maxMotionDifferenceM: number;
    maxFrictionDifferenceKn: number;
    maxNormalDifferenceKn: number;
    stateChanges: number;
    firstStateChange?: { step: number; gapId: number; nodeId: number; coarserState: string; requestedState: string };
  };
  bendSensitivity?: {
    baseChordsPerBend:number; refinedChordsPerBend:number; bendCount:number; comparedSteps:number;
    maxMotionDifferenceM:number; maxFrictionDifferenceKn:number; maxNormalDifferenceKn:number;
    maxStressDifferenceMpa?:number; maxRangeDifferenceMpa?:number; stateChanges:number;
    firstStateChange?: {step:number; gapId:number; nodeId:number; baseState:string; refinedState:string};
  };
  wallContactStudy?: {
    rigidTeeNodes:number[];
    flexibleTeeNodes:number[];
    solidMesh?:{sectors:number;layers:number;nodesPerBrick:number};
    elements:number;
    harmonicOrder?:number;
    stateDifferences:number;
    maxNormalDifferenceKn:number;
    maxOpeningDifferenceM:number;
    adaptive:{
      steps:{pressurePa:number;contacts:Contact[]}[];
      toleranceN:number; solves:number; solvesPerStep:number[]; subdivisions:number; maxDepth:number;
    };
    refinement:{stepsPerLeg:number; maxNormalDifferenceKn:number; maxOpeningDifferenceM:number; stateDifferences:number};
    steps:{pressurePa:number; contacts:Contact[]}[];
  };
  bendOpeningStudy?: {
    bendOpenings: {nodeId: number; microRadPerMpa: number}[];
    stepSensitivity?: PressureCycle["stepSensitivity"];
    steps: {pressurePa: number; contacts: Contact[]}[];
  };
  warnings: string[];
}

const axes = ["X", "Y", "Z"];
const fmt = (x: number) => Math.abs(x) < 1e-10 ? "0" : String(Number(x.toPrecision(5)));
const cycleAt = (i: number, n: number) => Math.max(1, Math.ceil(i / (2*n)));

const quote = (s: string) => '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';

function csv(data: PressureCycle, wall?: "uniform" | "adaptive") {
  const lines = ["from_condition,to_condition,cycle,step,pressure_Pa,node,gap,state,normal_x,normal_y,normal_z,normal_kN,limit_kN,friction_on_pipe_x_kN,friction_on_pipe_y_kN,friction_on_pipe_z_kN,relative_x_m,relative_y_m,relative_z_m,opening_m,scope"];
  const study = data.wallContactStudy;
  const teeScope = study?.flexibleTeeNodes.length
    ? " · flexible tees "+study.flexibleTeeNodes.map(id=>"N"+id).join(" ")+" · continuous solid wall · welds and reinforcement excluded · stick/slide can depend on mesh · no design loads"
    : study?.rigidTeeNodes.length ? " · rigid tees "+study.rigidTeeNodes.map(id=>"N"+id).join(" ")+" · no fitting flexibility · contact state and friction may differ · no design loads" : "";
  const steps = wall === "adaptive" ? study!.adaptive.steps : wall ? study!.steps : data.steps;
  steps.forEach((s, i) => {
    for (const c of s.contacts) lines.push([
      quote(data.fromCondition), quote(data.toCondition), i ? cycleAt(i,data.stepsPerLeg) : 0, i,
      s.pressurePa, c.nodeId, c.gapId, c.state, ...c.normal, c.normalKn, c.limitKn,
      ...c.frictionKn, ...c.relativeM, c.openingM, wall ? `3D wall contacts only · ${wall}${teeScope} · without design verdict` : "Pressure-only diagnostic without design verdict",
    ].join(","));
  });
  return lines.join("\r\n");
}

export function showPressureCycle(root: HTMLElement, data: PressureCycle, row: (issue: Issue) => HTMLElement,
  download: (name: string, text: string, mime: string) => void, network: PipingNetwork,
  prepare: () => PipingViewer3D, focus?: WallFocus) {
  let playback: PressurePlayback | undefined;
  let viewer: PipingViewer3D | undefined;
  const {steps, stepsPerLeg:n} = data;
  const panel = document.createElement("div");
  panel.className = "pressure-review";
  const plot = document.createElement("div");
  const controls = document.createElement("div");
  const face = document.createElement("select");
  face.setAttribute("aria-label","Pressure contact");
  steps[0].contacts.forEach((c,i) => face.add(new Option(`N${c.nodeId} · Gap ${c.gapId}`, String(i))));
  const axis = document.createElement("select");
  axis.setAttribute("aria-label","Friction component");
  axes.forEach((a,i) => axis.add(new Option("Friction " + a, String(i))));
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = String(steps.length - 1);
  slider.value = String(focus?.step ?? n);
  if (focus) {
    const j = steps[0].contacts.findIndex(c=>c.nodeId===focus.node);
    if (j>=0) face.selectedIndex = j;
  }
  slider.setAttribute("aria-label", "Pressure cycle step");
  const position = document.createElement("strong");
  const values = document.createElement("div");
  const jumps = document.createElement("div");
  const button = (name: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-xs";
    b.textContent = name;
    b.onclick = fn;
    return b;
  };
  const step = () => Number(slider.value);
  const go = (i: number) => { slider.value = String(i); draw(); };
  const analysis = document.createElement("div");
  analysis.className="cycle-analysis";
  analysis.append(plot);
  let selectedEdge:number|undefined;
  const renderStress=stressInspector(analysis,data,go,id=>{
    selectedEdge=id;
    playback?.selectEdge(id);
  });
  const view = button("View cycle in 3D", () => {
    if (playback) return viewer!.clearPressure();
    viewer = prepare();
    playback = viewer.playMode(scene => pressurePlayback(scene,viewer!,network,data,step(),face.selectedIndex,go,j=>{
      face.selectedIndex=j;
      chooseAxis();
    },()=>{
      playback=undefined;
      view.textContent="View cycle in 3D";
      view.setAttribute("aria-pressed","false");
    }));
    if (selectedEdge!==undefined) playback.selectEdge(selectedEdge);
    view.textContent="Hide 3D cycle";
    view.setAttribute("aria-pressed","true");
    panel.scrollIntoView({block:"nearest"});
  });
  view.classList.add("btn-primary");
  jumps.append(button("Start", () => go(0)),
    button("Outbound end", () => go((cycleAt(step(), n)*2-1)*n)),
    button("Return", () => go(cycleAt(step(), n)*2*n)));
  if (data.cycles > 1) jumps.append(button("Next cycle", () => go(step() + 2*n < steps.length ? step() + 2*n : step() - (data.cycles-1)*2*n)));
  const save = button("Export pressure CSV", () => download("pressure-cycle.csv", csv(data), "text/csv"));
  const saveJson = button("Export JSON", () => download("pressure-cycle.json", JSON.stringify(data,null,2), "application/json"));
  const review = document.createElement("div");
  review.className = "pressure-summary";
  const returns = document.createElement("div");
  const sensitivity = document.createElement("section");
  const check = data.stepSensitivity;
  if (check) {
    // Differences are maxima over all faces, independent of the selected contact.
    sensitivity.innerHTML = `<strong>Step sensitivity · all contacts</strong>
      <small>${check.coarserStepsPerLeg} vs ${n} steps / leg · ${check.comparedSteps} shared samples</small>
      <div class="pressure-deltas">
        <span>Motion<b>${fmt(1000 * check.maxMotionDifferenceM)} mm</b></span>
        <span>Friction<b>${fmt(check.maxFrictionDifferenceKn)} kN</b></span>
        <span>Normal<b>${fmt(check.maxNormalDifferenceKn)} kN</b></span>
      </div>
      <span class="pressure-mismatch" data-changed="${check.stateChanges > 0}">${check.stateChanges} different contact state${check.stateChanges === 1 ? "" : "s"} across matched samples</span>
      <small>Largest differences between grids. These are not error bounds.</small>`;
    const first = check.firstStateChange;
    if (first) {
      const jump = button(`First difference · N${first.nodeId} · Step ${first.step} · ${first.coarserState} → ${first.requestedState}`, () => {
        face.selectedIndex = steps[0].contacts.findIndex(c => c.nodeId === first.nodeId && c.gapId === first.gapId);
        slider.value = String(first.step);
        chooseAxis();
      });
      jump.classList.add("pressure-jump");
      jump.title = "Coarser grid → requested grid at the same pressure";
      sensitivity.querySelector(".pressure-mismatch")!.after(jump);
    }
  } else {
    sensitivity.textContent = "Step comparison unavailable. Use an even number of steps per leg (4 or more) and check warnings.";
  }
  review.append(returns,sensitivity);
  const mesh = data.bendSensitivity;
  if (mesh) {
    const details = document.createElement("details");
    details.className = "bend-check";
    details.open = mesh.stateChanges > 0;
    const title = document.createElement("summary");
    title.textContent = "Bend mesh · "+mesh.baseChordsPerBend+" → "+mesh.refinedChordsPerBend+
      " chords · "+mesh.stateChanges+" contact differences";
    details.append(title);
    const body = document.createElement("section");
    const rows = [
      ["Relative motion",fmt(1000*mesh.maxMotionDifferenceM)+" mm"],
      ["Friction",fmt(mesh.maxFrictionDifferenceKn)+" kN"],
      ["Normal",fmt(mesh.maxNormalDifferenceKn)+" kN"],
    ];
    if (mesh.maxStressDifferenceMpa!==undefined) rows.push(["Pipe peak",fmt(mesh.maxStressDifferenceMpa)+" MPa"]);
    if (mesh.maxRangeDifferenceMpa!==undefined) rows.push(["History range",fmt(mesh.maxRangeDifferenceMpa)+" MPa"]);
    body.innerHTML = `<small>Maximum differences · ${mesh.bendCount} bends · ${mesh.comparedSteps} steps</small>
      <div class="bend-deltas">${rows.map(([label,value])=>`<span>${label}<b>${value}</b></span>`).join("")}</div>
      <small>Pipe maxima can move between meshes. Differences are not error bounds.</small>`;
    const first=mesh.firstStateChange;
    if (first) {
      const jump = button(`Mesh change · N${first.nodeId} · Step ${first.step} · ${first.baseState} → ${first.refinedState}`,()=>{
        face.selectedIndex=steps[0].contacts.findIndex(c=>c.nodeId===first.nodeId && c.gapId===first.gapId);
        slider.value=String(first.step);
        chooseAxis();
      });
      jump.classList.add("pressure-jump");
      body.append(jump);
    }
    details.append(body);
    review.append(details);
  } else if (data.warnings.some(w=>w.startsWith("Bend sensitivity unavailable."))) {
    const note = document.createElement("section");
    note.textContent = data.warnings.some(w=>w.includes("refined mesh exceeds")) ?
      "Bend mesh comparison skipped · sample limit exceeded" : "Bend mesh comparison unavailable · check warnings";
    review.append(note);
  }
  const chooseAxis = () => {
    const peak = axes.map((_,a) => Math.max(...steps.map(s => Math.abs(s.contacts[face.selectedIndex].frictionKn[a]))));
    axis.selectedIndex = peak.indexOf(Math.max(...peak));
    draw();
  };
  const changeFace = (j:number) => {
    face.selectedIndex = j;
    chooseAxis();
  };
  const renderWall = wallPanel(root, data, changeFace, go, mode => download(mode === "adaptive" ? "pressure-wall-adaptive.csv" : "pressure-wall.csv", csv(data, mode), "text/csv"), focus);
  if (renderWall) save.textContent = "Export beam CSV";
  const renderBends = bendComparison(root, data, face, changeFace, go, download, quote);
  const renderReference = referenceView(root, data, network, face, changeFace, go, download);
  function draw() {
    const i = step(), cycle = cycleAt(i,n);
    const start = (cycle-1)*2*n, j = face.selectedIndex, a = axis.selectedIndex;
    const sample = steps[i], c = sample.contacts[j];
    playback?.sync(i,j);
    renderWall?.(i,j);
    renderBends?.(i,j);
    renderReference(i,j);
    renderStress(i);
    returns.innerHTML = `<strong>Return minus start · N${c.nodeId} · ${axes[a]} axis</strong>
      <table><thead><tr><th>Cycle</th><th>Residual (mm)</th><th>Δ friction (kN)</th></tr></thead><tbody></tbody></table>`;
    const body = returns.querySelector("tbody")!;
    for (const entry of data.cycleSummaries) {
      const change = entry.contacts.find(item => item.gapId === c.gapId && item.nodeId === c.nodeId)!;
      const tr = body.insertRow();
      tr.classList.toggle("current", entry.cycle === cycle);
      const jump = button(String(entry.cycle), () => go(entry.cycle * 2 * n));
      jump.setAttribute("aria-label", "Go to return of cycle " + entry.cycle);
      tr.insertCell().append(jump);
      tr.insertCell().textContent = fmt(change.residualM[a] * 1000);
      tr.insertCell().textContent = fmt(change.frictionChangeKn[a]);
    }
    const phase = i === 0 ? "Initial" : i <= start+n ? "Outbound" : "Return";
    position.textContent = `Cycle ${cycle}/${data.cycles} · ${phase} · Step ${i}/${slider.max}`;
    slider.setAttribute("aria-valuetext", `${position.textContent} · ${fmt(sample.pressurePa/1e6)} MPa · ${c.state}`);
    const series = steps.map(s => s.contacts[j].frictionKn[a]);
    const max = Math.max(...series.map(Math.abs));
    const pressures = steps.map(s => s.pressurePa/1e6);
    const lo = Math.min(...pressures), hi = Math.max(...pressures);
    const x = (k: number) => 84 + 306*(pressures[k]-lo)/(hi-lo);
    const y = (k: number) => max > 1e-10 ? 103 - 65*series[k]/max : 103;
    const points = (k: number) => Array.from({length:n+1}, (_,m) => x(k+m)+","+y(k+m)).join(" ");
    const title = `Friction on pipe · ${axes[a]} (kN)`;
    // The SVG includes only numbers from the solver and predefined labels.
    plot.innerHTML = `<svg viewBox="0 0 410 216" role="img" aria-label="${title} versus pressure, cycle ${cycle}">
      <text x="8" y="16">${title}</text>
      <g stroke="var(--border-strong)" fill="none"><path d="M84 38H390 M84 168H390 M84 103H390 M84 38V168"/></g>
      <g text-anchor="end">${max > 1e-10 ? `<text x="78" y="42">${fmt(max)}</text><text x="78" y="172">${fmt(-max)}</text>` : ""}
      <text x="78" y="107">0</text></g>
      <text x="84" y="186">${fmt(lo)}</text><text text-anchor="end" x="390" y="186">${fmt(hi)}</text>
      <text x="237" y="205" text-anchor="middle">Gauge pressure (MPa)</text>
      <g fill="none" stroke-width="2.6" stroke-linejoin="round">
        <polyline stroke="var(--accent)" points="${points(start)}"/>
        <polyline stroke="var(--warn)" stroke-dasharray="6 4" points="${points(start+n)}"/>
      </g>
      <circle cx="${x(i)}" cy="${y(i)}" r="5" fill="var(--text)" stroke="var(--bg-surface)" stroke-width="2"/>
      </svg><div class="pressure-key"><span>Outbound</span><span>Return</span></div>`;
    values.replaceChildren();
    for (const [name,value] of [
      ["Pressure", fmt(pressures[i]) + " MPa"], ["Contact", c.state],
      ["Normal", fmt(c.normalKn) + " kN"], ["Opening", fmt(c.openingM*1000) + " mm"],
      ["Friction " + axes[a], fmt(series[i]) + " kN"], ["Total |F| / limit", fmt(Math.hypot(...c.frictionKn)) + " / " + fmt(c.limitKn) + " kN"],
    ]) {
      const item = document.createElement("div");
      const label = document.createElement("small");
      label.textContent = name;
      item.append(label, value);
      values.append(item);
    }
  }
  face.onchange = chooseAxis;
  axis.onchange = slider.oninput = draw;
  values.className = "pressure-values";
  controls.append(face, axis, position, slider, jumps, values, view, save, saveJson);
  panel.append(analysis,controls,review);
  root.append(panel,stressExports(data,download,quote));
  for (const message of data.warnings) root.append(row({source:"Pressure", severity:"warn", message}));
  chooseAxis();
}
