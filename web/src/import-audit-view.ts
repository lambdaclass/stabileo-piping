import type { Transfer, roundTrip } from "./import-audit-roundtrip.ts";
import { auditImport, auditLabels, type AuditKind, type AuditSource } from "./import-audit.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import "./import-audit.css";

const value = (n?: number) => n === undefined ? "—" : String(+n.toFixed(5));
const section = (s?: {odMm?:number; wallMm?:number}) => s ? value(s.odMm) + " × " + value(s.wallMm) : "—";
const format = (src?: string) => src === "cii" ? "CAESAR II" : src?.toUpperCase() || "Current network";

export function openImportAudit(source: AuditSource, current: () => AuditSource, locate: (id: number) => void,
  download: (name: string, content: string, mime: string) => void, live: boolean) {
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
        <button class="btn" aria-pressed="false">PCF round trip</button>
        <button class="btn" aria-pressed="false">CII round trip</button>
      </div>
      <div id="ia-sections">
      <div id="ia-metrics"></div>
      <details id="ia-notes"><summary></summary><ul></ul></details>
      <div id="ia-controls"><input type="search" aria-label="Find imported run" placeholder="Edge, node, tag or material">
        <select aria-label="Section status"><option value="">All sections</option></select>
        <select aria-label="Sort imported runs" id="ia-order"><option value="model">Model order</option><option value="area">Largest |Δ area|</option></select>
        <output aria-live="polite"></output></div>
      <div id="ia-grid"><table aria-label="Recorded and catalogue sections">
        <thead><tr><th>Locate</th><th>Nodes</th><th>Size</th><th>Recorded · mm</th><th>Catalogue · mm</th><th>Δ area</th><th>Review</th></tr></thead>
        <tbody></tbody></table></div>
      <div id="ia-help">OD × wall before corrosion. Δ area compares gross metal area to the catalogue.
        Differences include rounding. Matching dimensions do not establish source equivalence.</div>
      </div>
      <div id="ia-trip" hidden>
        <p aria-live="polite"></p>
        <div id="ia-ready" hidden>
          <div id="ia-summary"></div>
          <details><summary></summary><ul></ul></details>
          <div id="ia-options"><select aria-label="Difference group"></select>
            <input type="search" aria-label="Find a difference" placeholder="ID, attribute or value">
            <button class="btn" id="ia-file">Save exchange file</button>
          </div>
          <div id="ia-table"><table aria-label="Exchange differences">
            <thead><tr><th>Source</th><th>Return</th><th>Attribute</th><th>Current</th><th>Reimported</th></tr></thead>
            <tbody></tbody></table></div>
          <div class="ia-scope">Internal export and reimport · Matched by position within 0.01 mm and unique endpoints.
            IDs may change. An unpaired run needs manual review. No external application was run.</div>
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
  let roundTripResult: ReturnType<typeof roundTrip>["audit"] | undefined;
  dialog.onclose = () => { worker?.terminate(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  const net = source.network;
  const key = (s: AuditSource) => JSON.stringify([s.network,s.importFormat,s.importWarnings]);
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
  function metric(label: string, count: number) {
    const block = document.createElement("div");
    const num = document.createElement("strong");
    num.textContent = String(count);
    block.append(num, label);
    get("#ia-metrics").append(block);
  }
  metric("All edges",rows.length);
  metric("Dimensions differ",rows.filter(r => r.status === "difference").length);
  metric("Catalogue only",rows.filter(r => r.status === "catalogue").length);
  metric("Rigid",rows.filter(r => r.status === "rigid").length);
  const notes = get<HTMLDetailsElement>("details");
  const warnings = [
    ...(!live ? ["Catalogue lookup unavailable in static preview."] : []),
    ...orphanSectionIds.map(id => "No current edge for section " + id),
    ...missingHead.map(issue => issue.message),
    ...importWarnings.map(item => "Original import · " + item),
  ];
  notes.hidden = !warnings.length;
  notes.open = !!warnings.length;
  get("summary").textContent = "Assumptions and warnings (" + warnings.length + ")";
  const list = get("ul");
  for (const item of warnings) {
    const li = document.createElement("li");
    li.textContent = item;
    list.append(li);
  }
  for (const kind of Object.keys(auditLabels) as AuditKind[]) {
    const count = rows.filter(row => row.status === kind).length;
    if (count) filter.add(new Option(auditLabels[kind] + " (" + count + ")",kind));
  }
  function draw() {
    const term = search.value.trim().toLowerCase();
    body.replaceChildren();
    const magnitude = (r: typeof rows[number]) => r.grossAreaDeltaPct === undefined ? -1 : Math.abs(r.grossAreaDeltaPct);
    const sorted = order.value === "area" ? rows.slice().sort((a,b) => magnitude(b) - magnitude(a)) : rows;
    for (const row of sorted) {
      if (filter.value && row.status !== filter.value) continue;
      const edge = "E" + row.edgeId, nodes = "N" + row.from + " → N" + row.to;
      const spec = "DN" + row.dn + " · " + row.schedule;
      if (term && ![edge,nodes,spec,row.name,row.material].join(" ").toLowerCase().includes(term)) continue;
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
      tr.insertCell().textContent = row.status === "rigid" ? value(row.recorded?.rigidMassKg) + " kg" : section(row.recorded);
      tr.insertCell().textContent = section(row.catalogue);
      const delta = row.grossAreaDeltaPct;
      tr.insertCell().textContent = delta === undefined ? "—" : (Math.abs(delta) < 1e-10 ? "0" :
        Math.abs(delta) < 0.001 ? delta.toExponential(2) : String(+delta.toFixed(3))) + "%";
      const tag = tr.insertCell();
      tag.dataset.kind = row.status;
      tag.textContent = auditLabels[row.status] + (row.arc ? " · Arc" : "");
    }
    get("output").textContent = body.rows.length + " / " + rows.length;
    if (!body.rows.length) {
      const empty = body.insertRow().insertCell();
      empty.colSpan = 7;
      empty.textContent = "No matching edges.";
    }
  }
  order.onchange = filter.onchange = search.oninput = draw;
  draw();
  const [sections,pcf,cii] = dialog.querySelectorAll<HTMLButtonElement>("#ia-toolbar button");
  const trip = get("#ia-trip"), ready = get("#ia-ready"), progress = get("#ia-trip p");
  const file = get<HTMLButtonElement>("#ia-file");
  const group = get<HTMLSelectElement>("#ia-options select"), term = get<HTMLInputElement>("#ia-options input");
  const result = get<HTMLTableSectionElement>("#ia-table tbody");
  let identified = false;
  pcf.disabled = cii.disabled = !live;
  function switchView(format?: Transfer) {
    if (!valid()) return;
    worker?.terminate();
    worker = undefined;
    file.onclick = null;
    group.onchange = term.oninput = null;
    result.replaceChildren();
    roundTripResult = undefined;
    save.disabled = !identified || !!format;
    sections.setAttribute("aria-pressed",String(!format));
    pcf.setAttribute("aria-pressed",String(format==="pcf"));
    cii.setAttribute("aria-pressed",String(format==="cii"));
    get("#ia-sections").hidden = !!format;
    ready.hidden = true;
    trip.hidden = !format;
    if (!format) return;
    progress.textContent = "Exporting and reading back " + format.toUpperCase() + "…";
    const job = new Worker(new URL("./import-audit.worker.ts",import.meta.url),{type:"module"});
    worker = job;
    job.onerror = () => {
      if (worker===job) progress.textContent = "Exchange unavailable. Return to Sections to review the current model.";
      job.terminate();
    };
    job.onmessage = ({data}) => {
      job.terminate();
      if (worker!==job || !valid()) return;
      if (data.error) { progress.textContent = data.error; return; }
      const audit: ReturnType<typeof roundTrip>["audit"] = data.audit;
      const hasPumps = net.edges.some(e => e.kind.kind === "pump");
      progress.textContent = !hasPumps ? "" : format === "pcf"
        ? "Pump tags, curves and direction use readable private Stabileo attributes. Check before sharing. Other readers may ignore them."
        : "CII drops pump identity and curves. Check the returned components before hydraulic analysis.";
      roundTripResult = audit;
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
      const notes = get<HTMLDetailsElement>("#ia-trip details");
      notes.open = false;
      const list = get("#ia-trip ul");
      list.replaceChildren();
      for (const [phase,items] of [["Export",audit.exportWarnings],["Reimport",audit.importWarnings]]) {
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
      term.value = "";
      const show = (x:unknown) => x==null ? "—" : typeof x==="string" ? x : JSON.stringify(x);
      const redraw = () => {
        result.replaceChildren();
        const q = term.value.trim().toLowerCase();
        for (const change of changes) {
          if (group.value && change.group!==group.value) continue;
          const values = [change.source ?? "Model",change.returned ?? "—",change.field,show(change.before),show(change.after)];
          if (!change.source && change.returned) values[0] = "—";
          if (!change.source && !change.returned) values[1] = "Model";
          if (q && !values.join(" ").toLowerCase().includes(q)) continue;
          const row = result.insertRow();
          for (const [i,v] of values.entries()) {
            const cell = row.insertCell();
            if (!i && change.source?.startsWith("E")) {
              const pick = document.createElement("button");
              pick.textContent = change.source;
              pick.onclick = () => { if (valid()) { dialog.close(); locate(Number(change.source!.slice(1))); } };
              cell.append(pick);
            } else if (v.length>65) {
              const details = document.createElement("details"), summary = document.createElement("summary");
              summary.textContent = v.slice(0,48) + "…";
              details.append(summary,v);
              cell.append(details);
            } else cell.textContent = v;
          }
          if (change.field==="Component type") row.className = "ia-type";
        }
        if (!result.rows.length) {
          const cell = result.insertRow().insertCell();
          cell.colSpan = 5;
          cell.textContent = changes.length ? "No matching changes." : "No changes in the compared fields. Check exchange assumptions.";
        }
      };
      group.onchange = term.oninput = redraw;
      redraw();
      file.textContent = "Save ." + format;
      file.onclick = () => { if (valid()) download("exchange."+format,data.content,"text/plain"); };
    };
    job.postMessage({net,format});
  }
  sections.onclick = () => switchView();
  pcf.onclick = () => switchView("pcf");
  cii.onclick = () => switchView("cii");
  void fingerprint(JSON.stringify(net)).then(networkSha256 => {
    if (!valid()) return;
    status.textContent = "Model SHA-256 · " + networkSha256.slice(0,12);
    identified = true;
    save.disabled = !trip.hidden && !roundTripResult;
    save.onclick = () => {
      if (valid()) download("import-review.json",JSON.stringify({...report,networkSha256,roundTrip:roundTripResult},null,2),"application/json");
    };
  }).catch(() => {status.textContent = "Could not identify the model. Export disabled.";});
}
