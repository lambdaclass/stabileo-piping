import { onFileReselection } from "./file-selection.ts";
import type { WallFocus } from "./pressure-examples.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import { showPressureCycle, type PressureCycle } from "./pressure-cycle.ts";
import { BendOpeningInputs } from "./pressure-cycle-bends.ts";
import { showTees, type TeeComparison } from "./tee-comparison.ts";
import { checkedSecondOrder, showRackReview, type RackReview } from "./rack-coupling.ts";
import { showPath, showRotation, type LoadPath, type RotationReview } from "./load-path.ts";
import type { StructuralSummary } from "./structural-review.worker.ts";
import type { Issue, PipingNetwork } from "./types.ts";
import { hasMovement, stressScenario } from "./stress-scenario.ts";
import { toWasmNetwork } from "./engine.ts";

const axes = ["X", "Y", "Z", "RX", "RY", "RZ"];
const fixed = (v: number | null) => v == null ? "unknown" : v.toFixed(3);

function screenRows(screens: StructuralSummary["screens"]): Issue[] {
  return screens.map(s => {
    const unknown = s.atOrAboveYield == null;
    const reached = s.atOrAboveYield === true;
    const state = unknown ? "Incomplete" : reached ? "At or above Fy" : "Below Fy in this screen";
    const rotation = s.dof >= 3;
    const response = s.backbone;
    const motion = (u: number) => rotation ? `${fixed(u * 180 / Math.PI)}°` : `${fixed(u * 1000)} mm`;
    const travel = response ? ` · K2 ${response.secondStiffness.toPrecision(4)} ${rotation ? "kN·m/rad" : "kN/m"} · SUS → OPE ${motion(response.sustained)} → ${motion(response.operating)}` : "";
    const variant = s.frictionlessRepeat ? " · μ=0" : "";
    return {
      severity: reached || unknown ? "warn" : "info", nodeId: s.nodeId, source: s.conditionId,
      message: `${axes[s.dof] ?? "?"}${variant} · ${state} · SUS ${fixed(s.sustained)} · OPE ${fixed(s.operating)} · Fy ${fixed(s.yieldLoad)} ${rotation ? "kN·m" : "kN"}${travel}`,
    } satisfies Issue;
  }).sort((a,b) => Number(a.severity === "info") - Number(b.severity === "info"));
}

// Formatting only. An unfamiliar diagnostic is always shown verbatim.
function pressureFailure(message: string, output: HTMLElement): string {
  const pair = /^(Pressure step \d+ at [^:]+): (More than one support equilibrium [^.]+\.) At (N\d+) the support force on the pipe can be (\([-\d., ]+\)) or (\([-\d., ]+\)) kN \(X, Y, Z\)\. (.+)$/.exec(message);
  if (!pair) return message;
  const [, step, reason, node, first, second, guidance] = pair;
  const panel = document.createElement("div");
  panel.className = "pressure-ambiguity";
  const heading = document.createElement("strong");
  heading.textContent = 'At ' + node + ' · Support force on the pipe (X, Y, Z)';
  panel.append(heading);
  for (const [i, force] of [first, second].entries()) {
    const label = document.createElement("span");
    const value = document.createElement("b");
    value.textContent = force + " kN";
    label.append("State " + (i + 1) + "  ", value);
    panel.append(label);
  }
  const note = document.createElement("div");
  note.textContent = guidance;
  panel.append(note);
  output.append(panel);
  return "History withheld · " + step + " · " + reason;
}

/** This panel owns only diagnostic data. Nothing is assigned to the coupled evaluation. */
export class StructuralReview {
  private worker?: Worker;
  private root = document.getElementById("structural-review")!;
  private action = document.createElement("button");
  private stiffness = document.createElement("select");
  private condition = document.createElement("select");
  private destination = document.createElement("select");
  private steps = document.createElement("select");
  private repeats = document.createElement("select");
  private bends = new BendOpeningInputs(() => this.clear());
  private teeModel = document.createElement("select");
  private hasTees = false;
  private wall = document.createElement("input");
  private hold = document.createElement("input");
  private rackSecondOrder = document.createElement("input");
  private rackFile = document.createElement("input");
  private clearRackFile = onFileReselection(this.rackFile, () => {
    this.clear();
    this.status.textContent = "Rack study changed. Solve again to review the new file.";
  });
  private movementAvailable = false;
  private frictionless = document.createElement("input");
  private jumps = document.createElement("span");
  private status = document.createElement("span");
  private output = document.createElement("div");

