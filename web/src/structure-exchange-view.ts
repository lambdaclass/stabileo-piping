import {showMotion} from "./coupled-motion-view.ts";
import {showBalance} from "./structure-exchange-balance.ts";
import { compareMotion, exchangeTemplate, prepareExchange, readReturn, type ExchangeSource } from "./structure-exchange.ts";
import type { solveFrame } from "./structure-exchange-frame.ts";
import { bindRackActions } from "./structure-exchange-actions-view.ts";
import { showFeedback } from "./structure-exchange-feedback.ts";
import type { CoupledReport, FeedbackReport } from "./structure-exchange-coupled.ts";
import type { SecondOrderReport } from "./structure-exchange-pdelta.ts";
import "./structure-exchange.css";

type Mode = "linear" | "coupled" | "second" | "feedback";
type Download = (name:string,content:string,mime:string)=>void;
const fmt = (value:number|null|undefined) => value == null ? "—" : String(Number(value.toFixed(5)));

export function bindStructureExchange(current:()=>ExchangeSource|undefined, download:Download) {
  const open = document.createElement("button");
  open.id = "btn-structure-exchange";
  open.className = "btn btn-xs";
  open.type = "button";
  open.textContent = "Rack exchange…";
  document.getElementById("stabileo-placement")!.append(open);
  open.onclick = async () => {
    const source = current();
    const dialog = document.createElement("dialog");
    dialog.className = "modal-card";
    dialog.id = "structure-exchange";
    dialog.setAttribute("aria-labelledby","exchange-title");
    dialog.innerHTML = `
      <header class="modal-head"><h2 id="exchange-title">Rack exchange</h2>
        <button type="button" class="icon-close" aria-label="Close rack exchange">×</button></header>
      <div class="modal-body">
        <div role="alert"></div>
        <section hidden>
          <div class="sx-head"><div><strong data-name></strong><div data-hashes></div></div>
            <select aria-label="Exchange case"></select></div>
          <div class="sx-local">
            <label><input type="checkbox" data-gravity> Include rack self-weight</label>
            <label>Uniform density <input type="number" data-density value="7850" min="0" step="any" disabled> kg/m³</label>
            <strong data-weight></strong>
          </div>
          <div class="sx-seats" hidden><strong data-stations></strong>
            <label><input type="checkbox" data-offsets> Use rigid arms from rack axes to pipe supports</label>
          </div>
          <details class="sx-permanent">
            <summary>Permanent rack loads<span data-action-count></span></summary>
            <p>Rack XYZ · Each row acts once in every coupled SUS and OPE case. Exclude pipe loads and self-weight.
              Frozen loads, placed models and external returns stay separate.</p>
            <div data-action-rows></div>
            <button class="btn btn-xs" data-add-action>+ Add nodal load</button>
          </details>
          <div class="sx-methods">
            <div><strong>Frozen pipe loads</strong>
              <button class="btn" data-solve>Solve bare rack</button>
              <button class="btn" data-pdelta title="P-Delta of the bare rack under frozen OPE and SUS totals">Second-order check</button>
            </div>
            <div><strong>Pipe ↔ rack</strong>
              <button class="btn" data-couple>Solve coupled rack</button>
              <button class="btn btn-primary" data-feedback-run title="Compare coupled linear and P-Delta results with updated pipe actions">Coupled P-Δ</button>
            </div>
          </div>
          <div class="sx-tools" data-switch hidden>
            <button class="btn" data-linear-view>One-way return</button>
            <button class="btn" data-coupled-view hidden>Coupled results</button>
            <button class="btn" data-pdelta-view hidden>Second order</button>
            <button class="btn" data-feedback-view hidden>Feedback</button>
            <button class="btn" data-coupled-export hidden>Coupled JSON</button>
            <button class="btn" data-pdelta-export hidden>Second-order JSON</button>
            <button class="btn" data-feedback-export hidden>Feedback JSON</button>
          </div>
          <div data-all-cases hidden></div>
          <section data-motion hidden></section>
          <div data-linear>
          <div class="sx-tools">
            <button class="btn" data-return hidden>Return JSON</button>
            <button class="btn" data-model>Placed model</button>
            <button class="btn" data-template>Return template</button>
            <button class="btn" data-read>Load displacements…</button>
            <input type="file" accept=".json" aria-label="Structural case results" hidden>
            <button class="btn" data-review>Review JSON</button>
          </div>
          <p>Bare rack uses OPE and SUS totals once. Coupled rack iterates pipe reactions and seat motion for each case. Both use the bare model and optional rack weight. Design results stay unchanged.</p>
          <div class="sx-band"><strong data-count></strong><span data-peak></span>
            <button class="btn btn-xs" type="button" data-axes aria-pressed="false">Show rack XYZ</button></div>
          <div data-source></div>
          <div data-balance hidden></div>
          <div data-warning hidden></div>
          <div class="sx-scroll"><table>
            <thead><tr><th>Support</th><th>Rack</th><th>Offset mm</th><th>Return</th>
              <th>ΔX mm</th><th>ΔY mm</th><th>ΔZ mm</th><th>|Δ| mm</th></tr></thead>
            <tbody></tbody>
          </table></div>
          <p>Rack XYZ in structural axes. Pipe − rack in pipe axes. Node translations only. Offsets shown without a rotation correction. Member and unmatched loads have no nodal comparison.</p>
          </div>
          <div data-coupled hidden></div>
          <div data-second hidden></div>
          <div data-feedback hidden></div>
          <details><summary>Transfer notes</summary><div data-notes></div></details>
        </section>
      </div>
      <footer class="modal-foot"><span>Read-only · Export the review before closing</span><button class="btn" data-close>Close</button></footer>`;
    const get = <T extends HTMLElement=HTMLElement>(q:string)=>dialog.querySelector<T>(q)!;
    const error = get("[role=alert]");
    get(".icon-close").onclick = get("[data-close]").onclick = ()=>dialog.close();
    document.body.append(dialog);
    let job:Worker | undefined;
    let stopMotion:(()=>void)|undefined;
    let motionNode:number|undefined;
    dialog.onclose = ()=>{ stopMotion?.(); job?.terminate(); dialog.remove(); };
    dialog.showModal();
    if (!source) {
      error.textContent = "Load a structural model in the support load sheet. Check convergence, placement and transfer availability.";
      return;
    }
    const snapshot = JSON.stringify(source.network);
    const valid = () => {
      const now = current();
      if (!dialog.open) return false;
      if (now?.exports === source.exports && now.model === source.model && now.network === source.network &&
          JSON.stringify(now.network) === snapshot) return true;
      stopMotion?.();
      get("section").hidden = true;
      error.textContent = "The model or placement changed. Reopen the exchange.";
      return false;
    };
    try {
      error.textContent = "Checking revisions…";
      const exchange = await prepareExchange(source);
      if (!valid()) return;
      error.textContent = "";
      const select = get<HTMLSelectElement>("select");
      for (const entry of exchange.entries) select.add(new Option(entry.caseKey + " · " + entry.combo));
      const active = ()=>exchange.entries[select.selectedIndex];
      const offsets = get<HTMLInputElement>("[data-offsets]");
      const seats=exchange.entries[0].supports;
      const layout=seats.flatMap(({pipe,target:t})=>{
        if(t.kind!=="member" && t.kind!=="node") return [];
        const mm=t.distanceM*1000;
        if(t.kind==="node" && mm<=.001) return [];
        const where=t.kind==="member" ? "M"+t.memberId+" at "+fmt(t.aM)+" m" : "N"+t.modelNodeId;
        return ["N"+pipe+" → "+where+(mm>.001 ? " ("+fmt(mm)+" mm offset)" : "")];
      });
      get(".sx-seats").hidden=!layout.length;
      get("[data-stations]").textContent="Coupled seats · "+layout.join("  /  ");
      offsets.parentElement!.hidden=!seats.some(({target:t})=>"distanceM" in t && t.distanceM>1e-6);
      const file = get<HTMLInputElement>('input[type=file]');
      let loaded: ReturnType<typeof readReturn> | undefined;
      let fileName = "";
      let report:Awaited<ReturnType<typeof solveFrame>> | undefined;
      const gravity = get<HTMLInputElement>("[data-gravity]");
      const density = get<HTMLInputElement>("[data-density]");
      const solve = get<HTMLButtonElement>("[data-solve]");
      const couple = get<HTMLButtonElement>("[data-couple]");
      let coupled:CoupledReport | undefined;
      let secondOrder:SecondOrderReport | undefined;
      let feedback:FeedbackReport | undefined;
      let feedbackAxis=2;
      let view:Mode="linear";
      const feedbackRun = get<HTMLButtonElement>("[data-feedback-run]");
      const pdelta = get<HTMLButtonElement>("[data-pdelta]");
      const save = get<HTMLButtonElement>("[data-return]");
      get("[data-name]").textContent = source.network.name + " → " + source.model.name;
      get("[data-hashes]").textContent = "Piping " + exchange.pipingSha256.slice(0,12) + " · Rack " + exchange.rackSha256.slice(0,12);
      get("section").hidden = false;
      const axes=get<HTMLButtonElement>("[data-axes]");
      const columns=dialog.querySelectorAll("thead th");
      let showRack=false;
      axes.onclick=()=>{
        showRack=!showRack;
        axes.textContent=showRack ? "Show pipe − rack" : "Show rack XYZ";
        axes.setAttribute("aria-pressed",String(showRack));
        render();
      };
      get("[data-linear-view]").onclick=()=>{view="linear";render();};
      get("[data-coupled-view]").onclick=()=>{view="coupled";render();};
      get("[data-pdelta-view]").onclick=()=>{view="second";render();};
      get("[data-feedback-view]").onclick=()=>{view="feedback";render();};
      function render() {
        if (!valid()) return;
        const entry = active();
        const twoWay=get("[data-coupled]"), second=get("[data-second]"), comparison=get("[data-feedback]");
        if ((view==="coupled" && !coupled) || (view==="second" && !secondOrder) || (view==="feedback" && !feedback)) view="linear";
        get("[data-switch]").hidden=!coupled && !secondOrder && !feedback;
        get("[data-feedback-view]").hidden=get("[data-feedback-export]").hidden=!feedback;
        get("[data-feedback-view]").setAttribute("aria-pressed",String(view==="feedback"));
        get("[data-coupled-view]").hidden=get("[data-coupled-export]").hidden=!coupled;
        get("[data-pdelta-view]").hidden=get("[data-pdelta-export]").hidden=!secondOrder;
        get("[data-linear-view]").setAttribute("aria-pressed",String(view==="linear"));
        get("[data-coupled-view]").setAttribute("aria-pressed",String(view==="coupled"));
        get("[data-pdelta-view]").setAttribute("aria-pressed",String(view==="second"));
        get("[data-linear]").hidden=view!=="linear";
        twoWay.hidden=view!=="coupled";
        second.hidden=view!=="second";
        comparison.hidden=view!=="feedback";
        comparison.replaceChildren();
        twoWay.replaceChildren();
        second.replaceChildren();
        get("[data-notes]").textContent = entry.warnings.join("\n") || "No transfer warnings.";
        const all=get("[data-all-cases]");
        const results=view==="coupled" ? coupled?.conditions.flatMap(c=>c.cases) :
          view==="feedback" ? feedback?.conditions.flatMap(c=>c.secondOrder.cases) : undefined;
        all.hidden=!results || results.length<=2;
        all.replaceChildren();
        if(results && !all.hidden) for(const [i,option] of exchange.entries.entries()) {
          const c=results.find(c=>c.caseKey===option.caseKey)!;
          const worst=c.connections.reduce((a,b)=>a.forceKn>=b.forceKn?a:b);
          const lift=c.connections.filter(p=>p.state==="lifted").map(p=>"N"+p.pipeNode);
          const pick=document.createElement("button");
          pick.type="button";
          pick.setAttribute("aria-pressed",String(i===select.selectedIndex));
          const title=document.createElement("strong");
          title.textContent=c.caseKey;
          pick.append(title,"Peak |F| "+fmt(worst.forceKn)+" kN · N"+worst.pipeNode);
          const note=document.createElement("span");
          note.textContent=lift.length?"Lifted "+lift.join(", "):"No lift";
          if(lift.length) note.className="sx-lift";
          pick.append(note);
          pick.onclick=()=>{select.selectedIndex=i;render();};
          all.append(pick);
        }
        const weight=(report ?? coupled ?? secondOrder ?? feedback)?.selfWeight;
        get("[data-weight]").textContent = weight ? fmt(weight.totalWeightKN)+" kN ↓" : "";
        stopMotion?.();
        stopMotion=undefined;
        const motion=get("[data-motion]");
        motion.replaceChildren();
        const currentReport=view==="feedback"?feedback:view==="coupled"?coupled:undefined;
        motion.hidden=!currentReport;
        if(currentReport) {
          try {
            stopMotion=showMotion(motion,exchange,entry,currentReport,motionNode,id=>{motionNode=id;},valid);
          } catch(e) {
            motion.textContent="Motion unavailable · "+String(e);
          }
        }
        if (view==="feedback" && feedback) {
          showFeedback(comparison,feedback,entry.conditionId,entry.caseKey,feedbackAxis,axis=>{ feedbackAxis=axis; });
          return;
        }
        if (view==="coupled" && coupled) {
          showEquilibrium(twoWay,coupled,entry.conditionId,entry.caseKey);
          return;
        }
        if (view==="second" && secondOrder) {
          showSecondOrder(second,secondOrder,entry.caseKey);
          return;
        }
        const returned=loaded?.get(entry.caseKey);
        const result = compareMotion(entry,returned);
        const titles=showRack ? ["Rack X","Rack Y","Rack Z","|Rack|"] : ["ΔX","ΔY","ΔZ","|Δ|"];
        titles.forEach((t,i)=>columns[4+i].textContent=t+" mm");
        get("[data-count]").textContent = result.compared + " / " + result.rows.length + " supports compared";
        const peakLabel=get("[data-peak]");
        if (showRack) {
          const size=(r:typeof result.rows[number])=>r.rackMm ? Math.hypot(...r.rackMm) : -1;
          result.rows.sort((a,b)=>size(b)-size(a) || a.pipe-b.pipe);
          const first=result.rows[0];
          peakLabel.textContent=first?.rackMm && first.target.kind==="node"
            ? "Peak |Rack| at N"+first.target.modelNodeId+" · "+fmt(size(first))+" mm"
            : "No rack motion available";
        } else {
          peakLabel.textContent=result.compared ? "Peak |Δ| at N" + result.rows[0].pipe + " · " + fmt(result.rows[0].magnitudeMm) + " mm"
            : entry.rackNodes.length + " rack nodes available";
        }
        get("[data-source]").textContent = "Merged " + entry.mergedSha256.slice(0,12) + " · " +
          (loaded ? fileName + " · " + (result.resultCase ?? "Case absent") : "Awaiting structural results");
        save.hidden = !report;
        const local = report?.cases[select.selectedIndex];
        const warnings = returned?.warnings ?? [];
        get("[data-balance]").hidden = !local;
        get("[data-warning]").hidden = !warnings.length;
        get("[data-warning]").textContent = warnings.join(" ");
        if (local) {
          const peak = Math.max(...local.rows.map(r=>Math.hypot(...r.xyz)));
          get("[data-balance]").textContent = "Rack peak "+fmt(peak)+" mm · Relative residual "+local.relativeResidual.toExponential(2)+
            " · Force balance "+Math.hypot(...local.resultant.slice(0,3)).toExponential(2)+" kN · Moment balance "+
            Math.hypot(...local.resultant.slice(3)).toExponential(2)+" kN·m";

        }
        const body = get<HTMLTableSectionElement>("tbody");
        body.replaceChildren();
        for (const r of result.rows) {
          const tr = body.insertRow();
          const t = r.target;
          const name = t.kind==="node" ? "N"+t.modelNodeId : t.kind==="member" ? "M"+t.memberId : "—";
          const offset = "distanceM" in t ? fmt(t.distanceM*1000) : "—";
          const components = showRack ? r.rackMm : r.pipeMinusRackMm;
          const values = ["N"+r.pipe+" · "+r.tag,name,offset,r.status,...(components ?? [null,null,null]).map(fmt),
            fmt(components ? Math.hypot(...components) : null)];
          for (const value of values) tr.insertCell().textContent = value;
          tr.dataset.paired = String(r.status==="Compared");
        }
      }
      select.onchange = render;
      get("[data-model]").onclick = ()=>{
        if (valid()) download("rack-condition-"+(active().transferIndex+1)+".stabileo.txt",
          source.exports[active().transferIndex].mergedModel!,"text/plain;charset=utf-8");
      };
      const json = (name:string,obj:unknown)=>download(name,JSON.stringify(obj,null,2),"application/json");
      get("[data-coupled-export]").onclick=()=>{
        if(valid() && coupled) json("rack-coupled.json",coupled);
      };
      get("[data-feedback-export]").onclick=()=>{
        if(valid() && feedback) json("rack-feedback.json",feedback);
      };
      get("[data-pdelta-export]").onclick=()=>{
        if(valid() && secondOrder) json("rack-second-order.json",secondOrder);
      };
      get("[data-template]").onclick = ()=>{ if(valid()) json("rack-return.json",exchangeTemplate(exchange)); };
      get("[data-review]").onclick = ()=>{
        if(valid()) json("rack-exchange-review.json",{format:"piping-rack-review/1",
          localSolve:report, pipingSha256:exchange.pipingSha256,rackSha256:exchange.rackSha256,model:source.model.name,fileName,
          scope:"Pipe minus rack translation in pipe axes, mm. Reference loads are pipe on support, plant XYZ, kN and kN·m. No offset correction.",
          cases:exchange.entries.map(({supports,rackNodes,...entry},i)=>({
            ...entry,structuralWarnings:loaded?.get(entry.caseKey)?.warnings ?? [],
            ...compareMotion(exchange.entries[i],loaded?.get(entry.caseKey)),
          }))});
      };
      get("[data-read]").onclick = ()=>file.click();
      let revision = 0;
      const stopJob=()=>{
        job?.terminate();
        job=undefined;
        solve.disabled=couple.disabled=pdelta.disabled=feedbackRun.disabled=false;
        feedbackRun.textContent="Coupled P-Δ";
        solve.textContent="Solve bare rack";
        couple.textContent="Solve coupled rack";
        pdelta.textContent="Second-order check";
      };
      const readActions=bindRackActions(get(".sx-permanent"),()=>{
        if (job) { ++revision; stopJob(); }
        error.textContent="";
        coupled=undefined;
        feedback=undefined;
        render();
      });
      offsets.onchange=()=>{
        ++revision;
        stopJob();
        coupled=undefined;
        feedback=undefined;
        error.textContent="";
        render();
      };
      gravity.onchange=density.oninput=()=>{
        stopJob();
        density.disabled=!gravity.checked;
        error.textContent="";
        view="linear";
        coupled=undefined;
        secondOrder=undefined;
        feedback=undefined;
        if (report) {
          report=undefined;
          loaded=undefined;
          fileName="";
        }
        render();
      };
      save.onclick=()=>{ if (valid() && report) json("stabileo-linear-return.json",report); };
      solve.onclick=()=>run("linear");
      couple.onclick=()=>run("coupled");
      pdelta.onclick=()=>run("second");
      feedbackRun.onclick=()=>run("feedback");
      const run=(mode:Mode)=>{
        if (!valid()) return;
        if (job) { stopJob(); return; }
        if (mode==="coupled" && coupled) { coupled=undefined; render(); }
        if (mode==="feedback" && feedback) { feedback=undefined; render(); }
        const densityKgM3=gravity.checked ? density.valueAsNumber : undefined;
        if (densityKgM3!==undefined && !(densityKgM3>0 && Number.isFinite(densityKgM3))) {
          error.textContent="Rack density must be a positive number in kg/m³.";
          density.focus();
          return;
        }
        let actions;
        if (mode==="coupled" || mode==="feedback") {
          try { actions=readActions(); }
          catch (e) { error.textContent=String(e); return; }
        }
        const read = ++revision;
        const worker = new Worker(new URL("./structure-exchange.worker.ts",import.meta.url),{type:"module"});
        job=worker;
        const buttons={linear:solve,coupled:couple,second:pdelta,feedback:feedbackRun};
        for (const [key,button] of Object.entries(buttons))
          if (key===mode) button.textContent="Cancel solve"; else button.disabled=true;
        error.textContent="";
        const finish=()=>{
          if (read!==revision || job!==worker) return false;
          stopJob();
          return valid();
        };
        worker.onerror=()=>{if (finish()) error.textContent="The structural worker could not run.";};
        worker.onmessage=({data})=>{
          if (!finish()) return;
          try {
            if (data.error) throw Error(data.error);
            if (mode==="feedback") {
              if (!data.feedback) throw Error("Missing coupled P-Δ solution.");
              feedback=data.feedback;
              view="feedback";
              render();
              return;
            }
            if (mode==="coupled") {
              if (!data.coupled) throw Error("Missing coupled solution.");
              coupled=data.coupled;
              view="coupled";
              render();
              return;
            }
            if (mode==="second") {
              if (!data.secondOrder) throw Error("Missing second-order solution.");
              secondOrder=data.secondOrder;
              view="second";
              render();
              return;
            }
            const result = readReturn(exchange,JSON.stringify(data.report));
            for (const entry of exchange.entries) compareMotion(entry,result.get(entry.caseKey));
            loaded=result;
            view="linear";
            report=data.report;
            fileName="Local";
            render();
          } catch(e) {
            // A rejected second-order run never leaves an older one on screen.
            if (mode==="second") { secondOrder=undefined; render(); }
            error.textContent="No new solution · "+String(e)+(loaded ? " Previous return retained." : "");
          }
        };
        worker.postMessage({model:source.model.text,exchange,densityKgM3,actions,allowOffsets:offsets.checked,
          mode,network:mode==="coupled" || mode==="feedback" ? source.network : undefined});
      };
      file.onchange = async()=>{
        const input = file.files?.[0];
        file.value = "";
        if (!input) return;
        stopJob();
        const read = ++revision;
        try {
          if (input.size>16*1024*1024) throw Error("Result file exceeds 16 MiB.");
          const text = await input.text();
          if (read!==revision || !valid()) return;
          const result = readReturn(exchange,text);
          for (const entry of exchange.entries) compareMotion(entry,result.get(entry.caseKey));
          loaded = result;
          report = undefined;
          fileName = "Imported · " + input.name;
          error.textContent = "";
          render();
        } catch(e) {
          if (read===revision && valid()) error.textContent = "Return rejected · "+String(e) + (loaded ? " Previous return retained." : "");
        }
      };
      render();
    } catch(e) { error.textContent = String(e); }
  };
}

