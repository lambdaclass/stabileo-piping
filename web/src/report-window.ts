/// <reference types="vite/client" />
import style from "./report-window.css?inline";
import { tableToHtml, type ReportTable } from "./reports.ts";

interface ReportView {
  project: string;
  summary: boolean;
  report: string;
  basis: string;
  units: string;
  verdict: string;
  reason: string;
  preview: boolean;
  tables: ReportTable[];
}

type Sheet = { popup: Window; doc: Document };

// A single document owned by this workbench tab. Never address another
// session by window name or write into a tab that has navigated elsewhere.
export class ReportWindow {
  private sheet?: Sheet;

  constructor() {
    window.addEventListener("pagehide", () => {
      const sheet = this.current();
      if (!sheet) return;
      this.clear("Workbench disconnected. Reopen the report from the model.");
      this.sheet = undefined;
      sheet.popup.close();
    });
  }

  private current() {
    const sheet = this.sheet;
    if (!sheet) return;
    try {
      if (!sheet.popup.closed && sheet.popup.document === sheet.doc) return sheet;
    } catch { /* The user navigated to another origin. */ }
    this.sheet = undefined;
  }

  get active() { return !!this.current(); }

  open(): boolean {
    const current = this.current();
    if (current) {
      current.popup.focus();
      return true;
    }
    const popup = window.open("", "_blank", "popup,width=1240,height=780,resizable=yes,scrollbars=yes");
    if (!popup || popup.closed) return false;
    popup.opener = null;
    const doc = popup.document;
    doc.documentElement.lang = "en";
    const css = doc.createElement("style");
    css.textContent = style;
    doc.head.append(css);
    doc.body.innerHTML = `<header>
      <div class="bar"><strong>Stabileo Piping</strong><span id="source"></span>
        <button type="button">Close</button></div>
      <div class="project"><h1></h1><span id="verdict"></span></div>
      <p id="reason"></p>
      <div class="basis"><b id="report"></b><span id="case"></span><span id="units"></span></div>
      </header>
      <p id="status" role="status"></p>
      <main></main>`;
    doc.querySelector("button")!.onclick = () => popup.close();
    this.sheet = {popup, doc};
    popup.addEventListener("pagehide", () => {
      if (this.sheet?.doc !== doc) return;
      this.clear("Disconnected. Open a new report from the workbench.");
      this.sheet = undefined;
    }, {once:true});
    this.clear("Preparing report…");
    return true;
  }

  clear(message: string) {
    const doc = this.current()?.doc;
    if (!doc) return;
    doc.title = "Report · Stabileo Piping";
    doc.querySelector("main")!.replaceChildren();
    doc.querySelectorAll("h1, #reason, #verdict, #report, #case, #units").forEach(el => el.textContent = "");
    doc.getElementById("source")!.textContent = "Report on hold";
    doc.getElementById("status")!.textContent = message;
    doc.body.dataset.state = "hold";
  }

  render(view: ReportView, ratioColor: (r: number) => string) {
    const doc = this.current()?.doc;
    if (!doc) return;
    // The print variant escapes input fields and omits the workbench's 3D navigation controls.
    const html = view.tables.map(table => tableToHtml(table, ratioColor, "h2")).join("");
    doc.title = view.report + " · " + view.project;
    doc.body.dataset.state = view.preview ? "preview" : "live";
    doc.querySelector("h1")!.textContent = view.project;
    doc.getElementById("source")!.textContent = view.preview ? "Static preview · saved results" : "Live report · read only";
    doc.body.classList.toggle("summary", view.summary);
    doc.getElementById("verdict")!.textContent = view.verdict;
    doc.getElementById("reason")!.textContent = view.reason;
    doc.getElementById("report")!.textContent = view.report;
    doc.getElementById("case")!.textContent = view.basis;
    doc.getElementById("units")!.textContent = view.units;
    doc.getElementById("status")!.textContent = html ? "" : "No table is available for this selection.";
    doc.querySelector("main")!.innerHTML = html;
  }
}
