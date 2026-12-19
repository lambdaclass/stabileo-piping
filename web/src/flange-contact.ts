import { execute_command_json } from "./wasm/piping_wasm.js";
import { peak, state, type Row, type Site } from "./flange-data.ts";
import { jointProfile } from "./flange-profile.ts";
import { textCell } from "./revision-quantities.ts";
import "./flange-contact.css";

type Result = {
  input: Record<string, number | number[]>;
  studLoadsKn: number[];
  compressionMpa: number[][];
  openAreaFraction: number;
  pressureThrustKn: number;
  initialCompressionMpa: number;
  gasketForceKn: number;
  centerOpeningMm: number;
  refinement: {
    maxStudDifferenceKn: number;
    openAreaDifferencePp: number;
    peakPressureDifferenceMpa: number;
  };
};
const fields = {
  studCount: "Stud count",
  boltCircleMm: "Bolt circle · mm",
  gasketIdMm: "Seal ID · mm",
  gasketOdMm: "Seal OD · mm",
  preloadKn: "Retained preload · kN per stud",
  studStiffnessKnMm: "Stud stiffness · kN/mm each",
  gasketStiffnessMpaMm: "Seal stiffness · MPa/mm",
};
const tau = 2 * Math.PI;
const point = (r: number, a: number) => [r * Math.cos(a), -r * Math.sin(a)];
const fmt = (x: number) => (x !== 0 && Math.abs(x) < 0.005 ? x.toExponential(1) : x.toFixed(2));
const diff = (x: number) => (x < 1e-8 ? "< 1e-8" : x.toPrecision(3));
const palette = [
  [57, 101, 191],
  [20, 178, 195],
  [107, 222, 184],
  [255, 214, 107],
  [253, 129, 68],
];
function color(v: number, min: number, max: number) {
  if (v === 0) return "#fe6886";
  const pos = max - min < 1e-8 ? 2 : (4 * (v - min)) / (max - min);
  const i = Math.min(3, Math.floor(pos));
  return (
    "rgb(" + palette[i].map((x, j) => Math.round(x + (palette[i + 1][j] - x) * (pos - i))).join(",") + ")"
  );
}
function sector(w: number, r: number, t: number, u: number) {
  return `M${point(w, t)} A${w} ${w} 0 0 0 ${point(w, u)} L${point(r, u)} A${r} ${r} 0 0 1 ${point(r, t)}Z`;
}
function draw(stage: HTMLElement, result: Result) {
  const bolts = result.studLoadsKn,
    cells = result.compressionMpa,
    pressures = cells.flat();
  const lo = Math.min(...pressures),
    hi = Math.max(...pressures),
    min = Math.min(...bolts),
    max = Math.max(...bolts);
  const circle = Number(result.input.boltCircleMm),
    id = Number(result.input.gasketIdMm),
    od = Number(result.input.gasketOdMm);
  const R = 188;
  const radius = (b: number) => (R * Math.sqrt(id * id + ((od * od - id * id) * b) / cells.length)) / circle;
  const legend = (title: string, l: number, h: number, unit: string) =>
    `<div><b>${title} · ${unit}</b><span>${fmt(l)}</span><i style="${h - l < 1e-8 ? "background:" + color(l, l, h) : ""}"></i><span>${fmt(h)}</span></div>`;
  let shapes = `<circle r="216" fill="#192f43" stroke="#49677f"/><circle r="${R}" fill="none" stroke="#648092" stroke-dasharray="4 5"/>
 <circle r="${radius(0)}" fill="#0e2030"/><path d="M-226 0H226 M0 -226V226" stroke="#547087" stroke-dasharray="9 5 2 5"/>
 <text x="264" y="5">+Y</text><text y="-258">+Z</text>
 <g class="fc-x" aria-label="Local +X points toward the viewer"><circle cx="-258" cy="-254" r="7" fill="none" stroke="#aac9dc"/><circle cx="-258" cy="-254" r="2.5"/><text x="-232" y="-250">+X</text></g>`;
  cells.forEach((row, b) =>
    row.forEach((p, i) => {
      const fill = color(p, lo, hi);
      shapes += `<path data-band="${b}" data-sector="${i}" fill="${fill}" stroke="${fill}" stroke-width=".65" d="${sector(radius(b), radius(b + 1), (i * tau) / row.length, ((i + 1) * tau) / row.length)}"/>`;
    }),
  );
  const size = Math.max(3, Math.min(16, (R * 2.65) / bolts.length, (R - radius(cells.length)) * 0.88));
  bolts.forEach((f, i) => {
    const a = (tau * (i + 0.5)) / bolts.length;
    const [x, y] = point(R, a),
      [tx, ty] = point(239, a);
    shapes += `<g data-bolt="${i}"><circle cx="${x}" cy="${y}" r="${size}" fill="${color(f, min, max)}" stroke="#0d1b2b" stroke-width="2"/>`;
    if (size > 9) shapes += `<text x="${x}" y="${y + 4}" class="fc-index">${i + 1}</text>`;
    if (bolts.length <= 16) shapes += `<text x="${tx}" y="${ty + 4}" class="fc-value">${fmt(f)}</text>`;
    shapes += "</g>";
  });
  stage.innerHTML = `<div class="fc-map-tools"><button class="fc-mesh" aria-pressed="false">Show grid</button><div class="fc-pick"></div></div>
 <svg viewBox="-284 -280 568 548" aria-label="Gasket pressure and stud forces" role="img">${shapes}</svg>
 <div class="fc-scale">${legend("Stud tension", min, max, "kN")}${legend("Sampled pressure", lo, hi, "MPa")}</div>`;
  const svg = stage.querySelector("svg")!;
  const grid = stage.querySelector<HTMLButtonElement>(".fc-mesh")!;
  grid.onclick = () => {
    const on = svg.classList.toggle("fc-gridded");
    grid.setAttribute("aria-pressed", String(on));
    grid.textContent = on ? "Hide grid" : "Show grid";
  };
  const pick = stage.querySelector<HTMLElement>(".fc-pick")!;
  if (lo === 0 || min === 0)
    stage
      .querySelector(".fc-scale")!
      .insertAdjacentHTML("beforeend", '<span class="fc-zero">Zero load</span>');
  const readout = document.createElementNS(svg.namespaceURI, "g");
  const read = (label: string, value: string, detail: string) => {
    if (radius(0) < 84) {
      pick.textContent = [label, value, detail].join(" · ");
      return;
    }
    readout.innerHTML = `<circle r="79" fill="#0e2030"/><text y="-27">${label}</text><text y="8" class="fc-big">${value}</text><text y="35">${detail}</text>`;
  };
  svg.append(readout);
  function select(el: Element) {
    const item = el.closest<SVGElement>("[data-bolt],[data-band]");
    if (!item) return;
    svg.querySelector(".fc-active")?.classList.remove("fc-active");
    item.classList.add("fc-active");
    if (item.dataset.bolt != null) {
      const i = Number(item.dataset.bolt);
      read("STUD " + (i + 1), fmt(bolts[i]) + " kN", fmt((360 * (i + 0.5)) / bolts.length) + "°");
    } else {
      const b = Number(item.dataset.band),
        i = Number(item.dataset.sector);
      read("BAND " + (b + 1), fmt(cells[b][i]) + " MPa", fmt((360 * (i + 0.5)) / cells[b].length) + "°");
    }
  }
  select(svg.querySelector('[data-bolt="' + bolts.indexOf(max) + '"]')!);
  svg.onpointerover = (e) => select(e.target as Element);
  svg.onclick = (e) => select(e.target as Element);
}

