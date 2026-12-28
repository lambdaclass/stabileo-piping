import { ReportViews } from "./report-views.ts";
import type { ColorProperty, DrawingView, PipingViewer3D } from "./viewer3d.ts";
import type { CutBox } from "./section-box.ts";
import type { CasePoint } from "./load-cases.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";
import type { Units } from "./units.ts";

const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;

export class ViewReview {
  private key = "";
  private views = new Map<string, DrawingView>();
  private readonly list = el("saved-views") as HTMLSelectElement;
  private factor = 1;

  readonly report: ReportViews;

  constructor(private viewer: PipingViewer3D, private sync: (property?: ColorProperty) => void,
    revision: () => string | undefined) {
    this.report = new ReportViews(viewer, () => [this.list.value, this.views.get(this.list.value)], revision);
    const status = (message: string) => { el("view-message").textContent = message; };
    const fields = el("cut-fields");
    for (const [key, label] of [["center","Centre"],["size","Size"],["degrees","Rotate °"]]) {
      const row = document.createElement("div");
      row.textContent = label;
      for (const axis of "XYZ") {
        const field = document.createElement("input");
        field.id = "cut-" + key + axis;
        field.type = "number";
        field.step = key === "degrees" ? "5" : "0.1";
        field.setAttribute("aria-label", label + " " + axis);
        row.append(field);
      }
      fields.append(row);
    }
    el("cut-selection").onclick = () => {
      const margin = input("cut-margin").valueAsNumber / this.factor;
      if (!(margin >= 0)) return status("Choose a non-negative margin.");
      const box = viewer.selectionBox(margin);
      if (!box) return status("Select a run, point or obstacle first.");
      viewer.setCut(box);
      this.renderBox();
      viewer.fitCut();
      status("Cut active · only the drawing is clipped.");
    };
    el("cut-apply").onclick = () => {
      const read = (key: keyof CutBox) => [..."XYZ"].map(axis =>
        input("cut-" + key + axis).valueAsNumber / (key === "degrees" ? 1 : this.factor)) as Vec3;
      try {
        viewer.setCut({center:read("center"), size:read("size"), degrees:read("degrees")});
        status("Cut updated.");
      } catch { status("Use finite values and positive sizes."); }
    };
    el("cut-fit").onclick = () => viewer.fitCut();
    el("cut-clear").onclick = () => {
      viewer.setCut();
      this.renderBox();
      viewer.setViewPreset("pipes");
      status("Cut cleared.");
    };
    for (const mode of ["hide","only","fade","all"] as const) {
      document.querySelector<HTMLButtonElement>(`[data-vis="${mode}"]`)!.onclick = () => this.setVisibility(mode);
    }
    el("view-walk").onclick = () => {
      const reason=viewer.startWalk();
      if(reason) return status(reason);
      (el("view-tools") as HTMLDetailsElement).open=false;
      status("");
    };
    el("view-pivot").onclick = () => status(viewer.pivotSelection() ? "Orbit centred on selection." : "Select an object first.");
    el("view-back").onclick = () => {
      status(viewer.previousCamera() ? "Previous camera." : "No earlier camera.");
      sync();
    };
    el("view-save").onclick = () => {
      const name = input("view-name").value.trim();
      if (!name || this.views.has(name)) return status("Enter a new view name.");
      this.views.set(name, viewer.captureView());
      input("view-name").value = "";
      this.persist(name);
    };
    el("view-open").onclick = () => {
      const view = this.views.get(this.list.value);
      if (!view) return;
      try { viewer.restoreView(view); } catch { return status("This view is invalid."); }
      this.renderBox();
      sync(view.property);
      const current=viewer.captureView();
      const warnings=[view.reference!==current.reference && "Structure differs.",view.catalog!==current.catalog && "Catalog differs."].filter(Boolean);
      status(warnings.length ? warnings.join(" ")+" Load the original reference separately." : "View restored.");
    };
    el("view-delete").onclick = () => {
      this.report.remove(this.list.value);
      this.views.delete(this.list.value);
      this.persist();
    };
    el("view-tools-close").onclick = () => { (el("view-tools") as HTMLDetailsElement).open = false; };
  }

  setVisibility(mode: "hide" | "only" | "fade" | "all", edge?: number) {
    const message = el("view-message");
    if (!this.viewer.visibility(mode,edge)) {
      message.textContent = "Select a run or equipment first.";
      return;
    }
    this.sync();
    const state = this.viewer.captureView();
    message.textContent = `${state.hidden.length} hidden · ${state.faded.length} faded`;
  }

  setUnits(units: Units): void {
    const factor = units.value("length", 1);
    const margin = input("cut-margin");
    margin.value = String(+(margin.valueAsNumber * factor / this.factor).toFixed(6));
    this.factor = factor;
    el("cut-unit").textContent = units.label("length");
    this.renderBox();
  }

  reset(net: PipingNetwork): void {
    this.viewer.resetReview();
    this.renderBox();
    this.views.clear();
    input("view-name").value = "";
    el("view-message").textContent = "";
    (el("view-tools") as HTMLDetailsElement).open = false;
    const identity = JSON.stringify([net.name, net.nodes.map(n=>[n.id,n.position]),net.edges.map(e=>[e.id,e.from,e.to])]);
    let hash = 2166136261;
    for (let i=0; i<identity.length; i++) hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
    this.key = "piping.views.v1." + hash;
    try {
      this.views = new Map(JSON.parse(localStorage.getItem(this.key) ?? "[]"));
    } catch { el("view-message").textContent = "Saved views unavailable."; }
    this.renderList();
  }

  revealTarget(kind: "node" | "edge", id: number, point?: CasePoint): void {
    const changed = kind === "edge" ? this.viewer.revealEdge(id) : this.viewer.revealNode(id, point);
    if (!changed) return;
    this.renderBox();
    this.sync();
    el("view-message").textContent = `Visibility updated to show ${kind === "edge" ? "E" : "N"}${id}.`;
  }

  private renderBox() {
    const box = this.viewer.captureView().box;
    el("cut-fields").hidden = !box;
    el("cut-flag").hidden = !box;
    if (!box) return;
    for (const key of ["center","size","degrees"] as const) {
      box[key].forEach((x,i) => {
        input("cut-" + key + "XYZ"[i]).value = String(+(x * (key === "degrees" ? 1 : this.factor)).toFixed(6));
      });
    }
  }

  private renderList() {
    this.list.replaceChildren(...[...this.views.keys()].map(name => new Option(name,name)));
    for (const id of ["saved-views","view-open","view-delete","view-attach"]) el(id).toggleAttribute("disabled", !this.views.size);
  }

  private persist(name?: string) {
    this.renderList();
    if (name) this.list.value = name;
    try {
      localStorage.setItem(this.key, JSON.stringify([...this.views]));
      el("view-message").textContent = name ? "Saved on this browser." : "View removed.";
    } catch { el("view-message").textContent = "Browser storage unavailable. Changes last this session."; }
  }
}
