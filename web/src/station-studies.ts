import { seismicBases } from "./seismic-bases.ts";
import { onFileReselection } from "./file-selection.ts";
import type { StationDynamic } from "./station-dynamic.ts";
import type { StiffnessReview } from "./station-stiffness.ts";
import "./station-studies.css";

const names = {
  thermal: "Thermal cycles",
  moving: "Moving cycles",
  lateral: "Wind & inertia",
  flex: "Support stiffness",
  seismic: "Seismic spectrum",
};
type Kind = keyof typeof names;
type Thermal = {
  schema: "hx201-thermal-path/1";
  path: { stepsPerLeg: number; cycles: number };
  steps: { supports: { node: number; actionKn: number[] }[] }[];
  events: { node: number; cycle: number; leg: string; event: string; step: number }[];
  memory: {
    firstReturn: { node: number; differenceKn: number }[];
    residualShiftM: number;
    lastCycleKn: number;
  };
  refinement: { maxDifferenceKn: number };
};
type Moving = Pick<Thermal, "path" | "steps" | "events"> & {
  schema: "hx201-thermal-feedback/1";
  summary: {
    coldReturnChange: { node: number; differenceKn: number };
    peakSeatMotion: { magnitudeM: number; node: number };
    hotSeatEffect: { node: number; differenceKn: number } | null;
    checksPassed: number;
  };
  sensitivity: { stepHalving: { stateChanged: boolean; maxForceChangeKn: number } };
  checks: { id: string; value: number; unit: string; limit: number }[];
  seatEffectWithheld?: string;
};
type Lateral = {
  format: "hx201-lateral-contact/1";
  cases: ({ id: string } & (
    | { solved: false; reason: string }
    | {
        solved: true;
        openNodes: number[];
        reseated: number[];
        guideYKn: number;
        largestChange: { kn: number; node: number };
        appliedKn: number[];
      }
  ))[];
};
type Flex = {
  schema: "hx201-flexible-bases/1";
  evidence: StiffnessReview;
  extrapolations: { node: number; case: string; component: string; load: number }[];
  cases: {
    id: string;
    supports: { node: number; actionKn: number[] }[];
    openNodes: number[];
    convergence: { iterations: number };
  }[];
  groupTotalsKn: Record<string, { steel: number[] }>;
};
type Report = (Thermal | Moving | Lateral | Flex | StationDynamic) & {
  warnings: string[];
  limitations?: string[];
};
const f = (n: number, d = 3) => Number(n.toFixed(d)).toFixed(d);
const ids = (ns: number[]) => ns.map((n) => "N" + n).join(", ") || "—";
export function el<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = "") {
  const e = document.createElement(tag);
  e.textContent = text;
  parent.append(e);
  return e;
}
export function table(root: HTMLElement, headers: string[], rows: (string | number)[][]) {
  const t = el(el(root, "div"), "table");
  t.parentElement!.className = "hx-scroll";
  const h = t.createTHead().insertRow();
  headers.forEach((v) => el(h, "th", v));
  const body = t.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const v of row) tr.insertCell().textContent = String(v);
  }
}
export function stats(root: HTMLElement, values: Record<string, string>) {
  const strip = el(root, "div");
  strip.className = "hx-stats";
  for (const [key, v] of Object.entries(values)) el(el(strip, "div", key), "strong", v);
}

