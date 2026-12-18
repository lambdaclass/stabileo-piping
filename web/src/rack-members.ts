import type { RackReview } from "./rack-coupling.ts";

const names = {axialBending:"N + biaxial bending", shearY:"Shear Y", shearZ:"Shear Z", torsion:"Torsion"};
const capacityKeys = ["tensionKn", "compressionKn", "shearYKn", "shearZKn", "torsionKnm", "bendingYKnm", "bendingZKnm"] as const;
type Limits = {members:number[]} & Record<typeof capacityKeys[number], number>;
interface Peak {
  member:number;
  section:number;
  nodeI:number;
  nodeJ:number;
  stationM:number;
  side:string;
  criterion:keyof typeof names;
  actions:number[];
  ratio:number;
}
interface Endpoint {
  combination:string;
  label:string;
  cycle:number | null;
  liftedPipeNodes:number[];
  members:Peak[];
}
export interface MemberScreen {
  inputs: {limits:Limits[]};
  cases:Endpoint[];
  warnings:string[];
}

function csvCell(value:string | number | null) {
  if (typeof value !== "string") return value ?? "";
  const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function ratios(x:number) {
  // Don't round a small exceedance down to the limit without signalling it.
  const percent = (100*x).toFixed(2);
  return (percent === "100.00" && x !== 1 ? (x > 1 ? ">" : "<") : "") + percent + "%";
}

export function showMembers(root:HTMLElement, data:RackReview, value:(n:number)=>string,
  download:(name:string,text:string,mime:string)=>void) {
  const screen = data.memberScreen;
  if (!screen) return;
  const limits = new Map<number,Limits>();
  for (const group of screen.inputs.limits) for (const id of group.members) limits.set(id,group);
  const sorted = [...screen.cases].sort((a,b) => b.members[0].ratio - a.members[0].ratio);
  const label = (c:Endpoint) => [c.combination, c.label, c.cycle && "cycle " + c.cycle].filter(Boolean).join(" · ");
  const heading = document.createElement("div");
  heading.className = "rack-summary";
  const title = document.createElement("strong");
  title.textContent = "Member limits · case endpoints";
  const select = document.createElement("select");
  select.setAttribute("aria-label","Rack member combination");
  for (const [i,c] of sorted.entries()) select.add(new Option(label(c) + " · " + ratios(c.members[0].ratio), String(i)));
  const button = document.createElement("button");
  button.className = "btn btn-xs";
  button.type = "button";
  button.textContent = "Export member CSV";
  button.onclick = () => {
    const header = ["Network","Study","Condition","Combination","Endpoint","Cycle","Lifted pipe nodes",
      "Rack member","Section","From","To","Distance from i (m)","Side","Criterion","Ratio","Above project limit",
      "N (kN)","Vy (kN)","Vz (kN)","Mx (kNm)","My (kNm)","Mz (kNm)",...capacityKeys,"Scope","Warnings"];
    const warnings = [...data.warnings,...screen.warnings].join(" | ");
    const rows = screen.cases.flatMap(c => c.members.map(m => [
      data.networkFingerprint,data.studyFingerprint,data.conditionId,c.combination,c.label,c.cycle,
      c.liftedPipeNodes.join(" "),m.member,m.section,m.nodeI,m.nodeJ,m.stationM,m.side,m.criterion,m.ratio,
      m.ratio > 1 ? "yes" : "no", ...m.actions, ...capacityKeys.map(k => limits.get(m.member)![k]),
      "Project limits at endpoints only. No stability or code verdict.",warnings
    ]));
    download("rack-members.csv",[header,...rows].map(r=>r.map(csvCell).join(",")).join("\r\n")+"\r\n","text/csv;charset=utf-8");
  };
  heading.append(title,select,button);
  const note = document.createElement("div");
  note.className = "rack-member-note";
  const scroller = document.createElement("div");
  scroller.style.overflowX = "auto";
  const table = document.createElement("table");
  table.className = "data-table rack-coupling rack-members";
  const header = table.createTHead().insertRow();
  for (const name of ["Member · i → j","Project limit","Governing check","From i · m","Side","N · kN","Vy · kN","Vz · kN","Mx · kNm","My · kNm","Mz · kNm"]) {
    const th = document.createElement("th");
    th.textContent = name;
    th.scope = "col";
    header.append(th);
  }
  const body = table.createTBody();
  const draw = () => {
    const c = sorted[Number(select.value)];
    const over = c.members.filter(m => m.ratio > 1).length;
    const lifted = c.liftedPipeNodes.map(id => "N"+id).join(", ") || "none";
    note.textContent = over + " of " + c.members.length + " above project limits · Lifted pipe nodes: " + lifted +
      ". Local actions at the governing cut. No stability or code verdict. Other panels show the base loads.";
    body.replaceChildren();
    for (const m of c.members) {
      const tr = body.insertRow();
      tr.dataset.above = String(m.ratio > 1);
      tr.insertCell().textContent = "M"+m.member+" · "+m.nodeI+" → "+m.nodeJ;
      const ratio = tr.insertCell();
      const bar = document.createElement("span");
      bar.style.setProperty("--demand",Math.min(100,m.ratio*100)+"%");
      ratio.append(bar,ratios(m.ratio));
      const g = limits.get(m.member)!;
      ratio.title = "Section " + m.section + " · " + capacityKeys.map(k=>k+" = "+g[k]).join(", ");
      tr.insertCell().textContent = names[m.criterion];
      tr.insertCell().textContent = value(m.stationM);
      tr.insertCell().textContent = m.side;
      for (const x of m.actions) tr.insertCell().textContent = value(x);
    }
  };
  select.onchange = draw;
  draw();
  scroller.append(table);
  root.append(heading,note,scroller);
}
