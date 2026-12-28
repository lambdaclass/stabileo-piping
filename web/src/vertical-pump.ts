import { execute_command_json } from "./wasm/piping_wasm.js";
import "./vertical-pump.css";

const ports = ["Suction", "Discharge"] as const;
const labels = ["Fx", "Fy", "Fz", "Mx", "My", "Mz"];
const messages = {
  table5: "Within Table 5 components",
  doubleTable5: "Within 2× side limits · Confirm support arrangement",
  aboveLimit: "Component limit exceeded",
  purchaserReview: "Both below 41 MPa · Purchaser approval required",
  abovePrincipalLimit: "Principal stress limit reached or exceeded",
};
type Reading = {
  dn: number;
  table5Dn: number;
  axialTensionKn: number;
  componentRatios: number[];
  maxTable5Ratio: number;
  stress?: {
    odMm: number;
    idMm: number;
    longitudinalMpa: number;
    shearMpa: number;
    principalMpa: number;
    belowLimit: boolean;
  };
};
type Review = {
  suction: Reading;
  discharge: Reading;
  tableMultiplier: number;
  route: keyof typeof messages;
  maxComponentRatio: number;
};

// Independent example. No connection to the current network or its governing condition.
export const verticalExample = {
  family: "OH3",
  mounting: "pipingOnly",
  steelCasing: true,
  suctionAzimuthDeg: 90,
  suction: { dn: 100, forceKn: [-1.8, -4.2, 1.1], momentKnm: [0.2, -1.6, 1.3] },
  discharge: { dn: 80, forceKn: [1.2, -2.1, 0.4], momentKnm: [2.2, 0.35, 0.1] },
};

function diagram() {
  return `<svg viewBox="0 0 330 258" role="img" aria-label="Vertical in-line pump, suction on positive Y, discharge on negative Y">
    <defs>
      <linearGradient id="vp-metal"><stop stop-color="#185569"/><stop offset=".24" stop-color="#68adbb"/><stop offset=".66" stop-color="#367f95"/><stop offset="1" stop-color="#17475d"/></linearGradient>
      <linearGradient id="vp-pipe" x2="0" y2="1"><stop stop-color="#617f92"/><stop offset=".26" stop-color="#e2edf1"/><stop offset=".7" stop-color="#9ab0bf"/><stop offset="1" stop-color="#486274"/></linearGradient>
      <pattern id="vp-grid" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0V16" fill="none" stroke="#dce8ec"/></pattern>
    </defs>
    <rect width="330" height="258" fill="url(#vp-grid)"/>
    <g stroke="#32556b" stroke-width="1.2">
    <rect x="19" y="170" width="292" height="38" fill="url(#vp-pipe)"/>
    <g fill="url(#vp-metal)">
    <rect x="122" y="25" width="86" height="83" rx="11"/>
    <rect x="117" y="38" width="96" height="10" rx="3"/>
    <rect x="117" y="96" width="96" height="12" rx="2"/>
    <rect x="130" y="108" width="70" height="42"/>
    <rect x="110" y="140" width="110" height="13" rx="2"/>
    <path d="M78 166H98L117 153H213L232 166H252V212H226Q207 237 165 237Q123 237 104 212H78Z"/>
    </g>
    <g fill="url(#vp-pipe)"><rect x="143" y="112" width="44" height="25" rx="3"/><rect x="158" y="112" width="14" height="25"/>
    ${[58, 71, 248, 261].map((x) => `<rect x="${x}" y="156" width="11" height="66" rx="2"/>`).join("")}</g>
    <g fill="#294d61">${[54, 245].map((x) => `<rect x="${x}" y="162" width="32" height="5"/><rect x="${x}" y="212" width="32" height="5"/>`).join("")}</g>
    <g stroke="#204f65" stroke-width="3">${Array.from({ length: 11 }, (_, i) => `<path d="M${130 + i * 7} 51v41"/>`).join("")}</g>
    <ellipse cx="165" cy="191" rx="40" ry="34" fill="#33758a"/>
    <ellipse cx="165" cy="191" rx="31" ry="26" fill="url(#vp-metal)"/>
    <path d="M165 10V245M8 189H322" stroke="#375970" stroke-dasharray="5 4" fill="none"/>
    </g>
    <g font-size="11" font-weight="600" fill="#244b61"><text x="172" y="17">+Z</text><text x="11" y="130">Discharge</text><text x="319" y="130" text-anchor="end">Suction</text>
    <text x="11" y="146">−Y</text><text x="319" y="146" text-anchor="end">+Y</text></g>
    <path d="M18 189h33m227 0h34" stroke="#0b5367" stroke-width="2"/><path d="M18 189l8 -5v10zM312 189l-8 -5v10z" fill="#0b5367"/>
  </svg>`;
}