  constructor(private row: (issue: Issue) => HTMLElement, private active: (visible: boolean) => void,
    private download: (name: string, text: string, mime: string) => void,
    private side: (tees: TeeComparison, automatic: boolean) => void,
    private playback: (path: LoadPath, source: HTMLInputElement, scope:string) => void,
    private preparePressure: () => PipingViewer3D) {
    this.action.className = "btn btn-xs btn-primary";
    this.action.type = "button";
    this.status.setAttribute("role", "status");
    this.stiffness.setAttribute("aria-label", "Structural analysis mode");
    this.stiffness.add(new Option("K1 · Initial stiffness", "initial"));
    this.stiffness.add(new Option("K1 → K2 · Static review", "backbone"));
    this.stiffness.add(new Option("Load / unload · Linear geometry", "history"));
    this.stiffness.add(new Option("Large rotations · Mechanical 3D", "rotation"));
    this.stiffness.add(new Option("Rack coupling · Static 3D", "rack"));
    this.stiffness.add(new Option("Welding tees · B31J / Appendix D", "tees"));
    this.stiffness.add(new Option("Pressure cycle · Stress and contact", "pressure"));
    this.destination.setAttribute("aria-label", "Pressure destination");
    this.rackFile.type = "file";
    this.rackFile.accept = ".json,application/json";
    this.rackFile.setAttribute("aria-label","Rack study JSON");
    this.rackFile.title = "Choose a rack study JSON with frame and attachments. The current pipe model is used.";
    this.condition.setAttribute("aria-label","Review condition");
    const check = (input: HTMLInputElement, text: string) => {
      const label = document.createElement("label");
      input.type = "checkbox";
      label.append(input, text);
      return label;
    };
    this.teeModel.setAttribute("aria-label","Wall tee model");
    this.teeModel.append(new Option("Flexible tees","flexible"), new Option("Rigid tees","rigid"));
    const controls = document.createElement("div");
    controls.className = "review-controls";
    controls.append(this.stiffness, this.condition, this.destination, this.steps, this.repeats, check(this.hold, "Hold movements at zero"),
      check(this.frictionless, "Frictionless"), this.rackFile, check(this.rackSecondOrder,"Rack P-Δ"), this.bends.toggle, check(this.wall, "3D wall contact"), this.teeModel, this.action, this.jumps);
    controls.onchange = e => {
      if (e.target === this.stiffness) this.configure();
      if (e.target === this.condition) this.syncDestination();
      this.clear();
    };
    this.root.append(controls, this.bends.fields, this.status, this.output);
  }

  private syncDestination(): void {
    const start = this.condition.selectedOptions[0];
    for (const o of this.destination.options) {
      o.disabled = !start || o.dataset.pressure === start.dataset.pressure || o.dataset.temperature !== start.dataset.temperature;
    }
    if (!this.destination.selectedOptions.length || this.destination.selectedOptions[0].disabled) {
      this.destination.selectedIndex = Array.from(this.destination.options).findIndex(o => !o.disabled);
    }
    this.action.disabled = this.stiffness.value === "pressure" && this.destination.selectedIndex < 0;
  }

