import { stationNetwork, readFrame } from "./assess.mjs";
import { optionFrame } from "./scenario.mjs";

// Coordinates are common plant metres. Project only XY, preserving scale.
export function seatMap(result, caseId = "OPE") {
  const frame = readFrame(optionFrame(result.option));
  const { nodes, edges } = stationNetwork().network;
  const pos = new Map(nodes.map((n) => [n.id, n.position]));
  const x = (v) => 76 + 30 * v,
    y = (v) => 316 - 30 * v;
  const marker = (p, r, fill, label) =>
    `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="${r}" fill="${fill}" stroke="white" stroke-width="1.6"><title>${label}</title></circle>`;
  const line = (a, b) => `<line x1="${x(a[0])}" y1="${y(a[1])}" x2="${x(b[0])}" y2="${y(b[1])}"/>`;
  const steel = (id) => [frame.nodes[id].x, frame.nodes[id].y];
  const absent = result.seats.filter((s) => Math.abs(s.loads[caseId][2]) < 1e-8).map((s) => s.node);
  const offsets = {
    1: [-20, 38],
    10: [36, 42],
    30: [0, 42],
    48: [-53, 24],
    14: [-55, 4],
    3: [-6, -61],
    40: [-41, 15],
    41: [-40, -14],
  };
  const text = (a, b, t) => `<text x="${a}" y="${b}">${t}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="HX-201 steel and pipe seats, ${caseId}, plan view" viewBox="0 0 870 452" style="display:block;width:100%;font:600 14px system-ui;fill:#173e53">
  <rect width="870" height="452" rx="10" fill="#eff5f8"/>
  ${text(23, 28, "HX-201   /   " + caseId + "   ·   SUPPORT PLAN")}
  <g font-size="13">${text(570, 28, "+Y ↑")}${text(626, 28, "+X →")}<path d="M705 19v8h90v-8" stroke="#173e53" fill="none"/>${text(805, 28, "3 m")}</g>
  <g stroke="#a2b7c4" stroke-width="3">${Object.values(frame.elements)
    .map((e) => line(steel(e.nodeI), steel(e.nodeJ)))
    .join("")}</g>
  ${result.scenario.bases.nodes
    .map((id) => {
      const [a, b] = steel(id);
      return `<rect x="${x(a) - 4}" y="${y(b) - 4}" width="8" height="8" fill="#617d91"><title>Steel base ${id}</title></rect>`;
    })
    .join("")}
  <g stroke="#2b627f" stroke-width="4" stroke-linecap="round">${edges.map((e) => line(pos.get(e.from), pos.get(e.to))).join("")}</g>
  <rect x="620" y="148" width="128" height="36" rx="18" fill="#dce6f3" stroke="#4c6191" stroke-width="2"/>
  ${text(659, 171, "HX-201")}
  ${text(86, 226, "PUMP B")}${text(86, 412, "PUMP A")}
  ${result.notApplied.equipment.loads.map((s) => marker(pos.get(s.node), 6, "#7256a3", "Equipment N" + s.node)).join("")}
  ${marker(pos.get(1), 7, "#b4372a", "N1 header anchor")}
  ${result.seats.map((s) => marker(pos.get(s.node), 7, absent.includes(s.node) ? "#d97a12" : "#008376", "N" + s.node + " · M" + s.member + " · Fz " + s.loads[caseId][2].toFixed(3) + " kN")).join("")}
  ${[1, ...new Set([...absent, ...Object.keys(result.option.newSeats).map(Number)])]
    .map((id) => {
      const [a, b] = pos.get(id),
        [dx, dy] = offsets[id] ?? [0, -26];
      return `<g transform="translate(${x(a)} ${y(b)})" text-anchor="middle"><path d="M0 0L${dx} ${dy}" stroke="#284a60" stroke-width="1"/><text x="${dx}" y="${dy + 5}" stroke="#eff5f8" stroke-width="5" paint-order="stroke">N${id}</text></g>`;
    })
    .join("")}
  <g transform="translate(148 135)" font-size="14">
  ${[
    [0, 0, "#008376", result.seats.length - absent.length + " loaded seats"],
    [183, 0, "#d97a12", absent.length + " zero vertical load"],
    [183, 66, "#7256a3", "6 equipment"],
    [0, 32, "#b4372a", "1 header anchor"],
  ]
    .map(([u, v, color, label]) => `<circle cx="${u}" cy="${v}" r="6" fill="${color}"/>${text(u + 13, v + 5, label)}`)
    .join("")}
  <rect x="179" y="28" width="8" height="8" fill="#617d91"/>${text(196, 37, "47 assumed fixed bases")}
  </g><g fill="#536c7a" font-size="13">${text(308, 424, "Proposed geometry   ·   actions at pipe centres   ·   review only")}</g></svg>`;
}
