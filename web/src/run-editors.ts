// Keep the row, selection button and any run endpoints stable for selection, focus and scrolling.
// On large lines build only the visible editors plus a margin for keyboard travel.
type GridRow = { left: string; cells: () => string };

export class GridEditors {
  private readonly body: HTMLTableSectionElement;
  private readonly scroll: HTMLElement;
  private rows: HTMLTableRowElement[] = [];
  private cells: (() => string)[] = [];
  private mounted = new Set<number>();
  private dirty = new Set<number>();

  private readonly empty: string;
  private readonly fixedCells: number;

  constructor(table: HTMLTableElement, fixedCells: number, noun: "runs" | "points" | "supports") {
    this.fixedCells = fixedCells;
    this.empty = `<tr><td colspan="${table.tHead!.rows[0].cells.length}" class="empty-hint">No ${noun} in this line.</td></tr>`;
    this.body = table.tBodies[0];
    this.scroll = table.parentElement!;
    this.scroll.addEventListener("scroll", this.refresh, { passive: true });
    new ResizeObserver(this.refresh).observe(this.scroll);
    table.addEventListener("focusin", (event) => {
      const i = this.index(event.target);
      if (i >= 0) this.near(i);
    });
    // Preserve an uncommitted value even if the user scrolls while a solve is pending.
    const keep = (event: Event) => {
      const i = this.index(event.target);
      if (i >= 0) this.dirty.add(i);
    };
    table.addEventListener("input", keep, true);
    table.addEventListener("change", keep, true);
  }

  render(rows: GridRow[], windowed: boolean): void {
    windowed = windowed && rows.length > 0;
    this.dirty.clear();
    this.mounted.clear();
    this.cells = windowed ? rows.map(row => row.cells) : [];
    this.body.classList.toggle("windowed-editors", windowed);
    this.body.innerHTML = rows.length
      ? rows.map(row => row.left + (windowed ? "" : row.cells()) + "</tr>").join("")
      : this.empty;
    this.rows = windowed ? Array.from(this.body.rows) : [];
    if (!windowed) return;
    // Keep both tab-entry points available while the dock is closed.
    for (let i = 0; i < Math.min(32, rows.length); i++) this.mount(i);
    this.mount(rows.length - 1);
    this.refresh();
  }

  prepare(id: number): void {
    const i = this.rows.findIndex(row => Number(row.dataset.selectEdge ?? row.dataset.selectNode) === id);
    if (i >= 0) this.near(i);
  }

  private index(target: EventTarget | null): number {
    const tr = target instanceof Element ? target.closest("tr") : null;
    return tr && tr.parentElement === this.body ? tr.sectionRowIndex : -1;
  }

  private near(i: number): void {
    for (let j = i - 1; j <= i + 1; j++) this.mount(j);
  }

  private mount(i: number): void {
    if (!this.rows[i] || this.mounted.has(i)) return;
    this.rows[i].insertAdjacentHTML("beforeend", this.cells[i]());
    this.mounted.add(i);
  }

  private refresh = (): void => {
    const n = this.rows.length;
    if (!n || this.scroll.closest("[hidden]")) return;
    const height = this.scroll.clientHeight;
    if (!height) return;
    const top = this.scroll.scrollTop;
    // Read before writing. Binary search also works with nonuniform row heights.
    const lower = (position: number) => {
      let a = 0, b = n;
      while (a < b) {
        const m = (a + b) >>> 1;
        if (this.rows[m].offsetTop < position) a = m + 1;
        else b = m;
      }
      return a;
    };
    const start = Math.max(0, lower(top) - 12);
    const end = Math.min(n, lower(top + height) + 12);
    const focused = this.index(document.activeElement);
    for (let i = start; i < end; i++) this.mount(i);
    for (const i of this.mounted) {
      if (i === 0 || i === n - 1 || (i >= start && i < end) ||
          Math.abs(i - focused) <= 1 || this.dirty.has(i)) continue;
      const row = this.rows[i];
      const last = row.cells[this.fixedCells - 1];
      // Remove the whole suffix including inter-cell text nodes.
      while (row.lastChild !== last) row.lastChild!.remove();
      this.mounted.delete(i);
    }
  };
}
