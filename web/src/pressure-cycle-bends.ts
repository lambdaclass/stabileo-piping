import type { PipingNetwork } from "./types.ts";
import type { PressureCycle } from "./pressure-cycle.ts";

type BendOpening = {nodeId: number; microRadPerMpa: number};
type Study = NonNullable<PressureCycle["bendOpeningStudy"]>;

/** Session-only inputs. The compiler decides which declared corners actually have an arc. */
export class BendOpeningInputs {
  readonly toggle = document.createElement("label");
  readonly fields = document.createElement("fieldset");
  private enabled = document.createElement("input");
  private candidates = new Map<number, HTMLInputElement>();

  constructor(invalidate: () => void) {
    this.enabled.type = "checkbox";
    this.toggle.append(this.enabled, "Bend rotation · Experimental");
    this.fields.className = "cycle-bend-inputs";
    this.enabled.onchange = () => { this.fields.hidden = !this.enabled.checked; };
    this.fields.oninput = invalidate;
  }

  reset(network?: PipingNetwork) {
    this.candidates.clear();
    this.fields.replaceChildren();
    const title = document.createElement("legend");
    title.textContent = "Prescribed opening per bend · µrad/MPa of gauge pressure";
    this.fields.append(title);
    if (!network) return;
    const nodes = new Map(network.nodes.map(node => [node.id, node]));
    const degree = new Map<number, number>();
    const equipment = new Set<number>();
    for (const edge of network.edges) {
      for (const id of [edge.from, edge.to]) {
        degree.set(id, (degree.get(id) ?? 0) + 1);
        if (edge.kind.kind !== "pipe") equipment.add(id);
      }
    }
    const data = network.stressData;
    for (const {id, kind, to} of network.edges) {
      const node = nodes.get(to);
      if (kind.kind !== "pipe" || !(Number(kind.bendRadiusM) > 0) || this.candidates.has(to) ||
        degree.get(to) !== 2 || equipment.has(to) || node?.support.kind !== "free" ||
        node.imposedDisplacementM || node.externalLoadKn || data?.snubbers?.[to] ||
        Object.values(data?.cases ?? {}).some(c => c.loads?.[to]) ||
        data?.miterBends?.[id] || data?.sections?.[id]?.bendArc) continue;
      const field = document.createElement("input");
      field.type = "number";
      field.step = "any";
      field.placeholder = "—";
      field.setAttribute("aria-label", `N${to} opening µrad/MPa`);
      const label = document.createElement("label");
      label.append("N" + to, field);
      this.fields.append(label);
      this.candidates.set(to, field);
    }
    const note = document.createElement("small");
    note.textContent = "Positive values reduce the turn angle. Limit 0.01 rad per bend at peak pressure. Leave unused bends blank. Inputs are temporary.";
    this.fields.append(note);
  }

  configure(pressure: boolean) {
    this.toggle.hidden = !pressure || !this.candidates.size;
    this.enabled.checked = false;
    this.fields.hidden = true;
    for (const input of this.candidates.values()) input.value = "";
  }

  read(): BendOpening[] | undefined {
    if (!this.enabled.checked) return;
    const openings: BendOpening[] = [];
    for (const [nodeId, input] of this.candidates) {
      if (input.value === "" && !input.validity.badInput) continue;
      const microRadPerMpa = input.valueAsNumber;
      if (!Number.isFinite(microRadPerMpa) || microRadPerMpa <= 0)
        throw new Error(`N${nodeId} needs a positive finite bend rotation in µrad/MPa.`);
      openings.push({nodeId, microRadPerMpa});
    }
    if (!openings.length) throw new Error("Enter at least one bend rotation or turn off the experimental comparison.");
    return openings;
  }
}

const fmt = (n: number) => String(Number(n.toPrecision(6)));

function coefficients(study: Study) {
  return study.bendOpenings.map(b => `N${b.nodeId} ${b.microRadPerMpa}`).join(" · ");
}

// Keep consecutive samples in traversal order, including on unloading.
// Stick ↔ slide is a change of regime, not a loss of contact.
function transition(path: Study["steps"], i: number, j: number) {
  if (!i) return "";
  const open = path[i].contacts[j].state === "open";
  return open === (path[i-1].contacts[j].state === "open") ? "" : open ? "opening" : "closure";
}

function comparisonCsv(data: PressureCycle, study: Study, quote: (text: string) => string) {
  const rows = ["from_condition,to_condition,step,pressure_Pa,node,gap,base_state,rotated_state,base_opening_m,rotated_opening_m,delta_opening_m,base_normal_kN,rotated_normal_kN,delta_normal_kN,prescribed_rotations_urad_per_MPa,scope,cycle,leg,previous_pressure_Pa,base_transition,rotated_transition"];
  const bends = quote(coefficients(study));
  data.steps.forEach((s, i) => s.contacts.forEach((c, j) => {
    const d = study.steps[i].contacts[j];
    rows.push([quote(data.fromCondition), quote(data.toCondition), i, s.pressurePa, c.nodeId, c.gapId,
      c.state, d.state, c.openingM, d.openingM, d.openingM - c.openingM,
      c.normalKn, d.normalKn, d.normalKn - c.normalKn, bends,
      "Experimental bend rotation minus base. No design verdict.",
      i ? Math.ceil(i/(2*data.stepsPerLeg)) : 0,
      !i ? "initial" : (i-1)%(2*data.stepsPerLeg) < data.stepsPerLeg ? "outbound" : "return",
      i ? data.steps[i-1].pressurePa : "", transition(data.steps, i, j), transition(study.steps, i, j)].join(","));
  }));
  return rows.join("\r\n");
}