  private configure(): void {
    const mode = this.stiffness.value;
    const pressure = mode === "pressure";
    this.bends.configure(pressure);
    this.wall.parentElement!.hidden = !pressure;
    this.destination.hidden = !pressure;
    this.syncDestination();
    const rotation = mode === "rotation";
    const rack = mode === "rack";
    const tees = mode === "tees";
    this.rackFile.hidden = !rack;
    this.rackSecondOrder.parentElement!.hidden = !rack;
    this.hold.parentElement!.hidden = pressure || rack || tees || !this.movementAvailable;
    this.frictionless.parentElement!.hidden = pressure || rack || tees || rotation || !this.condition.length;
    for (const o of this.condition.options) {
      o.textContent = pressure ? `From ${o.value} · ${o.dataset.pressure} MPa` : o.value + (rotation && o.dataset.limit ? " · check " + o.dataset.limit : "");
    }
    this.steps.hidden = this.repeats.hidden = mode !== "history" && !rotation && !pressure;
    this.condition.hidden = this.steps.hidden && !rack && !tees;
    const options = (select: HTMLSelectElement, label: string, choices: number[], suffix: string, value: number) => {
      select.setAttribute("aria-label",label);
      select.replaceChildren(...choices.map(n => new Option(n+" "+suffix,String(n))));
      select.value = String(value);
    };
    if (rotation) {
      options(this.steps,"Load increments",[4,8,16,32,64],"increments",16);
      options(this.repeats,"Member divisions",[2,4,8,16,32,64],"divisions",4);
    } else {
      options(this.steps,"Steps per leg",[2,4,8,16,32],"steps / leg",pressure ? 8 : 4);
      options(this.repeats,"Cycle count",[1,2,3,4],pressure ? "× round trip" : "× SUS → OPE → SUS",2);
    }
  }

  get selectedConditionId(): string {
    return this.condition.value;
  }

  reset(network?: PipingNetwork, collapsed = false, teeReview = false, conditionId?: string): void {
    const toggle = document.getElementById("toggle-structural-review")!;
    toggle.hidden = !collapsed || !network;
    this.root.hidden = !network || collapsed;
    toggle.setAttribute("aria-expanded","false");
    toggle.onclick = () => {
      this.root.hidden = !this.root.hidden;
      toggle.setAttribute("aria-expanded",String(!this.root.hidden));
      if (this.root.hidden) this.clear();
    };
    this.condition.replaceChildren(...(network?.conditions ?? []).map(c => {
      const option = new Option(c.id,c.id);
      // Edge overrides may change the actual strain. The compiler decides
      // eligibility. The selector only flags the condition defaults.
      option.dataset.pressure = String(c.pressurePa / 1e6);
      option.dataset.temperature = String(c.temperatureC);
      option.dataset.limit = [c.temperatureC !== network?.installTemperatureC && "temperature",
        c.pressurePa !== 0 && "pressure"].filter(Boolean).join(" / ");
      return option;
    }));
    this.destination.replaceChildren(...Array.from(this.condition.options, o => {
      const target = o.cloneNode(true) as HTMLOptionElement;
      target.textContent = `To ${o.value} · ${o.dataset.pressure} MPa`;
      return target;
    }));
    if (conditionId && network?.conditions.some(c => c.id === conditionId)) this.condition.value = conditionId;
    this.stiffness.options[1].disabled = !Object.values(network?.stressData?.bilinearStops ?? {}).some(s => s.length);
    for (const option of Array.from(this.stiffness.options).slice(2)) option.disabled = !this.condition.length;
    this.clearRackFile();
    this.rackSecondOrder.checked=false;
    this.bends.reset(network);
    const origins = new Set<number>();
    this.hasTees = network?.edges.some(({from}) => {
      if (origins.has(from)) return true;
      origins.add(from);
      return false;
    }) ?? false;
    this.teeModel.value = "flexible";
    this.movementAvailable = !!network && hasMovement(network);
    this.stiffness.value = teeReview && this.condition.length ? "tees" : "initial";
    this.configure();
    this.clear();
    this.wall.checked = this.hold.checked = this.frictionless.checked = false;
    this.action.onclick = network ? () => this.run(network) : null;
  }

  private actionLabel(): string {
    if (this.stiffness.value === "pressure") return "Run pressure cycle";
    if (this.stiffness.value === "tees") return "Compare tees";
    return this.stiffness.value === "rack" ? "Solve rack"
      : this.stiffness.value === "history" ? "Run cycles"
      : this.stiffness.value === "rotation" ? "Compare rotations" : "Run stress only";
  }

