import type { Issue } from "./types.ts";

interface Chord {
  edgeId: number; elementId: number; isBend: boolean; originalLengthM: number;
  swingRad: number; lengthChangeM: number; projectionDifferenceM: number;
}
interface Stop {
  nodeId: number; dof: number; travel: number; reaction: number; slip: number;
  branch: number; dissipationKj: number;
}
interface Step {
  contacts: {nodeId:number; gapId:number; closed:boolean; sliding:boolean; openingM:number; normal:number[]; initialGapM:number; relativeM:number}[];
  factor: number; stops: Stop[]; closedGaps: number; slidingGaps: number;
  maxShiftM: number; shiftNode: number | null; shiftEdge: number | null;
  shiftBendPoint: string | null; shiftPositionM: number[]; geometry?: Chord; axial?: Chord;
}
export interface LoadPath {
  conditionId: string; stepsPerLeg: number; cycles: number; steps: Step[]; warnings: string[];
}
export interface RotationReview {
  translations: {nodeId:number; dof:number; targetM:number; residualM:number; reactionKn:number}[];
  stops: {nodeId:number; dof:number; travel:number; reaction:number; branch:number; linearBranch:number}[];
  conditionId: string; increments: number; iterations: number; divisions: number;
  nodes: {nodeId: number | null; edgeId: number | null; bendPoint: string | null; positionM: number[];
    linearM: number[]; translationM: number[]; rotationRad: number[]; differenceM: number}[];
  bendElements: number; axial?: Chord;
  geometry?: Chord; warnings: string[];
}
type Row = (issue: Issue) => HTMLElement;
const axes = ["X", "Y", "Z", "RX", "RY", "RZ"];
const mm = (m: number) => (1000*m).toFixed(3) + " mm";
const deg = (r: number) => (180*r/Math.PI).toFixed(3) + "°";
const number = (v: number) => Math.abs(v) < 1e-10 ? "0" : Number(v.toPrecision(5)).toString();

function chord(c: Chord, row: Row, axial = false) {
  const element = `${c.isBend ? "Bend" : "Straight"} element ${c.elementId} · Original length ${mm(c.originalLengthM)}`;
  return row({source:axial?"Length":"Swing", severity:"info", edgeId:c.edgeId,
    message:axial ? `Largest absolute length change · Signed change ${mm(c.lengthChangeM)} · ${element}`
      : `Largest element swing ${deg(c.swingRad)} · ${element} · Length change ${mm(c.lengthChangeM)} · Length minus axial projection ${mm(c.projectionDifferenceM)}`});
}

function station(edge: number | null, bend: string | null, at: number[]) {
  if (bend) return `Bend ${bend} · `;
  if (edge == null) return "";
  return `Mesh point at (${at.map(v => v.toFixed(4)).join(", ")}) m · `;
}

function notes(root: HTMLElement, warnings: string[], row: Row) {
  const details = document.createElement("details");
  const title = document.createElement("summary");
  const messages = [...new Set(warnings)].filter(m => m !== "No contact oscillations detected.");
  const scope = (m: string) => m.startsWith("Diagnostic cycles only.") || m.startsWith("3D mechanical frame review only.");
  const count = messages.filter(m => !scope(m)).length;
  title.textContent = count ? `Scope and solver notes · ${count} warning${count === 1 ? "" : "s"}` : "Review scope";
  details.open = count > 0;
  details.append(title);
  for (const message of messages) details.append(row({severity:scope(message) ? "info" : "warn",source:"Solver",message}));
  root.append(details);
}

