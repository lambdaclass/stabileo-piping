import { snapshotNetwork } from "./history.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import type { PipingBundle } from "./types.ts";
import { verticalModel } from "./vertical-model.ts";
import { resultHtml, reviewPair } from "./vertical-pump.ts";
import "./vertical-model.css";

const scope = "Static OPE (scaled per §319.5.1) and SUS only. Pipe on pump at the two faces. Confirm nozzle sizes, support assumptions and vendor limits. No network approval.";
const basis = "Held uses operating support states. Installed uses sustained support states. Common uses the same states for both.";

function number(v: number) {
  if (v === 0) return "0";
  return (v > 0 ? "+" : "") + (Math.abs(v) < 0.0001 ? v.toExponential(2) : v.toFixed(4));
}

export function openVerticalModel(bundle: PipingBundle, id: number,
  download: (name: string, content: string, mime: string) => void, isCurrent: () => boolean) {
  const dialog = document.createElement("dialog");
  dialog.className = "vertical-review vm-review";
  dialog.setAttribute("aria-label", "Vertical pump model loads");
  dialog.innerHTML = `<header><div><strong>Vertical in-line pump</strong><small></small></div>
    <button type="button" aria-label="Close model review">×</button></header>
    <div role="alert" class="vm-error" hidden></div>
    <form hidden>
      <div class="vp-setup">
        <label>Family<select required name="family"><option value="">Choose…</option><option>OH3</option><option>OH6</option></select></label>
        <label>Support arrangement<select name="mounting" required><option value="">Choose…</option>
          <option value="anchored">Foundation anchored</option></select></label>
        <label class="vp-steel"><input type="checkbox" name="steel" required> Steel / alloy steel</label>
        <button type="submit">Review all pairs</button>
      </div>
      <div class="vm-faces"></div>
      <label class="vm-confirm"><input type="checkbox" name="confirmed" required> I confirm these are the opposing side flange faces and nozzle sizes for this installation.</label>
      <div class="vm-content">
        <section><div class="vm-label">Load pairs <span></span></div>
          <div class="vm-scroll"><table aria-label="Simultaneous load pairs">
            <thead><tr><th>Condition</th><th>Load</th><th>State</th><th>Friction</th><th>Ratio</th></tr></thead>
            <tbody></tbody></table></div>
          <p></p>
        </section>
        <section><div class="vm-label vm-selected"></div>
          <div class="vp-label">Plant XYZ · Force in kN · Moment in kN·m</div>
          <div class="vm-scroll"><table aria-label="Selected simultaneous nozzle loads"><thead><tr>
            <th>Port</th><th>Fx</th><th>Fy</th><th>Fz</th><th>Mx</th><th>My</th><th>Mz</th>
          </tr></thead><tbody></tbody></table></div>
          <div class="vp-results" aria-live="polite"></div>
        </section>
      </div>
      <div class="vm-summary" aria-live="polite"><b></b><button type="button" class="vp-export" hidden>Export all pairs · JSON</button></div>
    </form>
    <footer></footer>`;
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const form = el<HTMLFormElement>("form");
  const error = el(".vm-error");
  const save = el<HTMLButtonElement>(".vp-export");
  const title = el("header small");
  const snapshot = snapshotNetwork(bundle.network);
  const current = () => isCurrent() && snapshotNetwork(bundle.network) === snapshot;
  title.textContent = "E" + id + " · API 610 · 12th edition · Separate equipment review";
  el("footer").textContent = scope;
  el("header button").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  const block = (reason: unknown) => {
    error.hidden = false;
    error.textContent = String(reason);
    save.hidden = true;
    save.onclick = null;
  };
  try {
    if (!current()) throw Error("Solve the current network and reopen the review.");
    const {pump, rows} = verticalModel(bundle, id);
    const {suction, discharge, suctionAzimuthDeg} = pump;
    const hash = sha256Hex(new TextEncoder().encode(snapshot));
    title.textContent = [pump.tag, title.textContent, "Network " + hash.slice(0, 10)].filter(Boolean).join(" · ");
    el(".vm-content p").textContent = basis + " Ratio is the largest component divided by its limit.";
    const face = (n: typeof suction) => "N" + n.nodeId + " · DN " + n.dn +
      (n.dnSource === "pump" ? " (pump DN)" : "") + " · " + n.support;
    el(".vm-faces").textContent = "Suction " + face(suction) + "    →    Discharge " + face(discharge) +
      "    |    Suction azimuth " + +suctionAzimuthDeg.toFixed(6) + "° from +X toward +Y";
    const family = el<HTMLSelectElement>("[name=family]");
    const mounting = el<HTMLSelectElement>("[name=mounting]");
    if ([suction, discharge].every(n => n.support === "flexible"))
      mounting.add(new Option("Unanchored supports", "unanchored"));
    const saved = bundle.network.edges.find(e => e.id === id)?.verticalPump;
    if (saved) {
      family.value = saved.family;
      mounting.value = saved.mounting;
      el<HTMLInputElement>("[name=steel]").checked = saved.steelCasing;
      const note = document.createElement("p");
      note.textContent = mounting.value
        ? "Equipment details loaded from the project. Changes here apply to this review only."
        : "The saved mounting no longer matches the supports. Check the installation before choosing a new arrangement.";
      el(".vm-faces").after(note);
    }
    const table = el<HTMLTableSectionElement>("tbody");
    const readings = el<HTMLTableSectionElement>(".vm-content section:last-child tbody");
    const result = el(".vp-results");
    const count = el(".vm-summary b");
    el(".vm-label span").textContent = String(rows.length);
    const label = (i: number) => {
      const r = rows[i];
      return [r.conditionId, r.operating ? "OPE" : "SUS", r.basis, r.frictionlessRepeat ? "μ=0" : "Model"];
    };
    let active = 0;
    const calculate = () => rows.map(({suction, discharge, ...key}) => {
      const input = {family: family.value, mounting: mounting.value, steelCasing: el<HTMLInputElement>("[name=steel]").checked,
        suctionAzimuthDeg, suction, discharge};
      return {...key, input, review: reviewPair(input)};
    });
    let reviewed: ReturnType<typeof calculate> | undefined;
    const select = (i: number) => {
      active = i;
      for (const [j, row] of Array.from(table.rows).entries())
        row.querySelector("button")!.setAttribute("aria-pressed", String(i === j));
      el(".vm-selected").textContent = label(i).join(" · ");
      readings.replaceChildren();
      for (const port of ["suction", "discharge"] as const) {
        const row = readings.insertRow();
        row.insertCell().textContent = port === "suction" ? "Suction" : "Discharge";
        for (const v of [...rows[i][port].forceKn, ...rows[i][port].momentKnm]) {
          const cell = row.insertCell();
          cell.textContent = number(v);
          cell.title = String(v);
        }
      }
      if (reviewed) result.innerHTML = resultHtml(reviewed[i].review);
      else result.textContent = "Confirm the equipment details to review these loads.";
    };
    rows.forEach((_, i) => {
      const row = table.insertRow();
      const button = document.createElement("button");
      button.type = "button";
      const [condition, ...other] = label(i);
      button.textContent = condition;
      button.setAttribute("aria-label", label(i).join(" · "));
      row.insertCell().append(button);
      for (const text of [...other, "—"]) row.insertCell().textContent = text;
      row.onclick = () => select(i);
    });
    const reset = () => {
      reviewed = undefined;
      count.textContent = "Review pending";
      save.hidden = true;
      save.onclick = null;
      error.hidden = true;
      for (const row of table.rows) {
        row.cells[4].className = "";
        row.cells[4].textContent = "—";
      }
      select(active);
    };
    form.oninput = reset;
    form.onsubmit = event => {
      event.preventDefault();
      reset();
      if (!current()) return block("Network changed. Solve again and reopen the review.");
      try {
        const all = calculate();
        reviewed = all;
        const over = all.filter(r => r.review.maxComponentRatio > 1).length;
        count.textContent = all.length + " pairs reviewed · " + over + " above the component limit";
        all.forEach(({review}, i) => {
          const cell = table.rows[i].cells[4], value = review.maxComponentRatio;
          const shown = value.toFixed(3);
          cell.className = value > 1 ? "vm-exceeded" : "";
          cell.textContent = (+shown === 1 && value !== 1 ? (value > 1 ? ">" : "<") : "") + shown;
        });
        const high = all.reduce((j, row, i) => row.review.maxComponentRatio > all[j].review.maxComponentRatio ? i : j, 0);
        select(high);
        table.rows[high].scrollIntoView({block: "nearest"});
        save.hidden = false;
        save.onclick = () => {
          if (!current()) {
            reset();
            return block("Network changed. Solve again and reopen the review.");
          }
          const record = {format:"piping-vertical-review/v1", network_sha256:hash, pump,
            axes:"plantXYZ", action:"pipeOnPump", forceUnit:"kN", momentUnit:"kN·m",
            scope, basis, facesAndSizesConfirmed:true, reviewOnly:true, signOff:false,
            selectedIndex: active, rows: all};
          download("vertical-E" + id + ".json", JSON.stringify(record, null, 2), "application/json");
        };
      } catch (e) { block(e); }
    };
    reset();
    form.hidden = false;
  } catch (e) { block(e); }
  dialog.showModal();
}