  private clear(): void {
    this.teeModel.hidden = !(this.hasTees && this.wall.checked && this.stiffness.value === "pressure");
    this.worker?.terminate();
    this.worker = undefined;
    this.jumps.replaceChildren();
    this.output.replaceChildren();
    this.active(false);
    this.action.textContent = this.actionLabel();
    this.status.textContent = this.stiffness.value === "pressure"
      ? this.action.disabled ? "Choose a starting condition with a second pressure at the same temperature."
        : this.wall.checked ? "Closed-end wall study · Up to 24 uniform bare runs from one anchor, 1–8 rests at installation temperature. Smooth bends on a single line or straight branches with right-angle tees. Flexible tees use a continuous wall, up to 20,000 solid elements."
        : "Vary pressure only. Loads, movements and friction settings must match. Bourdon elongation on. No design verdict."
      : this.stiffness.value === "tees"
      ? "Compare declared welding tees under B31J-2017 and the historical Tutorial A convention. Default stress options. Design settings stay unchanged."
      : this.stiffness.value === "rack"
      ? this.rackSecondOrder.checked
        ? "Coupled P-Δ · Use anchors, frictionless vertical rests, guides, line stops and linear springs. Exclude friction, memberScreen and pipe loads from the rack study."
        : "Choose a rack study JSON. Uses the current pipe model and selected condition. For friction include frictionStepsPerLeg. Rough guides and stops also need tangentialStiffnessKnM. Set faceFriction on the attachment for side faces. Exclude pipe loads from the rack."
      : this.stiffness.value === "history"
      ? "Start at sustained load. Cycle one operating condition with stop and friction memory. Linear geometry only."
      : this.stiffness.value === "rotation"
      ? "Mechanical endpoints at zero gauge pressure. Supports prescribed translations and grounded two-slope stops. Excludes thermal strain, gaps, friction, node links and imposed rotations."
      : "Use prescribed temperatures and pressures. No hydraulic results or design approval.";
  }

  private layoutButton(): HTMLButtonElement {
    const layout = document.createElement("button");
    layout.className = "btn btn-xs";
    layout.type = "button";
    layout.textContent = "Expand / split";
    layout.title = "Switch between the full data table and the split view";
    layout.onclick = () => {
      const expanded = document.getElementById("workspace")?.dataset.layout === "table";
      document.querySelector<HTMLButtonElement>(expanded ? 'button[data-layout="split"]' : 'button[data-layout="table"]')?.click();
    };
    return layout;
  }

  startWallExample(network: PipingNetwork, focus: WallFocus): void {
    if (this.root.hidden) document.getElementById("toggle-structural-review")!.click();
    this.stiffness.value = "pressure";
    this.condition.value = "LOW";
    this.configure();
    this.steps.value = "16";
    this.wall.checked = true;
    this.clear();
    this.run(network, focus);
    this.root.scrollIntoView({block:"start"});
  }