export function showRotation(root: HTMLElement, r: RotationReview, row: Row) {
  const head = document.createElement("strong");
  head.textContent = `${r.conditionId} · Full mechanical load · ${r.increments} increments · ${r.iterations} iterations · ${r.divisions} divisions per straight member · ${r.bendElements} bend elements · ${r.nodes.length} stations`;
  root.append(head);
  if(r.translations.length || r.stops.length) {
    const branch = (b:number) => b===0 ? "K1" : b>0 ? "+K2" : "−K2";
    for(const t of r.translations) root.append(row({source:"Travel",severity:"info",nodeId:t.nodeId,
      message:axes[t.dof]+" prescribed "+mm(t.targetM)+" · Reaction on pipe "+number(t.reactionKn)+" kN · Residual "+number(t.residualM*1e6)+" µm"}));
    for(const s of r.stops) root.append(row({source:"Stop",severity:s.branch!==s.linearBranch?"warn":"info",nodeId:s.nodeId,
      message:axes[s.dof]+" "+(s.dof>=3?deg(s.travel):mm(s.travel))+" · Reaction on pipe "+number(s.reaction)+(s.dof>=3?" kN·m":" kN")+" · Linear "+branch(s.linearBranch)+" · Corotational "+branch(s.branch)}));
    plotSingleMember(root, r);
  }
  if (r.geometry) root.append(chord(r.geometry,row));
  if (r.axial) root.append(chord(r.axial,row,true));
  const details = document.createElement("details");
  const title = document.createElement("summary");
  title.textContent = "Other nodes and mesh points";
  details.append(title);
  r.nodes.forEach((n,i) => {
    const values = n.translationM.map(mm).join(", ");
    (i < 3 ? root : details).append(row({source:"3D frame",severity:"info",nodeId:n.nodeId ?? undefined,edgeId:n.edgeId ?? undefined,
      message:`${station(n.edgeId,n.bendPoint,n.positionM)}Δ from linear ${mm(n.differenceM)} · XYZ (${values}) · Rotation vector ${deg(Math.hypot(...n.rotationRad))}`}));
  });
  if (r.nodes.length > 3) root.append(details);
  notes(root,r.warnings,row);
}

// Join only computed states. Separate legs so a reversal remains visible
// even when repeated cycles follow the same line in opposite directions.
function plot(path: LoadPath, axis: number, at: number) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 450 184");
  svg.setAttribute("role","img");
  const add = (tag: string, attrs: Record<string,number|string>, text = "") => {
    const el = document.createElementNS(svg.namespaceURI,tag);
    for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,String(v));
    el.textContent = text;
    svg.append(el);
  };
  const stop = path.steps[0].stops[axis];
  const rotary = stop && stop.dof >= 3;
  const points = path.steps.map((step,i) => stop ?
    [step.stops[axis].travel * (rotary ? 180/Math.PI : 1000), step.stops[axis].reaction] : [i,step.maxShiftM*1000]);
  // Values below display resolution should not fill an entire plot.
  for (const point of points) {
    for (const i of [0,1]) if (Math.abs(point[i]) < 1e-10) point[i]=0;
  }
  const xLabel = stop ? (rotary ? "Rotation (°)" : "Travel (mm)") : "Step";
  const yLabel = stop ? (rotary ? "Moment on pipe (kN·m)" : "Force on pipe (kN)") : "Peak shift (mm)";
  svg.setAttribute("aria-label",`${yLabel} vs ${xLabel} · Step ${at} · ${number(points[at][1])} at ${number(points[at][0])}`);
  const limits = (i: number) => {
    const values = points.map(p => p[i]);
    const min = Math.min(0,...values), max = Math.max(0,...values);
    return [min,max === min ? min+1 : max];
  };
  const [left,right] = limits(0), [low,high] = limits(1);
  const x = (v: number) => 82 + (v-left)/(right-left)*326;
  const y = (v: number) => 145 - (v-low)/(high-low)*112;
  const label = (x: number,y: number,text: string,anchor="middle") =>
    add("text",{x,y,fill:"currentColor","text-anchor":anchor,"font-size":11},text);
  label(82,16,yLabel,"start");
  label(245,180,xLabel);
  const noMotion = points.every(([x])=>x===0);
  const noResponse = points.every(([,y])=>y===0);
  for (const v of noMotion ? [0] : [left,right]) label(x(v),162,number(v));
  for (const v of noResponse ? [0] : [low,high]) label(74,y(v)+4,number(v),"end");
  if (noMotion || noResponse) label(245,88,noMotion ? "No visible travel" : "No visible response");
  add("path",{d:`M82 ${y(0)}H408 M${x(0)} 33V145`,stroke:"currentColor",opacity:0.35});
  const colors = ["#138da0","#db802c"];
  for (let leg=0;leg<2*path.cycles;leg++) {
    const start = leg*path.stepsPerLeg;
    const line = points.slice(start,start+path.stepsPerLeg+1).map(([u,v]) => x(u)+","+y(v)).join(" ");
    add("polyline",{points:line,fill:"none",stroke:colors[leg%2],"stroke-width":2.2,
      "stroke-dasharray":leg%2 ? "5 3" : "none"});
  }
  colors.forEach((stroke,i) => {
    add("line",{x1:260+80*i,x2:279+80*i,y1:12,y2:12,stroke,"stroke-width":2.2,"stroke-dasharray":i?"5 3":"none"});
    label(285+80*i,16,i?"Unload":"Load","start");
  });
  const [a,b] = points[at];
  add("circle",{cx:x(a),cy:y(b),r:4.5,fill:"currentColor",stroke:"white","stroke-width":1.2});
  return svg;
}