export function reviewPair(input: typeof verticalExample): Review {
  const reply = JSON.parse(execute_command_json(JSON.stringify({ command: "reviewVerticalPump", input })));
  if (reply.status !== "ok") throw Error(reply.message);
  return reply.data;
}

export function resultHtml(data: Review) {
  const fmt = (v: number) => v.toFixed(3);
  const atLimit = (v: number, limit: number) => {
    const rounded = fmt(v);
    if (Number(rounded) !== limit || v === limit) return rounded;
    return (v < limit ? "&lt; " : "&gt; ") + rounded;
  };
  // The engine also returns stresses inside the component limits. Only show
  // the F.2 scale when that route actually governs this pair.
  const useStress = data.route === "purchaserReview" || data.route === "abovePrincipalLimit";
  const cards = [data.suction, data.discharge]
    .map((n, i) => {
      const s = useStress ? n.stress : undefined;
      const index = n.componentRatios.indexOf(n.maxTable5Ratio);
      const ratio = n.maxTable5Ratio / data.tableMultiplier;
      const demand = s ? s.principalMpa / 41 : ratio;
      return `<article><b>${ports[i]} · DN ${n.dn}</b>
      <div class="vp-number">${s ? atLimit(s.principalMpa, 41) + " <small>MPa / 41</small>" : atLimit(ratio, 1) + " <small>/ 1.000</small>"}</div>
      <div class="vp-track"><span class="${(s ? !s.belowLimit : ratio > 1) ? "vp-over" : ""}" style="width:${Math.min(100, 80 * demand)}%"></span></div>
      <div>Axial · ${fmt(n.axialTensionKn)} kN · ${n.axialTensionKn < 0 ? "compression" : n.axialTensionKn > 0 ? "tension" : "zero"}</div>
      <div>Peak in pump axes · ${labels[index]} · ${fmt(n.maxTable5Ratio)} × T5 (DN ${n.table5Dn})</div>
      ${
        s
          ? `<div>Longitudinal ${fmt(s.longitudinalMpa)} · Shear ${fmt(s.shearMpa)} MPa</div>
      <div>Sch 40 · OD ${+s.odMm.toFixed(3)} · ID ${+s.idMm.toFixed(3)} mm</div>`
          : ""
      }
    </article>`;
    })
    .join("");
  const over = data.route.startsWith("above");
  return `<div class="vp-outcome ${over ? "vp-high" : ""}">${messages[data.route]}</div>
    <div class="vp-label">${useStress ? "Principal stress · F.2" : "Component utilization"} · Side limit ${data.tableMultiplier}× Table 5</div>
    <div class="vp-cards">${cards}</div>`;
}

