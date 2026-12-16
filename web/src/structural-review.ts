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
  private hold = document.createElement("input");
  private frictionless = document.createElement("input");
  private jumps = document.createElement("span");
  private status = document.createElement("span");
  private output = document.createElement("div");

  constructor(private row: (issue: Issue) => HTMLElement, private active: (visible: boolean) => void) {
    this.action.className = "btn btn-xs btn-primary";
    this.action.type = "button";
    this.status.setAttribute("role", "status");
    this.stiffness.setAttribute("aria-label", "Bilinear restraint model");
    this.stiffness.add(new Option("K1 · Initial stiffness", "initial"));
    this.stiffness.add(new Option("K1 → K2 · Static review", "backbone"));
    const check = (input: HTMLInputElement, text: string) => {
      const label = document.createElement("label");
      input.type = "checkbox";
      label.append(input, text);
      return label;
    };
    const controls = document.createElement("div");
    controls.className = "review-controls";
    controls.append(this.stiffness, check(this.hold, "Hold movements at zero"),
      check(this.frictionless, "Frictionless"), this.action, this.jumps);
    controls.onchange = () => this.clear();
    this.root.append(controls, this.status, this.output);
  }

  reset(network?: PipingNetwork): void {
    this.clear();
    this.root.hidden = !network;
    this.stiffness.hidden = !Object.values(network?.stressData?.bilinearStops ?? {}).some(s => s.length);
    this.stiffness.value = "initial";
    this.hold.checked = this.frictionless.checked = false;
    this.hold.parentElement!.hidden = !network || !hasMovement(network);
    this.frictionless.parentElement!.hidden = !network?.conditions.length;
    this.action.onclick = network ? () => this.run(network) : null;
  }

  private clear(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.jumps.replaceChildren();
    this.output.replaceChildren();
    this.active(false);
    this.action.textContent = "Run stress only";
    this.status.textContent = "Use prescribed temperatures and pressures. No hydraulic results or design approval.";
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
      this.action.textContent = "Run stress only";
      this.status.textContent = message;
    };
    try {
      const worker = new Worker(new URL("./structural-review.worker.ts", import.meta.url), {type:"module"});
      this.worker = worker;
      this.action.textContent = "Cancel";
      this.status.textContent = "Solving structural cases…";
      worker.onerror = () => {
        if (this.worker === worker) finish("Structural worker failed. No results available.");
      };
      worker.onmessage = ({data}: MessageEvent<{summary?: StructuralSummary; error?: string}>) => {
        if (this.worker !== worker) return;
        if (!data.summary) return finish(data.error || "No structural results available.");
        finish("Structural review only · Prescribed temperatures and pressures · No hydraulics or sign-off");
        this.active(true);
        this.show(data.summary);
      };
      const scenario = stressScenario(network, {
        holdMovements: this.hold.checked, frictionless: this.frictionless.checked,
      });
      worker.postMessage({network: toWasmNetwork(scenario), bilinearBackbone: this.stiffness.value === "backbone"});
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
