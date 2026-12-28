import { nearestStep, plotIndices } from "./surge-timeline.ts";
import type { Reaction } from "./surge-support.ts";
import type { Placement } from "./receiver-placement.ts";

const fmt = (value: number) => String(Number(value.toPrecision(5)));

export function placementFields(parent: HTMLElement, refresh: () => void) {
  const controls = document.createElement("div");
  controls.className = "rc-place";
  controls.innerHTML = `
    <label><input type="checkbox"> Map to a structural node</label>
    <fieldset hidden>
      <legend>Plant to receiver · Z up</legend>
      <div>
        <label>Node ID<input aria-label="Receiving node ID" type="number" min="1" max="2147483647" step="1" required></label>
        <label>Turn about Z (°)<input aria-label="Placement rotation (degrees)" type="number" min="-180" max="180" step="any" value="0" required></label>
        ${["X", "Y", "Z"].map((a) => `<label>${a} (mm)<input aria-label="Receiver to support ${a} (mm)" type="number" step="any" value="0" required></label>`).join("")}
      </div>
      <p>Positive rotation turns plant X toward receiver Y. Enter the offset <b>from the receiving node to the pipe support</b> in receiver axes. The node moment includes r × F.</p>
    </fieldset>`;
  parent.append(controls);
  const [enabled, node, angle, x, y, z] = controls.querySelectorAll("input");
  const fields = controls.querySelector("fieldset")!;
  fields.disabled = true;
  enabled.onchange = () => {
    fields.hidden = fields.disabled = !enabled.checked;
    refresh();
    if (enabled.checked) node.focus();
  };
  fields.oninput = refresh;
  return {
    reset() {
      enabled.checked = false;
      fields.hidden = fields.disabled = true;
      for (const input of [node, angle, x, y, z]) input.value = input.defaultValue;
    },
    value(): Placement | undefined {
      if (!enabled.checked) return;
      for (const input of [node, angle, x, y, z]) {
        if (!input.validity.valid)
          throw Error(input.getAttribute("aria-label") + " · " + input.validationMessage);
      }
      return {
        nodeId: node.valueAsNumber,
        rotationZDeg: angle.valueAsNumber,
        receiverToSupportM: [x.valueAsNumber / 1000, y.valueAsNumber / 1000, z.valueAsNumber / 1000],
      };
    },
  };
}

// Compare moment magnitudes at the same instant about the two points. The
// cursor reads all six values from the unthinned mapped record.
export function placementPlot(
  el: HTMLElement,
  row: Reaction,
  target: number,
  samples: number[][],
  onset?: number,
) {
  const t = row.timesS,
    end = t[t.length - 1];
  const shade = onset === undefined ? 1000 : Math.min(1000, (onset / end) * 1000);
  const atSeat = row.momentKnm.map((v) => Math.hypot(...v));
  const atNode = samples.map((v) => Math.hypot(v[4], v[5], v[6]));
  let peak = 0,
    scale = 0;
  for (let i = 0; i < t.length; i++) {
    if (atNode[i] > atNode[peak]) peak = i;
    scale = Math.max(scale, atSeat[i], atNode[i]);
  }
  const x = (i: number) => (1000 * t[i]) / end;
  const path = (v: number[]) =>
    plotIndices(t, v)
      .map((i) => x(i).toFixed(3) + "," + (92 - 84 * (v[i] / (scale || 1))).toFixed(3))
      .join(" ");
  el.innerHTML = `
    <div class="rc-legend"><b>|M| · kN·m</b>
      <span>Pipe support N${row.nodeId} <b></b></span>
      <span>Receiver N${target} <b></b></span>
      <button type="button" class="btn btn-xs">Peak |M| at node</button>
    </div>
    <div class="rc-graph" title="Select a time to inspect the simultaneous loads. Scale 0 to ${fmt(scale)} kN·m.">
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
        <rect x="${shade}" width="${1000 - shade}" height="100" />
        <polyline points="${path(atSeat)}"/><polyline points="${path(atNode)}"/>
      </svg><i></i>
    </div>
    <div class="rc-scrub"><output></output><input aria-label="Mapped support sample" type="range" min="0" max="${t.length - 1}"><span>${fmt(end * 1000)} ms</span></div>
    <dl aria-label="Simultaneous loads at receiving node">${["Fx", "Fy", "Fz", "Mx", "My", "Mz"]
      .map((item, i) => `<div><dt>${item} · ${i < 3 ? "kN" : "kN·m"}</dt><dd></dd></div>`)
      .join("")}</dl>`;
  const slider = el.querySelector("input")!,
    graph = el.querySelector<HTMLElement>(".rc-graph")!;
  const cursor = el.querySelector("i")!,
    time = el.querySelector("output")!;
  const [seat, receiver] = el.querySelectorAll("span b"),
    values = el.querySelectorAll("dd");
  function seek(i: number) {
    slider.value = String(i);
    const at = fmt(t[i] * 1000) + " ms";
    time.textContent = at;
    slider.setAttribute("aria-valuetext", at);
    cursor.style.left = x(i) / 10 + "%";
    seat.textContent = fmt(atSeat[i]);
    receiver.textContent = fmt(atNode[i]);
    values.forEach((cell, k) => (cell.textContent = fmt(samples[i][1 + k])));
  }
  graph.onclick = (e) => {
    const box = graph.getBoundingClientRect();
    seek(nearestStep(t, ((e.clientX - box.left) / box.width) * end));
  };
  el.querySelector("button")!.onclick = () => seek(peak);
  slider.oninput = () => seek(slider.valueAsNumber);
  seek(peak);
}
