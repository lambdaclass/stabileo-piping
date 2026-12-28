import type { LoadCase } from "./load-cases.ts";
import { modelReference } from "./model-reference.ts";
import type { ReportId } from "./reports.ts";
import type { PipingEdge } from "./types.ts";

type Row = {
  button: HTMLButtonElement;
  label: string;
  id: number;
  name: string;
  edge?: { edgeId: number; from: number; to: number };
  point?: string;
};
type Source = () => { edges: PipingEdge[]; cases: LoadCase[] };

function query(text: string, report: ReportId) {
  let term = text.trim().toLowerCase();
  const scope = /^(l\d+)(?:\s+|$)/.exec(term);
  if (scope) term = term.slice(scope[0].length);
  const station = report === "displacements" && /(?:^|\s)(near|mid|far)$/.exec(term);
  if (station) term = term.slice(0, station.index).trimEnd();
  const prefix = report === "elements" ? "e" : "n";
  const ref = modelReference(/^\d+$/.test(term) ? prefix + term : term);
  const literal = term.replace(/^"(.+)"$/, "$1");
  return (row: Row) => {
    if (scope && row.label.toLowerCase() !== scope[1]) return false;
    if (station && row.point !== station[1]) return false;
    if (ref) return row.edge ? ref.matches(row.edge) : row.id === ref.node;
    return row.name.includes(literal);
  };
}

/** Index only the linked rows in the current report, on demand. The existing
 * location action owns case selection and checks the model again on every hit. */
export class ReportFind {
  private readonly toggle = document.querySelector<HTMLButtonElement>("#btn-report-find")!;
  private readonly bar = document.getElementById("report-find")!;
  private readonly body = document.getElementById("report-body")!;
  private readonly input = document.querySelector<HTMLInputElement>("#report-query")!;
  private readonly previous = document.querySelector<HTMLButtonElement>("#report-previous")!;
  private readonly next = document.querySelector<HTMLButtonElement>("#report-next")!;
  private readonly status = document.getElementById("report-count")!;
  private report?: ReportId;
  private rows?: Row[];
  private hits: Row[] = [];
  private index = -1;
  private readonly source: Source;

  constructor(source: Source) {
    this.source = source;
    this.toggle.onclick = () => this.bar.hidden ? this.open() : this.close();
    this.input.oninput = () => this.search();
    this.previous.onclick = () => this.move(-1);
    this.next.onclick = () => this.move(1);
    document.getElementById("report-close")!.onclick = () => this.close();
    this.bar.onkeydown = e => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      } else if (e.key === "Enter" && e.target === this.input) {
        e.preventDefault();
        if (!e.repeat) this.move(e.shiftKey ? -1 : 1);
      }
    };
  }

  reset() {
    this.rows = undefined;
    this.hits = [];
    this.index = -1;
    this.report = undefined;
    this.toggle.hidden = this.bar.hidden = true;
    this.toggle.setAttribute("aria-expanded", "false");
    this.input.value = this.status.textContent = "";
  }

  render(report: ReportId) {
    if (!this.body.querySelector("[data-locate-id]")) return this.reset();
    if (report !== this.report) this.reset();
    this.report = report;
    this.toggle.hidden = false;
    this.rows = undefined;
    if (!this.bar.hidden) this.search();
  }

  open() {
    if (!this.report || !this.toggle.getClientRects().length) return false;
    this.bar.hidden = false;
    this.toggle.setAttribute("aria-expanded", "true");
    this.input.placeholder = this.report === "elements" ? "E1, 20>30, tag or L2 E1"
      : this.report === "displacements" ? "N2, tag or L2 N2 mid" : "N3, tag or L2 N3";
    this.search();
    this.input.focus();
    this.input.select();
    return true;
  }

  private close() {
    const button = this.hits[this.index]?.button ?? this.toggle;
    this.bar.hidden = true;
    this.toggle.setAttribute("aria-expanded", "false");
    this.rows = undefined;
    this.hits = [];
    this.index = -1;
    button.focus();
  }

  private collect(): Row[] {
    const { edges, cases } = this.source();
    const byId = new Map(edges.map(({ id, from, to }) => [id, { edgeId: id, from, to }]));
    const labels = new Map(cases.map(c => [c.key, c.name]));
    return Array.from(this.body.querySelectorAll<HTMLButtonElement>("[data-locate-id]"), button => {
      const id = Number(button.dataset.locateId);
      return {
        button, id, label: labels.get(button.dataset.locateCase!)!, point: button.dataset.locatePoint,
        edge: this.report === "elements" ? byId.get(id) : undefined,
        name: button.textContent!.toLowerCase(),
      };
    });
  }

  private search() {
    const text = this.input.value.trim();
    this.hits = text ? (this.rows ??= this.collect()).filter(query(text, this.report!)) : [];
    this.next.disabled = this.previous.disabled = !this.hits.length;
    this.current();
  }

  current(button?: HTMLButtonElement) {
    if (this.bar.hidden) return;
    this.index = button ? this.hits.findIndex(row => row.button === button) : -1;
    const hit = this.hits[this.index];
    const count = this.hits.length;
    this.status.textContent = hit
      ? `${this.index + 1} of ${count} · ${hit.label} · ${hit.edge ? "E" : "N"}${hit.id}${hit.point ? " · " + hit.point : ""}`
      : !this.input.value.trim() ? "Enter to locate · Shift+Enter to go back"
      : count ? `${count} ${count === 1 ? "match" : "matches"} · Enter to locate` : "No matching rows in this report";
  }

  private move(step: number) {
    const n = this.hits.length;
    if (!n) return;
    const i = this.index < 0 ? (step > 0 ? 0 : n - 1) : (this.index + step + n) % n;
    const button = this.hits[i].button;
    if (!this.body.contains(button)) return;
    button.click();
    this.input.focus({ preventScroll: true });
    const current = this.hits[this.index]?.button;
    if (!current) return;
    // Show the case caption and units with the row whenever they fit. The
    // inner table can scroll independently of the inspector in long cases.
    const wrap = current.closest<HTMLElement>(".table-wrap")!;
    const header = wrap.querySelector("thead")!.getBoundingClientRect().height;
    wrap.scrollTop += current.getBoundingClientRect().top - wrap.getBoundingClientRect().top - header - 5;
    const dock = document.getElementById("inspector-body")!;
    const start = dock.getBoundingClientRect().top + this.bar.offsetHeight + 5;
    const caption = wrap.closest(".report-block")!.getBoundingClientRect().top;
    const end = current.getBoundingClientRect().bottom + 6;
    dock.scrollTop += Math.max(caption - start, end - dock.getBoundingClientRect().bottom);
  }
}
