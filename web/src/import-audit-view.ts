import type { TrialReport } from "./restraint-trials.ts";
import { boundaryInventory, type BoundaryChecks } from "./import-boundaries.ts";
import { renderBoundaries } from "./import-boundaries-view.ts";
import { showImportWarnings } from "./import-warning-view.ts";
import { readWarning } from "./import-warnings.ts";
import type { Segment } from "./import-audit-roundtrip-segments.ts";
import type { Change, TiePoint, Transfer, roundTrip, compareReceived } from "./import-audit-roundtrip.ts";
import { auditImport, auditLabels, type AuditKind, type AuditSource } from "./import-audit.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import { runNavigator, runQuery } from "./import-audit-navigator.ts";
import "./import-audit.css";

const value = (n?: number) => n === undefined ? "—" : String(+n.toFixed(5));
const section = (s?: {odMm?:number; wallMm?:number}) => s ? value(s.odMm) + " × " + value(s.wallMm) : "—";
const format = (src?: string) => src === "cii" ? "CAESAR II" : src?.toUpperCase() || "Current network";

export function openImportAudit(source: AuditSource, current: () => AuditSource, locate: (id: number) => void,
  download: (name: string, content: string, mime: string) => void, live: boolean, locateNode?: (id:number) => void, startAtBoundaries = false) {
  const dialog = document.createElement("dialog");
  dialog.id = "import-audit";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby", "ia-title");
  // Only fixed labels are HTML. Model identifiers and warning text are untrusted.
  dialog.innerHTML = `
    <header class="modal-head"><h2 id="ia-title">Import review</h2><button class="icon-close" aria-label="Close import review">×</button></header>
    <div class="modal-body">
      <div id="ia-toolbar"><span id="ia-name"></span>
        <button class="btn" aria-pressed="true">Sections</button>
        <button class="btn" aria-pressed="false">Restraints</button>
        <button class="btn" aria-pressed="false">PCF round trip</button>
        <button class="btn" aria-pressed="false">CII round trip</button>
        <button class="btn" aria-pressed="false" title="Compare a PCF, CII neutral or CAESAR II input XML against this network">Compare file…</button>
      </div>
      <div id="ia-sections">
      <div id="ia-metrics"></div>
      <details id="ia-notes"></details>
      <div id="ia-controls"><input type="search" aria-label="Find imported run" aria-describedby="ia-search-help" placeholder="Edge, node, pair, tag or material">
        <select aria-label="Section status"><option value="">All sections</option></select>
        <select aria-label="Sort imported runs" id="ia-order"><option value="model">Model order</option><option value="area">Largest |Δ area|</option></select>
        <output aria-live="polite"></output></div>
      <div id="ia-search-help">Exact ID: E2 or N20 · Either direction: 20-30 · From → To: 20&gt;30 · Quoted text: "E2" · ↑ ↓ to review, Enter to locate</div>
      <div id="ia-navigator" hidden>
        <button class="btn" type="button" data-prev aria-label="Previous matching run">↑</button>
        <span data-position></span>
        <button class="btn" type="button" data-next aria-label="Next matching run">↓</button>
        <div data-detail aria-live="polite"></div>
        <button class="btn" type="button" data-locate></button>
      </div>
      <div id="ia-grid"><table aria-label="Recorded and catalogue sections">
        <thead><tr><th>Locate</th><th>Nodes</th><th>Size</th><th>Recorded · mm</th><th>Catalogue · mm</th><th>Δ area</th><th>Review</th></tr></thead>
        <tbody></tbody></table></div>
      <div id="ia-help">OD × wall before corrosion. Δ area compares gross metal area to the catalogue.
        Differences include rounding. Matching dimensions do not establish source equivalence.</div>
      </div>
      <div id="ia-boundaries" hidden></div>
      <input type="file" id="ia-received" accept=".pcf,.cii,.xml" aria-label="Return model file" hidden>
      <div id="ia-trip" hidden>
        <p aria-live="polite"></p>
        <section id="ia-align" hidden>
          <strong>Compare origins</strong>
          <label>Current N<input type="number" min="0" step="1" required></label>
          <label>Received N<input type="number" min="0" step="1" required></label>
          <button class="btn" type="button" id="ia-place">Align nodes</button>
          <button class="btn" type="button" id="ia-reset" hidden>Use file coordinates</button>
          <span></span>
        </section>
        <div id="ia-ready" hidden>
          <div id="ia-origin" hidden><strong></strong><span></span></div>
          <div id="ia-summary"></div>
          <div id="ia-source-records" hidden></div>
          <div id="ia-fittings" hidden><div><strong></strong><span></span></div>
            <button type="button" class="btn">Review changes</button>
          </div>
          <div id="ia-segments" hidden><div><strong></strong><span></span></div>
            <button type="button" class="btn">Review spans</button>
          </div>
          <details><summary></summary><ul></ul></details>
          <div id="ia-options"><select aria-label="Difference group"></select>
            <input type="search" aria-label="Find a difference" placeholder="ID, attribute or value">
            <button class="btn" id="ia-file">Save exchange file</button>
          </div>
          <div id="ia-table"><table aria-label="Exchange differences">
            <thead><tr><th>Source</th><th>Return</th><th>Attribute</th><th>Current</th><th>Reimported</th></tr></thead>
            <tbody></tbody></table></div>
          <div class="ia-scope"></div>
        </div>
      </div>
    </div>
    <footer class="modal-foot"><span role="status"></span><button class="btn btn-primary" disabled>Export all JSON</button></footer>`;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const status = get('[role="status"]'), save = get<HTMLButtonElement>(".modal-foot button");
  const order = get<HTMLSelectElement>("#ia-order");
  const filter = get<HTMLSelectElement>("select"), search = get<HTMLInputElement>("input");
  const body = get<HTMLTableSectionElement>("tbody");
  get("button").onclick = () => dialog.close();
  let worker: Worker | undefined;
  type Comparison = ReturnType<typeof roundTrip>["audit"] | Awaited<ReturnType<typeof compareReceived>>;
  let comparison: Comparison | undefined;
  let stopCheck: (() => void) | undefined;
  let checks: BoundaryChecks | undefined;
  let trials: TrialReport | undefined;
  dialog.onclose = () => { stopCheck?.(); worker?.terminate(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  const net = source.network;
  const key = (s: AuditSource) => JSON.stringify([s.network,s.importFormat,s.importWarnings,s.importWarningRecords]);
  const snapshot = key(source);
  function valid() {
    const active = current();
    if (dialog.open && active.network === net && key(active) === snapshot) return true;
    save.disabled = true;
    status.textContent = "Model changed. Reopen the review.";
    return false;
  }
  get("#ia-name").textContent = format(source.importFormat) + "  ·  " + net.name;
  let report: ReturnType<typeof auditImport>;
  try {
    report = auditImport(source, live ? pipe_metal_area_m2 : () => undefined);
  } catch (error) {
    status.textContent = String(error);
    get(".modal-body").hidden = true;
    return;
  }
  const {rows, importWarnings, orphanSectionIds, missingHead} = report;
  function metric(label: string, count: number | string) {
    const block = document.createElement("div");
    const num = document.createElement("strong");
    num.textContent = String(count);
    block.append(num, label);
    get("#ia-metrics").append(block);
  }
  metric("All edges",rows.length);
  const differing = rows.filter(r => r.status === "difference").length;
  const compared = differing + rows.filter(r => r.status === "recorded").length;
  if (compared) metric("Recorded sections that differ", differing + " / " + compared);
  else metric("No recorded sections compared", "—");
  metric("Catalogue only",rows.filter(r => r.status === "catalogue").length);
  metric("Rigid",rows.filter(r => r.status === "rigid").length);
  showImportWarnings(get<HTMLDetailsElement>("#ia-notes"), [
    ...(!live ? ["Catalogue lookup unavailable in static preview."] : []),
    ...orphanSectionIds.map(id => "No current edge for section " + id),
    ...missingHead.map(issue => issue.message),
  ], report.importWarningRecords ?? importWarnings.map(readWarning));
  for (const kind of Object.keys(auditLabels) as AuditKind[]) {
    const count = rows.filter(row => row.status === kind).length;
    if (count) filter.add(new Option(auditLabels[kind] + " (" + count + ")",kind));
  }
  const preview = runNavigator(get("#ia-navigator"), get("#ia-grid"), search, net, locateNode ? id => {
    if (!valid()) return;
    dialog.close();
    locateNode(id);
  } : undefined);
  function draw() {
    const matches = runQuery(search.value);
    const visible: typeof rows = [];
    body.replaceChildren();
    const magnitude = (r: typeof rows[number]) => r.grossAreaDeltaPct === undefined ? -1 : Math.abs(r.grossAreaDeltaPct);
    const sorted = order.value === "area" ? rows.slice().sort((a,b) => magnitude(b) - magnitude(a)) : rows;
    for (const row of sorted) {
      if (filter.value && row.status !== filter.value) continue;
      const edge = "E" + row.edgeId, nodes = "N" + row.from + " → N" + row.to;
      const spec = "DN" + row.dn + " · " + row.schedule;
      if (!matches(row)) continue;
      visible.push(row);
      const tr = body.insertRow();
      const pick = document.createElement("button");
      pick.textContent = edge;
      pick.title = [row.name, row.material].filter(Boolean).join(" · ");
      pick.onclick = () => {
        if (!valid()) return;
        dialog.close();
        locate(row.edgeId);
      };
      tr.insertCell().append(pick);
      tr.insertCell().textContent = nodes;
      tr.insertCell().textContent = spec;
      tr.insertCell().textContent = row.component ? value(row.component.massKg) + " kg" : row.status === "rigid" ? value(row.recorded?.rigidMassKg) + " kg" : section(row.recorded);
      tr.insertCell().textContent = section(row.catalogue);
      const delta = row.grossAreaDeltaPct;
      tr.insertCell().textContent = delta === undefined ? "—" : (Math.abs(delta) < 1e-10 ? "0" :
        Math.abs(delta) < 0.001 ? delta.toExponential(2) : String(+delta.toFixed(3))) + "%";
      const tag = tr.insertCell();
      tag.dataset.kind = row.status;
      tag.textContent = auditLabels[row.status] + (row.arc ? " · Arc" : "");
    }
    preview(visible);
    get("output").textContent = body.rows.length + " / " + rows.length;
    if (!body.rows.length) {
      const empty = body.insertRow().insertCell();
      empty.colSpan = 7;
      empty.textContent = "No matching edges.";
    }
  }
  order.onchange = filter.onchange = search.oninput = draw;
  draw();
  const inventory = boundaryInventory(net,report.importWarningRecords ?? importWarnings.map(readWarning));
  const boundaries = get("#ia-boundaries");
  const [sections,restraints,pcf,cii,received] = dialog.querySelectorAll<HTMLButtonElement>("#ia-toolbar button");
  const trip = get("#ia-trip"), ready = get("#ia-ready"), progress = get("#ia-trip p");
  const file = get<HTMLButtonElement>("#ia-file");
  const group = get<HTMLSelectElement>("#ia-options select"), term = get<HTMLInputElement>("#ia-options input");
  const result = get<HTMLTableSectionElement>("#ia-table tbody");
  let identified = false;
  const upload = get<HTMLInputElement>("#ia-received");
  pcf.disabled = cii.disabled = received.disabled = !live;
  function switchView(format?: Transfer | "received", input?: File,tie?:TiePoint) {
    if (!valid()) return;
    stopCheck?.();
    stopCheck = undefined;
    boundaries.hidden = true;
    boundaries.replaceChildren();
    restraints.setAttribute("aria-pressed","false");
    worker?.terminate();
    worker = undefined;
    file.onclick = null;
    get("#ia-fittings button").onclick = get("#ia-segments button").onclick = null;
    group.onchange = term.oninput = null;
    result.replaceChildren();
    comparison = undefined;
    save.disabled = !identified || !!format;
    sections.setAttribute("aria-pressed",String(!format));
    pcf.setAttribute("aria-pressed",String(format==="pcf"));
    cii.setAttribute("aria-pressed",String(format==="cii"));
    received.setAttribute("aria-pressed",String(format==="received"));
    get("#ia-sections").hidden = !!format;
    ready.hidden = true;
    const align=get("#ia-align"), reset=get("#ia-reset"), place=get<HTMLButtonElement>("#ia-place");
    const [left,right]=align.querySelectorAll("input");
    align.hidden=true;
    reset.onclick=place.onclick=null;
    left.oninput=right.oninput=null;
    if(input) {
      left.value=tie?String(tie.current):"";
      right.value=tie?String(tie.received):"";
      reset.hidden=!tie;
      reset.onclick=()=>switchView("received",input);
      left.oninput=right.oninput=()=>{
        ready.hidden=true;
        comparison=undefined;
        save.disabled=true;
        reset.hidden=false;
        progress.textContent="";
        get("#ia-align span").textContent="Choose corresponding nodes in parallel axes, then align or restore file coordinates.";
      };
      place.onclick=()=>{
        if (left.reportValidity() && right.reportValidity())
          switchView("received",input,{current:left.valueAsNumber,received:right.valueAsNumber});
      };
      get("#ia-align span").textContent="File coordinates · To shift the received geometry, choose the same physical point in each model. Axes must be parallel.";
    }
    trip.hidden = !format;
    if (!format) return;
    progress.textContent = input ? "Reading " + input.name + "…" : "Exporting and reading back " + format.toUpperCase() + "…";
    const job = new Worker(new URL("./import-audit.worker.ts",import.meta.url),{type:"module"});
    worker = job;
    job.onerror = () => {
      if (worker===job) progress.textContent = "Exchange unavailable. Return to Sections to review the current model.";
      job.terminate();
    };
    job.onmessage = ({data}) => {
      job.terminate();
      if (worker!==job || !valid()) return;
      if (data.error) {
        progress.textContent = data.error;
        if(tie) {
          align.hidden=false;
          get("#ia-align span").textContent="Alignment rejected. Choose a different pair or restore file coordinates.";
        }
        return;
      }
      const audit: Comparison = data.audit;
      const external = "fileName" in audit;
      const origin=get("#ia-origin");
      origin.hidden=!external;
      if (external) {
        align.hidden=false;
        const a=audit.alignment;
        if (a) get("#ia-align span").textContent="Applied to received coordinates · N"+a.received+" → current N"+a.current+
          " · ΔXYZ ["+a.translationM.map(v=>Number(v.toFixed(8))).join(", ")+"] m · Previously paired "+
          a.originalPairedRuns+" runs. Verify a second landmark. No rotation.";
        const kind={pcf:"PCF",cii:"CII neutral",xml:"CAESAR II input XML"}[audit.format];
        get("#ia-origin strong").textContent = "Received " + kind + " · " + audit.fileName;
        get("#ia-origin span").textContent = audit.fileBytes+" bytes · SHA-256 "+audit.fileSha256.slice(0,12);
      }
      file.hidden=external;
      get("#ia-table th:last-child").textContent=external ? "Received" : "Reimported";
      get(".ia-scope").textContent=(external
        ? "Supplied file · Check the sender, revision and import defaults. No external program was run."
        : "Internal export and reimport · No external application was run.")+
        " Matched by position within 0.01 mm and unique endpoints. IDs may change. Review unpaired items manually.";
      const hasPumps = net.edges.some(e => e.kind.kind === "pump");
      progress.textContent = external || !hasPumps ? "" : format === "pcf"
        ? "Pump data uses readable private Stabileo attributes. Check before sharing. Some PCF readers skip pumps."
        : audit.importWarnings.some((w:{code:string})=>w.code==="ciiPumpExtension")
          ? "Pumps restored from private Stabileo titles. CAESAR reads structural elements. Check the file before sharing."
          : "Pump identity or curves may be missing. Check the returned components before hydraulic analysis.";
      if(!external && format==="cii" && audit.importWarnings.some((w:{code:string})=>w.code==="ciiLoadSplitExtension"))
        progress.textContent+=" Private titles restore load splits. Native F vectors combine loads.";
      if (external && audit.edgePairs.length < Math.max(audit.counts.sourceEdges,audit.counts.returnedEdges)) {
        progress.textContent = audit.edgePairs.length ? "Some runs have no unique match. Review Topology." :
          "No runs paired one to one. Check the model, units and coordinate frame.";
      }
      if (audit.missingObstacleIds.length) {
        const missing=audit.missingObstacleIds;
        progress.textContent+=(progress.textContent?" ":"")+"Obstacle boxes missing on return ("+missing.length+") · "+
          missing.slice(0,5).join(", ")+(missing.length>5?" …":"")+". Keep the project JSON for maintenance space and clearance checks.";
      }
      const original=get("#ia-source-records");
      const records=external ? audit.sourceRecords : undefined;
      original.hidden=!records;
      original.replaceChildren();
      if(records){
        const title=document.createElement("strong");
        title.textContent="Source only · excluded from analysis and re-export";
        const hint=document.createElement("div");
        hint.textContent="Original file axes, units and IDs. The JSON export includes the raw slots, unit labels and assignments.";
        const select=document.createElement("select");
        select.setAttribute("aria-label","Source element and record");
        const read=document.createElement("div");
        for(const [i,a] of records.assignments.entries())
          select.add(new Option("N"+a.from+" → N"+a.to+" · line "+a.line,String(i)));
        const showRecord=()=>{
          const a=records.assignments[select.selectedIndex];
          const lines=[];
          if(a?.expansionJoint){
            const r=records.expansionJoints[a.expansionJoint-1];
            lines.push("EXPJT "+a.expansionJoint+" · "+(r?
              "Axial "+r.axialStiffness+" · transverse "+r.transverseStiffness+" · bending "+r.bendingStiffness+
              " · torsion "+r.torsionalStiffness+" · effective Ø "+r.effectiveBellowsDiameter:"Missing or invalid"));
          }
          if(a?.uniform){
            const u=records.uniformBlocks[a.uniform-1];
            const active=u?.flatMap((v:{components:number[];inG:boolean},i:number)=>v.components.some(Boolean)?
              ["U"+(i+1)+" ["+v.components.join(", ")+"] "+(v.inG?"g":"force/length")]:[]);
            lines.push("UNIFORM "+a.uniform+" · "+(active?active.join(" · ")||"Zero vectors":"Missing or invalid"));
          }
          read.textContent=lines.join("\n")||"Unassigned records. See the JSON.";
        };
        select.hidden=!select.options.length;
        select.onchange=showRecord;
        showRecord();
        original.append(title,hint,select,read);
      }
      comparison = audit;
      save.disabled = !identified;
      ready.hidden = false;
      const {changes,edgePairs,nodePairs,counts} = audit;
      const stats = get("#ia-summary");
      stats.replaceChildren();
      for (const [label,val] of [["Changes",changes.length],["Runs paired",edgePairs.length+" / "+counts.sourceEdges],
          ["Nodes paired",nodePairs.length+" / "+counts.sourceNodes],["Returned runs",counts.returnedEdges]]) {
        const block = document.createElement("div"), num = document.createElement("strong");
        num.textContent = String(val);
        block.append(num,String(label));
        stats.append(block);
      }
      const fittings = changes.filter(c=>c.group==="Fittings");
      const fittingBar = get("#ia-fittings"), review = get<HTMLButtonElement>("#ia-fittings button");
      fittingBar.hidden = !fittings.length;
      get("#ia-fittings strong").textContent = "Pump and fitting data · " + fittings.length +
        (fittings.length===1 ? " change" : " changes");
      get("#ia-fittings span").textContent = [...new Set(fittings.map(c=>c.field))].join(" / ");
      const {segments} = audit;
      const spans = get("#ia-segments"), reviewSpans = get<HTMLButtonElement>("#ia-segments button");
      spans.hidden = !segments.length;
      const unpaired = segments.flatMap(s=>s.evidence)
        .filter(c=>(c.group==="Supports" || c.group==="Loads") && (!c.source || !c.returned));
      get("#ia-segments strong").textContent = "Possible resegmentation · "+segments.length+
        (segments.length===1 ? " span" : " spans")+(unpaired.length ? " · "+unpaired.length+" unpaired support or load "+(unpaired.length===1 ? "record" : "records") : "");
      get("#ia-segments span").textContent = "Only the endpoints match. Check intermediate nodes and overlapping runs before assuming equivalence.";
      const notes = get<HTMLDetailsElement>("#ia-trip details");
      notes.open = false;
      const list = get("#ia-trip ul");
      list.replaceChildren();
      const phases = external ? [["File import",audit.importWarnings]] :
        [["Export",audit.exportWarnings],["Reimport",audit.importWarnings]];
      for (const [phase,items] of phases) {
        for (const entry of items) {
          const li = document.createElement("li");
          li.textContent = phase + " · " + (entry.message ?? entry);
          list.append(li);
        }
      }
      notes.hidden = !list.children.length;
      get("#ia-trip summary").textContent = "Exchange notes (" + list.children.length + ")";
      group.replaceChildren(new Option("All changes",""));
      for (const name of new Set(changes.map(c=>c.group)))
        group.add(new Option(name+" ("+changes.filter(c=>c.group===name).length+")",name));
      if (segments.length) group.add(new Option("Possible spans ("+segments.length+")","Segments"));
      term.value = "";
      const show = (x:unknown) => x==null ? "—" : typeof x==="string" ? x : JSON.stringify(x);
      function sourceLink(cell:HTMLTableCellElement,id:string) {
        const focus = id.startsWith("E") ? locate : locateNode;
        if (!focus) { cell.append(id); return; }
        const pick = document.createElement("button");
        pick.textContent = id;
        pick.title = "Locate " + id + " in the current model";
        pick.onclick = () => { if (valid()) { dialog.close(); focus(Number(id.slice(1))); } };
        cell.append(pick);
      }
      function values(c:Change) {
        const missing = c.group==="Fittings" && c.after===null && c.returned;
        return [c.source ?? (c.returned ? "—" : "Model"), c.returned ?? (c.source ? "—" : "Model"),
          c.field,show(c.before),missing ? "Missing" : show(c.after)];
      }
      function rowFor(change:Change) {
        const row = result.insertRow();
        for (const [i,v] of values(change).entries()) {
          const cell = row.insertCell();
          if (!i && change.source) sourceLink(cell,change.source);
          else if (i===4 && v==="Missing") {
            cell.className = "ia-missing";
            cell.textContent = v;
          } else if (v.length>65) {
            const details = document.createElement("details"), summary = document.createElement("summary");
            summary.textContent = v.slice(0,48) + "…";
            details.append(summary,v);
            cell.append(details);
          } else cell.textContent = v;
        }
        if (change.field==="Component type") row.className = "ia-type";
      }
      function showSpan(span:Segment,q:string) {
        const label = {split:"Split",merge:"Merge",resegmented:"Changed cuts"}[span.kind];
        const sides = [span.source,span.returned];
        const paths = sides.map(s=>s.nodeIds.map(id=>"N"+id).join(" → ")+" · "+Number(s.lengthM.toFixed(6))+" m");
        const ids = sides.map(s=>s.edgeIds.map(id=>"E"+id));
        if (q && ![label,...paths,...ids.flat(),...span.evidence.flatMap(c=>[c.group,...values(c)])]
          .join(" ").toLowerCase().includes(q)) return;
        const row = result.insertRow();
        row.className = "ia-span";
        const source = row.insertCell();
        for (const id of ids[0]) {
          if (source.hasChildNodes()) source.append(" · ");
          sourceLink(source,id);
        }
        row.insertCell().textContent = ids[1].join(" · ");
        row.insertCell().textContent = label+" · "+ids[0].length+" → "+ids[1].length+" runs";
        for (const path of paths) row.insertCell().textContent = path;
        for (const c of span.evidence) {
          rowFor(c);
          if (!c.source || !c.returned) {
            const cell = result.rows[result.rows.length-1].cells[c.source ? 4 : 3];
            cell.className = "ia-missing";
            cell.textContent = "No paired node";
          }
        }
      }
      const redraw = () => {
        result.replaceChildren();
        const spanMode = group.value==="Segments";
        review.textContent = group.value==="Fittings" && !term.value ? "Show all changes" : "Review changes";
        reviewSpans.textContent = spanMode && !term.value ? "Show all changes" : "Review spans";
        const q = term.value.trim().toLowerCase();
        if (spanMode) {
          for (const span of segments) showSpan(span,q);
        } else for (const change of changes) {
          if (group.value && change.group!==group.value) continue;
          if (q && !values(change).join(" ").toLowerCase().includes(q)) continue;
          rowFor(change);
        }
        if (!result.rows.length) {
          const cell = result.insertRow().insertCell();
          cell.colSpan = 5;
          cell.textContent = spanMode ? "No matching spans." :
            changes.length ? "No matching changes." : "No changes in the compared fields. Check exchange assumptions.";
        }
      };
      function toggle(name:string) {
        group.value = group.value===name && !term.value ? "" : name;
        term.value = "";
        redraw();
        get("#ia-table").scrollTop = 0;
      }
      review.onclick = () => toggle("Fittings");
      reviewSpans.onclick = () => toggle("Segments");
      group.onchange = term.oninput = redraw;
      redraw();
      if (!external) {
        file.textContent = "Save ." + format;
        file.onclick = () => { if (valid()) download("exchange."+format,data.content,"text/plain"); };
      }
    };
    job.postMessage({net,format,file:input,tie});
  }
  sections.onclick = () => switchView();
  restraints.onclick = () => {
    if (!valid()) return;
    switchView();
    sections.setAttribute("aria-pressed","false");
    restraints.setAttribute("aria-pressed","true");
    get("#ia-sections").hidden = true;
    boundaries.hidden = false;
    checks = undefined;
    trials = undefined;
    stopCheck = renderBoundaries(boundaries,net,inventory,live,valid,id=>{
      dialog.close();
      locateNode?.(id);
    },result=>{ checks = result; },result=>{ trials = result; });
  };
  if (startAtBoundaries) restraints.click();
  pcf.onclick = () => switchView("pcf");
  cii.onclick = () => switchView("cii");
  received.onclick = () => upload.click();
  upload.onchange = () => {
    const input=upload.files?.[0];
    upload.value="";
    if (input) switchView("received",input);
  };
  void fingerprint(JSON.stringify(net)).then(networkSha256 => {
    if (!valid()) return;
    status.textContent = "Model SHA-256 · " + networkSha256.slice(0,12);
    identified = true;
    save.disabled = !trip.hidden && !comparison;
    save.onclick = () => {
      if (!valid() || (!trip.hidden && !comparison)) return;
      const detail = comparison && "fileName" in comparison ? {receivedFile:comparison} : {roundTrip:comparison};
      download("import-review.json",JSON.stringify({...report,networkSha256,boundaries:{...inventory,checks,trials},...detail},null,2),"application/json");
    };
  }).catch(() => {status.textContent = "Could not identify the model. Export disabled.";});
}
