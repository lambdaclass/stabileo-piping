import {checkBalance,type RackBalance} from "./structure-exchange-balance.ts";
import { showMembers, type MemberScreen } from "./rack-members.ts";
import type { Issue } from "./types.ts";

interface Connection {
  pipeNode: number;
  rackNode: number;
  state: "anchor" | "seated" | "lifted" | "guided" | "spring";
  restraints?: Restraint[];
  clearanceM: number;
  pipeMotion: number[];
  rackMotion: number[];
  seatMotion: number[];
  onPipe: number[];
  onRack: number[];
}

interface RackCase {
  label: "SUS" | "OPE" | "RETURN";
  cycle?: number;
  iterations: number;
  secondOrder?: {
    iterations: number;
    couplingIterations?: number;
    b2Factor: number;
    relativeResidual: number;
    deformedEquilibriumOk: boolean;
    deformedMaxImbalance: number;
    deformedBalance?: RackBalance;
  };
  connections: Connection[];
  maxForceResidualKn: number;
  maxMomentResidualKnm: number;
  maxTranslationResidualM: number;
  maxRotationResidualRad: number;
}

interface FrictionHistory {
  cycles: number;
  tangentialStiffnessKnM: number | null;
  stepsPerLeg: number;
  maxRefinementChangeKn: number;
  maxRefinementMotionM: number;
  contactChangedOnRefinement: boolean;
  steps: {
    factor: number;
    cumulativeSlidingWorkJ: number;
    contacts: {
      pipeNode: number;
      kind: "rest" | "guide" | "lineStop" | "spring";
      state: "stick" | "slide" | "open" | "unloaded" | "frictionless" | "elastic";
      face: "seated" | "lifted" | "negative" | "positive" | "free" | "fixed" | "elastic";
      axis: number[];
      normalKn: number;
      relativeM: number[];
      tangentKn: number[];
      limitKn: number;
      slidingWorkJ: number;
      refinedFace?: string;
      refinedState?: string;
    }[];
  }[];
}

export interface RackReview {
  memberScreen?: MemberScreen;
  frictionHistory?: FrictionHistory;
  conditionId: string;
  networkFingerprint: string;
  studyFingerprint: string;
  rackNodes: number[];
  cases: RackCase[];
  warnings: string[];
}

export function checkedSecondOrder(m:RackCase["secondOrder"],name:string) {
    const positiveInt=(x:number)=>Number.isSafeInteger(x) && x>0;
    if (!m || !positiveInt(m.iterations) ||
        (m.couplingIterations!==undefined && !positiveInt(m.couplingIterations)) ||
        !Number.isFinite(m.b2Factor) || m.b2Factor<=0 ||
        !Number.isFinite(m.relativeResidual) || m.relativeResidual<0 || m.relativeResidual>1e-6 ||
        typeof m.deformedEquilibriumOk!=="boolean" || !Number.isFinite(m.deformedMaxImbalance) || m.deformedMaxImbalance<0)
      throw Error("Missing or invalid P-Δ equilibrium diagnostics for "+name+".");
    if (m.deformedBalance!==undefined) checkBalance(m.deformedBalance,m.deformedMaxImbalance,name);
    return m;
}

