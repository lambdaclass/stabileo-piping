import { readFileSync } from "node:fs";

// The plan uses the actual pipe coordinates. Do not confuse the scales for
// geometry (32 px/m) and displacements (16 px/mm).
export function feedbackMap(seats, first = false) {
  const network = JSON.parse(
    readFileSync(new URL("../../docs/examples/industrial-station.json", import.meta.url), "utf8"),
  ).network;
  const positions = new Map(network.nodes.map((n) => [n.id, n.position]));
  const xy = ([x, y]) => [76 + 32 * x, 396 - 32 * y];
  const path = network.edges.map((e) => "M" + xy(positions.get(e.from)) + "L" + xy(positions.get(e.to))).join(" ");
  const high = seats.toSorted((a, b) => Math.hypot(...b.motionM) - Math.hypot(...a.motionM)).slice(0, 5);
  return `<svg class="motion" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1160 520" role="img" aria-label="Seat travel in plan" style="font:14px system-ui;fill:#d3e7f6;display:block;width:100%">
  <rect width="1160" height="520" fill="#102434"/>
  <text x="35" y="40" font-size="22" font-weight="650" fill="white">HX-201   /   ${first ? "Initial response to fixed-seat loads" : "Coupled seat motion"} · OPE</text>
  <text x="35" y="70">Pipe centres in plan   ·   20 seats   ·   +X right, +Y up   ·   horizontal motion exaggerated 500×</text>
  <path d="${path}" stroke="#64889e" stroke-width="4" fill="none" stroke-linejoin="round"/>
  <rect x="650" y="216" width="144" height="40" fill="#213e52" stroke="#789aac" rx="20"/>
  <text x="722" y="241" text-anchor="middle">HX-201</text>
  ${seats
    .map((s) => {
      const [x, y] = xy(s.positionM),
        [dx, dy] = s.motionM.map((v) => 16000 * v);
      const a = (Math.atan2(-dy, dx) * 180) / Math.PI,
        len = Math.hypot(dx, dy);
      const color = high.includes(s) ? "#ffba64" : "#4bdfc6";
      const [tx, ty] = {
        3: [-16, -17],
        10: [30, 25],
        11: [0, -19],
        12: [0, -19],
        14: [-20, -14],
        30: [0, 26],
        31: [0, 27],
        40: [0, 27],
        41: [0, -18],
        22: [32, 16],
        28: [30, -15],
        48: [-28, 5],
        58: [-31, -6],
        59: [-31, 5],
      }[s.node] ?? [0, -23];
      return `<g transform="translate(${x} ${y})"><title>N${s.node} · M${s.member} · XYZ mm ${s.motionM.map((v) => (1000 * v).toFixed(4)).join(" ")}</title>
    <g fill="${color}" transform="rotate(${a})"><path d="M0 0H${len}" stroke="${color}" stroke-width="3"/>${len > 10 ? `<path d="M${len} 0l-9 -5v10z"/>` : ""}<circle r="5" stroke="#102434" stroke-width="1.3"/></g>
    <text x="${tx}" y="${ty}" text-anchor="middle" fill="${color}" font-weight="600">N${s.node}</text></g>`;
    })
    .join("")}
  <rect x="884" y="90" width="248" height="384" rx="12" fill="#19364a"/>
  <g transform="translate(905 125)"><text font-size="16" font-weight="600">Largest 3D travel</text>
  ${high.map((s, i) => `<g transform="translate(0 ${44 + i * 48})"><text fill="#ffba64">N${s.node}</text><text x="56">M${s.member}</text><text x="204" text-anchor="end" fill="white" font-weight="600">${(1000 * Math.hypot(...s.motionM)).toFixed(3)} mm</text></g>`).join("")}
  <path d="M0 270H204" stroke="#46657a"/><text y="302">P-Δ steel · own weight</text><text y="328">Synthetic study · on hold</text></g>
  <path d="M560 452v7h96v-7m40 0v7h48v-7" stroke="#a3becc" fill="none"/><text x="560" y="480">3 m pipe</text><text x="696" y="480">3 mm motion</text>
  </svg>`;
}
