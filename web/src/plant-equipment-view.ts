import { openEquipmentSheet } from "./equipment-sheet-view.ts";
import { equipmentLoadsCsv, renderEquipmentLoads } from "./plant-equipment-loads.ts";
import type { PipingNetwork, PipingBundle } from "./types.ts";
import {
  compressorDirections,
  type CompressorLayout,
  equipmentPorts,
  inspectEquipment,
  equipmentCsv,
  loadAxes,
  type EquipmentSpec,
  type LoadLimits,
} from "./plant-equipment.ts";
import "./plant-equipment.css";

export function openPlantEquipment(
  network: PipingNetwork,
  onApply: (items: unknown[]) => void,
  valid: () => boolean,
  bundle?: PipingBundle,
): void {
  const dialog = document.createElement("dialog");
  dialog.id = "plant-equipment";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby", "pe-title");
  dialog.innerHTML = `<header><h2 id="pe-title">Equipment &amp; nozzles</h2><div class="sub-pills"><button data-register type="button" class="sub-pill active" aria-pressed="true">Register</button>
  <button data-loads type="button" class="sub-pill" aria-pressed="false">Nozzle loads</button></div><button class="btn btn-xs" data-close type="button">Close</button></header>
  <div data-register-pane><button class="btn btn-sm" type="button" data-batch>Batch edit</button><p>Connect a radial or axial nozzle to a pipe terminal. The pipe sets its size, face and outward direction. Use <b>Add nozzle</b> on a row to connect another terminal to the same shell.</p>
  <form>
    <div class="pe-inputs">
    <label>Pipe terminal<select name="terminal"></select></label>
    <label>Equipment type<select name="kind"><option value="vessel">Vertical vessel</option><option value="exchanger">Horizontal heat exchanger</option><option value="compressor">Horizontal compressor</option></select></label>
    <label>Equipment tag<input name="tag" maxlength="48" required></label>
    <label>Nozzle ID<input name="nozzle" maxlength="48" required></label>
    <label>Shell Ø · mm<input name="diameter" type="number" min="100" max="30000" step="any" required></label>
    <label>Shell length · mm<input name="length" type="number" min="100" max="100000" step="any" required></label>
    <label>Projection · mm<input name="projection" type="number" min="50" max="5000" step="any" required></label>
    <div><button type="submit" class="btn btn-primary">Add to register</button> <button type="button" data-cancel class="btn btn-xs" hidden>Cancel</button></div>
    </div>
    <fieldset class="pe-compressor" hidden disabled>
      <legend>Compressor layout · plant axes</legend>
      <div class="pe-inputs">
        <label>Casing axis · °<input name="axis" type="number" min="0" step="any" required></label>
        <label>Nozzle direction<select name="direction" required><option value="">Choose direction</option>
          ${compressorDirections.map(d=>`<option>${d}</option>`).join("")}</select></label>
        <label>Station · mm<input name="station" type="number" step="any" required></label>
        <button type="button" class="btn" data-axis>Get axis from pipe</button>
      </div>
      <p>Axis from +X towards +Y, 0° to less than 360°. Left is +Z × axis.
        Enter the radial station from the casing centre along the axis, or 0 on either flat end.
        Use Batch edit to convert a shared shell or realign several nozzles together.</p>
    </fieldset>
    <details><summary>Component limits · optional</summary>
    <p>Enter absolute limits at the nozzle face in global plant axes, Z up. Leave unknown components blank. Machine-axis limits and combined checks are outside this comparison.</p>
    <label>Source and revision<input name="limit-source" maxlength="160"></label>
    <div class="pe-limits">${loadAxes.map((k) => `<label>${k.toUpperCase()} · ${k[0] === "f" ? "kN" : "kN·m"}<input name="limit-${k}" type="number" step="any" min="0"></label>`).join("")}</div>
    <span data-limit-note></span></details>
    <output></output>
  </form>
  <section><table><thead><tr><th>Tag / nozzle</th><th>Terminal</th><th>Line</th><th>Shell Ø × L · mm</th><th>Face X / Y / Z · m</th><th></th></tr></thead><tbody></tbody></table></section>
  <p class="pe-note">Layout only. The equipment follows the pipe terminal. No change to restraints, hydraulics or loads. Check clearances and nozzle capacity separately.</p></div>
  <div data-load-pane hidden>
  <p>Pipe on equipment at the nozzle face · Global axes, Z up · Forces in kN · Moments in kN·m</p>
  <section data-load-table></section>
  <p class="pe-note">Each row is one simultaneous state. Percentages compare absolute components with the entered limits. Unspecified components are unchecked. OPE includes reporting scale. SUS is sustained. Nodal loads are included. No shell, interaction or equipment approval.</p>
  <button type="button" class="btn" data-load-export>Export loads CSV</button>
  </div>
  <p role="status"></p>
  <footer><button type="button" data-export class="btn">Export nozzle CSV</button><button type="button" class="btn btn-primary" data-apply>Apply</button></footer>`;
  const get = <T extends HTMLElement = HTMLButtonElement>(q: string) => dialog.querySelector<T>(q)!;
  const field = (name: string) => get<HTMLInputElement>('[name="' + name + '"]');
  const terminal = get<HTMLSelectElement>("[name=terminal]"),
    form = get<HTMLFormElement>("form"),
    info = get<HTMLElement>("output");
  const submit = get("[type=submit]"),
    batch = get("[data-batch]"),
    apply = get("[data-apply]"),
    cancel = get("[data-cancel]"),
    csv = get("[data-export]"),
    status = get<HTMLElement>("[role=status]");
  const showLoads = get("[data-loads]"),
    showRegister = get("[data-register]"),
    loadCsv = get("[data-load-export]");
  const table = get<HTMLElement>("[data-load-table]");
  const ports = equipmentPorts(network);
  const original = network.plantEquipment ?? [];
  let rows = [...original],
    edit = -1,
    pending = false,
    stale = false;
  const buttons = () => {
    const dirty = JSON.stringify(rows) !== JSON.stringify(original);
    const invalid = inspectEquipment(network, rows, ports).errors.size > 0;
    for (const action of dialog.querySelectorAll<HTMLButtonElement>("tbody button"))
      action.disabled = stale || pending;
    batch.disabled = stale || invalid || pending || !ports.size;
    apply.disabled = stale || invalid || !dirty || pending;
    csv.disabled = stale || invalid || dirty || pending || !rows.length;
    showLoads.disabled = csv.disabled || !bundle || bundle.network !== network;
    loadCsv.disabled = showLoads.disabled;
    if (stale) table.replaceChildren();
    showLoads.title = showLoads.disabled ? "Apply the register and solve to see loads." : "";
    status.textContent = stale
      ? "Model changed. Reopen Equipment & nozzles."
      : pending
        ? "Save or cancel the form edits first."
        : invalid
          ? "Repair or remove unresolved rows."
          : dirty
            ? "Apply the register before export."
            : rows.length + " registered";
  };
  function fresh() {
    if (!valid()) {
      stale = true;
      buttons();
      return false;
    }
    return true;
  }
  const casing=get<HTMLFieldSetElement>(".pe-compressor");
  const align=get("[data-axis]");
  function syncCasing(){
    casing.hidden=casing.disabled=field("kind").value!=="compressor";
    const pipe=ports.get(Number(terminal.value));
    align.disabled=!pipe || Math.abs(pipe.outward[2])>.5 ||
      !["axial+","axial-","left","right"].includes(field("direction").value);
  }
  align.onclick=()=>{
    const pipe=ports.get(Number(terminal.value));
    if (!pipe || align.disabled) return;
    const [x,y]=pipe.outward;
    const direction=field("direction").value;
    const turn=direction==="left" ? 90 : direction==="right" ? -90 : direction==="axial-" ? 180 : 0;
    const value=(Math.atan2(y,x)*180/Math.PI-turn+360)%360;
    field("axis").value=String(value);
    field("axis").dispatchEvent(new Event("input",{bubbles:true}));
  };
  function spec(): EquipmentSpec {
    const port = ports.get(Number(terminal.value))!;
    const limits: LoadLimits = { source: field("limit-source").value };
    for (const k of loadAxes) {
      const f = field("limit-" + k);
      if (f.value || f.validity.badInput) limits[k] = f.valueAsNumber;
    }
    const previous=rows[edit] as EquipmentSpec|undefined;
    const metres=(name:string, prior?:number)=>{
      const mm=field(name).valueAsNumber;
      return typeof prior==="number" && mm===prior*1000 ? prior : mm/1000;
    };
    return {
      ...(field("kind").value==="compressor" ? {compressor:{
        axisDeg:field("axis").valueAsNumber,
        direction:field("direction").value as CompressorLayout["direction"],
        stationM:metres("station",previous?.compressor?.stationM),
      }} : {}),
      ...(limits.source.trim() || Object.keys(limits).length > 1 ? { limits } : {}),
      nodeId: port.nodeId,
      dn: port.dn,
      kind: field("kind").value as EquipmentSpec["kind"],
      tag: field("tag").value,
      nozzle: field("nozzle").value,
      diameterM: metres("diameter",previous?.diameterM),
      lengthM: metres("length",previous?.lengthM),
      projectionM: metres("projection",previous?.projectionM),
    };
  }
  const sameTag = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
  // Type, tag and shell size belong to the equipment. Editing them on one
  // nozzle updates its siblings, unless the nozzle moves to another tag.
  function proposal() {
    const next = [...rows],
      item = spec();
    const before = edit < 0 ? undefined : inspectEquipment(network, rows, ports).specs[edit];
    let shared = 0;
    if (before) {
      const renamed = !sameTag(before.tag, item.tag);
      const moves = renamed && rows.some((r) => sameTag(String((r as EquipmentSpec | null)?.tag ?? ""), item.tag));
      if (!moves)
        rows.forEach((raw, i) => {
          const row = raw as EquipmentSpec | null;
          if (i === edit || !sameTag(String(row?.tag ?? ""), before.tag)) return;
          const { limits, compressor, ...rest } = row!;
          const keep = !renamed && rest.kind === item.kind && limits !== undefined &&
            compressor?.axisDeg===item.compressor?.axisDeg;
          next[i] = {
            ...rest,
            ...(keep ? { limits } : {}),
            ...(compressor && item.compressor ? {compressor:{...compressor,axisDeg:item.compressor.axisDeg}} : {}),
            tag: item.tag,
            kind: item.kind,
            diameterM: item.diameterM,
            lengthM: item.lengthM,
          };
          shared++;
        });
    }
    const index = edit < 0 ? rows.length : edit;
    next[index] = item;
    return { next, index, shared };
  }
  const fmt = (pos: number[]) => pos.map((x) => x.toFixed(3)).join(" / ");
  const preview = () => {
    syncCasing();
    buttons();
    cancel.hidden = !pending;
    submit.disabled = true;
    const p = ports.get(Number(terminal.value));
    if (!p) {
      info.textContent = ports.size
        ? "All eligible ends are assigned. Edit a row to change its nozzle."
        : "No eligible terminal. Use a horizontal or vertical pipe end with a known OD and no tank or rigid section.";
      return;
    }
    const { next, index, shared } = proposal();
    const { errors, placed } = inspectEquipment(network, next, ports);
    const item = placed.get(p.nodeId);
    if (!item) {
      info.textContent = shared && field("kind").value==="compressor"
        ? (errors.get(index) ?? "Review input.")+" Cancel this edit and use Batch edit to declare every nozzle."
        : errors.get(index) ?? "Review input.";
      return;
    }
    submit.disabled = stale;
    info.textContent =
      (item.axial ? "Axial" : "Radial") +
      " nozzle · DN" +
      item.dn +
      " · face " +
      fmt(item.face) +
      " m\nOutward " +
      fmt(item.outward) +
      " · shell centre " +
      fmt(item.centre) +
      " m" +
      (item.shellNodeId !== item.nodeId ? "\nShares the " + item.tag + " shell located by N" + item.shellNodeId : "") +
      (shared
        ? "\nTag, type and shell size also apply to " +
          shared +
          " other nozzle" +
          (shared > 1 ? "s" : "") +
          ". A new tag, type or compressor axis clears their limits."
        : "");
  };
  function reset(index = -1, sibling?: EquipmentSpec) {
    edit = index;
    const { placed, errors, specs } = inspectEquipment(network, rows, ports);
    const row = specs[index];
    const base = row ?? sibling;
    const taken = new Set(specs.filter((_, i) => i !== edit).map((s) => s?.nodeId));
    terminal.replaceChildren();
    for (const p of ports.values())
      if (!taken.has(p.nodeId) || p.nodeId === row?.nodeId) {
        terminal.add(
          new Option(
            "N" + p.nodeId + " · E" + p.edgeId + " · DN" + p.dn + (p.line ? " · " + p.line : ""),
            String(p.nodeId),
          ),
        );
      }
    if (row) terminal.value = String(row.nodeId);
    if (terminal.selectedIndex < 0 && terminal.options.length) terminal.selectedIndex = 0;
    const hx = base ? base.kind === "exchanger" : rows.length > 0;
    field("kind").value = base?.kind ?? (hx ? "exchanger" : "vessel");
    field("axis").value=String(base?.compressor?.axisDeg ?? "");
    field("station").value=row?.compressor ? String(row.compressor.stationM*1000) : "";
    field("direction").value=row?.compressor?.direction ?? "";
    const prefix = hx ? "HX-" : "V-";
    let number = hx ? 201 : 101;
    const used = new Set(specs.map((s) => s?.tag.toUpperCase()));
    while (used.has(prefix + number)) number++;
    field("tag").value = base?.tag ?? prefix + number;
    const nozzles = new Set<string>();
    for (const s of specs) if (sibling && s && sameTag(s.tag, sibling.tag)) nozzles.add(s.nozzle.toUpperCase());
    let nozzle = 1;
    while (nozzles.has("N" + nozzle)) nozzle++;
    field("nozzle").value = row?.nozzle ?? "N" + nozzle;
    field("diameter").value = String(base ? base.diameterM * 1000 : hx ? 900 : 1400);
    field("length").value = String(base ? base.lengthM * 1000 : hx ? 3200 : 1400);
    field("projection").value = String(base ? base.projectionM * 1000 : 350);
    if (sibling && !row && !sibling.compressor) {
      // Offer a terminal that already meets the shell, if one exists.
      const fit = [...terminal.options].find((option) => {
        terminal.value = option.value;
        return inspectEquipment(network, [...rows, spec()], ports).placed.has(Number(option.value));
      });
      terminal.value = (fit ?? terminal.options[0])?.value ?? "";
    }
    const retain = row?.dn === ports.get(Number(terminal.value))?.dn && row?.nodeId === Number(terminal.value);
    field("limit-source").value = retain ? (row?.limits?.source ?? "") : "";
    for (const k of loadAxes) field("limit-" + k).value = String(retain ? (row?.limits?.[k] ?? "") : "");
    get<HTMLDetailsElement>("details").open = !!row?.limits;
    get<HTMLElement>("[data-limit-note]").textContent =
      row?.limits && !retain ? "Terminal or DN changed. Re-enter the limits for this nozzle." : "";
    submit.textContent = index < 0 ? "Add to register" : "Update row";
    pending = index >= 0 || !!sibling;
    const body = get<HTMLTableSectionElement>("tbody");
    body.replaceChildren();
    for (const c of form.querySelectorAll<HTMLInputElement>("input,select")) c.disabled = !terminal.options.length;
    rows.forEach((_, i) => {
      const tr = body.insertRow(),
        s = specs[i],
        item = s && placed.get(s.nodeId);
      tr.insertCell().textContent = s ? s.tag + " / " + s.nozzle : "Invalid entry";
      if (item)
        for (const value of [
          "N" + item.nodeId + " · DN" + item.dn,
          item.line || "—",
          +(item.diameterM * 1000).toFixed(3) + " × " + +(item.lengthM * 1000).toFixed(3),
          fmt(item.face) + (item.compressor ? "\n" + item.compressor.direction +
            " · axis " + item.compressor.axisDeg + "° · " + +(item.compressor.stationM*1000).toFixed(3) + " mm" : ""),
        ])
          tr.insertCell().textContent = value;
      else {
        const cell = tr.insertCell();
        cell.colSpan = 4;
        cell.className = "pe-error";
        cell.textContent = errors.get(i) ?? "Unresolved nozzle";
      }
      const actions = tr.insertCell();
      for (const action of ["Edit", "Remove", "Add nozzle"]) {
        const b = document.createElement("button");
        b.textContent = action;
        b.className = "btn btn-xs";
        b.type = "button";
        if (action === "Add nozzle") {
          if (!item) continue;
          b.dataset.addNozzle = "";
        }
        b.onclick = () => {
          if (!fresh() || pending) return;
          if (action === "Edit") reset(i);
          else if (action === "Add nozzle") reset(-1, s);
          else {
            rows.splice(i, 1);
            reset();
          }
        };
        actions.append(b);
      }
    });
    if (!rows.length) {
      const empty = body.insertRow().insertCell();
      empty.colSpan = 6;
      empty.textContent = "No equipment registered yet.";
    }
    preview();
  }
  form.oninput = (event) => {
    if (
      event.target instanceof HTMLElement &&
      event.target.matches("[name=kind],[name=tag],[name=nozzle],[name=terminal],[name=axis],[name=direction],[name=station]") &&
      [...form.querySelectorAll<HTMLInputElement>("[name^=limit-]")].some(f=>f.value || f.validity.badInput)
    ) {
      for (const f of form.querySelectorAll<HTMLInputElement>("[name^=limit-]")) f.value = "";
      get<HTMLDetailsElement>("details").open = true;
      get<HTMLElement>("[data-limit-note]").textContent = "Connection changed. Re-enter limits for this nozzle.";
    }
    pending = true;
    preview();
  };
  form.onsubmit = (ev) => {
    ev.preventDefault();
    if (!fresh() || submit.disabled) return;
    const { next, index } = proposal();
    const { specs, errors } = inspectEquipment(network, next, ports);
    if (errors.has(index)) {
      info.textContent = errors.get(index)!;
      return;
    }
    rows = next;
    rows[index] = specs[index];
    reset();
  };
  batch.onclick = () => {
    if (!fresh() || batch.disabled) return;
    const saved = JSON.stringify(rows);
    try {
      openEquipmentSheet(network, rows, () => dialog.open && fresh() && !pending && saved === JSON.stringify(rows),
        next => { rows = next; reset(); });
    } catch (error) {
      status.textContent = (error as Error).message;
    }
  };
  cancel.onclick = () => reset();
  apply.onclick = () => {
    if (!fresh() || apply.disabled) return;
    const { errors, specs } = inspectEquipment(network, rows);
    if (errors.size) return;
    onApply(specs);
    dialog.close();
  };
  function save(name: string, content: string) {
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  csv.onclick = () => {
    if (fresh() && !csv.disabled) save("equipment-nozzles.csv", equipmentCsv(network, rows));
  };
  loadCsv.onclick = () => {
    if (fresh() && !loadCsv.disabled && bundle) save("equipment-loads.csv", equipmentLoadsCsv(bundle));
  };
  function toggle(loads: boolean) {
    if (!fresh()) return;
    if (loads) {
      if (showLoads.disabled || !bundle) return;
      renderEquipmentLoads(table, bundle);
    }
    get("[data-register-pane]").hidden = loads;
    get("[data-load-pane]").hidden = !loads;
    get("footer").hidden = loads;
    dialog.classList.toggle("pe-loads", loads);
    for (const b of [showLoads, showRegister]) {
      const active = (b === showLoads) === loads;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    }
  }
  showLoads.onclick = () => toggle(true);
  showRegister.onclick = () => toggle(false);
  get("[data-close]").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  reset();
  document.body.append(dialog);
  dialog.showModal();
}