export function contactDialog(download: (name: string, text: string, mime: string) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "fc";
  dialog.setAttribute("aria-label", "Flange contact study");
  document.body.append(dialog);
  dialog.innerHTML = `<div class="fc-top"><strong>Contact map</strong><span></span><em>Diagnostic only</em><button aria-label="Close contact map">×</button></div>
 <div class="fc-grid"><div class="fc-main">
 <div class="fc-summary"></div><div class="fc-chart"></div><div class="fc-bottom"></div></div>
 <div class="fc-side">
 <h3>Load case</h3><select aria-label="Contact load case"></select><div class="fc-load"></div><div class="fc-axes"></div>
 <div class="fc-controls"><h3>Joint inputs</h3><button class="fc-demo">Use example</button></div>
 <form><div class="fc-fields">${Object.entries(fields)
   .map(
     ([name, label]) =>
       `<label>${label}<input name="${name}" type="number" required min="0" step="${name === "studCount" ? "1" : "any"}"></label>`,
   )
   .join("")}</div>
 <div class="fc-hint"></div>
 <button class="fc-solve">Calculate distribution</button></form>
 <div class="fc-files"><button>Export CSV</button><button>Save JSON</button></div>
 <p>Rigid faces · Equal retained preload · Compression-only seal. No flange flexibility or leakage prediction. Inputs stay in this study.</p>
 </div></div>`;
  const get = <T extends HTMLElement = HTMLElement>(s: string) => dialog.querySelector<T>(s)!;
  const form = get<HTMLFormElement>("form"),
    selector = get<HTMLSelectElement>("select");
  const chart = get(".fc-chart"),
    summary = get(".fc-summary"),
    bottom = get(".fc-bottom"),
    files = get(".fc-files");
  const inputs = Array.from(form.querySelectorAll("input"));
  get(".fc-top button").onclick = () => dialog.close();
  function reset(message: string) {
    summary.replaceChildren();
    bottom.replaceChildren();
    files.hidden = true;
    chart.textContent = message;
    for (const btn of files.querySelectorAll("button")) btn.onclick = null;
  }
  return {
    dispose: () => dialog.remove(),
    clear: () => {
      if (dialog.open) dialog.close();
      reset("");
    },
    open(site: Site, row: Row, fingerprint: string) {
      const { flangeClass, gasketDiameterMm: g } = row.spec;
      const d = jointProfile(site.dn, flangeClass, site.schematic);
      const highest = peak(row);
      const cut = `E${site.edgeId} / N${site.nodeId} · DN ${d.dn} · CL ${d.rating} · G ${g} mm`;
      get(".fc-top span").textContent = cut;
      selector.replaceChildren(
        new Option("Preload only", "-1"),
        ...row.cases.map((c, i) => new Option(state(c) + (c === highest ? " · Screen peak" : ""), String(i))),
      );
      selector.value = String(row.cases.findIndex((c) => c === highest));
      let example = false;
      get(".fc-top em").textContent = "Diagnostic only";
      const setup = (values: (number | string)[]) =>
        inputs.forEach((el, i) => (el.value = String(values[i] ?? "")));
      setup(d.reference ? [d.count, d.circle] : []);
      const selected = () => row.cases[Number(selector.value)];
      const caseLoad = () => {
        const c = selected();
        const axes = (c ?? highest)?.localAxesYz;
        get(".fc-axes").textContent = axes
          ? "Local axes in plant XYZ\n" +
            axes
              .map((v, i) => (i ? "+Z" : "+Y") + "  [" + v.map((x) => Number(x.toFixed(4))).join(", ") + "]")
              .join("\n")
          : "";
        if (c && !c.localBendingKnm) {
          get(".fc-load").textContent = "Local moments unavailable";
          return;
        }
        const [my, mz] = c?.localBendingKnm ?? [0, 0];
        const n = c?.axialKn ?? 0,
          p = c?.pressureKpa ?? 0;
        get(".fc-load").textContent =
          `P ${fmt(p / 100)} bar g · N ${fmt(n)} kN\nMy ${fmt(my)} · Mz ${fmt(mz)} kN·m`;
        return { localBendingKnm: [my, mz], axialKn: n, pressureKpa: p };
      };
      caseLoad();
      const hint = get(".fc-hint");
      const start = "Enter joint inputs or try the illustrative example.";
      hint.textContent = d.reference
        ? "Confirm the reference count and bolt circle."
        : "Specify the actual bolt pattern.";
      reset(start);
      const solve = () => {
        reset("");
        if (!form.checkValidity()) {
          const invalid = inputs.find((el) => (el.value || el.validity.badInput) && !el.validity.valid);
          reset(invalid ? invalid.parentElement!.textContent + " · " + invalid.validationMessage : start);
          invalid?.reportValidity();
          return;
        }
        const load = caseLoad();
        if (!load) {
          reset("Local moments unavailable for this case.");
          return;
        }
        const input = {
          ...Object.fromEntries(inputs.map((i) => [i.name, i.valueAsNumber])),
          gasketDiameterMm: g,
          ...load,
        };
        try {
          const response = JSON.parse(
            execute_command_json(JSON.stringify({ command: "reviewFlangeContact", input })),
          );
          if (response.status !== "ok") throw Error(response.message);
          const r: Result = response.data;
          draw(chart, r);
          const m = r.refinement;
          const values = r.compressionMpa.flat();
          const metric = (label: string, v: string) => `<div><span>${label}</span><b>${v}</b></div>`;
          summary.innerHTML =
            metric("Peak stud", fmt(Math.max(...r.studLoadsKn)) + " kN") +
            metric("Sampled minimum", fmt(Math.min(...values)) + " MPa") +
            metric("Open area", fmt(100 * r.openAreaFraction) + " %") +
            metric("Pressure thrust", fmt(r.pressureThrustKn) + " kN");
          bottom.innerHTML = `<b>6 × 120 → 12 × 240</b> · Max |Δ stud| ${diff(m.maxStudDifferenceKn)} kN · Sampled peak Δ ${diff(m.peakPressureDifferenceMpa)} MPa · Open area Δ ${diff(m.openAreaDifferencePp)} pp`;
          files.hidden = false;
          const [csv, json] = files.querySelectorAll("button");
          const label = selector.selectedOptions[0].textContent!;
          const reading = selected() ?? null;
          const localAxesYz = (reading ?? highest)?.localAxesYz;
          json.onclick = () =>
            download(
              "flange-contact.json",
              JSON.stringify(
                {
                  cut,
                  spec: row.spec,
                  networkFingerprint: fingerprint,
                  example,
                  loadCase: label,
                  reading,
                  localAxesYz,
                  result: r,
                },
                null,
                2,
              ),
              "application/json",
            );
          csv.onclick = () => {
            const prefix = [
              textCell(cut),
              textCell(label),
              example,
              textCell(fingerprint),
              ...Object.values(input).flat(),
              ...(localAxesYz?.flat() ?? Array(6).fill("")),
            ].join(",");
            const lines = [
              "cut,case,example,network," +
                Object.keys(fields).join(",") +
                ",G_mm,My_kNm,Mz_kNm,N_kN,P_kPa,ey_x,ey_y,ey_z,ez_x,ez_y,ez_z,kind,index,band,angle_deg,load_kN,compression_MPa",
            ];
            r.studLoadsKn.forEach((f, i) =>
              lines.push(prefix + `,stud,${i + 1},,${(360 * (i + 0.5)) / r.studLoadsKn.length},${f},`),
            );
            r.compressionMpa.forEach((band, b) =>
              band.forEach((p, i) =>
                lines.push(prefix + `,seal,${i + 1},${b + 1},${(360 * (i + 0.5)) / band.length},,${p}`),
              ),
            );
            download("flange-contact.csv", lines.join("\r\n") + "\r\n", "text/csv");
          };
        } catch (e) {
          reset(String(e));
        }
      };
      selector.onchange = () => {
        caseLoad();
        solve();
      };
      form.oninput = () => reset("Inputs changed. Recalculate to update the map.");
      form.onsubmit = (e) => {
        e.preventDefault();
        solve();
      };
      get(".fc-demo").onclick = () => {
        const circle = d.reference ? d.circle : +(g * 1.45).toPrecision(9);
        const outer = Math.min(+(g * 1.1).toPrecision(9), g + (circle - g) / 2);
        if (!(g < outer && outer < circle && Number.isFinite(circle))) {
          hint.textContent = "Example unavailable. Check G and enter a bolt circle larger than the seal OD.";
          return;
        }
        setup([d.reference ? d.count : 12, circle, +(g * 0.9).toPrecision(9), outer, 35, 300, 150]);
        example = true;
        get(".fc-top em").textContent = "Example inputs · Diagnostic only";
        hint.textContent = "Illustrative inputs · Reopen to start a project study.";
        solve();
      };
      dialog.showModal();
    },
  };
}
