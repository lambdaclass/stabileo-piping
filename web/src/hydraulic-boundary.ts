import type { HydraulicNodeKind } from "./types.ts";

type Kind = HydraulicNodeKind["kind"];
export const hydraulicLabel = { junction: "Demand (m³/h)", reservoir: "Head (m)", tank: "Level (m)" };
const names = { junction: "Junction", reservoir: "Reservoir", tank: "Tank" };

export function hydraulicValue(h: HydraulicNodeKind): number {
  return h.kind === "junction" ? h.demandM3S * 3600 : h.kind === "tank" ? h.levelM : h.totalHeadM;
}

export function boundaryValue(kind: Kind, value: number | undefined, diameterM?: number): HydraulicNodeKind | string {
  if (value === undefined || !Number.isFinite(value)) return "Enter a finite number.";
  if (kind === "reservoir") return { kind, totalHeadM: value };
  if (kind === "tank") return diameterM === undefined ? "Missing tank diameter." : { kind, levelM: value, diameterM };
  const demandM3S = value / 3600;
  if (value !== 0 && demandM3S === 0) return "Demand is too small to represent in m³/s.";
  return { kind, demandM3S };
}

/** Keep the current boundary live until the user supplies the new physical quantity. */
export function requestBoundary(id: number, previous: HydraulicNodeKind, kind: Kind, tankDiameterM: number | undefined,
  read: (raw: string) => HydraulicNodeKind | string, apply: (value: HydraulicNodeKind) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "modal-card process-hydraulics-dialog small-dialog";
  dialog.id = "boundary-dialog";
  dialog.setAttribute("aria-labelledby", "boundary-title");
  dialog.innerHTML = `<form>
    <div class="modal-head"><h2 id="boundary-title">N${id} · Change to ${names[kind]}</h2></div>
    <div class="modal-body">
      <p id="boundary-current">${names[previous.kind]} · ${hydraulicLabel[previous.kind]} = ${hydraulicValue(previous)}</p>
      ${previous.kind === "tank" ? `<p>Changing this tank removes its ${previous.diameterM} m diameter from the model. Undo restores the tank.</p>` : ""}
      ${kind === "tank" ? `<p>Tank diameter · ${tankDiameterM} m</p>` : ""}
      <label class="field"><span>New ${hydraulicLabel[kind]}</span>
        <input type="text" inputmode="decimal" autocomplete="off" autofocus required
          aria-describedby="boundary-current boundary-hint boundary-error" />
      </label>
      <p class="empty-hint" id="boundary-hint">${kind === "junction" ?
        "Use a positive value for demand, a negative value for injection or 0 for no flow drawn." :
        "Enter a new value in metres. This replaces the current boundary condition."}</p>
      <output id="boundary-error" class="process-hydraulics-error" role="alert" hidden></output>
      <div class="modal-foot">
        <button type="button" class="btn">Cancel</button>
        <button type="submit" class="btn btn-primary">Apply &amp; solve</button>
      </div>
    </div>
  </form>`;
  const field = dialog.querySelector("input")!;
  const error = dialog.querySelector("output")!;
  dialog.querySelector("button")!.onclick = () => dialog.close();
  field.oninput = () => {
    error.hidden = true;
    field.removeAttribute("aria-invalid");
  };
  dialog.querySelector("form")!.onsubmit = event => {
    event.preventDefault();
    const next = read(field.value);
    if (typeof next === "string") {
      error.textContent = next;
      error.hidden = false;
      field.setAttribute("aria-invalid", "true");
      field.select();
      return;
    }
    dialog.close();
    apply(next);
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