export function bendComparison(root: HTMLElement, data: PressureCycle,
  source: HTMLSelectElement, changeFace: (j: number) => void, go: (step: number) => void,
  download: (name: string, text: string, mime: string) => void, quote: (text: string) => string) {
  const study = data.bendOpeningStudy;
  if (!study) return;
  const box = document.createElement("section");
  box.className = "cycle-bend-study";
  root.append(box);
  const {steps} = data;
  // Never align a missing face by index or substitute an unrecorded reading.
  if (study.steps.length !== steps.length || steps.some((s, i) => {
    const t = study.steps[i];
    return s.pressurePa !== t.pressurePa || t.contacts.length !== s.contacts.length ||
      s.contacts.some((c, j) => c.nodeId !== t.contacts[j].nodeId || c.gapId !== t.contacts[j].gapId);
  })) {
    box.textContent = "Bend comparison unavailable. The recorded pressures or contact faces differ.";
    return;
  }
  box.innerHTML = `<header><strong>Experimental · Bend rotation</strong>
      <select aria-label="Bend study contact"></select>
      <select aria-label="Bend study signal"><option>Opening · mm</option><option>Normal force · kN</option></select>
      <button type="button" class="btn btn-xs">Bend comparison CSV</button></header>
    <div class="bend-lines"></div>
    <div class="bend-readings">
      <strong></strong>
      <table><thead><tr><th>Model</th><th>Reading</th><th>Opens</th><th>Closes</th></tr></thead><tbody></tbody></table>
      <div><button type="button" class="btn btn-xs"></button> <span></span></div>
      <small>First sampled transitions · Δ = rotation − base</small>
    </div>
    <div class="bend-events"><label>Contact changes · MPa
      <select aria-label="Contact transition intervals"></select></label>
      <button type="button" class="btn btn-xs">Go to step</button>
      <small>Adjacent pressure samples, in travel order. Exact crossing unknown.</small>
    </div>
    <div class="bend-grid-check"></div>
    <footer></footer>`;
  const [contact, signal] = box.querySelectorAll("select");
  const events = box.querySelector<HTMLSelectElement>(".bend-events select")!;
  const jumpEvent = box.querySelector<HTMLButtonElement>(".bend-events button")!;
  jumpEvent.onclick = () => go(Number(events.value));
  const check = study.stepSensitivity;
  const grid = box.querySelector<HTMLElement>(".bend-grid-check")!;
  grid.textContent = check
    ? `Rotation · all contacts · ${check.coarserStepsPerLeg} vs ${data.stepsPerLeg} steps/leg · ${check.stateChanges} state differences at ${check.comparedSteps} shared samples. ` +
      `Max differences · normal ${fmt(check.maxNormalDifferenceKn)} kN · friction ${fmt(check.maxFrictionDifferenceKn)} kN · motion ${fmt(1000*check.maxMotionDifferenceM)} mm`
    : "Rotation step comparison unavailable. Check warnings.";
  const first = check?.firstStateChange;
  if (first) {
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "btn btn-xs";
    jump.textContent = `N${first.nodeId} · Step ${first.step} · ${first.coarserState} → ${first.requestedState}`;
    jump.onclick = () => {
      changeFace(steps[0].contacts.findIndex(c => c.nodeId === first.nodeId && c.gapId === first.gapId));
      go(first.step);
    };
    grid.append(" ", jump);
  }
  const graph = box.querySelector<HTMLElement>(".bend-lines")!;
  const body = box.querySelector("tbody")!;
  const cursor = box.querySelector<HTMLElement>(".bend-readings strong")!;
  const delta = box.querySelector<HTMLButtonElement>(".bend-readings button")!;
  const states = box.querySelector(".bend-readings span")!;
  box.querySelector("header button")!.addEventListener("click", () =>
    download("pressure-bend-comparison.csv", comparisonCsv(data, study, quote), "text/csv"));
  box.querySelector("footer")!.textContent = coefficients(study) + " µrad/MPa · Base only for 3D, friction plots and stresses. No design verdict.";
  for (const option of source.options) contact.add(new Option(option.text, option.value));
  contact.onchange = () => changeFace(contact.selectedIndex);
  // Start on the most affected opening, then follow the same face as the base review.
  let largest = 0;
  steps.forEach((s, i) => s.contacts.forEach((c, j) => {
    const change = Math.abs(c.openingM - study.steps[i].contacts[j].openingM);
    if (change > largest) { largest = change; source.selectedIndex = j; }
  }));
  const last = steps.length - 1;
  graph.onclick = e => {
    const bounds = graph.getBoundingClientRect();
    go(Math.round(last * Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width))));
  };

  // Rebuild the two traces and transition shortcuts only when the selection changes.
  let active = -1, frame = 0;
  let move: (index: number) => void;
  function render(index: number, j: number) {
    frame = index;
    if (j !== active) {
      active = contact.selectedIndex = j;
      const paths = [steps, study!.steps].map(path => path.map(s => s.contacts[j]));
      events.replaceChildren();
      steps.forEach((step, i) => {
        for (const [model, path] of [["Base", steps], ["Rotation", study!.steps]] as const) {
          const kind = transition(path, i, j);
          if (!kind) continue;
          const cycle = Math.ceil(i/(2*data.stepsPerLeg));
          const interval = [steps[i-1], step].map(s => fmt(s.pressurePa/1e6)).join(" → ");
          events.add(new Option(`Cycle ${cycle} · ${model} ${kind} · ${interval} · Step ${i}`, String(i)));
        }
      });
      events.disabled = jumpEvent.disabled = !events.length;
      if (!events.length) events.add(new Option("No sampled opening or closure"));
      const opened = paths.some(path => path.some(c => c.openingM > 0));
      signal.selectedIndex = opened ? 0 : 1;
      signal.onchange = () => { redraw(); move(frame); };

      function redraw() {
        const normal = signal.selectedIndex === 1;
        const unit = normal ? "kN" : "mm";
        const values = paths.map(path => path.map(c => normal ? c.normalKn : c.openingM * 1000));
        const max = Math.max(...values.flat().map(Math.abs));
        const x = (k: number) => 600*k/last;
        const y = (v: number) => 121 - (max ? 112*v/max : 0);
        graph.innerHTML = `<svg viewBox="0 0 600 126" preserveAspectRatio="none" aria-label="Base and experimental ${normal ? "normal force" : "opening"} by step" role="img">
          <path d="M0 9H600M0 65H600M0 121H600" stroke="var(--border-strong)" fill="none" />
          ${Array.from({length: 2*data.cycles-1}, (_, k) => `<path d="M${x((k+1)*data.stepsPerLeg)} 9V121" stroke="var(--border)" />`).join("")}
          ${values.map((path, side) => `<polyline points="${path.map((v,k) => x(k)+","+y(v)).join(" ")}" class="bend-trace-${side}" />`).join("")}
          <line y1="1" y2="125" stroke="var(--text)" stroke-dasharray="3 3"/>
          <path class="bend-dot bend-trace-0"/><path class="bend-dot bend-trace-1"/>
        </svg><small>Step 0</small><small>Step ${last}</small><small>${fmt(max)} ${unit}</small>`;
        const line = graph.querySelector("line")!;
        const dots = graph.querySelectorAll(".bend-dot");
        body.replaceChildren();
        const readings = paths.map((path, side) => {
          const tr = body.insertRow();
          tr.insertCell().textContent = side ? "Rotation" : "Base";
          const reading = tr.insertCell();
          for (const open of [true, false]) {
            const at = path.findIndex((_,k) => transition(side ? study!.steps : steps, k, j) === (open ? "opening" : "closure"));
            const cell = tr.insertCell();
            if (at < 0) { cell.textContent = "—"; continue; }
            const jump = document.createElement("button");
            jump.type = "button";
            jump.className = "btn btn-xs";
            jump.textContent = String(at);
            jump.setAttribute("aria-label", `${side ? "Rotation" : "Base"} first ${open ? "opening" : "closure"} at step ${at}`);
            jump.title = fmt(steps[at-1].pressurePa/1e6) + " → " + fmt(steps[at].pressurePa/1e6) + " MPa";
            jump.onclick = () => go(at);
            cell.append(jump);
          }
          return reading;
        });
        const differences = values[1].map((v,k) => v-values[0][k]);
        const peak = differences.reduce((p,v,k) => Math.abs(v)>Math.abs(differences[p]) ? k : p, 0);
        delta.textContent = `Max |Δ| ${fmt(Math.abs(differences[peak]))} ${unit} · Step ${peak}`;
        delta.onclick = () => go(peak);
        const changed = paths[1].filter((c,k) => c.state !== paths[0][k].state).length;
        states.textContent = `${changed} of ${steps.length} states differ`;
        move = i => {
          cursor.textContent = `Step ${i} · ${fmt(steps[i].pressurePa/1e6)} MPa · Δ ${fmt(differences[i])} ${unit}`;
          line.setAttribute("x1", String(x(i)));
          line.setAttribute("x2", String(x(i)));
          readings.forEach((cell, side) => {
            cell.textContent = fmt(values[side][i]) + " " + unit;
            dots[side].setAttribute("d", `M${x(i)} ${y(values[side][i])}h0`);
          });
        };
      }
      redraw();
    }
    move(index);
  }
  return render;
}
