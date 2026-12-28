import { channelFor, fieldContract, readOverlay, type Overlay } from "./surge-measurements.ts";
import type { SurgeTrace } from "./surge-trace.ts";
import type { Timeline } from "./surge-timeline.ts";

export function measurementControls(
  section: HTMLElement, model: Timeline, trace: SurgeTrace,
  probe: HTMLSelectElement, component: HTMLSelectElement,
  download: (name: string, content: string, mime: string) => void,
  redraw: () => void, seek: (step: number) => void,
) {
  const panel = document.createElement("details");
  panel.className = "st-field";
  panel.innerHTML = '<summary>Compare measurements</summary>' +
    '<div class="st-setup"><label>Channel <select aria-label="Measurement channel"></select></label>' +
    '<label>Samples <input type="number" aria-label="Measurement samples" min="2" step="1"></label>' +
    '<label>Source <select aria-label="Measurement source"><option value="synthetic">Synthetic</option>' +
    '<option value="field">Field</option></select></label>' +
    '<button class="btn btn-xs" type="button">Export contract JSON</button></div>' +
    '<p class="st-basis"></p>' +
    '<p>Run compare_measurements.py with the contract, timeline CSV and readings in metres. Open its --overlay file here.</p>' +
    '<div class="st-actions"><input type="file" accept=".json,application/json" aria-label="Measurement overlay JSON" hidden>' +
    '<button type="button" class="btn btn-xs">Open comparison JSON</button>' +
    '<button type="button" class="btn btn-xs" hidden>Clear comparison</button>' +
    '<span role="status"></span></div>' +
    '<div class="st-pairs" hidden><strong></strong><span></span>' +
    '<button type="button" class="btn btn-xs"></button></div>';
  section.append(panel);
  const [channel, source] = panel.querySelectorAll("select");
  const [count, file] = panel.querySelectorAll("input");
  const [save, load, clear, jump] = panel.querySelectorAll("button");
  const status = panel.querySelector<HTMLElement>('[role="status"]')!;
  const summary = panel.querySelector<HTMLElement>(".st-pairs")!;
  const basis = panel.querySelector<HTMLElement>(".st-basis")!;
  let overlay: Overlay | undefined;
  let generation = 0;
  const selected = () => model.probes[probe.selectedIndex];
  function reset() {
    generation++;
    source.value = "synthetic";
    overlay = undefined;
    clear.hidden = summary.hidden = true;
    status.textContent = "";
    panel.classList.remove("has-data");
  }
  function describe() {
    const hydraulic = channel.selectedIndex === 0;
    count.max = count.value = String(hydraulic ? model.probeSteps.length : model.times.length);
    const where = hydraulic ? "Hydraulic node · total head relative to the model datum"
      : (selected().motion?.point === "bendMidpoint" ? "Bend midpoint" : "Pipe node") + " · plant axis from solve start";
    basis.textContent = "N" + selected().nodeId + " · " + where + ". Use exact solver times in seconds.";
  }
  function changeProbe() {
    reset();
    channel.replaceChildren(new Option("Head"));
    if (selected().motion) for (const axis of "XYZ") channel.add(new Option("u" + axis));
    if (selected().motion) channel.selectedIndex = component.selectedIndex;
    describe();
  }
  changeProbe();
  channel.onchange = describe;
  clear.onclick = () => { changeProbe(); redraw(); load.focus(); };
  save.onclick = () => {
    try {
      const contract = fieldContract(model, probe.selectedIndex, trace, channelFor(channel.selectedIndex),
        count.valueAsNumber, source.value === "synthetic");
      download("measurement-N" + selected().nodeId + "-" + contract.channel + ".json",
        JSON.stringify(contract, null, 2) + "\n", "application/json");
      status.textContent = "";
    } catch (e) { status.textContent = (e as Error).message; }
  };
  load.onclick = () => file.click();
  file.onchange = async () => {
    const input = file.files?.[0];
    if (!input) return;
    file.value = "";
    reset();
    redraw();
    const ticket = generation;
    try {
      if (input.size > 32 * 1024 * 1024) throw Error("The comparison file exceeds 32 MiB.");
      const text = await input.text();
      if (ticket !== generation || !panel.isConnected) return;
      const result = readOverlay(JSON.parse(text), model, probe.selectedIndex, trace);
      overlay = result;
      if (result.axis) component.selectedIndex = result.axis;
      const factor = result.axis ? 1000 : 1;
      const fmt = (value: number) => Number((factor * value).toPrecision(5)) + (result.axis ? " mm" : " m");
      const location = result.axis ? "u" + component.value : "Head";
      const origin = result.synthetic ? "Synthetic test" : "Field · declared";
      summary.querySelector("strong")!.textContent = origin + " · N" + selected().nodeId + " " + location;
      summary.querySelector("span")!.textContent = result.steps.length + " / " + result.available +
        " paired · Mean Δ " + fmt(result.mean) + " · RMS " + fmt(result.rms);
      const step = result.steps[result.worst];
      jump.textContent = "Largest |Δ| " + fmt(Math.abs(result.residuals[result.worst])) + " ↗";
      jump.title = "Go to " + model.times[step] + " s";
      jump.onclick = () => seek(step);
      status.textContent = "Dots show readings. Δ = reading − simulation. Review only.";
      clear.hidden = summary.hidden = false;
      panel.classList.add("has-data");
      redraw();
      seek(step);
    } catch (e) {
      if (ticket !== generation) return;
      status.textContent = e instanceof SyntaxError ? "Invalid measurement JSON." : (e as Error).message;
    }
  };
  return {
    current: () => overlay,
    changeProbe,
    changeAxis() {
      if (!overlay || overlay.axis !== 0) reset();
      if (!overlay && selected().motion) { channel.selectedIndex = component.selectedIndex; describe(); }
    },
  };
}