  private run(network: PipingNetwork, focus?: WallFocus): void {
    if (this.worker) {
      this.clear();
      return;
    }
    this.jumps.replaceChildren();
    this.output.replaceChildren();
    this.active(false);
    const finish = (message: string) => {
      this.worker?.terminate();
      this.worker = undefined;
      this.action.textContent = this.actionLabel();
      this.status.textContent = message;
    };
    try {
      const wall = this.stiffness.value === "pressure" && this.wall.checked;
      const bendOpenings = this.stiffness.value === "pressure" ? this.bends.read() : undefined;
      const worker = new Worker(new URL("./structural-review.worker.ts", import.meta.url), {type:"module"});
      this.worker = worker;
      this.action.textContent = "Cancel";
      this.status.textContent = this.stiffness.value === "history"
        ? `Solving ${1+2*Number(this.steps.value)*Number(this.repeats.value)} states · ${this.condition.value} · Linear geometry…`
        : wall ? "Solving beam and 3D wall contact histories…" : "Solving structural cases…";
      worker.onerror = () => {
        if (this.worker === worker) finish("Structural worker failed. No results available.");
      };
      worker.onmessage = ({data}: MessageEvent<{summary?: StructuralSummary; pressure?: PressureCycle; rack?: RackReview; tees?: TeeComparison; path?: LoadPath; rotation?: RotationReview; error?: string}>) => {
        if (this.worker !== worker) return;
        if (data.pressure) {
          const cycle = data.pressure;
          if (wall && this.hasTees && !(this.teeModel.value === "flexible"
              ? cycle.wallContactStudy?.flexibleTeeNodes?.length && cycle.wallContactStudy.solidMesh
              : cycle.wallContactStudy?.rigidTeeNodes?.length)) {
            return finish("The engine did not return the selected tee model. No results available.");
          }
          if (wall && !cycle.wallContactStudy) {
            return finish("The engine did not return the requested wall history. No results available.");
          }
          if (bendOpenings && !cycle.bendOpeningStudy) {
            return finish("The engine did not return the requested bend comparison. No results available.");
          }
          finish(`Pressure cycle · ${cycle.fromCondition} → ${cycle.toCondition} → ${cycle.fromCondition} · Diagnostic only · No design verdict`);
          this.active(true);
          this.jumps.append(this.layoutButton());
          showPressureCycle(this.output, cycle, this.row, this.download, network, this.preparePressure, focus);
          return;
        }
        if (data.tees) {
          finish(`Welding tees · ${data.tees.conditionId} · Diagnostic only · No design verdict`);
          this.active(true);
          this.jumps.append(this.layoutButton());
          const tees = data.tees;
          showTees(this.output, tees, this.row, this.download);
          const side = document.createElement("button");
          side.type = "button";
          side.className = "btn btn-xs open-review-side";
          side.textContent = "Side review";
          side.onclick = () => this.side(tees, false);
          this.jumps.append(side);
          this.side(tees, true);
          return;
        }
        if (data.rack) {
          const review = data.rack;
          if (this.rackSecondOrder.checked) {
            if (review.cases.length!==2 || !["SUS","OPE"].every(label=>review.cases.some(c=>c.label===label)))
              return finish("Incomplete P-Δ case pair. No results available.");
            try { for (const c of review.cases) checkedSecondOrder(c.secondOrder,c.label); }
            catch (e) { return finish(String(e)); }
          } else if (review.cases.some(c=>c.secondOrder)) return finish("Unexpected second-order result.");
          finish(`Rack equilibrium · ${review.conditionId}${this.rackSecondOrder.checked?" · Coupled P-Δ":""} · ${this.rackFile.files?.[0]?.name} · Diagnostic only · No sign-off`);
          this.active(true);
          showRackReview(this.output, review, this.row, this.download);
          const exportButton = document.createElement("button");
          exportButton.type = "button";
          exportButton.className = "btn btn-xs";
          exportButton.textContent = "Export rack results";
          exportButton.onclick = () => this.download("rack-equilibrium.json", JSON.stringify(review,null,2), "application/json");
          this.jumps.append(exportButton, this.layoutButton());
          return;
        }
        if (data.path || data.rotation) {
          const scope = data.path ? "Load history · Linear geometry · See plot below" : "3D corotational frame";
          finish(scope + " · Diagnostic only · No sign-off" + (this.hold.checked ? " · Movements held at zero" : "") + (data.path && this.frictionless.checked ? " · μ=0" : ""));
          this.active(true);
          this.jumps.append(this.layoutButton());
          if (data.path) {
            const path = data.path;
            const source = showPath(this.output,path,this.row);
            if (path.steps[0].contacts?.length) {
              const play = document.createElement("button");
              play.type = "button";
              play.className = "btn btn-xs open-review-side";
              play.textContent = "View contacts";
              play.onclick = () => this.playback(path,source,this.status.textContent!.replace(" · See plot below",""));
              this.jumps.append(play);
            }
          }
          if (data.rotation) showRotation(this.output,data.rotation,this.row);
          return;
        }
        if (!data.summary) {
          const message = data.error || "No structural results available.";
          return finish(this.stiffness.value === "pressure" ? pressureFailure(message, this.output) : message);
        }
        finish("Structural review only · Prescribed temperatures and pressures · No hydraulics or sign-off");
        this.active(true);
        this.show(data.summary);
      };
      if (this.stiffness.value === "pressure") {
        worker.postMessage({command:"reviewPressureCycle", fromCondition:this.condition.value,
          toCondition:this.destination.value, stepsPerLeg:Number(this.steps.value),
          ...(bendOpenings && {bendOpenings}), ...(wall && {wallContact:true}),
          ...(wall && this.hasTees && {wallTeeModel:this.teeModel.value}),
          cycles:Number(this.repeats.value), network:toWasmNetwork(network)});
        return;
      }
      if (this.stiffness.value === "tees") {
        worker.postMessage({command:"compareWeldingTees", conditionId:this.condition.value, network:toWasmNetwork(network)});
        return;
      }
      if (this.stiffness.value === "rack") {
        const file = this.rackFile.files?.[0];
        if (!file) return finish("Choose a rack study JSON with frame and attachments first.");
        worker.postMessage({command:"reviewRackCoupling",rackSecondOrder:this.rackSecondOrder.checked, conditionId:this.condition.value, file, network:toWasmNetwork(network)});
        return;
      }
      const scenario = stressScenario(network, {
        holdMovements: this.hold.checked, frictionless: this.frictionless.checked && this.stiffness.value !== "rotation",
      });
      const conditionId = this.condition.value;
      const steps = Number(this.steps.value), count = Number(this.repeats.value);
      const mode = this.stiffness.value;
      const request = mode === "history" ? {command:"reviewLoadPath",conditionId,stepsPerLeg:steps,cycles:count}
        : mode === "rotation" ? {command:"reviewLargeRotation",conditionId,increments:steps,divisions:count}
        : {command:"solveStress",bilinearBackbone:mode === "backbone"};
      worker.postMessage({...request,network:toWasmNetwork(scenario)});
    } catch (error) {
      finish(String(error));
    }
  }

