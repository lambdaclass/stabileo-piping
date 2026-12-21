import { stageTaps, tapSites } from "./pipe-taps.ts";
import type { PipingNetwork } from "./types.ts";
import type { VisualCatalog } from "./catalog.ts";

export function tapEditor(
  net: PipingNetwork,
  catalog: VisualCatalog | undefined,
  from: HTMLSelectElement,
  to: HTMLSelectElement,
  host: HTMLElement,
  update: () => void,
) {
  const sites = tapSites(net, catalog);
  const slots = [from, to].map((list) => {
    const group = document.createElement("optgroup");
    group.label = "Tie into pipe";
    for (const s of sites.values()) group.append(new Option("E" + s.edge + " · from N" + s.from, "E" + s.edge));
    list.append(group);
    const row = document.createElement("div");
    row.hidden = true;
    row.className = "dp-tap";
    row.innerHTML =
      '<label><span></span><input type="number" step="0.001"></label><input type="range" step="0.001">';
    const value = row.querySelector("input")!,
      slider = row.querySelectorAll("input")[1],
      label = row.querySelector("span")!;
    value.name = list.name + "Station";
    host.append(row);
    value.oninput = () => {
      slider.value = value.value;
      update();
    };
    slider.oninput = () => {
      value.value = slider.value;
      update();
    };
    const site = () => (list.value.startsWith("E") ? sites.get(Number(list.value.slice(1))) : undefined);
    const sync = () => {
      const s = site();
      row.hidden = !s;
      if (!s) {
        delete row.dataset.edge;
        return;
      }
      if (row.dataset.edge === String(s.edge)) return;
      row.dataset.edge = String(s.edge);
      label.textContent = "E" + s.edge + " · m from N" + s.from;
      slider.setAttribute("aria-label", "Tie-in on E" + s.edge);
      for (const f of [value, slider]) {
        f.min = String(s.min);
        f.max = String(s.max);
        f.value = String(s.middle);
      }
    };
    const set = (at: number) => {
      value.value = slider.value = String(at);
    };
    return { site, sync, value, set };
  });
  function stage() {
    const taps = slots.map(({ site, value }) => {
      const s = site();
      return s ? { edge: s.edge, at: value.valueAsNumber } : undefined;
    });
    return taps.some(Boolean) ? stageTaps(net, sites, taps) : { net, ids: [] };
  }
  return { sites, slots, stage, sync: () => slots.forEach((s) => s.sync()) };
}
