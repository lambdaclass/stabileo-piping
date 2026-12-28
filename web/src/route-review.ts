import { pasteDecimalControl } from "./sheet-decimal.ts";
import { matchRests, positionText, routeOffsets, routeStations } from "./route-paste.ts";
import type { Vec3 } from "./types.ts";

type Replacement = {
  start: Vec3;
  oldLegs: Vec3[];
  rests: number[];
  automatic: boolean;
  endSupport: string;
  validate: (legs: Vec3[]) => string[];
  canRest: (current: Vec3, next?: Vec3) => boolean;
  draw: (svg: SVGSVGElement, legs: Vec3[], kept: number[]) => void;
  commit: (legs: Vec3[], kept: number[]) => void;
};

/** Preview changes to the draft only. The same station review applies to a
 * sketch replacing a route with manually placed rests. */
export function reviewRoute(options: Replacement, source: string | Vec3[]) {
  const d = document.createElement("dialog");
  const paste = typeof source === "string";
  d.id = "nm-route";
  d.className = "modal-card";
  d.setAttribute("aria-labelledby", "nm-route-title");
  d.innerHTML = `<div class="modal-head"><h2 id="nm-route-title">${paste ? "Paste offsets" : "Review sketch"}</h2></div>
    <div class="modal-body">
      ${paste ? `<label for="nm-clipboard"><b>ΔX &nbsp; ΔY &nbsp; ΔZ</b> · One chain, three tab-separated columns. Omit headers, IDs and thousands separators.</label>
      <textarea id="nm-clipboard" rows="6" spellcheck="false" placeholder="Paste from your spreadsheet"></textarea>
      <div class="nm-source">
        <label>Source units<select id="nm-units"><option value="">Choose units</option><option value="mm">mm</option><option value="m">m</option></select></label>
        <label>Vertical axis<select id="nm-vertical"><option value="">Choose axis</option><option value="Z">Z up</option><option value="Y">Y up</option></select></label>
        ${pasteDecimalControl}
      </div>` : ""}
      <div id="nm-mapping"></div>
      <div id="nm-paste-error" role="status"></div>
      <section hidden>
        <b id="nm-chain"></b>
        <svg class="nm-preview" role="img" aria-label="Proposed route in model axes"></svg>
        <p id="nm-arrival"></p>
        <div id="nm-rest-status" role="status"></div>
        <label class="check-row" hidden><input type="checkbox" id="nm-remove-rests" aria-describedby="nm-rest-status">Remove the unmatched rests from the old route</label>
      </section>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn" id="nm-keep">Cancel</button>
      <button type="button" class="btn btn-primary" id="nm-replace" disabled>Replace elements</button>
    </div>`;
  const find = <T extends Element = HTMLElement>(s: string) => d.querySelector<T>(s)!;
  const apply = find<HTMLButtonElement>("#nm-replace");
  const confirm = find<HTMLInputElement>("#nm-remove-rests");
  const preview = find("section");
  const error = find("#nm-paste-error");
  const text = find<HTMLTextAreaElement>("textarea");
  if (paste) {
    text.value = source;
    find<HTMLSelectElement>("[data-paste-decimal]").add(new Option("Choose", "", true, true), 0);
  }

  function update() {
    apply.disabled = true;
    apply.onclick = null;
    confirm.onchange = null;
    confirm.checked = false;
    preview.hidden = true;
    const vertical = paste ? find<HTMLSelectElement>("#nm-vertical").value : "Z";
    find("#nm-mapping").textContent = (vertical === "Y" ? "Y up → model (X, −Z, Y). " : "") +
      "Start stays at " + positionText(options.start, true) + " · Z up";
    try {
      const legs = typeof source === "string" ? routeOffsets(text.value, find<HTMLSelectElement>("[data-paste-decimal]").value,
        find<HTMLSelectElement>("#nm-units").value, vertical) : source;
      const issues = options.validate(legs);
      if (issues.length) throw Error(issues[0]);
      const points = routeStations(options.start, legs);
      const length = legs.reduce((sum, leg) => sum + Math.hypot(...leg), 0);
      if (!Number.isFinite(length) || !points.every(p => p.every(Number.isFinite)))
        throw Error("Route exceeds the numeric range.");
      for (const [i, leg] of legs.entries()) {
        if (leg.some((v, j) => v !== 0 && points[i][j] === points[i+1][j]))
          throw Error(`Row ${i+1} loses an offset at the current coordinate precision.`);
      }
      const { kept, removed } = matchRests(options.start, options.oldLegs, options.rests, legs, options.canRest);
      const old = routeStations(options.start, options.oldLegs);
      const lost = new Set(removed);
      const retained = options.rests.filter(i => !lost.has(i));
      const last = "N" + points.length;
      find("#nm-chain").textContent = `Elements · ${options.oldLegs.length} → ${legs.length} · ${+length.toPrecision(10)} m before trims`;
      find("#nm-arrival").textContent = `End ${last} · ${positionText(points.at(-1)!)} · ${options.endSupport}`;
      find("#nm-arrival").title = positionText(points.at(-1)!, true);
      const restSummary = kept.length
        ? "Keep · " + kept.map((id,i) => `old N${retained[i]+1} → new N${id+1}`).join(", ")
        : "Automatic support placement " + (options.automatic ? "on" : "off");
      const missing = removed.map(i => {
        const where = old[i].every(Number.isFinite) ? positionText(old[i], true) : "incomplete coordinates";
        return `Old N${i+1} · ${where}`;
      });
      find("#nm-rest-status").textContent = [restSummary,
        ...(removed.length ? ["No exact, unique match on a horizontal straight", ...missing] : [])].join("\n");
      confirm.parentElement!.hidden = !removed.length;
      preview.hidden = false;
      error.textContent = "";
      options.draw(find<SVGSVGElement>("svg"), legs, kept);
      apply.disabled = removed.length > 0;
      confirm.onchange = () => { apply.disabled = !!removed.length && !confirm.checked; };
      apply.onclick = () => {
        if (apply.disabled || (removed.length && !confirm.checked)) return;
        d.close();
        options.commit(legs, kept);
      };
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : String(e);
    }
  }
  find("#nm-keep").onclick = () => d.close();
  d.oninput = event => { if (event.target !== confirm) update(); };
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  update();
  if (paste) {
    text.focus();
    text.setSelectionRange(0,0);
    text.scrollTop = 0;
  }
}