  private show(summary: StructuralSummary): void {
    const add = (issue: Issue) => this.output.append(this.row(issue));
    const {envelope, cases, screens, warnings} = summary;
    const backbone = screens.some(s => s.backbone);
    if (screens.length) {
      const reached = screens.filter(s => s.atOrAboveYield === true).length;
      const unknown = screens.filter(s => s.atOrAboveYield == null).length;
      this.status.textContent = `Stress only · ${backbone ? "K1 → K2" : "Initial stiffness"} · ${reached}/${screens.length} checks at or above Fy · ${unknown} incomplete · No hydraulics or sign-off`;
    }
    if (this.hold.checked) this.status.textContent += " · Imposed movements held at zero";
    if (this.frictionless.checked) this.status.textContent += " · μ=0";
    if (backbone) add({severity:"warn", source:"Scope",
      message:"Small displacements only. Check large rotations and unloading independently before using these loads."});
    if (envelope) add({severity:"warn", source:"Envelope", edgeId:envelope.row.edgeId,
      message:`Peak stress ratio ${fixed(envelope.value)} · Small-displacement analysis`});
    for (const {conditionId: source, travel, rotation, ratio} of cases) {
      if (ratio) add({severity:ratio.value > 1 ? "warn" : "info", source, edgeId:ratio.row.edgeId, message:`Peak stress ratio ${fixed(ratio.value)}`});
      if (travel) add({severity:"info", source, nodeId:travel.row.nodeId,
        message:`Largest operating translation ${fixed(travel.value * 1000)} mm`});
      if (rotation) add({severity:"info", source, nodeId:rotation.row.nodeId,
        message:`Largest operating rotation vector ${fixed(rotation.value * 180 / Math.PI)}° · Linear kinematics`});
    }
    const group = (title: string, rows: Issue[], shortcut?: string) => {
      if (!rows.length) return;
      const details = document.createElement("details");

      const heading = document.createElement("summary");
      heading.textContent = title;
      details.append(heading, ...rows.map(this.row));
      this.output.append(details);
      if (shortcut) {
        const jump = document.createElement("button");
        jump.className = "btn btn-xs";
        jump.type = "button";
        jump.textContent = shortcut;
        jump.onclick = () => {
          details.open = true;
          heading.focus({preventScroll:true});
          heading.scrollIntoView({block:"start"});
        };
        this.jumps.append(jump);
      }
    };
    if (screens.length) {
      const rows = screenRows(screens);
      group(backbone ? "Bilinear stops · Static reactions and signed motion" :
        "Bilinear stops · Unscaled nodal reactions · Post-yield motion excluded", rows, "Review stops");
    }
    const geometry = warnings.filter(w => w.includes("linearly projected chord lengths"));
    const other = warnings.filter(w => !geometry.includes(w));
    group("Linear geometry · Largest chord differences by condition",
      geometry.map(message => ({severity:"warn", source:"Geometry", message})), "Check geometry");
    group(`Structural warnings (${other.length})`, other.map(message => ({severity:"warn", source:"Stress", message})));
  }
}