export function showPath(root: HTMLElement, path: LoadPath, row: Row) {
  const {steps,stepsPerLeg: n} = path;
  const peak = steps.reduce((best,step) => (step.geometry?.swingRad ?? 0) > (best.geometry?.swingRad ?? 0) ? step : best);
  if (peak.geometry) {
    root.append(row({severity:"info",source:"Geometry",edgeId:peak.geometry.edgeId,
      message:`Peak element swing over all steps ${deg(peak.geometry.swingRad)} · Computed from displacements. Frame stiffness uses the original geometry.`}));
  }
  const box = document.createElement("div");
  box.className = "path-review";
  const controls = document.createElement("div");
  const choose = document.createElement("select");
  choose.setAttribute("aria-label","Stop axis");
  let best = 0;
  steps.at(-1)!.stops.forEach((s,i,all) => {
    choose.add(new Option(`N${s.nodeId} · ${axes[s.dof]}`,String(i)));
    if (s.dissipationKj > all[best].dissipationKj) best=i;
  });
  choose.hidden = !choose.length;
  choose.value = String(best);
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = slider.value = String(steps.length-1);
  slider.setAttribute("aria-label","Load step");
  const readout = document.createElement("strong");
  const graph = document.createElement("div");
  const results = document.createElement("div");
  const render = () => {
    const i = Number(slider.value), axis = Number(choose.value);
    const step = steps[i], s = step.stops[axis];
    const leg = Math.floor((i-1)/n);
    const name = i === 0 ? "Initial SUS" : `Cycle ${1+Math.floor(leg/2)} · ${leg%2 ? "Unload" : "Load"}`;
    readout.textContent = `${name} · ${number(step.factor*100)}% · Step ${i}/${steps.length-1}`;
    slider.setAttribute("aria-valuetext", readout.textContent);
    graph.replaceChildren(plot(path,axis,i));
    const residual = i > 0 && step.factor === 0;
    results.replaceChildren(row({severity:"info",source:residual?"Residual":"Motion",nodeId:step.shiftNode ?? undefined,edgeId:step.shiftEdge ?? undefined,
      message:`${station(step.shiftEdge,step.shiftBendPoint,step.shiftPositionM)}Max. shift from initial SUS ${mm(step.maxShiftM)} · ${step.closedGaps} closed gaps · ${step.slidingGaps} sliding`}));
    if (s) {
      const motion = s.dof >= 3 ? deg : mm;
      results.append(row({severity:"info",source:axes[s.dof],nodeId:s.nodeId,
        message:`${s.branch ? (s.branch>0?"Positive slide":"Negative slide") : "Elastic / held"} · Travel ${motion(s.travel)} · On pipe ${number(s.reaction)} ${s.dof >= 3 ? "kN·m" : "kN"} · Slip ${motion(s.slip)} · Stop loss to date ${number(s.dissipationKj)} kJ`}));
    }
    if (step.geometry) results.append(chord(step.geometry,row));
    if (step.axial) results.append(chord(step.axial,row,true));
  };
  slider.oninput = choose.onchange = render;
  controls.append(choose,slider,readout);
  const jumps = document.createElement("div");
  steps.forEach((step,i) => {
    if (i%n) return;
    const button=document.createElement("button");
    button.className="btn btn-xs";
    button.type="button";
    button.textContent = !i ? "Initial SUS" : (step.factor ? path.conditionId : "Return SUS")+" · "+Math.ceil(i/(2*n));
    button.onclick=()=>{slider.value=String(i);render();};
    jumps.append(button);
  });
  controls.append(jumps,results);
  box.append(graph,controls);
  root.append(box);
  render();
  notes(root,path.warnings,row);
  return slider;
}

