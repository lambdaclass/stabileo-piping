// Result tables are views. CSV and print read the case data, never these rows.
// Keep one builder per hidden body until the final tab and subtab are visible.
export class ResultRows {
  private readonly pending = new Map<HTMLTableSectionElement, () => string>();
  private readonly onReveal: (body: HTMLTableSectionElement) => void;
  private readonly visibility = new MutationObserver(() => {
    for (const [body, build] of this.pending) {
      if (body.closest("[hidden]")) continue;
      this.pending.delete(body);
      body.innerHTML = build();
      this.onReveal(body);
    }
    if (!this.pending.size) this.visibility.disconnect();
  });

  constructor(onReveal: (body: HTMLTableSectionElement) => void) {
    this.onReveal = onReveal;
  }

  clear(): void {
    this.visibility.disconnect();
    this.pending.clear();
  }

  render(table: HTMLTableElement, defer: boolean, build: () => string): void {
    const body = table.tBodies[0];
    if (!defer || !body.closest("[hidden]")) {
      this.pending.delete(body);
      if (!this.pending.size) this.visibility.disconnect();
      body.innerHTML = build();
      return;
    }
    // New case, solve or units. Never reveal rows from the previous view.
    body.replaceChildren();
    if (!this.pending.has(body)) {
      // An open tab can move behind a closed dock or another result grid.
      // Observe only the visibility flags on this path, without layout reads.
      for (let el: HTMLElement | null = table; el; el = el.parentElement)
        this.visibility.observe(el, { attributes: true, attributeFilter: ["hidden"] });
    }
    this.pending.set(body, build);
  }
}
