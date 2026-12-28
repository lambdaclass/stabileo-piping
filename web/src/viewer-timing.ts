// Start-to-start intervals for consecutive frames that actually moved the
// camera. Neither idle animation frames nor the gap between gestures count.
export class NavigationWindow {
  private previous?: number;
  readonly intervals: number[] = [];

  push(start: number, changed: boolean): boolean {
    const last = this.previous;
    this.previous = changed && Number.isFinite(start) ? start : undefined;
    if (this.previous === undefined || last === undefined || start <= last) return false;
    this.intervals.push(start - last);
    if (this.intervals.length > 120) this.intervals.shift();
    return true;
  }

  summary() {
    const sorted = [...this.intervals].sort((a,b) => a-b);
    const count = sorted.length;
    if (!count) return;
    const median = (sorted[(count - 1) >> 1] + sorted[count >> 1]) / 2;
    return { count, median, p95: sorted[Math.ceil(count * .95) - 1] };
  }
}

export function bindNavigationTiming(viewer: { onFrameSample?: (start: number, changed: boolean) => void },
  stage: HTMLElement, toggle: HTMLInputElement, panel: HTMLElement) {
  const count = panel.querySelector("small")!;
  const [median, p95] = panel.querySelectorAll("b");
  const state = panel.querySelector("span")!;
  const chart = panel.querySelector("path")!;
  const reset = panel.querySelector("button")!;
  const close = panel.querySelectorAll("button")[1];
  let samples = new NavigationWindow();
  let scene: string | undefined;
  let refreshAt = 0, dirty = false, lastState = "";

  function update() {
    const stats = samples.summary();
    count.textContent = stats ? stats.count + (stats.count === 1 ? " interval" : " intervals") : "Orbit, pan or zoom";
    median.textContent = stats ? stats.median.toFixed(1) : "—";
    p95.textContent = stats ? stats.p95.toFixed(1) : "—";
    const values = samples.intervals;
    const scale = 22 / Math.max(1, ...values);
    chart.setAttribute("d", values.map((v,i) => "M" + (120-values.length+i) + " 24v-" + (v*scale).toFixed(1)).join(""));
    dirty = false;
  }
  function clear() {
    scene = stage.dataset.sceneBuilds;
    samples = new NavigationWindow();
    refreshAt = 0;
    update();
  }
  function sample(start: number, changed: boolean) {
    if (scene !== stage.dataset.sceneBuilds) clear();
    const mode = stage.dataset.occlusionState ?? "off";
    if (mode !== lastState) {
      lastState = mode;
      state.textContent = mode === "overview" ? "Symbols" : mode === "paused" ? "AO paused"
        : mode === "active" ? "AO active" : "AO off";
    }
    if (samples.push(start, changed && !document.hidden)) dirty = true;
    if (dirty && (!changed || start >= refreshAt)) {
      update();
      refreshAt = start + 250;
    }
  }
  reset.onclick = clear;
  const interrupt = () => samples.push(0, false);
  function enable() {
    panel.hidden = !toggle.checked;
    viewer.onFrameSample = toggle.checked ? sample : undefined;
    if (toggle.checked) {
      clear();
      document.addEventListener("visibilitychange", interrupt);
    } else document.removeEventListener("visibilitychange", interrupt);
  }
  toggle.onchange = enable;
  close.onclick = () => {
    toggle.checked = false;
    enable();
    toggle.closest("details")?.querySelector("summary")?.focus();
  };
  enable();
}