export function openVerticalPump(download: (name: string, content: string, mime: string) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "vertical-review";
  dialog.setAttribute("aria-label", "Vertical in-line pump review");
  dialog.innerHTML = `<header><div><strong>Vertical in-line pump</strong><small>API 610 · 12th edition · §6.5 / Annex F.2</small></div>
    <button type="button" aria-label="Close vertical review">×</button></header>
    <form><div class="vp-setup">
      <label>Family<select name="family" required><option value="">Choose…</option><option>OH3</option><option>OH6</option></select></label>
      <label>Support arrangement<select name="mounting" required><option value="">Choose…</option>
      <option value="anchored">Foundation anchored</option><option value="unanchored">Unanchored supports</option><option value="pipingOnly">Attached piping only</option></select></label>
      <label>Suction azimuth (°)<input type="number" name="azimuth" min="0" step="any" required></label>
      <label class="vp-steel"><input type="checkbox" name="steel" required> Steel / alloy steel</label>
    </div>
    <div class="vp-content"><aside>${diagram()}<p>Pump axes · +Y points toward suction. Enter its azimuth from plant +X toward +Y, 0° to &lt;360°.</p>
    <p>Opposing horizontal side nozzles only. Axial force is positive in tension.</p></aside>
    <section><div class="vp-label">Simultaneous loads on pump · Plant axes · kN and kN·m</div>
    <div class="vp-inputs"><span>Port</span><span>DN</span>${labels.map((x) => `<span>${x}</span>`).join("")}
    ${ports.map((port) => `<b>${port}</b>${["DN", ...labels].map((x) => `<input required type="number" step="${x === "DN" ? "1" : "any"}" ${x === "DN" ? 'min="1" max="400"' : ""} aria-label="${port} ${x}" name="${port}${x}">`).join("")}`).join("")}</div>
    <div class="vp-actions"><button type="button" class="vp-example">Load example</button><button type="submit">Calculate</button>
    <button type="button" class="vp-export" hidden>Export JSON</button><span></span></div>
    <div class="vp-results" aria-live="polite"></div></section></div></form>
    <footer>Standalone load pair · No network approval. Confirm support assumptions and all load cases. F.2 applies above 2× Table 5 for piping-only support and requires purchaser approval.</footer>`;
  const form = dialog.querySelector("form")!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const out = dialog.querySelector<HTMLElement>(".vp-results")!;
  const badge = dialog.querySelector<HTMLElement>(".vp-actions span")!;
  const save = dialog.querySelector<HTMLButtonElement>(".vp-export")!;
  let example = false;
  const reset = () => {
    save.hidden = true;
    save.onclick = null;
    out.textContent = "Enter the two nozzle loads or load an illustrative example.";
    badge.textContent = example ? "Example loads" : "";
  };
  form.oninput = () => {
    if (example) badge.textContent = "Edited example";
    save.hidden = true;
    save.onclick = null;
    out.textContent = "Inputs changed. Recalculate the pair.";
  };
  const port = (name: string) => {
    const a = labels.map((x) => field(name + x).valueAsNumber);
    return { dn: field(name + "DN").valueAsNumber, forceKn: a.slice(0, 3), momentKnm: a.slice(3) };
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const input = {
      family: field("family").value,
      mounting: field("mounting").value,
      steelCasing: field("steel").checked,
      suctionAzimuthDeg: field("azimuth").valueAsNumber,
      suction: port("Suction"),
      discharge: port("Discharge"),
    };
    try {
      const review = reviewPair(input);
      out.innerHTML = resultHtml(review);
      save.hidden = false;
      save.onclick = () =>
        download(
          "vertical-pump.json",
          JSON.stringify({ exampleDerived: example, input, review }, null, 2),
          "application/json",
        );
    } catch (error) {
      out.textContent = String(error);
      save.hidden = true;
      save.onclick = null;
    }
  };
  dialog.querySelector<HTMLButtonElement>(".vp-example")!.onclick = () => {
    const x = verticalExample;
    field("family").value = x.family;
    field("mounting").value = x.mounting;
    field("azimuth").value = String(x.suctionAzimuthDeg);
    field("steel").checked = true;
    [x.suction, x.discharge].forEach((n, i) => {
      field(ports[i] + "DN").value = String(n.dn);
      [...n.forceKn, ...n.momentKnm].forEach((v, j) => (field(ports[i] + labels[j]).value = String(v)));
    });
    example = true;
    reset();
    form.requestSubmit();
  };
  dialog.querySelector("header button")!.addEventListener("click", () => dialog.close());
  dialog.onclose = () => dialog.remove();
  reset();
  document.body.append(dialog);
  dialog.showModal();
}