// Only draw a connected curve when the mesh is one straight, unbranched member.
function plotSingleMember(root: HTMLElement, r: RotationReview) {
  const ends = r.nodes.filter((n) => n.nodeId != null);
  const inner = r.nodes.filter((n) => n.nodeId == null);
  if (
    ends.length !== 2 ||
    r.bendElements ||
    inner.length !== r.divisions - 1 ||
    inner.some((n) => n.edgeId == null || n.edgeId !== inner[0].edgeId)
  )
    return;
  const delta = ends[1].positionM.map((v, i) => v - ends[0].positionM[i]);
  const dominant = (v: number[]) => v.indexOf(Math.max(...v));
  const x = dominant(delta.map(Math.abs));
  const y = dominant(
    [0, 1, 2].map((i) => (i === x ? -1 : Math.max(...r.nodes.map((n) => Math.abs(n.translationM[i]))))),
  );
  const points = [...r.nodes].sort((a, b) => a.positionM[x] - b.positionM[x]);
  const curves = ([undefined, "linearM", "translationM"] as const).map((k) =>
    points.map((n) => [x, y].map((i) => n.positionM[i] + (k ? n[k][i] : 0))),
  );
  const xs = curves.flat().map((p) => p[0]),
    ys = curves.flat().map((p) => p[1]);
  const left = Math.min(...xs),
    bottom = Math.min(...ys);
  const scale = Math.min(
    538 / Math.max(1e-9, Math.max(...xs) - left),
    110 / Math.max(1e-9, Math.max(...ys) - bottom),
  );
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    "Original, linear and corotational positions in the " + axes[x] + axes[y] + " plane",
  );
  svg.setAttribute("viewBox", "0 0 620 232");
  svg.style.cssText =
    "display:block;width:100%;max-width:740px;margin:10px auto;background:#142f42;border-radius:6px";
  const add = (tag: string, attrs: Record<string, string | number>, label = "") => {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    el.textContent = label;
    svg.append(el);
  };
  const colors = ["#91a9b9", "#ffc273", "#5be3cc"];
  curves.forEach((ps, k) => {
    const xy = ps.map(([a, b]) => [40 + (a - left) * scale, 160 - (b - bottom) * scale]);
    add("polyline", {
      points: xy.map((p) => p.join(",")).join(" "),
      fill: "none",
      stroke: colors[k],
      "stroke-width": k === 2 ? 4 : 2,
      "stroke-dasharray": k === 1 ? "8 4" : "none",
    });
    for (const [i, [cx, cy]] of xy.entries())
      if (i === 0 || i === xy.length - 1 || (k === 2 && ps.length <= 17))
        add("circle", {
          cx,
          cy,
          r: i === 0 || i === xy.length - 1 ? 5 : 3,
          fill: colors[k],
          stroke: "#142f42",
        });
    add(
      "text",
      { x: 22 + k * 126, y: 25, fill: colors[k], "font-size": 14, "font-weight": 600 },
      ["Original", "Linear", "Corotational"][k],
    );
  });
  add(
    "text",
    { x: 599, y: 25, "text-anchor": "end", fill: "#c7dae6", "font-size": 13 },
    axes[x] + axes[y] + " plane · true scale",
  );
  for (const [i, n] of [points[0], points[points.length - 1]].entries())
    add(
      "text",
      {
        x: 40 + (n.positionM[x] - left) * scale,
        y: 185,
        "text-anchor": i ? "end" : "start",
        "font-size": 13,
        fill: "#cadfe8",
      },
      "N" + n.nodeId,
    );
  const peak = ends.reduce((a, b) => (a.differenceM > b.differenceM ? a : b));
  add(
    "text",
    { x: 22, y: 217, "font-size": 14, fill: "#e6f1fa" },
    "N" + peak.nodeId + "   ·   3D position difference   " + mm(peak.differenceM),
  );
  add(
    "text",
    { x: 599, y: 217, "font-size": 14, "text-anchor": "end", fill: "#5be3cc" },
    axes[x] + " motion   " + mm(peak.translationM[x]),
  );
  root.append(svg);
}
