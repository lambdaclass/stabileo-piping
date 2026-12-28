import { axisColumn, equipmentColumns, equipmentWorksheet, sourceColumn } from "./equipment-sheet.ts";
import type { EquipmentSpec } from "./plant-equipment.ts";
import type { EditMap } from "./pipe-sheet.ts";
import type { PipingNetwork } from "./types.ts";

const xyz = (position: number[]) => position.map(v => v.toFixed(3)).join(" / ");
const unit = (j: number) => j >= axisColumn ? ["°","mm",""][j-axisColumn] : j < 3 || j === sourceColumn ? "" : j < sourceColumn ? "mm" : j < 10 ? "kN" : "kN·m";

export function openEquipmentSheet(
  network: PipingNetwork, register: unknown[], current: () => boolean, stage: (next: EquipmentSpec[]) => void,
) {
  const sheet = equipmentWorksheet(network, register);
  const { slots } = sheet;
  const dialog = document.createElement("dialog");
  dialog.id = "equipment-sheet";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby", "equipment-sheet-title");
  dialog.innerHTML = `<header class="modal-head">
    <h2 id="equipment-sheet-title">Equipment worksheet</h2>
    <span>${register.length} registered · ${slots.length - register.length} free terminals</span>
    <button class="icon-close" aria-label="Close worksheet">×</button>
  </header>
  <div class="es-tools">
    <button class="btn btn-xs" data-undo>Undo edit</button><button class="btn btn-xs" data-redo>Redo edit</button>
    <button class="btn btn-xs" data-clear>Clear limits</button>
    <span>Tab moves across · Enter moves down · Shift reverses</span>
  </div>
  <p>Paste tab-separated cells without headers or terminal IDs. Types include <b>vessel</b>, <b>exchanger</b> and <b>compressor</b>.
    To add a nozzle, fill Tag through Projection on a free terminal. Leave unused rows empty.
    For a compressor, also enter Axis (° from +X to +Y), Station (signed mm from centre, 0 for axial)
    and Direction (axial+, axial-, left, right, top, bottom) after MZ.</p>
  <div class="es-scroll"><table aria-label="Equipment dimensions and nozzle limits">
    <thead><tr><th>Terminal<small>Pipe size</small></th>${equipmentColumns.map((name, j) =>
      "<th>" + name + "<small>" + (unit(j) || (j === sourceColumn ? "Limits · revision" : " ")) + "</small></th>").join("")}</tr></thead>
    <tbody></tbody>
  </table></div>
  <div class="es-geometry"></div>
  <p>Face and DN follow the pipe. Edit shared shell dimensions on every nozzle together.
    Component limits are optional absolute values in plant axes, Z up.</p>
  <section hidden><h3>Change preview</h3><div class="es-changes"></div></section>
  <label hidden><input type="checkbox" data-confirm><span></span></label>
  <footer><strong role="status"></strong>
    <button class="btn btn-xs" data-dismiss hidden>Keep prior draft</button>
    <button class="btn btn-sm" data-cancel>Cancel</button>
    <button class="btn btn-sm btn-primary" data-stage>Update register</button>
  </footer>`;
  const get = (selector: string) => dialog.querySelector<HTMLElement>(selector)!;
  const button = (selector: string) => dialog.querySelector<HTMLButtonElement>(selector)!;
  const commit = button("[data-stage]"), clear = button("[data-clear]"), dismiss = button("[data-dismiss]");
  const confirm = dialog.querySelector<HTMLInputElement>("[data-confirm]")!;
  const undo = button("[data-undo]"), redo = button("[data-redo]");
  const status = get("[role=status]"), preview = get(".es-changes");
  const body = dialog.querySelector("tbody")!;
  const back: EditMap[] = [], forward: EditMap[] = [];
  let active = 0, draft: EditMap = new Map(), review = sheet.review(draft);
  let blocked = "", stale = false;
  let editing: HTMLInputElement | undefined;
  const inputs: HTMLInputElement[][] = [];
  const values = (i: number) => draft.get(slots[i].port.nodeId) ?? slots[i].initial;

  function geometry() {
    const { nodeId, edgeId, dn, line, face } = slots[active].port;
    const item = review.placed.get(nodeId);
    get(".es-geometry").textContent = ["N" + nodeId, "E" + edgeId, "DN" + dn, line,
      "Face XYZ " + xyz(face) + " m", item ? (item.axial ? "Axial" : "Radial") +
        " · Shell centre " + xyz(item.centre) + " m" : ""].filter(Boolean).join(" · ");
    clear.textContent = "Clear N" + nodeId + " limits";
    clear.disabled = !values(active).slice(sourceColumn,axisColumn).some(Boolean);
  }

  function showStatus() {
    const { failures, changes, confirmLimits } = review;
    const issue = stale ? "Model changed. Reopen Equipment & nozzles." : blocked ||
      (failures.size ? "Correct " + failures.size + (failures.size === 1 ? " terminal." : " terminals.") :
        confirmLimits.length && !confirm.checked ? "Check the limits for the new connection IDs." : "");
    status.textContent = issue || (changes.size ?
      changes.size + " changed · Apply the register to update the model." : "Changes stay in the register until Apply.");
    status.dataset.error = String(!!issue);
    commit.disabled = !!issue || !changes.size;
    undo.disabled = !back.length;
    redo.disabled = !forward.length;
    dismiss.hidden = !blocked;
  }

  function focus(i: number, j: number) {
    const input = inputs[i]?.[j];
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
    input.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function render() {
    review = sheet.review(draft);
    const { failures, changes, confirmLimits, placed } = review;
    preview.replaceChildren();
    slots.forEach(({ port: { nodeId }, initial }, i) => {
      const row = values(i), errors = failures.get(nodeId);
      body.rows[i].dataset.invalid = String(!!errors);
      if (!slots[i].original) {
        body.rows[i].querySelector("small")!.textContent = "DN" + slots[i].port.dn +
          (changes.has(nodeId) ? " · New" : " · Free");
      }
      inputs[i].forEach((input, j) => {
        if (input.value !== row[j]) input.value = row[j];
        input.dataset.changed = String(row[j] !== initial[j]);
        input.setAttribute("aria-invalid", String(!!errors?.has(j)));
        input.title = errors?.get(j) ?? row[j];
      });
      const old = sheet.before.get(nodeId), item = placed.get(nodeId);
      const moved = item && (!old || item.centre.some((v, k) => v !== old.centre[k]));
      if (!changes.has(nodeId) && !errors && !moved) return;
      const line = document.createElement("button");
      line.dataset.invalid = String(!!errors);
      const id = document.createElement("b"), diff = document.createElement("span");
      id.textContent = "N" + nodeId;
      const fields = (changes.get(nodeId) ?? initial).flatMap((v, j) => v === initial[j] ? [] :
        [equipmentColumns[j] + " " + (initial[j] || "—") + " → " + (v || "—") + (unit(j) ? " " + unit(j) : "")]);
      if (moved) fields.push("Centre " + (old ? xyz(old.centre) + " → " : "") + xyz(item.centre) + " m");
      diff.textContent = fields.join("  ·  ");
      line.append(id, diff);
      if (errors) {
        const reason = document.createElement("strong");
        reason.textContent = [...new Set(errors.values())].join(" ");
        line.append(reason);
      }
      line.onclick = () => focus(i, errors?.keys().next().value ?? Math.max(0, row.findIndex((v, j) => v !== initial[j])));
      preview.append(line);
    });
    get("section").hidden = !preview.childElementCount;
    get("label").hidden = !confirmLimits.length;
    get("label span").textContent = "I checked the component limits for the changed connections at " +
      confirmLimits.map(n => "N" + n).join(", ") + ".";
    geometry();
    showStatus();
  }

  function update(next: EditMap, remember = true) {
    if (remember) {
      if (back.length === 40) back.shift();
      back.push(draft);
    }
    forward.length = 0;
    draft = next;
    confirm.checked = false;
    blocked = "";
    render();
  }

  function step(from: EditMap[], to: EditMap[]) {
    if (!from.length) return;
    editing = undefined;
    to.push(draft);
    draft = from.pop()!;
    blocked = "";
    confirm.checked = false;
    render();
  }

  slots.forEach(({ port, original }, i) => {
    const tr = body.insertRow(), label = tr.insertCell(), size = document.createElement("small");
    label.textContent = "N" + port.nodeId;
    size.textContent = "DN" + port.dn + (original ? "" : " · Free");
    label.append(size);
    inputs.push(equipmentColumns.map((name, j) => {
      const input = document.createElement("input");
      input.setAttribute("aria-label", "N" + port.nodeId + " " + name);
      input.spellcheck = false;
      if (unit(j)) input.inputMode = "decimal";
      input.onfocus = () => {
        active = i;
        geometry();
        input.select();
        input.scrollIntoView({ block: "nearest", inline: "nearest" });
      };
      input.onblur = () => { editing = undefined; };
      input.oninput = () => {
        const row = [...values(i)];
        row[j] = input.value;
        update(new Map(draft).set(port.nodeId, row), editing !== input);
        editing = input;
      };
      input.onpaste = event => {
        event.preventDefault();
        editing = undefined;
        try {
          update(sheet.paste(draft, i, j, event.clipboardData?.getData("text/plain") ?? ""));
        } catch (error) {
          blocked = "Nothing pasted. " + (error as Error).message;
          showStatus();
        }
      };
      input.onkeydown = event => {
        if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
        const { key, shiftKey } = event;
        if (key === "Enter" || key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          focus(i + (key === "ArrowUp" || (key === "Enter" && shiftKey) ? -1 : 1), j);
        } else if (!editing && !shiftKey && (key === "ArrowLeft" || key === "ArrowRight")) {
          event.preventDefault();
          focus(i, j + (key === "ArrowLeft" ? -1 : 1));
        }
      };
      tr.insertCell().append(input);
      return input;
    }));
  });
  clear.onclick = () => {
    const row = [...values(active)];
    row.fill("", sourceColumn, axisColumn);
    update(new Map(draft).set(slots[active].port.nodeId, row));
  };
  undo.onclick = () => step(back, forward);
  redo.onclick = () => step(forward, back);
  dialog.onkeydown = event => {
    if (!(event.ctrlKey || event.metaKey) || !["z", "y"].includes(event.key.toLowerCase())) return;
    event.preventDefault();
    if (event.shiftKey || event.key.toLowerCase() === "y") step(forward, back);
    else step(back, forward);
  };
  dismiss.onclick = () => { blocked = ""; showStatus(); };
  confirm.onchange = showStatus;
  button(".icon-close").onclick = button("[data-cancel]").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  commit.onclick = () => {
    if (!current()) stale = true;
    render();
    if (commit.disabled || !review.specs) return;
    stage(review.specs);
    dialog.close();
  };
  render();
  document.body.append(dialog);
  dialog.showModal();
  focus(0, 0);
}
