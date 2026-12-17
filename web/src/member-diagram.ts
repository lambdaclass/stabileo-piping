import type { PipingNetwork } from "./types";
import type { PipingEngine } from "./engine.ts";

const channels = {
  momentY: "My · kN·m",
  momentZ: "Mz · kN·m",
  torsion: "T · kN·m",
  axial: "N · kN",
  shearY: "Vy · kN",
  shearZ: "Vz · kN",
};
type Channel = keyof typeof channels;
type Cut = [number, number];
interface Member {
  memberId: number;
  bend: boolean;
  lengthM: number;
  localAxes: number[][];
  startM: number[];
  endM: number[];
  cuts: Record<Channel, Cut[]>;
}
interface Diagram {
  cases: { label: string; members: Member[] }[];
  warnings: string[];
}

function select(label: string, choices: [string, string][]) {
  const input = document.createElement("select");
  input.setAttribute("aria-label", label);
  for (const [key, name] of choices) input.add(new Option(name, key));
  return input;
}

const fmt = (n: number) => Number(n.toPrecision(5)).toString();
const position = (p: number[]) => p.map(fmt).join(", ");

function plot(host: HTMLElement, member: Member, key: Channel) {
  const cuts = member.cuts[key];
  const min = cuts.reduce((a, b) => (a[1] <= b[1] ? a : b));
  const max = cuts.reduce((a, b) => (a[1] >= b[1] ? a : b));
  const low = Math.min(0, min[1]),
    high = Math.max(0, max[1]);
  const x = (s: number) => 87 + (592 * s) / member.lengthM;
  const y = (v: number) => (high === low ? 90 : 159 - ((v - low) * 137) / (high - low));
  const unit = channels[key].split(" · ")[1];
  const summary = document.createElement("strong");
  const describe = ([s, v]: Cut) => fmt(v) + " " + unit + " at " + fmt(s) + " m";
  summary.textContent = "Min " + describe(min) + "    ·    Max " + describe(max);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 750 198");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", channels[key] + " · " + summary.textContent);
  function draw(tag: string, attrs: Record<string, string | number>, label = "") {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    el.textContent = label;
    svg.append(el);
    return el;
  }
  for (const v of new Set([low, 0, high])) {
    draw("line", { x1: 87, x2: 679, y1: y(v), y2: y(v), stroke: "currentColor", opacity: v === 0 ? 0.75 : 0.2 });
    draw("text", { x: 78, y: y(v) + 4, "text-anchor": "end" }, fmt(v));
  }
  for (let i = 0; i <= 4; i++) {
    const s = (member.lengthM * i) / 4;
    draw("line", { x1: x(s), x2: x(s), y1: 22, y2: 159, stroke: "currentColor", opacity: 0.18 });
    draw("text", { x: x(s), y: 181, "text-anchor": "middle" }, fmt(s) + " m");
  }
  const points = cuts.map(([s, v]) => x(s) + "," + y(v)).join(" ");
  draw("polygon", { points: "87," + y(0) + " " + points + " 679," + y(0), fill: "#1299ac", opacity: 0.15 });
  draw("polyline", { points, fill: "none", stroke: "#1299ac", "stroke-width": 2.5 });
  const marker = draw("circle", { r: 4, fill: "#ec8529" });
  const cursor = document.createElement("input");
  cursor.type = "range";
  cursor.min = "0";
  cursor.max = String(cuts.length - 1);
  cursor.setAttribute("aria-label", "Section station");
  const readout = document.createElement("output");
  function inspect(index: number) {
    cursor.value = String(index);
    const [s, v] = cuts[index];
    marker.setAttribute("cx", String(x(s)));
    marker.setAttribute("cy", String(y(v)));
    readout.textContent = describe(cuts[index]);
    cursor.setAttribute("aria-valuetext", readout.textContent);
  }
  cursor.oninput = () => inspect(cursor.valueAsNumber);
  svg.onpointermove = (e) => {
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const px = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()).x;
    inspect(cuts.reduce((i, [s], j) => (Math.abs(x(s) - px) < Math.abs(x(cuts[i][0]) - px) ? j : i), 0));
  };
  inspect(0);
  const axis = document.createElement("span");
  axis.textContent = "Local x from (" + position(member.startM) + ") to (" + position(member.endM) + ") m";
  const basis = document.createElement("span");
  basis.textContent =
    "Unit vectors in plant coordinates · " +
    member.localAxes.map((a, i) => "xyz"[i] + " (" + position(a) + ")").join(" · ");
  const signs = document.createElement("span");
  signs.textContent = "N positive in tension · shear and moments on the start face · dMy/dx = Vz · dMz/dx = −Vy";
  host.replaceChildren(summary, svg, cursor, readout, axis, basis, signs);
}

export function memberPanel(network: PipingNetwork, engine: PipingEngine, selected?: number) {
  const panel = document.createElement("div");
  panel.className = "review-panel";
  const controls = document.createElement("div");
  controls.className = "review-controls";
  const edge = select(
    "Diagram edge",
    network.edges.map((e) => [String(e.id), "E" + e.id + " · " + (e.name || e.kind.kind)]),
  );
  if (selected != null && network.edges.some((e) => e.id === selected)) edge.value = String(selected);
  const condition = select(
    "Diagram condition",
    network.conditions.map((c) => [c.id, c.id]),
  );
  const channel = select("Local action", Object.entries(channels));
  const state = select("Stress state", []);
  const element = select("Structural member", []);
  controls.append(edge, condition, state, element, channel);
  const chart = document.createElement("div");
  chart.className = "member-plot";
  const note = document.createElement("small");
  note.textContent =
    "Standalone stress solve · declared pressures and temperatures without hydraulic or thermal coupling · diagnostic only. Diagrams use the reference modulus. The operating increment of a support reaction may be scaled by the operating-to-reference modulus ratio.";
  const warnings = document.createElement("div");
  panel.append(controls, note, chart, warnings);
  let revision = 0;
  async function solve() {
    const token = ++revision;
    state.replaceChildren();
    element.replaceChildren();
    state.onchange = element.onchange = channel.onchange = null;
    warnings.replaceChildren();
    chart.textContent = "Solving member actions…";
    if (!edge.value || !condition.value) {
      chart.textContent = "Add an edge and an operating condition to plot member actions.";
      return;
    }
    try {
      const data = (await engine.memberDiagram(network, condition.value, Number(edge.value))) as Diagram;
      if (revision !== token || !panel.isConnected) return;
      data.cases.forEach((c, i) => state.add(new Option(c.label, String(i))));
      data.cases[0].members.forEach((m, i) =>
        element.add(
          new Option((m.bend ? "Bend chord " : "Member ") + m.memberId + " · " + fmt(m.lengthM) + " m", String(i)),
        ),
      );
      const render = () =>
        plot(chart, data.cases[state.selectedIndex].members[element.selectedIndex], channel.value as Channel);
      state.onchange = element.onchange = channel.onchange = render;
      render();
      warnings.textContent = data.warnings.join(" ");
    } catch (error) {
      if (token === revision) chart.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  edge.onchange = condition.onchange = solve;
  void solve();
  return panel;
}
