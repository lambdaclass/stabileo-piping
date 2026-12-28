import { margin, readStroke, saveStroke, stroke, strokeKey, strokeRevision, type Stroke } from "./hanger-stroke.ts";
import { hangerTravel } from "./hanger-travel.ts";
import type { LoadCaseSet } from "./load-cases.ts";
import type { PipingBundle } from "./types.ts";
import type { Units } from "./units.ts";
import "./hanger-stroke.css";

export class StrokeReview {
  limits = new Map<string, Stroke>();
  private previous?: Map<string, Stroke>;
  private redo = false;
  private revision = "";
  private selected = "";

  reset(bundle: PipingBundle, newProject: boolean) {
    const model = bundle.network;
    const revision = model.nodes.some(n => n.support.kind === "spring") ? strokeRevision(JSON.stringify(model)) : "";
    if (newProject || this.revision !== revision) {
      this.limits.clear();
      this.previous = undefined;
      this.selected = "";
    }
    this.revision = revision;
  }

  render(panel: HTMLElement, active: boolean, bundle: PipingBundle, cases: LoadCaseSet, u: Units,
         refresh: () => void, download: (name:string, text:string, type:string)=>void) {
    panel.replaceChildren();
    panel.hidden = true;
    if (!active || !this.revision) return;
    const rows = hangerTravel(bundle, cases);
    if (!rows.length) return;
    panel.hidden = false;
    const unit = u.label("displacement");
    panel.innerHTML = `
      <div class="stroke-tools"><strong>Available travel from installed SUS</strong>
        <button type="button" class="btn btn-xs" data-stroke="undo">Undo limits</button>
        <button type="button" class="btn btn-xs" data-stroke="save">Save limits</button>
        <button type="button" class="btn btn-xs" data-stroke="open">Load limits</button>
        <input type="file" accept=".json" aria-label="Stroke file" hidden>
      </div>
      <form novalidate>
        <label>Spring · Condition<select class="select-compact"></select></label>
        <label>Up (${unit})<input class="input-compact" name="up" type="number" min="0" step="any" required></label>
        <label>Down (${unit})<input class="input-compact" name="down" type="number" min="0" step="any" required></label>
        <label>Source / revision<input class="input-compact" name="source" maxlength="100" required placeholder="Drawing or field record"></label>
        <button type="submit" class="btn btn-xs btn-primary">Apply limits</button>
        <button type="button" class="btn btn-xs" data-stroke="remove">Clear</button>
      </form>
      <div class="stroke-status" role="status"></div>
      <small>Enter positive distances or a known zero. Applied limits stay in this review until the model changes. Save separately. Loading a file replaces all applied limits.</small>`;
    const button = (name:string) => panel.querySelector<HTMLButtonElement>('[data-stroke="'+name+'"]')!;
    const form = panel.querySelector("form")!;
    const pick = form.querySelector("select")!;
    const status = panel.querySelector<HTMLElement>(".stroke-status")!;
    const [up,down,source] = [...form.querySelectorAll("input")];
    const apply = form.querySelector("button")!;
    const file = panel.querySelector<HTMLInputElement>('input[type="file"]')!;
    const names = new Map(bundle.network.nodes.map(n=>[n.id,n.name]));
    for (const r of rows)
      pick.add(new Option("N"+r.nodeId+" · "+(names.get(r.nodeId)||"Spring")+" · "+r.conditionId, strokeKey(r)));
    pick.value = this.selected;
    if (pick.selectedIndex < 0) pick.selectedIndex = 0;
    const row = () => rows[pick.selectedIndex];
    const show = (text:string, tone="") => {
      status.textContent = text;
      status.dataset.tone = tone;
    };
    const failure = (e:unknown) => show(e instanceof Error ? e.message : "Review the entered limits.", "warn");
    const factor = u.value("displacement",1);
    const read = () => {
      const old = this.limits.get(pick.value);
      // Editing a source label must preserve the exact distances across unit changes.
      const distance = (input:HTMLInputElement, prior?:number) =>
        prior !== undefined && input.value === shown(prior) ? prior : input.valueAsNumber/factor;
      return stroke(distance(up, old?.upM), distance(down, old?.downM), source.value, row());
    };
    const shown = (m:number) => String(Number((m*factor).toPrecision(15)));
    const showMargin = (limit:Stroke|undefined, draft=false) => {
      const r = row(), check = margin(r,limit);
      const display = (m:number) => Number(u.value("displacement",m).toPrecision(5))+" "+unit;
      const values = check.upM !== undefined && check.downM !== undefined ? " · Remaining ↑ "+display(check.upM)+"   ↓ "+display(check.downM) : "";
      show((draft?"Preview only · ":"")+"Travel "+(r.travelM===undefined?"—":display(r.travelM))+
        " · "+(r.warning||check.status)+values, check.tone);
    };
    const fill = () => {
      this.selected = pick.value;
      const current = this.limits.get(pick.value);
      up.value = current ? shown(current.upM) : "";
      down.value = current ? shown(current.downM) : "";
      source.value = current?.source ?? "";
      up.disabled = down.disabled = source.disabled = apply.disabled = !!row().warning;
      button("remove").disabled = !current;
      button("undo").disabled = !this.previous;
      button("undo").textContent = this.redo && this.previous ? "Redo limits" : "Undo limits";
      button("save").disabled = !this.limits.size;
      showMargin(current);
    };
    pick.onchange = fill;
    fill();
    for (const input of [up,down,source]) input.oninput = () => {
      try { showMargin(read(),true); }
      catch (e) { failure(e); }
    };
    const change = (next:Map<string,Stroke>, focus:string, redo=false) => {
      this.redo = redo;
      this.previous = this.limits;
      this.limits = next;
      refresh();
      panel.querySelector<HTMLElement>(focus)?.focus({preventScroll:true});
    };
    form.onsubmit = e => {
      e.preventDefault();
      if (apply.disabled) return;
      try { change(new Map(this.limits).set(pick.value,read()),"select"); }
      catch (err) { failure(err); }
    };
    button("remove").onclick = () => {
      const next = new Map(this.limits);
      next.delete(pick.value);
      change(next,"select");
    };
    button("undo").onclick = () => { if (this.previous) change(this.previous,"select",!this.redo); };
    button("save").onclick = () => download("hanger-stroke-"+this.revision.slice(0,12)+".json",
      saveStroke(this.revision,this.limits),"application/json");
    button("open").onclick = () => file.click();
    file.onchange = async () => {
      const input = file.files?.[0];
      if (!input) return;
      try {
        const text = await input.text();
        if (!panel.contains(file)) return;
        const next = readStroke(text,this.revision,rows);
        this.selected = next.keys().next().value!;
        change(next,"select");
      } catch (e) { failure(e); }
      finally { file.value = ""; }
    };
  }
}