function showEquilibrium(root:HTMLElement,report:CoupledReport,conditionId:string,caseKey:string) {
  const review=report.conditions.find(r=>r.conditionId===conditionId)!;
  const c=review.cases.find(r=>r.caseKey===caseKey)!;
  const lifted=c.connections.filter(p=>p.state==="lifted");
  root.innerHTML=`
    <div class="sx-band"><strong data-contact></strong><span data-iterations></span></div>
    <div data-balance></div>
    <div class="sx-scroll"><table>
      <thead><tr><th>Pipe → rack</th><th>State</th><th>|Pipe| mm</th><th>|Seat| mm</th>
        <th>|Δ| mm</th><th>Gap mm</th><th>Fz kN</th><th>|F| kN</th></tr></thead>
      <tbody></tbody>
    </table></div>
    <p>Translation magnitudes in plant axes. Δ is pipe minus seat. Gap is vertical opening at a bearing. Forces act on the pipe.</p>
    <div data-warning></div>
    <p>Two-way static diagnostic · Design and one-way results unchanged.</p>`;
  root.querySelector("[data-contact]")!.textContent=c.label+" · "+conditionId+" · "+
    (lifted.length ? "Lifted at "+lifted.map(p=>"N"+p.pipeNode).join(", ") : "No lifted bearings");
  root.querySelector("[data-iterations]")!.textContent="Coupled equilibrium · "+c.iterations+
    (c.iterations===1 ? " iteration" : " iterations");
  const exp=(n:number)=>n.toExponential(2);
  root.querySelector("[data-balance]")!.textContent="Max residuals · "+exp(c.maxForceResidualKn)+" kN · "+
    exp(c.maxMomentResidualKnm)+" kN·m · "+exp(c.maxTranslationResidualM)+" m · "+exp(c.maxRotationResidualRad)+" rad";
  root.querySelector("[data-warning]")!.textContent=review.warnings.join(" ");
  const body=root.querySelector("tbody")!;
  for (const p of c.connections) {
    const row=body.insertRow();
    row.dataset.state=p.state;
    const gap=p.state==="seated" || p.state==="lifted" ? p.clearanceM*1000 : null;
    const values=["N"+p.pipeNode+" → N"+p.rackNode,p.state,
      ...[p.pipeMm,p.seatMm,p.relativeMm,gap,p.onPipe[2],p.forceKn].map(fmt)];
    for (const value of values) row.insertCell().textContent=value;
  }
}