function thermal(root: HTMLElement, r: Thermal | Moving) {
  const moving = r.schema === "hx201-thermal-feedback/1";
  const top = moving ? r.summary.coldReturnChange : r.memory.firstReturn[0],
    leg = r.path.stepsPerLeg;
  if (moving) {
    const { peakSeatMotion: p, hotSeatEffect: h } = r.summary;
    stats(root, {
      ["First cold return · N" + top.node]: f(top.differenceKn) + " kN",
      ["Peak seat travel · N" + p.node]: f(1000 * p.magnitudeM, 2) + " mm",
      ["Hot vs fixed" + (h ? " · N" + h.node : "")]: h ? f(h.differenceKn) + " kN" : "Withheld",
      "Step refinement · peak Δ": f(r.sensitivity.stepHalving.maxForceChangeKn) + " kN",
    });
    if (r.sensitivity.stepHalving.stateChanged)
      el(root, "p", "Contact state changed under finer stepping. Review step sensitivity.");
    if (r.seatEffectWithheld) el(root, "p", r.seatEffectWithheld);
  } else
    stats(root, {
      ["First cold return · N" + top.node]: f(top.differenceKn) + " kN",
      "Peak residual travel": f(r.memory.residualShiftM * 1000, 2) + " mm",
      "Last cycle change": f(r.memory.lastCycleKn) + " kN",
      "Step refinement · peak Δ": f(r.refinement.maxDifferenceKn) + " kN",
    });
  el(root, "h3", "Vertical pipe load · downward positive (kN)");
  const nodes = [31, 17, 30, 48],
    colors = ["#098c88", "#6975d5", "#db7319", "#b84e93"];
  const data = nodes.map((n) => r.steps.map((s) => -s.supports.find((a) => a.node === n)!.actionKn[2]));
  const max = Math.ceil(Math.max(...data.flat()) / 3) * 3,
    min = Math.floor(Math.min(...data.flat()) / 3) * 3;
  const x = (i: number) => 48 + (836 * i) / (r.steps.length - 1),
    y = (v: number) => 30 + (145 * (max - v)) / (max - min);
  const svg = el(root, "div");
  svg.innerHTML =
    '<svg viewBox="0 0 920 202" role="img" aria-label="Vertical support loads at each thermal step. Shading marks heating.">' +
    Array.from(
      { length: r.path.cycles },
      (_, i) =>
        '<rect x="' +
        x(i * leg * 2) +
        '" y="30" width="' +
        (x(leg) - x(0)) +
        '" height="145" fill="#f7b343" opacity=".13"/>',
    ).join("") +
    Array.from({ length: (max - min) / 3 + 1 }, (_, i) => {
      const v = min + 3 * i;
      return (
        '<text x="35" y="' +
        (y(v) + 4) +
        '" text-anchor="end">' +
        v +
        '</text><path d="M48 ' +
        y(v) +
        'h836" stroke="currentColor" opacity="' +
        (v === 0 ? 0.45 : 0.13) +
        '"/>'
      );
    }).join("") +
    Array.from(
      { length: 2 * r.path.cycles + 1 },
      (_, i) =>
        '<text x="' +
        x(leg * i) +
        '" y="195" text-anchor="middle">' +
        (i === 0 ? "Installed" : i % 2 ? "Hot" : "Cold") +
        "</text>",
    ).join("") +
    data
      .map(
        (a, j) =>
          '<g fill="' +
          colors[j] +
          '"><text x="' +
          (48 + 112 * j) +
          '" y="17">● N' +
          nodes[j] +
          (j === 1 ? " · HX inlet" : "") +
          '</text><polyline stroke="' +
          colors[j] +
          '" fill="none" stroke-width="2.5" points="' +
          a.map((v, i) => x(i) + "," + y(v)).join(" ") +
          '"/>' +
          a.map((v, i) => (i % leg ? "" : '<circle cx="' + x(i) + '" cy="' + y(v) + '" r="3"/>')).join("") +
          "</g>",
      )
      .join("") +
    "</svg>";
  el(
    root,
    "p",
    "Shading marks heating. The change at N" +
      top.node +
      " compares all three force components after cooling with installation. The plot shows only the vertical component.",
  );
  table(
    root,
    ["Seat", "Contact change", "Cycle", "Leg", "Step"],
    r.events.map((e) => ["N" + e.node, e.event, e.cycle, e.leg, e.step]),
  );
  if (moving) {
    const checks = el(root, "details");
    el(checks, "summary", r.summary.checksPassed + " numerical checks · motion, friction and balance");
    table(
      checks,
      ["Check", "Residual", "Tolerance", "Unit"],
      r.checks.map((c) => [c.id, c.value.toExponential(2), c.limit.toExponential(1), c.unit]),
    );
  }
}
export function seismic(root: HTMLElement, r: Pick<StationDynamic,"modal"|"cases"|"supports">) {
  const m = r.modal;
  stats(root, {
    "First mode": f(m.fundamentalHz) + " Hz",
    "Pipe mass": f(m.totalMassKg, 0) + " kg",
    ...Object.fromEntries(
      r.cases.map((c) => [
        "Modal mass · " + c.axis,
        f(100 * m.cumulativeMass[c.axis], 1) + "%" + (m.adequate[c.axis] ? "" : " · low"),
      ]),
    ),
  });
  el(root, "h3", "Horizontal response · " + m.modes.length + " modes for mass participation");
  table(
    root,
    ["Axis", "Static shear kN", "Spectral shear kN", "Peak travel mm", "Mode refinement", "Check contact"],
    r.cases.map((c) => [
      c.axis,
      f(c.baseShearKn.static),
      f(c.baseShearKn.amplitude),
      f(c.peakDisplacement.m * 1000, 2) + " · N" + c.peakDisplacement.node,
      c.checks.reactionChangeKn === null ? "Not compared" : c.checks.converged ? "Converged" : "Unresolved",
      ids(c.linearContactQuestioned),
    ]),
  );
  el(
    root,
    "p",
    "The dynamic model holds every seat in both directions. Open, unloaded, uncertain or lifting seats cast doubt on these amplitudes. Peaks are unsigned and cannot be added to OPE.",
  );
  const basis = seismicBases(r);
  el(root, "h3", "Modal solver diagnostics");
  el(root, "p", basis.scope);
  if (basis.review) el(root, "p", basis.review);
  table(root, ["Basis", "Modes", "Solver record"], basis.rows);
  el(root, "h3", "Vertical force amplitude · kN · uncertain contacts first");
  if (!r.cases.every((c) => c.checks.converged && m.adequate[c.axis]))
    el(root, "p", "Unresolved modal refinement or mass participation. Review the exported checks.");
  const review = new Set(r.cases.flatMap((c) => c.linearContactQuestioned));
  const ordered = [...r.supports].sort((a, b) => Number(review.has(b.node)) - Number(review.has(a.node)));
  table(
    root,
    ["Node", "X excitation", "Contact · X", "Y excitation", "Contact · Y"],
    ordered.map((s) => [
      "N" + s.node,
      ...r.cases.flatMap((c) => {
        const q = c.supports.find((a) => a.node === s.node)!;
        return [f(q.amplitude[2]), q.contact ?? (s.type === "anchor" ? "Anchor" : s.type)];
      }),
    ]),
  );
}
function show(root: HTMLElement, r: Report) {
  root.replaceChildren();
  if ("format" in r) {
    if (r.format === "station-dynamic/1") seismic(root, r);
    else {
      el(root, "h3", "Static loads applied with operating conditions · fixed seats");
      table(
        root,
        ["Case", "X / Y applied kN", "Open seats", "Reseated", "Guide Y kN", "Peak force change"],
        r.cases.map((c) =>
          c.solved
            ? [
                c.id,
                c.appliedKn
                  .slice(0, 2)
                  .map((n) => f(n))
                  .join(" / "),
                ids(c.openNodes),
                ids(c.reseated),
                f(c.guideYKn),
                f(c.largestChange.kn) + " kN · N" + c.largestChange.node,
              ]
            : [c.id, "Unsolved", c.reason],
        ),
      );
      el(
        root,
        "p",
        "Each row starts from the same seated condition. Reseating is relative to the zero-lateral operating solve. Load on the steel is excluded.",
      );
    }
  } else if (r.schema === "hx201-thermal-path/1" || r.schema === "hx201-thermal-feedback/1") thermal(root, r);
  else {
    const a = r.evidence;
    stats(root, {
      Evidence: a.synthetic ? "Synthetic" : "Declared measured",
      "Test series": String(a.series.length),
      "Max held-out error": f(100 * Math.max(...a.series.map((s) => s.heldOutError)), 1) + "%",
      "Outside range": String(r.extrapolations.length),
    });
    el(root, "p", a.evidenceId + " · " + a.statement);
    table(
      root,
      ["Spring group", "Translation kN/m", "Rotation kN·m/rad", "Sampled nodes"],
      Object.entries(a.groups).map(([g, v]) => [
        g === "steelBase" ? "Steel bases" : g === "pump" ? "Pumps" : "Exchanger",
        f(v.translation.stiffness, 1),
        f(v.rotation.stiffness, 1),
        ids(v.translation.testedNodes),
      ]),
    );
    el(root, "h3", "Vertical load on supports · kN, positive upward");
    table(
      root,
      ["Flexible group", "N4 · pump", "N5 · pump", "N17 · HX inlet", "All steel seats", "Open", "Iterations"],
      r.cases.map((c) => [
        c.id === "rigid" ? "None" : c.id === "equipment" ? "Equipment" : c.id === "bases" ? "Bases" : "Both",
        ...[4, 5, 17].map((n) => f(c.supports.find((s) => s.node === n)!.actionKn[2])),
        f(r.groupTotalsKn[c.id].steel[2]),
        ids(c.openNodes),
        c.convergence.iterations,
      ]),
    );
    el(
      root,
      "p",
      "A single spring represents each group in all three axes. " +
        a.groups.steelBase.translation.untestedNodes.length +
        " steel bases have no direct sample. Source reports have not been authenticated.",
    );
    if (r.extrapolations.length)
      table(
        root,
        ["Case", "Node", "Axis", "Outside range · kN or kN·m"],
        r.extrapolations.map((v) => [v.case, "N" + v.node, v.component, f(v.load)]),
      );
  }
  const notes = [...(r.limitations ?? []), ...r.warnings],
    more = el(root, "details");
  el(more, "summary", "Assumptions and warnings (" + notes.length + ")");
  const list = el(more, "ul");
  notes.forEach((n) => el(list, "li", n));
}

