import {showBalance} from "./structure-exchange-balance.ts";
import type { FeedbackReport } from "./structure-exchange-coupled.ts";

function signed(value:number,places:number) {
  const rounded=Number(value.toFixed(places));
  return (rounded>0 ? "+" : "")+(rounded || 0).toFixed(places);
}

export function showFeedback(root:HTMLElement,report:FeedbackReport,conditionId:string,caseKey:string,
  axis:number,onChange:(index:number)=>void) {
  const study=report.conditions.find(r=>r.conditionId===conditionId)!;
  const linear=study.linear.cases.find(c=>c.caseKey===caseKey)!;
  const second=study.secondOrder.cases.find(c=>c.caseKey===caseKey)!;
  const {rows,diagnostics:m}=study.comparisons.find(c=>c.caseKey===caseKey)!;
  root.innerHTML=`
    <div class="sx-band">
      <strong data-contact></strong>
      <div role="group" aria-label="Plant axis">Plant axis
        <button class="btn btn-xs" data-component="0">X</button>
        <button class="btn btn-xs" data-component="1">Y</button>
        <button class="btn btn-xs" data-component="2">Z</button>
      </div>
    </div>
    <div data-balance></div>
    <div class="sx-scroll"><table aria-label="Coupled P-Delta differences">
      <thead><tr>
        <th>Pipe → rack</th><th>Contact</th>
        <th>Seat · mm</th><th>P-Δ · mm</th><th>Δ · µm</th>
        <th>Force · kN</th><th>P-Δ · kN</th><th>Δ · N</th>
      </tr></thead><tbody></tbody>
    </table></div>
    <div data-switches hidden></div>
    <p data-legend></p>
    <section data-faces hidden>
      <strong>Restraints · Along each signed plant axis</strong>
      <div class="sx-scroll"><table aria-label="Restraint differences">
        <thead><tr><th>Node · Axis [X Y Z]</th><th>Contact</th>
          <th>Travel · mm</th><th>P-Δ · mm</th><th>Δ · µm</th>
          <th>Force · kN</th><th>P-Δ · kN</th><th>Δ · N</th>
        </tr></thead><tbody></tbody>
      </table></div>
      <p>Travel is pipe motion relative to the rack seat. Force acts on the pipe.</p>
    </section>
    <div data-warning hidden></div>
    <div data-equilibrium></div>
    <details><summary>Equilibrium and solver notes</summary><div data-diagnostics></div></details>
    <p>Both solves update pipe reactions as seats move. Small-displacement rack P-Δ · Diagnostic only.</p>`;
  let changes=rows.filter(r=>r.linearState!==r.state).length;
  const faces=root.querySelector<HTMLElement>("[data-faces]")!;
  const faceBody=faces.querySelector("tbody")!;
  for (const r of rows) for (const f of r.restraints??[]) {
    faces.hidden=false;
    const row=faceBody.insertRow();
    const kind={guide:"Guide",lineStop:"Stop",spring:"Spring"}[f.kind];
    row.insertCell().textContent="N"+r.pipeNode+" "+kind+" ["+f.axis.map(v=>Number(v.toFixed(4))).join(" ")+"]";
    const contact=row.insertCell();
    contact.textContent=f.state;
    if (f.linearState!==f.state) {
      changes++;
      contact.className="sx-change";
      contact.textContent=f.linearState+" → "+f.state;
    }
    for (const v of [f.linearRelativeM*1000,f.relativeM*1000,f.deltaRelativeUm,f.linearForceKn,f.forceKn,f.deltaForceN]) {
      const cell=row.insertCell();
      cell.textContent=signed(v,cell.cellIndex===4 || cell.cellIndex===7 ? 4 : 6);
    }
  }
  const lifted=rows.filter(r=>r.state==="lifted");
  root.querySelector("[data-contact]")!.textContent=caseKey+" · Coupled P-Δ · "+
    (lifted.length ? "Lifted at "+lifted.map(r=>"N"+r.pipeNode).join(", ") : "No lifted bearings")+
    (changes ? " · Contact changes "+changes : " · Contacts unchanged");
  root.querySelector("[data-balance]")!.textContent="B2 "+m.b2Factor.toFixed(6)+
    " · P-Δ iterations "+m.iterations+(m.couplingIterations ? " · Feedback iterations "+m.couplingIterations : "")+
    " · Relative residual "+m.relativeResidual.toExponential(2);
  const switches=root.querySelector<HTMLElement>("[data-switches]")!;
  for (const r of rows) {
    if (r.linearState===r.state) continue;
    const describe=(c:typeof linear)=>{
      const p=c.connections.find(s=>s.pipeNode===r.pipeNode)!;
      return p.state==="lifted" ? "gap "+(1e6*p.clearanceM).toFixed(3)+" µm" : "normal "+(1e3*p.onPipe[2]).toFixed(3)+" N";
    };
    const note=document.createElement("div");
    note.textContent="N"+r.pipeNode+" · "+describe(linear)+" → "+describe(second);
    switches.append(note);
    switches.hidden=false;
  }
  const warning=root.querySelector<HTMLElement>("[data-warning]")!;
  if (!m.deformedEquilibriumOk) {
    warning.textContent="Deformed equilibrium outside tolerance · Max imbalance "+m.deformedMaxImbalance.toExponential(2)+
      " kN equivalent. Review reactions before use.";
    warning.hidden=false;
  }
  if (m.deformedBalance) showBalance(root,caseKey,m.deformedBalance);
  const notes=root.querySelector<HTMLElement>("[data-diagnostics]")!;
  for (const [name,c,warnings] of [
    ["Coupled linear",linear,study.linear.warnings],["Coupled P-Δ",second,study.secondOrder.warnings],
  ] as const) {
    const exp=(n:number)=>n.toExponential(2);
    const line=document.createElement("p");
    line.textContent=name+" · Max interface residuals "+exp(c.maxForceResidualKn)+" kN · "+
      exp(c.maxMomentResidualKnm)+" kN·m · "+exp(c.maxTranslationResidualM)+" m · "+exp(c.maxRotationResidualRad)+" rad. "+
      warnings.join(" ");
    notes.append(line);
  }
  const buttons=root.querySelectorAll<HTMLButtonElement>("[data-component]");
  const render=(index:number)=>{
    buttons.forEach((button,i)=>button.setAttribute("aria-pressed",String(i===index)));
    root.querySelector("[data-legend]")!.textContent="Plant "+"XYZ"[index]+
      " · Seat motion and force on pipe. Each group shows coupled linear, coupled P-Δ and the signed change (P-Δ − linear).";
    const body=root.querySelector("tbody")!;
    body.replaceChildren();
    for (const r of rows) {
      const a=linear.connections.find(p=>p.pipeNode===r.pipeNode)!;
      const b=second.connections.find(p=>p.pipeNode===r.pipeNode)!;
      const row=body.insertRow();
      row.dataset.state=r.state;
      row.insertCell().textContent="N"+r.pipeNode+" → N"+r.rackNode;
      const contact=row.insertCell();
      contact.textContent=r.linearState===r.state ? r.state : r.linearState+" → "+r.state;
      if (r.linearState!==r.state) contact.className="sx-change";
      if (r.state==="lifted" || r.linearState==="lifted")
        contact.title="Gap · "+(a.clearanceM*1000).toFixed(5)+" → "+(b.clearanceM*1000).toFixed(5)+" mm";
      for (const v of [a.seatMotion[index]*1000,b.seatMotion[index]*1000,r.deltaSeatUm[index],
        a.onPipe[index],b.onPipe[index],r.deltaOnPipeN[index]]) {
        const cell=row.insertCell();
        cell.textContent=signed(v,cell.cellIndex===4 || cell.cellIndex===7 ? 4 : 6);
      }
    }
  };
  buttons.forEach((button,i)=>button.onclick=()=>{onChange(i);render(i);});
  render(axis);
}