function showSecondOrder(root:HTMLElement,report:SecondOrderReport,caseKey:string) {
  const c=report.cases.find(r=>r.caseKey===caseKey)!;
  root.innerHTML=`
    <div class="sx-band"><strong data-amplification></strong><span data-iterations></span></div>
    <div data-balance></div>
    <div class="sx-scroll"><table>
      <thead><tr><th>Rack node</th><th>|Linear| mm</th><th>X mm</th><th>Y mm</th><th>Z mm</th>
        <th>|P-Δ| mm</th><th>Ratio</th></tr></thead>
      <tbody></tbody>
    </table></div>
    <p>Rack axes. X, Y and Z are second-order translations. Ratio is |P-Δ| / |linear|.</p>
    <div data-warning></div>
    <div data-equilibrium></div>
    <p>Second-order diagnostic of the bare rack under frozen OPE and SUS totals, no piping feedback. Not a design check. Coupled and one-way results unchanged.</p>`;
  showBalance(root,caseKey,c.deformedBalance);
  const p=c.peak;
  root.querySelector("[data-amplification]")!.textContent=caseKey+" · Peak N"+p.node+" · "+fmt(p.linearAbsMm)+" → "+
    fmt(p.secondOrderAbsMm)+" mm"+(p.ratio===null ? "" : " (×"+fmt(p.ratio)+")")+" · B2 "+fmt(c.b2Factor);
  root.querySelector("[data-iterations]")!.textContent="P-Delta converged · "+c.iterations+
    (c.iterations===1 ? " iteration" : " iterations");
  root.querySelector("[data-balance]")!.textContent="Relative residual "+c.relativeResidual.toExponential(2)+
    " · Tolerance "+report.settings.tolerance.toExponential(0)+" · Max "+report.settings.maxIterations+" iterations"+
    (c.deformedEquilibriumOk ? "" : " · Deformed equilibrium imbalance "+c.deformedMaxImbalance.toExponential(2)+" kN equivalent");
  const warning=root.querySelector<HTMLElement>("[data-warning]")!;
  warning.textContent=c.warnings.join(" ");
  warning.hidden=!c.warnings.length;
  const body=root.querySelector("tbody")!;
  for (const r of c.rows) {
    const row=body.insertRow();
    row.dataset.rack=String(r.rack);
    const values=["N"+r.node+(r.rack ? " · seat" : ""),fmt(r.linearAbsMm),...r.secondOrderMm.map(fmt),
      fmt(r.secondOrderAbsMm),r.ratio===null ? "—" : fmt(r.ratio)];
    for (const value of values) row.insertCell().textContent=value;
  }
}