export function openStationStudies(
  valid: () => boolean,
  download: (name: string, text: string, mime: string) => void,
) {
  const d = document.createElement("dialog");
  d.id = "hx-studies";
  d.className = "modal-card";
  d.setAttribute("aria-labelledby", "hx-title");
  d.innerHTML = `<header class="modal-head"><h2 id="hx-title">HX-201 · Station studies</h2><button class="icon-close" aria-label="Close studies">×</button></header>
 <div class="modal-body"><nav aria-label="Station study"></nav><p class="hx-note"></p><form></form><output role="status"></output><div role="alert"></div><section></section></div>
 <footer class="modal-foot"><span><b>On hold</b> · Synthetic station · No design approval</span><button class="btn" data-save hidden>Export JSON</button><button class="btn btn-primary" data-run>Run study</button></footer>`;
  const get = <T extends HTMLElement = HTMLElement>(s: string) => d.querySelector<T>(s)!;
  const form = get<HTMLFormElement>("form"),
    out = get("section"),
    run = get<HTMLButtonElement>("[data-run]"),
    save = get("[data-save]"),
    progress = get("output"),
    error = get("[role=alert]");
  const cache = new Map<Kind, { fields: ChildNode[]; report?: Report }>();
  function lockTabs(busy: boolean) {
    d.querySelectorAll<HTMLButtonElement>("nav button").forEach((b) => (b.disabled = busy));
  }
  let kind: Kind = "thermal",
    worker: Worker | undefined,
    report: Report | undefined,
    revision = 0;
  function reset() {
    revision++;
    lockTabs(false);
    worker?.terminate();
    worker = undefined;
    report = undefined;
    out.replaceChildren();
    save.hidden = true;
    run.textContent = "Run study";
    progress.textContent = error.textContent = "";
  }
  const descriptions = {
    moving:
      "20 moving seats · The pipe and linear steel frame move together. Hot vs fixed uses a matching rigid-seat run with the same friction law. P-Δ is checked separately.",
    thermal:
      "Fixed seats · Heat from 21 to 150 °C and cool back to installation temperature. Carry friction and lift-off through every step.",
    lateral:
      "Fixed seats · Solve wind and equivalent static inertia separately along ±X and ±Y. The pipe can slide, lift and reseat.",
    flex: "Moving seats · Compare rigid connections, flexible equipment, flexible foundations and both together. The built-in load tests are synthetic. Select a local JSON file to replace them.",
    seismic:
      "Linear pipe supports · Illustrative horizontal spectrum with 5% damping, 0.10 g rigid acceleration and a 0.25 g plateau. X and Y are separate. No vertical excitation.",
  };
  function select(k: Kind) {
    if (form.childNodes.length || report) cache.set(kind, { fields: Array.from(form.childNodes), report });
    reset();
    kind = k;
    if (!valid()) {
      cache.clear();
      error.textContent = "Station changed. Reload the proposed seats example.";
      run.disabled = true;
      return;
    }
    d.querySelectorAll("nav button").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.textContent === names[k])),
    );
    get(".hx-note").textContent = descriptions[k];
    const saved = cache.get(k);
    if (saved) {
      cache.delete(k);
      form.replaceChildren(...saved.fields);
      report = saved.report;
      if (report) {
        show(out, report);
        save.hidden = false;
        run.textContent = "Run again";
      }
      return;
    }
    form.innerHTML =
      k === "thermal" || k === "moving"
        ? '<label>Cycles <input type="number" name="cycles" value="2" min="2" max="4" required></label><label>Steps per leg <input type="number" name="stepsPerLeg" value="8" min="4" max="32" step="2" required></label>'
        : k === "lateral"
          ? '<label>Wind m/s <input type="number" name="windSpeedMS" value="30" min="0.01" step="any" required></label><label>Acceleration g <input type="number" name="accelerationG" value="0.1" min="0.001" step="any" required></label>'
          : k === "flex"
            ? '<label>Load tests <input type="file" accept=".json"></label><button type="button" class="btn" data-template>Example JSON</button>'
            : "";
    if (k === "flex") {
      onFileReselection(get<HTMLInputElement>('input[type="file"]'), () => {
        reset();
        progress.textContent = "Load tests changed. Run the study again.";
      });
      get("[data-template]").onclick = async () => {
        const { default: sample } = await import("../../docs/examples/industrial-station.stiffness.json");
        if (d.open && kind === "flex")
          download("HX-201-synthetic-stiffness.json", JSON.stringify(sample, null, 2), "application/json");
      };
    }
  }
  for (const k of Object.keys(names) as Kind[]) el(get("nav"), "button", names[k]).onclick = () => select(k);
  select(kind);
  form.oninput = reset;
  form.onchange = reset;
  form.onsubmit = (e) => e.preventDefault();
  const stale = () => {
    cache.clear();
    reset();
    error.textContent = "Station changed. Reload the proposed seats example.";
  };
  run.onclick = async () => {
    if (worker) {
      reset();
      progress.textContent = "Study cancelled.";
      return;
    }
    if (!valid()) return stale();
    if (!form.reportValidity()) return;
    reset();
    const rev = revision;
    try {
      const file = form.querySelector<HTMLInputElement>("[type=file]")?.files?.[0];
      if (file && file.size > 4 * 1024 * 1024) throw Error("Load tests must be under 4 MiB.");
      const evidence = file ? JSON.parse(await file.text()) : undefined;
      if (rev !== revision) return;
      if (file && !evidence) throw Error("Expected a stiffness evidence object.");
      const settings = Object.fromEntries(
        Array.from(form.querySelectorAll("input[type=number]"), (i) => [
          (i as HTMLInputElement).name,
          (i as HTMLInputElement).valueAsNumber,
        ]),
      );
      const w = new Worker(new URL("./station-studies.worker.mjs", import.meta.url), { type: "module" });
      worker = w;
      lockTabs(true);
      run.textContent = "Cancel study";
      progress.textContent = "Solving " + names[kind].toLowerCase() + " locally…";
      const fail = (message: string) => {
        if (worker === w) {
          reset();
          error.textContent = message;
        }
      };
      w.onerror = (e) => fail(e.message || "Study worker failed.");
      w.onmessage = ({ data }) => {
        if (worker !== w) return;
        if (!valid()) return stale();
        if (data.progress) {
          progress.textContent = data.progress;
          return;
        }
        if (data.error) return fail(data.error);
        try {
          show(out, data.report);
          report = data.report;
          lockTabs(false);
          save.hidden = false;
          run.textContent = "Run again";
          progress.textContent = "";
          w.terminate();
          worker = undefined;
        } catch (e) {
          fail(String(e));
        }
      };
      w.postMessage({ kind, settings, evidence });
    } catch (e) {
      if (rev === revision) {
        reset();
        error.textContent = String(e);
      }
    }
  };
  save.onclick = () => {
    if (!valid()) return stale();
    if (report) download("HX-201-" + kind + ".json", JSON.stringify(report, null, 2), "application/json");
  };
  get(".icon-close").onclick = () => d.close();
  d.onclose = () => {
    cache.clear();
    reset();
    d.remove();
  };
  document.body.append(d);
  d.showModal();
}