export function showRackReview(root: HTMLElement, data: RackReview, row: (issue: Issue) => HTMLElement, download: Download) {
  const value = (x: number) => Math.abs(x) < 5e-10 ? "0" : Math.abs(x) < 0.001 ? x.toExponential(2) : x.toFixed(3);
  const all = data.cases.flatMap(c => c.connections.map(p => ({label:caseName(data,c), p})));
  const lifted = all.filter(({p}) => p.state === "lifted").sort((a,b) => b.p.clearanceM - a.p.clearanceM);
  const largest = lifted[0];
  const bearings = all.filter(({p}) => isBearing(p)).length;
  const summaryLine = document.createElement("div");
  summaryLine.className = "rack-summary";
  const focus = document.createElement("button");
  focus.className = "btn btn-xs";
  focus.type = "button";
  if (largest) {
    const {p, label} = largest;
    focus.textContent = `Peak endpoint lift · N${p.pipeNode} · ${label} · Lifted ${value(p.clearanceM*1000)} mm`;
    focus.title = "Select the support with the largest opening";
    summaryLine.append(focus, `Pipe Z ${value(p.pipeMotion[2]*1000)} mm · Seat Z ${value(p.seatMotion[2]*1000)} mm · Lift-off in ${lifted.length} of ${bearings} rest checks`);
  } else {
    summaryLine.textContent = bearings ? "No lift-off at the reported endpoints" : "No unilateral vertical bearings";
  }
  const scale = Math.max(1e-10, ...all.flatMap(({p}) => [Math.abs(p.pipeMotion[2]), Math.abs(p.seatMotion[2])]));
  const table = document.createElement("table");
  table.className = "data-table rack-coupling";
  const heading = table.createTHead().insertRow();
  for (const title of ["Pipe → rack", "Case", "Contact", "Z · ● Pipe  ■ Seat", "Pipe Z · mm", "Seat Z · mm", "Gap · mm", "Fz on rack · kN"]) {
    const th = document.createElement("th");
    th.textContent = title;
    th.scope = "col";
    if (title.startsWith("Z ·")) th.title = `Pipe (circle) and seat (square) on a common ±${value(scale*1000)} mm scale`;
    heading.append(th);
  }
  const targets = new Map<number, HTMLButtonElement>();
  const tbody = table.createTBody();
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const n = 6 * data.rackNodes.length;
  const feedback=data.cases.some(c=>!!c.secondOrder);
  summary.textContent = `Equilibrium · ${feedback?"Linear seed · ":""}${n} × ${n} rack stiffness · ${data.studyFingerprint}`;
  details.append(summary);
  for (const c of data.cases) {
    const residual = document.createElement("div");
    residual.textContent = `${caseName(data,c)} · ${c.iterations} ${data.frictionHistory ? "Newton iterations" : "contact sets"} · Max residuals ` +
      `${c.maxForceResidualKn.toExponential(2)} kN · ${c.maxMomentResidualKnm.toExponential(2)} kN·m · ` +
      `${c.maxTranslationResidualM.toExponential(2)} m · ${c.maxRotationResidualRad.toExponential(2)} rad`;
    details.append(residual);
    for (const p of c.connections) {
      const tr = tbody.insertRow();
      tr.dataset.contact = p.state;
      const select = document.createElement("button");
      select.className = "btn btn-xs";
      select.type = "button";
      select.textContent = `N${p.pipeNode} → ${p.rackNode}`;
      select.title = "Select pipe support";
      const issue = row({source: caseName(data,c), severity:"info", nodeId:p.pipeNode, message:
        `Force on pipe (kN) [${p.onPipe.slice(0,3).map(value).join(", ")}] · Moment (kN·m) [${p.onPipe.slice(3).map(value).join(", ")}]`});
      select.onclick = () => issue.click();
      targets.set(p.pipeNode, select);
      if (p === largest?.p) focus.onclick = () => select.click();
      tr.insertCell().append(select);
      tr.insertCell().textContent = caseName(data,c);
      tr.insertCell().textContent = p.state;
      const plot = document.createElement("div");
      plot.className = "rack-travel";
      plot.setAttribute("aria-hidden","true");
      const position = (z: number) => 50 + 47*z/scale + "%";
      plot.style.setProperty("--pipe", position(p.pipeMotion[2]));
      plot.style.setProperty("--seat", position(p.seatMotion[2]));
      plot.title = `Pipe ● ${value(1000*p.pipeMotion[2])} mm · Seat ■ ${value(1000*p.seatMotion[2])} mm`;
      tr.insertCell().append(plot);
      for (const text of [value(p.pipeMotion[2]*1000), value(p.seatMotion[2]*1000),
        isBearing(p) ? value(p.clearanceM*1000) : "—", value(p.onRack[2])]) tr.insertCell().textContent = text;
      details.append(issue);
    }
  }
  const scroll = document.createElement("div");
  scroll.style.overflowX = "auto";
  scroll.append(table);
  root.append(summaryLine);
  if (feedback) {
    for (const c of data.cases) {
      const m=c.secondOrder!;
      const line=document.createElement("div");
      line.className="rack-feedback";
      line.textContent=c.label+" · Coupled P-Δ · B2 "+m.b2Factor.toFixed(6)+" · "+
        m.iterations+" P-Δ iterations · Residual "+m.relativeResidual.toExponential(2);
      root.append(line);
      if (!m.deformedEquilibriumOk) root.append(row({source:c.label,severity:"warn",
        message:"Deformed equilibrium outside tolerance · "+m.deformedMaxImbalance.toExponential(2)+" kN equivalent. Review reactions before use."}));
    }
  }
  showMembers(root, data, value, download);
  if (data.frictionHistory) showFriction(root, data.frictionHistory, value, id => targets.get(id)?.click(), download);
  showRestraints(root, data, value, id => targets.get(id)?.click(), download);
  root.append(scroll, details);
  const host = root.closest("#structural-review");
  if (host && !host.hasAttribute("hidden")) host.scrollIntoView({block:"start"});
  for (const message of [...data.warnings, ...(data.memberScreen?.warnings ?? [])]) root.append(row({source:"Rack", severity:"warn",message}));
}

