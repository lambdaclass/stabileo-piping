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

/** This panel owns only diagnostic data. Nothing is assigned to the coupled evaluation. */
export class StructuralReview {
  private worker?: Worker;
  private root = document.getElementById("structural-review")!;
  private action = document.createElement("button");
  private stiffness = document.createElement("select");
  private condition = document.createElement("select");
  private steps = document.createElement("select");
  private repeats = document.createElement("select");
  private hold = document.createElement("input");
  private frictionless = document.createElement("input");
  private jumps = document.createElement("span");
  private status = document.createElement("span");
  private output = document.createElement("div");

  constructor(private row: (issue: Issue) => HTMLElement, private active: (visible: boolean) => void) {
    this.action.className = "btn btn-xs btn-primary";
    this.action.type = "button";
    this.status.setAttribute("role", "status");
    this.stiffness.setAttribute("aria-label", "Structural analysis mode");
    this.stiffness.add(new Option("K1 · Initial stiffness", "initial"));
    this.stiffness.add(new Option("K1 → K2 · Static review", "backbone"));
    this.stiffness.add(new Option("Load / unload · Linear geometry", "history"));
    this.stiffness.add(new Option("Large rotations · Mechanical 3D", "rotation"));
    this.condition.setAttribute("aria-label","Review condition");
    const check = (input: HTMLInputElement, text: string) => {
      const label = document.createElement("label");
      input.type = "checkbox";
      label.append(input, text);
      return label;
    };
    const controls = document.createElement("div");
    controls.className = "review-controls";
    controls.append(this.stiffness, this.condition, this.steps, this.repeats, check(this.hold, "Hold movements at zero"),
      check(this.frictionless, "Frictionless"), this.action, this.jumps);
    controls.onchange = e => {
      if (e.target === this.stiffness) this.configure();
      this.clear();
    };
    this.root.append(controls, this.status, this.output);
  }

  private configure(): void {
    const mode = this.stiffness.value;
    const rotation = mode === "rotation";
    this.frictionless.parentElement!.hidden = rotation || !this.condition.length;
    for (const o of this.condition.options) {
      o.textContent = o.value + (rotation && o.dataset.limit ? " · check " + o.dataset.limit : "");
    }
    this.condition.hidden = this.steps.hidden = this.repeats.hidden = mode !== "history" && !rotation;
    const options = (select: HTMLSelectElement, label: string, choices: number[], suffix: string, value: number) => {
      select.setAttribute("aria-label",label);
      select.replaceChildren(...choices.map(n => new Option(n+" "+suffix,String(n))));
      select.value = String(value);
    };
    if (rotation) {
      options(this.steps,"Load increments",[4,8,16,32,64],"increments",16);
      options(this.repeats,"Member divisions",[2,4,8,16,32,64],"divisions",4);
    } else {
      options(this.steps,"Steps per leg",[2,4,8,16,32],"steps / leg",4);
      options(this.repeats,"Cycle count",[1,2,3,4],"× SUS → OPE → SUS",2);
    }
  }

  reset(network?: PipingNetwork, collapsed = false): void {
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
      option.dataset.limit = [c.temperatureC !== network?.installTemperatureC && "temperature",
        c.pressurePa !== 0 && "pressure"].filter(Boolean).join(" / ");
      return option;
    }));
    this.stiffness.options[1].disabled = !Object.values(network?.stressData?.bilinearStops ?? {}).some(s => s.length);
    this.stiffness.options[2].disabled = this.stiffness.options[3].disabled = !this.condition.length;
    this.stiffness.value = "initial";
    this.configure();
    this.clear();
    this.hold.checked = this.frictionless.checked = false;
    this.hold.parentElement!.hidden = !network || !hasMovement(network);
    this.action.onclick = network ? () => this.run(network) : null;
  }

  private actionLabel(): string {
    return this.stiffness.value === "history" ? "Run cycles"
      : this.stiffness.value === "rotation" ? "Compare rotations" : "Run stress only";
  }

  private clear(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.jumps.replaceChildren();
    this.output.replaceChildren();
    this.active(false);
    this.action.textContent = this.actionLabel();
    this.status.textContent = this.stiffness.value === "history"
      ? "Start at sustained load. Cycle one operating condition with stop and friction memory. Linear geometry only."
      : this.stiffness.value === "rotation"
      ? "Zero-pressure mechanical frames only. Excludes thermal strain, imposed motion, gaps, node links, rotational springs, partial rotational restraints and bilinear stops."
      : "Use prescribed temperatures and pressures. No hydraulic results or design approval.";
  }

  private run(network: PipingNetwork): void {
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
      const worker = new Worker(new URL("./structural-review.worker.ts", import.meta.url), {type:"module"});
      this.worker = worker;
      this.action.textContent = "Cancel";
      this.status.textContent = this.stiffness.value === "history"
        ? `Solving ${1+2*Number(this.steps.value)*Number(this.repeats.value)} states · ${this.condition.value} · Linear geometry…`
        : "Solving structural cases…";
      worker.onerror = () => {
        if (this.worker === worker) finish("Structural worker failed. No results available.");
      };
      worker.onmessage = ({data}: MessageEvent<{summary?: StructuralSummary; path?: LoadPath; rotation?: RotationReview; error?: string}>) => {
        if (this.worker !== worker) return;
        if (data.path || data.rotation) {
          const scope = data.path ? "Load history · Linear geometry · See plot below" : "3D corotational frame";
          finish(scope + " · Diagnostic only · No sign-off" + (this.hold.checked ? " · Movements held at zero" : "") + (data.path && this.frictionless.checked ? " · μ=0" : ""));
          this.active(true);
          const layout = document.createElement("button");
          layout.className = "btn btn-xs";
          layout.type = "button";
          layout.textContent = "Expand / split";
          layout.title = "Switch between the full data table and the split view";
          layout.onclick = () => {
            const expanded = document.getElementById("workspace")?.dataset.layout === "table";
            document.querySelector<HTMLButtonElement>(expanded ? 'button[data-layout="split"]' : 'button[data-layout="table"]')?.click();
          };
          this.jumps.append(layout);
          if (data.path) showPath(this.output,data.path,this.row);
          if (data.rotation) showRotation(this.output,data.rotation,this.row);
          return;
        }
        if (!data.summary) return finish(data.error || "No structural results available.");
        finish("Structural review only · Prescribed temperatures and pressures · No hydraulics or sign-off");
        this.active(true);
        this.show(data.summary);
      };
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
