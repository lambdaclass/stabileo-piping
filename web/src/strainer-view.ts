import { exactPipeOdM } from "./pipe-od.ts";
import { strainerClearance } from "./strainer-clearance.ts";
import { strainerDeclaration, strainerFrame } from "./strainer.ts";
import type { PipingBundle, PipingNetwork } from "./types.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import "./strainer.css";

const measures = [
  ["lengthMm","Face to face"], ["bodyDiaMm","Body OD"], ["branchDiaMm","Cover OD"],
  ["projectionMm","Centre to cover"], ["pullMm","Extraction travel"], ["rollDeg","Roll (°)"],
] as const;

export function editStrainer(bundle: PipingBundle, id: number, viewer: PipingViewer3D,
    current: () => boolean, commit: (next: PipingNetwork) => void) {
  const net = bundle.network;
  const selected = net.edges.find(edge => edge.id === id);
  if (!selected || selected.kind.kind !== "pipe") throw Error("Select a pipe for the strainer.");
  const e = selected;
  const flow = bundle.evaluation.hydraulics.converged
    ? bundle.evaluation.hydraulics.edges.find(row => row.edgeId === id)?.flowM3S : undefined;
  const observed = flow && Number.isFinite(flow) ? (flow > 0 ? "forward" : "reverse") : undefined;
  const od = (exactPipeOdM(e.kind.dn) ?? 0) + 2*(selected.kind.insulationThicknessM ?? 0);
  const scale = od / .1683;
  const start = e.strainer ?? {
    kind:"y", flow:observed ?? "forward", rollDeg:0, lengthMm:Math.ceil(450*scale),
    bodyDiaMm:Math.ceil(250*scale), branchDiaMm:Math.ceil(150*scale),
    projectionMm:Math.ceil(350*scale), pullMm:Math.ceil(500*scale),
  };
  const dialog = document.createElement("dialog");
  dialog.id = "strainer";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby","strainer-title");
  const tag = (from: number,to: number) => "N"+from+" → N"+to;
  dialog.innerHTML = `
    <header class="modal-head"><h2 id="strainer-title">Strainer layout</h2><button type="button" class="icon-close" aria-label="Close">×</button></header>
    <form>
      <section class="stn-head"><strong>E${id} · DN ${e.kind.dn}</strong>
        <div class="stn-tabs" aria-label="View">${["Iso","Profile","Cap"].map(view =>
          '<button type="button" data-view="'+view+'">'+view+'</button>').join("")}</div>
      </section>
      <div class="stn-tabs stn-family" role="group" aria-label="Strainer type">
        <button type="button" data-family="y">Y strainer</button>
        <button type="button" data-family="basket">Basket strainer</button>
      </div>
      <label>Flow arrow<select name="flow">
        <option value="forward">${tag(e.from,e.to)}</option>
        <option value="reverse">${tag(e.to,e.from)}</option></select></label>
      <div class="stn-hint"></div>
      <strong>Drawing dimensions · mm</strong>
      <div class="stn-grid">${measures.map(([key,label]) =>
        '<label>'+label+'<input name="'+key+'" required type="number" step="any" value="'+start[key]+'"></label>'
      ).join("")}</div>
      <small>Initial sizes are illustrative. Centred on the run. Roll follows the right-hand rule around the arrow. Projection is measured along the cover axis.</small>
      <div class="stn-access" aria-live="polite"><strong></strong><p></p></div>
      <details><summary>Scope and exclusions</summary><p></p></details>
      <label class="stn-confirm" hidden><input type="checkbox" name="review">Keep for review with these warnings</label>
      <small>Layout only. Edit loss K separately. Weight, stiffness and material quantities do not change. Check dimensions against the supplier drawing.</small>
      <footer>${e.strainer ? '<button type="button" class="btn btn-danger">Remove</button>' : ''}
        <button type="button" class="btn stn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary">${e.strainer?"Update":"Add"} strainer</button>
      </footer>
    </form>`;
  const get = <T extends HTMLElement=HTMLElement>(q:string) => dialog.querySelector<T>(q)!;
  const form = get<HTMLFormElement>("form");
  const submit = get<HTMLButtonElement>('[type=submit]');
  const direction = get<HTMLSelectElement>('[name=flow]');
  direction.value = start.flow;
  const review = get<HTMLInputElement>('[name=review]');
  const status = get(".stn-access");
  const scope = get("details p");
  const pose = viewer.capturePose();
  let family = start.kind, view = "Iso";
  function read() {
    const fields = Object.fromEntries(measures.map(([key]) => [key,get<HTMLInputElement>('[name='+key+']').valueAsNumber]));
    const spec = strainerDeclaration({kind:family, flow:direction.value, ...fields});
    const frame = strainerFrame(net,e,spec);
    const {conflicts,omissions} = strainerClearance(net,e,spec);
    const reverse = observed !== undefined && observed !== spec.flow;
    return {spec, frame, conflicts, omissions, blocked: reverse || !!conflicts.length};
  }
  function draw() {
    for (const b of dialog.querySelectorAll<HTMLButtonElement>(".stn-tabs button"))
      b.setAttribute("aria-pressed",String(b.dataset.family===family || b.dataset.view===view));
    const reverse = observed !== undefined && observed !== direction.value;
    const hint = get(".stn-hint");
    hint.dataset.warn = String(reverse);
    hint.textContent = !observed ? "No steady flow direction available." :
      (reverse ? "Opposes steady flow" : "Matches steady flow") + " · " +
      (observed==="forward" ? tag(e.from,e.to) : tag(e.to,e.from));
    submit.disabled = true;
    get(".stn-confirm").hidden = true;
    status.dataset.warn = "true";
    try {
      const result = read();
      const {conflicts, omissions, spec, blocked} = result;
      const stage = document.getElementById("viewport-stage")!.getBoundingClientRect();
      viewer.previewStrainer(id,result,Math.max(0,stage.right-dialog.getBoundingClientRect().left),view);
      status.dataset.warn = String(blocked);
      get(".stn-access strong").textContent = spec.pullMm+" mm pull · "+
        (conflicts.length ? "Possible obstruction" : "No intersection found in scope");
      get(".stn-access p").textContent = conflicts.length ? conflicts.join(" · ") :
        "Cover path checked against pipe spans, installed strainers and obstacle boxes.";
      scope.textContent = ["Conservative check of the pull only. Check the installed body, structure and vendor geometry separately.",...omissions].join(" ");
      get(".stn-confirm").hidden = !blocked;
      submit.disabled = blocked && !review.checked;
    } catch (error) {
      viewer.previewStrainer(id);
      get(".stn-access strong").textContent = "Check dimensions";
      get(".stn-access p").textContent = error instanceof Error ? error.message : String(error);
      scope.textContent = "No access check available.";
    }
  }
  function close() {
    window.removeEventListener("resize",draw);
    viewer.previewStrainer();
    if (current()) viewer.applyPose(pose.eye,pose.target,pose.orthographic,pose.zoom);
    dialog.close();
    dialog.remove();
  }
  function apply(remove: boolean) {
    if (!current()) {
      submit.disabled = true;
      status.dataset.warn = "true";
      get(".stn-access strong").textContent = "Model changed";
      get(".stn-access p").textContent = "Close and reopen the editor to use the latest run.";
      return;
    }
    const next = structuredClone(net);
    const target = next.edges.find(edge => edge.id === id)!;
    if (remove) delete target.strainer;
    else {
      const result = read();
      if (result.blocked && !review.checked) return;
      target.strainer = result.spec;
    }
    close();
    commit(next);
  }
  form.oninput = event => {
    if (event.target !== review) review.checked = false;
    draw();
  };
  for (const b of dialog.querySelectorAll<HTMLButtonElement>(".stn-tabs button")) b.onclick = () => {
    if (b.dataset.family) { family = b.dataset.family as typeof family; review.checked = false; }
    if (b.dataset.view) view = b.dataset.view;
    draw();
  };
  dialog.oncancel = ev => { ev.preventDefault(); close(); };
  get(".icon-close").onclick = get(".stn-cancel").onclick = close;
  if (e.strainer) get(".btn-danger").onclick = () => apply(true);
  form.onsubmit = ev => { ev.preventDefault(); if (!submit.disabled) apply(false); };
  document.body.append(dialog);
  dialog.showModal();
  window.addEventListener("resize",draw);
  draw();
}