interface Restraint {
  kind: "guide" | "lineStop" | "spring";
  axis: number[];
  state: "free" | "positive" | "negative" | "fixed" | "spring";
  relativeM: number;
  forceKn: number;
  clearanceM?: number;
  rateKnM?: number;
  coldLoadKn?: number;
}

type Download = (name: string, text: string, mime: string) => void;

function showRestraints(root: HTMLElement, data: RackReview, value: (x:number) => string,
  locate: (id:number) => void, download: Download) {
  const entries = data.cases.flatMap(c => c.connections.flatMap(p =>
    (p.restraints ?? []).map(r => ({label:caseName(data,c), p, r}))));
  if (!entries.length) return;
  entries.sort((a,b) => a.p.pipeNode - b.p.pipeNode);
  const heading = document.createElement("div");
  heading.className = "rack-summary";
  const title = document.createElement("strong");
  title.textContent = "Restraints · motion relative to rack";
  const button = document.createElement("button");
  button.className = "btn btn-xs";
  button.type = "button";
  button.textContent = "Export restraints CSV";
  button.onclick = () => {
    const lines = ["pipe_node,rack_node,case,kind,axis_x,axis_y,axis_z,state,clearance_per_side_m,rate_kN_m,preset_kN,relative_travel_m,force_on_pipe_kN,bearing_state,vertical_gap_m"];
    for (const {label,p,r} of entries) {
      lines.push([p.pipeNode,p.rackNode,label,r.kind,...r.axis,r.state,r.clearanceM,r.rateKnM,
        r.coldLoadKn,r.relativeM,r.forceKn,p.state,isBearing(p) ? p.clearanceM : undefined].join(","));
    }
    download("rack-restraints.csv", lines.join("\r\n")+"\r\n", "text/csv;charset=utf-8");
  };
  heading.append(title, button);
  const note = document.createElement("p");
  note.textContent = "Travel and force on the pipe follow the listed plant axis. The dot shows travel between the two faces. Spring preset is the force at zero travel.";
  const table = document.createElement("table");
  table.className = "data-table rack-coupling rack-restraints";
  const header = table.createTHead().insertRow();
  for (const text of ["Node","Case","Restraint","Axis","Setting","Travel · mm","Contact","On pipe · kN"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = text;
    header.append(cell);
  }
  const body = table.createTBody();
  const kinds = {guide:"Guide",lineStop:"Line stop",spring:"Spring"};
  const names = {free:"Free",positive:"+ face",negative:"− face",fixed:"Fixed",spring:"Elastic"};
  for (const {label,p,r} of entries) {
    const tr = body.insertRow();
    tr.dataset.restraint = r.state;
    const select = document.createElement("button");
    select.type = "button";
    select.className = "btn btn-xs";
    select.textContent = "N"+p.pipeNode;
    select.title = "Select pipe support";
    select.onclick = () => locate(p.pipeNode);
    tr.insertCell().append(select);
    tr.insertCell().textContent = label;
    tr.insertCell().textContent = kinds[r.kind];
    const components = "[" + r.axis.join(", ") + "]";
    const direction = tr.insertCell();
    direction.textContent = axisName(r.axis, value);
    direction.title = components;
    tr.insertCell().textContent = r.kind === "spring"
      ? `${value(r.rateKnM!)} kN/m · ${value(r.coldLoadKn!)} kN`
      : `±${value(r.clearanceM! * 1000)} mm`;
    tr.insertCell().textContent = value(r.relativeM * 1000);
    const state = tr.insertCell();
    if (r.clearanceM && r.clearanceM > 0) {
      const track = document.createElement("span");
      track.className = "rack-faces";
      track.setAttribute("aria-hidden","true");
      track.style.setProperty("--travel", (50+50*Math.min(1,Math.max(-1,r.relativeM/r.clearanceM)))+"%");
      state.append(track);
    }
    state.append(names[r.state]);
    tr.insertCell().textContent = value(r.forceKn);
  }
  const scroll = document.createElement("div");
  scroll.style.overflowX = "auto";
  scroll.append(table);
  root.append(heading,note,scroll);
}

function isBearing(p: Connection) {
  return p.state === "seated" || p.state === "lifted";
}

function axisName(axis: number[], value: (x:number) => string) {
  const i = axis.findIndex(x => Math.abs(x) === 1);
  return i === -1 ? "[" + axis.map(value).join(", ") + "]" : (axis[i] > 0 ? "+" : "−") + "XYZ"[i];
}

function caseName(data: RackReview, c: RackCase) {
  return c.cycle && (data.frictionHistory?.cycles ?? 1) > 1 ? `${c.label} · ${c.cycle}` : c.label;
}

function showFriction(root: HTMLElement, history: FrictionHistory, value: (x:number) => string,
  locate: (id:number) => void, download: Download) {
  const {steps, cycles, stepsPerLeg: count} = history;
  const cycleAt = (i:number) => Math.ceil(i / (2*count));
  const phaseAt = (i:number) => {
    const j = i % (2*count);
    return i === 0 ? "Initial SUS" : j === 0 ? "Return SUS" : j === count ? "OPE" : j < count ? "Loading" : "Unloading";
  };
  const controls = document.createElement("div");
  controls.className = "rack-summary";
  const label = document.createElement("strong");
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = String(steps.length - 1);
  slider.value = String(count);
  slider.setAttribute("aria-label", "Rack friction step");
  const cycle = document.createElement("select");
  cycle.setAttribute("aria-label", "Rack cycle");
  for (let i = 1; i <= cycles; ++i) cycle.add(new Option("Cycle " + i, String(i)));
  if (cycles > 1) controls.append(cycle);
  controls.append(label, slider);
  const table = document.createElement("table");
  table.className = "data-table rack-coupling rack-path";
  const header = table.createTHead().insertRow();
  for (const text of ["Surface", "Face", "State", "All steps", "Travel · mm", "Normal · kN", "Shear XYZ · kN", "|T| / limit · kN", "Slip work · J"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = text;
    header.append(th);
  }
  const body = table.createTBody();
  const work = document.createElement("strong");
  const differences = steps.flatMap((step,i) => step.contacts.some(c => c.refinedState) ? [i] : []);
  const detail = document.createElement("strong");
  detail.style.color = "var(--warn)";
  const kinds = {rest:"Seat",guide:"Guide",lineStop:"Stop",spring:"Spring"};
  const faces = {lifted:"Lifted",seated:"Seated",negative:"− face",positive:"+ face",free:"Free",fixed:"Fixed",elastic:"—"};
  const rows = steps[0].contacts.map((r,j) => {
    const tr = body.insertRow();
    const select = document.createElement("button");
    select.type = "button";
    select.className = "btn btn-xs";
    select.textContent = `N${r.pipeNode} · ${kinds[r.kind]} · ${axisName(r.axis,value)}`;
    select.title = "Plant axis [" + r.axis.join(", ") + "] · Select support";
    select.onclick = () => locate(r.pipeNode);
    tr.insertCell().append(select);
    const face = tr.insertCell(), state = tr.insertCell();
    const strip = document.createElement("span");
    strip.className = "rack-strip";
    strip.setAttribute("aria-hidden","true");
    for (const step of steps) {
      const block = document.createElement("i");
      block.dataset.state = step.contacts[j].state;
      if (step.contacts[j].refinedState) block.className = "changed";
      strip.append(block);
    }
    tr.insertCell().append(strip);
    const travel = tr.insertCell(), normal = tr.insertCell(), shear = tr.insertCell();
    const limit = tr.insertCell(), energy = tr.insertCell();
    return (i:number) => {
      const c = steps[i].contacts[j];
      tr.dataset.friction = c.face === "lifted" ? "lifted" : c.state;
      face.textContent = faces[c.face];
      state.textContent = c.state;
      state.title = c.refinedState ? `Refined to ${c.refinedFace} / ${c.refinedState}` : "";
      strip.style.setProperty("--step", (100*(i+0.5)/steps.length)+"%");
      travel.textContent = value(1000*c.relativeM.reduce((sum,x,a) => sum + x*c.axis[a],0));
      normal.textContent = value(c.normalKn);
      shear.textContent = c.kind === "spring" ? "—" : c.tangentKn.map(value).join("  ");
      limit.textContent = c.kind === "spring" ? "—" : value(Math.hypot(...c.tangentKn))+" / "+value(c.limitKn);
      energy.textContent = c.kind === "spring" ? "—" : value(c.slidingWorkJ);
    };
  });
  const display = () => {
    const i = slider.valueAsNumber;
    cycle.value = String(cycleAt(i) || 1);
    label.textContent = `${phaseAt(i)} · ${(100*steps[i].factor).toFixed(1)}% · Step ${i}/${steps.length-1}`;
    slider.setAttribute("aria-valuetext", "Cycle "+cycle.value+" · "+label.textContent);
    work.textContent = "Total sliding work "+value(steps[i].cumulativeSlidingWorkJ)+" J";
    rows.forEach(draw => draw(i));
    detail.textContent = steps[i].contacts.filter(c => c.refinedState).map(c =>
      `N${c.pipeNode} ${kinds[c.kind]} at ${2*count} steps per leg · ${c.refinedFace} / ${c.refinedState}`).join(" · ");
  };
  slider.oninput = display;
  const jump = (j:number) => {
    slider.value = String(j ? (+cycle.value - 1)*2*count + j : 0);
    display();
  };
  cycle.onchange = () => {
    const i = slider.valueAsNumber;
    jump(i === 0 ? count : (i-1)%(2*count)+1);
  };
  for (const [i, text] of [[0,"Initial SUS"], [count,"OPE"], [count*2,"Return SUS"]] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-xs";
    button.textContent = text;
    button.onclick = () => jump(i);
    controls.append(button);
  }
  const csv = document.createElement("button");
  csv.type = "button";
  csv.className = "btn btn-xs";
  csv.textContent = "Export contact history CSV";
  csv.onclick = () => {
    const lines = ["step,cycle,phase,load_factor,pipe_node,kind,face,state,axis_x,axis_y,axis_z,relative_x_m,relative_y_m,relative_z_m,normal_kN,shear_x_kN,shear_y_kN,shear_z_kN,limit_kN,sliding_work_J,total_sliding_work_J,refined_face_if_changed,refined_state_if_changed"];
    steps.forEach((step,i) => {
      for (const c of step.contacts) {
        lines.push([i,cycleAt(i),phaseAt(i),step.factor,c.pipeNode,c.kind,c.face,c.state,...c.axis,...c.relativeM,
          c.normalKn,...c.tangentKn,c.limitKn,c.slidingWorkJ,step.cumulativeSlidingWorkJ,c.refinedFace,c.refinedState].join(","));
      }
    });
    download("rack-contacts.csv", lines.join("\r\n")+"\r\n", "text/csv;charset=utf-8");
  };
  controls.append(csv);
  const info = document.createElement("p");
  info.textContent = `${count} vs ${2*count} steps per leg · Max force change ${value(history.maxRefinementChangeKn)} kN`
    + ` · Max relative motion change ${value(history.maxRefinementMotionM * 1000)} mm`;
  if (history.contactChangedOnRefinement) {
    const warning = document.createElement("strong");
    warning.style.color = "var(--warn)";
    warning.textContent = "Contact changed on refinement · ";
    info.prepend(warning);
    if (differences.length) {
      const next = document.createElement("button");
      next.type = "button";
      next.className = "btn btn-xs";
      next.textContent = `Next changed step (${differences.length})`;
      next.onclick = () => {
        slider.value = String(differences.find(i => i > slider.valueAsNumber) ?? differences[0]);
        display();
      };
      controls.append(next);
    }
  }
  const legend = document.createElement("div");
  legend.className = "rack-summary rack-key";
  for (const name of new Set(steps.flatMap(s => s.contacts.map(c => c.state)))) {
    const key = document.createElement("span");
    key.dataset.state = name;
    key.textContent = name;
    legend.append(key);
  }
  legend.append(work, history.tangentialStiffnessKnM ? `Shear stiffness ${history.tangentialStiffnessKnM} kN/m` : "Rigid stick");
  const note = document.createElement("p");
  note.textContent = "Forces on pipe · Travel and normal force along the surface axis · Shear in plant XYZ · Slip work per step";
  const scroll = document.createElement("div");
  scroll.style.overflowX = "auto";
  scroll.append(table);
  root.append(controls, legend, detail, scroll, note, info);
  display();
}
