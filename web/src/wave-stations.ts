import { surgeChart } from "./command-results.ts";
import type { PipingNetwork } from "./types.ts";

export interface WavePipe {
  edgeId: number;
  fractions: number[];
  deltaHeadM: number[][];
}

export interface Probe { pipe: number; station: number }

const fmt = (n: number) => String(Number(n.toPrecision(6)));
const signed = (n: number) => (n > 0 ? "+" : "") + fmt(n);

export function stationPanel(panel: HTMLElement, pipes: WavePipe[], times: number[], network: PipingNetwork,
  peak: number, initial: Probe, seek: (frame: number) => void,
  download: (name: string, content: string, mime: string) => void) {
  panel.innerHTML = `<div class="wave-probes"></div>
    <div class="wave-trace"></div>
    <div class="wave-tools">
      <button class="btn btn-xs wave-compare" type="button" aria-pressed="false">Compare stations</button>
      <div class="wave-timing" hidden>
        <label>First |ΔH| ≥ <input aria-label="Head threshold (m)" type="number" min="0" step="any"> m</label>
        <strong aria-live="polite"></strong>
        <div class="wave-picks"></div>
        <small></small>
        <button type="button" class="btn btn-xs wave-reset">Reset to first crossings</button>
      </div>
      <small class="wave-help">Click the trace to seek. Min and max jump to saved samples.</small>
      <button type="button" class="btn btn-xs wave-export">Export station CSV</button>
    </div>`;
  const container = panel.querySelector<HTMLElement>(".wave-probes")!;
  const trace = panel.querySelector<HTMLElement>(".wave-trace")!;
  const compare = panel.querySelector<HTMLButtonElement>(".wave-compare")!;
  const timing = panel.querySelector<HTMLElement>(".wave-timing")!;
  const threshold = timing.querySelector("input")!;
  const reset = timing.querySelector("button")!;
  const save = panel.querySelector<HTMLButtonElement>(".wave-export")!;
  const help = panel.querySelector<HTMLElement>(".wave-help")!;
  const edges = new Map(network.edges.map(e => [e.id,e]));
  let frame = 0;
  let cursor: ((index: number) => void) | undefined;
  threshold.value = String(peak ? Number((peak * 0.1).toPrecision(3)) : 1);

  function makeProbe(id: "A" | "B") {
    const card = document.createElement("div");
    card.className = "wave-probe probe-" + id;
    const suffix = id === "A" ? "" : " B";
    card.innerHTML = `<div><b>${id}</b><select aria-label="Wave pipe${suffix}"></select>
        <output></output></div>
      <input type="range" aria-label="Wave station${suffix}" min="0" step="1">
      <div class="wave-extremes"><button type="button"></button><button type="button"></button></div>`;
    container.append(card);
    const select = card.querySelector("select")!;
    const slider = card.querySelector("input")!;
    const readout = card.querySelector("output")!;
    const buttons = card.querySelectorAll("button");
    const pick = document.createElement("button");
    pick.type = "button";
    pick.title = "Mark the current sample for station " + id;
    pick.setAttribute("aria-label", "Mark " + id + " at cursor");
    timing.querySelector(".wave-picks")!.append(pick);
    for (const [i, pipe] of pipes.entries()) {
      const e = edges.get(pipe.edgeId)!;
      select.add(new Option(`E${e.id} · N${e.from} → N${e.to}`, String(i)));
    }
    const point = { pipe: 0, station: 0 };
    const probe = {
      id, card, point, readout, pick, manual: -1, mark: -1, min: 0, max: 0,
      series: { label: "", values: [] as number[] },
      set(i: number, j: number) {
        const p = pipes[i], e = edges.get(p.edgeId)!;
        point.pipe = select.selectedIndex = i;
        point.station = j;
        slider.max = String(p.fractions.length - 1);
        slider.value = String(j);
        const pos = j === 0 ? "N" + e.from : j === p.fractions.length - 1 ? "N" + e.to : fmt(p.fractions[j] * 100) + "% from N" + e.from;
        slider.setAttribute("aria-valuetext", pos);
        const values = p.deltaHeadM.map(row => row[j]);
        probe.series = { label: `${id} · E${p.edgeId} · ${pos}`, values };
        probe.min = probe.max = 0;
        values.forEach((v,k) => {
          if (v < values[probe.min]) probe.min = k;
          if (v > values[probe.max]) probe.max = k;
        });
        [probe.min,probe.max].forEach((k,m) => {
          const name = m ? "Max" : "Min";
          buttons[m].textContent = name + " " + signed(values[k]) + " m";
          buttons[m].title = `${name} at ${fmt(times[k])} s`;
          buttons[m].onclick = () => seek(k);
        });
        probe.manual = -1;
      },
    };
    select.onchange = () => { probe.set(select.selectedIndex, 0); plot(); };
    slider.oninput = () => { probe.set(select.selectedIndex, slider.valueAsNumber); plot(); };
    pick.onclick = () => { seek(frame); probe.manual = frame; plot(); };
    return probe;
  }

  const a = makeProbe("A"), b = makeProbe("B");
  const probes = () => b.card.hidden ? [a] : [a,b];
  b.card.hidden = true;
  a.set(initial.pipe,initial.station);
  let configured = false;
  const show = (index: number) => {
    frame = index;
    for (const p of probes()) {
      const fraction = pipes[p.point.pipe].fractions[p.point.station];
      p.readout.textContent = `${fmt(100 * fraction)}% · ${signed(p.series.values[index])} m`;
    }
    cursor?.(index);
  };

  const endNode = ({pipe,station}: Probe) => {
    const run = pipes[pipe], edge = edges.get(run.edgeId)!;
    return station === 0 ? edge.from : station === run.fractions.length - 1 ? edge.to : undefined;
  };
  function sameStation() {
    if (a.point.pipe === b.point.pipe) return a.point.station === b.point.station;
    // Several pipe ends can refer to the same hydraulic junction.
    const node = endNode(a.point);
    return node !== undefined && node === endNode(b.point);
  }
  const validThreshold = () => Number.isFinite(threshold.valueAsNumber) && threshold.valueAsNumber > 0;
  function plot() {
    trace.replaceChildren();
    const chart = surgeChart(trace, times, probes().map(p => p.series), "ΔH (m)")!;
    const h = threshold.valueAsNumber;
    const valid = validThreshold();
    const same = !b.card.hidden && sameStation();
    if (same) a.manual = b.manual = -1;
    threshold.setAttribute("aria-invalid", String(!valid));
    for (const [i,p] of probes().entries()) {
      for (const k of new Set([p.min,p.max])) {
        chart.mark(i,k,"extreme",`${p.id} · ${signed(p.series.values[k])} m at ${fmt(times[k])} s`);
      }
      if (b.card.hidden) continue;
      // Preserve actual sample times, including an irregular last interval.
      p.mark = same ? -1 : p.manual >= 0 ? p.manual : valid ? p.series.values.findIndex(v => Math.abs(v) >= h) : -1;
      const time = p.mark < 0 ? "—" : fmt(times[p.mark]) + " s";
      p.pick.disabled = same;
      p.pick.textContent = p.id + (p.manual >= 0 ? "* " : " ") + time;
      if (p.mark >= 0) chart.mark(i,p.mark,"arrival",p.id + " · " + time);
    }
    const measured = a.mark >= 0 && b.mark >= 0;
    const manual = a.manual >= 0 || b.manual >= 0;
    timing.querySelector("strong")!.textContent = same ? "Same station" : !valid && !measured ? "Enter a positive threshold" :
      measured ? `Δt B − A   ${signed(times[b.mark] - times[a.mark])} s` : "Threshold not reached";
    reset.disabled = !manual;
    timing.querySelector("small")!.textContent = same ? "Choose two different stations to measure delay." : manual ? "* Manual mark. Check both marks on the same wave front." :
      "Click A or B time to mark the cursor. Check both crossings belong to the same front.";
    cursor = chart.cursor(seek);
    show(frame);
  }

  threshold.oninput = reset.onclick = () => { a.manual = b.manual = -1; plot(); };
  compare.onclick = () => {
    const enabled = b.card.hidden;
    timing.hidden = b.card.hidden = !enabled;
    help.hidden = enabled;
    compare.setAttribute("aria-pressed",String(enabled));
    compare.textContent = enabled ? "Single station" : "Compare stations";
    save.textContent = enabled ? "Export comparison CSV" : "Export station CSV";
    a.manual = b.manual = -1;
    if (enabled && !configured) {
      // Start halfway to the opposite end to avoid a fixed-head boundary.
      const f = pipes[a.point.pipe].fractions;
      const j = Math.round((a.point.station + (f[a.point.station] < 0.5 ? f.length-1 : 0))/2);
      b.set(a.point.pipe, j === a.point.station ? 0 : j);
      configured = true;
    }
    plot();
  };
  save.onclick = () => {
    const cols = "edge,from_node,to_node,fraction_from_start";
    const pipe = pipes[a.point.pipe];
    const location = (p: typeof a) => {
      const s = pipes[p.point.pipe], edge = edges.get(s.edgeId)!;
      return [s.edgeId,edge.from,edge.to,s.fractions[p.point.station]];
    };
    if (b.card.hidden) {
      const lines = [cols + ",time_s,delta_head_m"];
      const loc = location(a);
      times.forEach((t,i) => lines.push([...loc,t,a.series.values[i]].join(",")));
      download(`wave-E${pipe.edgeId}-station-${a.point.station}.csv`, lines.join("\r\n"), "text/csv");
      return;
    }
    const header = ["time_s", ...["a","b"].flatMap(id =>
      [...cols.split(","),"delta_head_m","mark_s","mode"].map(key => id + "_" + key)), "threshold_m","lag_b_minus_a_s"];
    const lines = [header.join(",")];
    const lag = a.mark < 0 || b.mark < 0 || sameStation()
      ? "" : times[b.mark]-times[a.mark];
    const rows = [a,b].map(p => {
      const loc = location(p);
      const mode = p.manual >= 0 ? "manual" : p.mark >= 0 ? "first_crossing" : "unavailable";
      return (k:number) => [...loc,p.series.values[k],times[p.mark] ?? "",mode];
    });
    times.forEach((t,k) => lines.push([t,...rows[0](k),...rows[1](k),validThreshold() ? threshold.value : "",lag].join(",")));
    download("wave-comparison.csv",lines.join("\r\n"),"text/csv");
  };
  plot();
  return {
    show, points: () => probes().map(p => p.point),
    inspect(pipe: number, station: number, id: "A" | "B" = "A") {
      if (id === "B" && b.card.hidden) compare.click();
      (id === "A" ? a : b).set(pipe,station);
      plot();
    },
  };
}
