import type { StructuralSummary } from "./structural-review.worker.ts";
import type { Issue, PipingNetwork } from "./types.ts";
import { toWasmNetwork } from "./engine.ts";

const axes = ["X", "Y", "Z", "RX", "RY", "RZ"];
const fixed = (v: number | null) => v == null ? "unknown" : v.toFixed(3);

function screenRows(screens: StructuralSummary["screens"]): Issue[] {
  return screens.map(s => {
    const unknown = s.atOrAboveYield == null;
    const reached = s.atOrAboveYield === true;
    const state = unknown ? "Incomplete" : reached ? "At or above Fy" : "Below Fy in this screen";
    const variant = s.frictionlessRepeat ? " · μ=0" : "";
    return {
      severity: reached || unknown ? "warn" : "info", nodeId: s.nodeId, source: s.conditionId,
      message: `${axes[s.dof] ?? "?"}${variant} · ${state} · SUS ${fixed(s.sustained)} · OPE ${fixed(s.operating)} · Fy ${fixed(s.yieldLoad)} ${s.dof < 3 ? "kN" : "kN·m"}`,
    } satisfies Issue;
  }).sort((a,b) => Number(a.severity === "info") - Number(b.severity === "info"));
}

/** This panel owns only diagnostic data. Nothing is assigned to the coupled evaluation. */
export class StructuralReview {
  private worker?: Worker;
  private root = document.getElementById("structural-review")!;
  private action = document.createElement("button");
  private status = document.createElement("span");
  private output = document.createElement("div");

  constructor(private row: (issue: Issue) => HTMLElement, private active: (visible: boolean) => void) {
    this.action.className = "btn btn-xs btn-primary";
    this.action.type = "button";
    this.status.setAttribute("role", "status");
    this.root.append(this.action, this.status, this.output);
  }

  reset(network?: PipingNetwork): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.root.hidden = !network;
    this.output.replaceChildren();
    this.active(false);
    this.action.textContent = "Run stress only";
    this.status.textContent = "Use prescribed temperatures and pressures. No hydraulic results or design approval.";
    this.action.onclick = network ? () => this.run(network) : null;
  }

  private run(network: PipingNetwork): void {
    if (this.worker) {
      this.reset(network);
      return;
    }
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
      worker.postMessage(toWasmNetwork(network));
    } catch (error) {
      finish(String(error));
    }
  }

  private show(summary: StructuralSummary): void {
    const add = (issue: Issue) => this.output.append(this.row(issue));
    const {envelope, cases, screens, warnings} = summary;
    if (screens.length) {
      const reached = screens.filter(s => s.atOrAboveYield === true).length;
      const unknown = screens.filter(s => s.atOrAboveYield == null).length;
      this.status.textContent = `Stress only · Initial stiffness · ${reached}/${screens.length} checks at or above Fy · ${unknown} incomplete · No hydraulics or sign-off`;
    }
    if (envelope) add({severity:"warn", source:"Envelope", edgeId:envelope.row.edgeId,
      message:`Peak stress ratio ${fixed(envelope.value)} · Small-displacement analysis`});
    for (const {conditionId: source, travel, rotation, ratio} of cases) {
      if (ratio) add({severity:ratio.value > 1 ? "warn" : "info", source, edgeId:ratio.row.edgeId, message:`Peak stress ratio ${fixed(ratio.value)}`});
      if (travel) add({severity:"info", source, nodeId:travel.row.nodeId,
        message:`Largest operating translation ${fixed(travel.value * 1000)} mm`});
      if (rotation) add({severity:"info", source, nodeId:rotation.row.nodeId,
        message:`Largest operating rotation vector ${fixed(rotation.value * 180 / Math.PI)}° · Linear kinematics`});
    }
    const group = (title: string, rows: Issue[], open = false) => {
      if (!rows.length) return;
      const details = document.createElement("details");
      details.open = open;
      const heading = document.createElement("summary");
      heading.textContent = title;
      details.append(heading, ...rows.map(this.row));
      this.output.append(details);
    };
    if (screens.length) {
      const rows = screenRows(screens);
      group("Bilinear stops · Unscaled nodal reactions · Post-yield motion excluded", rows);
    }
    group(`Structural warnings (${warnings.length})`, warnings.map(message => ({severity:"warn", source:"Stress", message})));
  }
}
