import type { DrawingView, PipingViewer3D } from "./viewer3d.ts";

interface Sheet {
  url?: string;
  image?: HTMLImageElement;
  failed?: boolean;
  framing: string;
}

// Restoring a camera via orbit controls can move the eye by a few floating-point
// units. Compare drawing settings exactly, allowing only sub-micron camera drift.
function sameView(saved: DrawingView, current: DrawingView): boolean {
  const {pose: a, ...left} = saved;
  const {pose: b, ...right} = current;
  const samePoint = (p: number[], q: number[]) => Array.isArray(p) && p.length === 3 &&
    p.every((v, i) => Number.isFinite(v) && Math.abs(v - q[i]) < 1e-8);
  return !!a && a.orthographic === b.orthographic && a.zoom === b.zoom &&
    samePoint(a.eye, b.eye) && samePoint(a.target, b.target) &&
    JSON.stringify(left) === JSON.stringify(right);
}

/** An explicit, session-only appendix. The viewer is never driven by printing. */
export class ReportViews {
  private readonly sheets = new Map<string, Sheet>();
  private readonly panel = document.getElementById("report-views")!;
  private readonly status = document.getElementById("view-attachment")!;
  private stamp?: string;
  private notice = "";

  constructor(private viewer: PipingViewer3D, selected: () => [string, DrawingView | undefined],
    private revision: () => string | undefined) {
    document.getElementById("view-attach")!.onclick = () => void this.attach(...selected());
  }

  private async attach(name: string, saved?: DrawingView) {
    if (!saved || !name.trim() || name.length > 64) return this.message("Save a named view first.");
    const stamp = this.revision();
    if (!stamp) return this.message("Finish editing and solve the current model first.");
    if (this.stamp && stamp !== this.stamp) this.invalidate();
    if (this.sheets.has(name)) return this.message("Already attached. Remove it in Reports to capture it again.");

    const sheet: Sheet = {framing: ""};
    try {
      const {view, framing} = this.viewer.modelViewForReport();
      if (view.reference !== saved.reference || view.catalog !== saved.catalog)
        throw Error("Structure or catalog changed. Save a new view.");
      if (!sameView(saved, view)) throw Error("Open the selected view or save the current framing under a new name.");
      sheet.framing = framing;
      this.sheets.set(name, sheet);
      this.stamp = stamp;
      this.render();
      this.message("Capturing " + name + "…");
      // captureImage draws synchronously. Subsequent camera navigation cannot
      // change those pixels. A dropped or superseded sheet must never return.
      const png = await this.viewer.captureImage("Model geometry · Do not scale");
      if (this.sheets.get(name) !== sheet) return;
      if (this.revision() !== stamp) return this.invalidate();
      const image = new Image();
      image.alt = name;
      sheet.url = URL.createObjectURL(png);
      image.src = sheet.url;
      await image.decode();
      if (this.sheets.get(name) !== sheet) return;
      if (this.revision() !== stamp) return this.invalidate();
      sheet.image = image;
      this.notice = "";
      this.render();
      this.message(name + " attached · " + this.sheets.size + " in Reports → Print / PDF.");
    } catch (err) {
      if (this.sheets.get(name) === sheet) {
        sheet.failed = true;
        this.render();
      } else if (sheet.framing) return;
      this.message(err instanceof Error ? err.message : "Cannot attach this view.");
    }
  }

  private message(text: string) { this.status.textContent = text; }

  remove(name: string) {
    const sheet = this.sheets.get(name);
    if (!sheet) return;
    if (sheet.url) URL.revokeObjectURL(sheet.url);
    this.sheets.delete(name);
    if (!this.sheets.size) this.stamp = undefined;
    this.message("Removed " + name + " from Print / PDF.");
    this.render();
  }

  invalidate() {
    if (!this.sheets.size) return;
    for (const sheet of this.sheets.values()) if (sheet.url) URL.revokeObjectURL(sheet.url);
    this.sheets.clear();
    this.stamp = undefined;
    this.notice = "Model, drawing or revision changed. Attach the views again or continue with tables only.";
    this.message(this.notice);
    this.render();
  }

  private render() {
    document.getElementById("print-root")!.querySelectorAll(".print-view").forEach(node => node.remove());
    this.panel.replaceChildren();
    this.panel.hidden = !this.notice && !this.sheets.size;
    const row = (title: string, label: string, action: () => void, img?: HTMLImageElement) => {
      const section = document.createElement("div");
      const text = document.createElement("span");
      text.textContent = title;
      const button = document.createElement("button");
      button.className = "btn btn-xs";
      button.type = "button";
      button.textContent = label;
      button.onclick = action;
      if (img) section.append(img.cloneNode());
      section.append(text, button);
      this.panel.append(section);
    };
    if (this.notice) row(this.notice, "Tables only", () => {
      this.notice = "";
      this.message("");
      this.render();
    });
    for (const [name, sheet] of this.sheets) {
      const description = sheet.failed ? "Capture failed. Remove and retry." : sheet.image ? sheet.framing : "Capturing…";
      row("Print / PDF · " + name + " · " + description,
        "Remove", () => this.remove(name), sheet.image);
    }
  }

  /** Reuse decoded images for synchronous print, including a second print. */
  figures(identity: string): HTMLElement[] {
    if (this.stamp && this.stamp !== this.revision()) this.invalidate();
    if (this.notice) throw Error(this.notice);
    const figures: HTMLElement[] = [];
    for (const [name, sheet] of this.sheets) {
      if (sheet.failed) throw Error("Remove the failed capture of " + name + " in Reports and retry.");
      if (!sheet.image?.complete || !sheet.image.naturalWidth) throw Error("Wait for the views to finish or remove them.");
      const figure = document.createElement("figure");
      figure.className = "print-view";
      const title = document.createElement("h2");
      title.textContent = "Model view " + (figures.length + 1) + " · " + name;
      const caption = document.createElement("figcaption");
      caption.textContent = identity + " · " + sheet.framing;
      figure.append(title, caption, sheet.image);
      figures.push(figure);
    }
    return figures;
  }
}
