import "./styles.css";
import { engine } from "./engine.ts";
import {
  normalizeBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  STANDARD_DNS,
  STANDARD_SCHEDULES,
  type HydrotestResult,
  type McpToolDefinition,
  type ObstacleBox,
  type OccasionalStressResult,
  type PipingBundle,
  type PipingEdge,
  type PipingNetwork,
  type PipingNode,
  type RouteBuildRequest,
  type SelectionTarget,
  type SupportKind,
  type Vec3,
} from "./types.ts";
import {
  B313_STRESS_BANDS,
  VELOCITY_BANDS,
  PipingViewer3D,
  headColor,
  stressRatioColor,
  type CameraPreset,
  type ViewColorMode,
} from "./viewer3d.ts";

type InspectorTab = "overview" | "stress" | "hydraulics" | "edit";
type HydraulicsSubTab = "nodes" | "edges" | "pumps";
type ToastKind = "ok" | "warn" | "fail";

const DEFAULT_ROUTE_OBSTACLES: ObstacleBox[] = [
  {
    id: "OBS-HX1",
    name: "Exchanger Envelope",
    min: [6.0, -1.5, 0.0],
    max: [10.0, 2.0, 4.2],
    marginM: 0.25,
  },
  {
    id: "OBS-COL1",
    name: "Structural Bent",
    min: [12.5, -1.0, 0.0],
    max: [13.5, 3.0, 4.6],
    marginM: 0.2,
  },
];

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtSci(v: number): string {
  if (v === 0) return "0.00";
  return Math.abs(v) < 1e-3 || Math.abs(v) >= 1e4 ? v.toExponential(2) : v.toFixed(3);
}

function fmtUsd(v: number): string {
  return v > 0 ? `$${Math.round(v).toLocaleString("en-US")}` : "—";
}

function vec3Norm(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "piping-network"
  );
}

function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function supportLabel(s: SupportKind): string {
  switch (s.kind) {
    case "free":
      return "Free";
    case "anchor":
      return "Anchor";
    case "rest":
      return "Rest";
    case "guide":
      return "Guide";
    case "lineStop":
      return "Line Stop";
    case "spring":
      return `Spring (${s.rateKnM.toFixed(0)} kN/m)`;
    case "flexible":
      return "Flexible";
  }
}

function buildSupport(kind: string, param: number): SupportKind {
  switch (kind) {
    case "anchor":
      return { kind: "anchor" };
    case "rest":
      return { kind: "rest", friction: param };
    case "guide":
      return { kind: "guide", clearanceM: 0.003, friction: param };
    case "lineStop":
      return { kind: "lineStop", clearanceM: 0, friction: param };
    case "spring":
      return { kind: "spring", rateKnM: Math.max(1, param || 100) };
    default:
      return { kind: "free" };
  }
}

function renderMarkdownLite(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inList = false;
  let inTable = false;

  const closeOpen = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
    }
  };

  const fmtInline = (text: string): string =>
    escapeHtml(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeOpen();
      continue;
    }

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (!inTable) {
        inTable = true;
        out.push(
          `<table><thead><tr>${cells.map((c) => `<th>${fmtInline(c)}</th>`).join("")}</tr></thead><tbody>`,
        );
      } else {
        out.push(`<tr>${cells.map((c) => `<td>${fmtInline(c)}</td>`).join("")}</tr>`);
      }
      continue;
    }

    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
    }

    if (trimmed.startsWith("### ")) {
      closeOpen();
      out.push(`<h3>${fmtInline(trimmed.slice(4))}</h3>`);
    } else if (trimmed.startsWith("## ")) {
      closeOpen();
      out.push(`<h2>${fmtInline(trimmed.slice(3))}</h2>`);
    } else if (trimmed.startsWith("# ")) {
      closeOpen();
      out.push(`<h1>${fmtInline(trimmed.slice(2))}</h1>`);
    } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${fmtInline(trimmed.slice(2))}</li>`);
    } else {
      closeOpen();
      out.push(`<p>${fmtInline(trimmed)}</p>`);
    }
  }

  closeOpen();
  return out.join("\n");
}

function populateSelects(selectIds: string[], values: readonly (string | number)[], selected: string | number): void {
  const html = values
    .map((v) => `<option value="${v}" ${String(v) === String(selected) ? "selected" : ""}>${v}</option>`)
    .join("");
  for (const id of selectIds) {
    byId<HTMLSelectElement>(id).innerHTML = html;
  }
}

class PipingWorkbenchApp {
  private bundle: PipingBundle = structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE);
  private mode: ViewColorMode = "stress";
  private selection: SelectionTarget = null;
  private showLabels = true;
  private inspectorCollapsed = false;
  private renderedEditorKey = "";
  private solveTimer: number | null = null;
  private mcpTools: McpToolDefinition[] = [];
  private mcpLoaded = false;
  private mcpReturnedNetwork: PipingNetwork | null = null;

  private readonly viewer: PipingViewer3D;
  private readonly resizeObserver: ResizeObserver;

  constructor() {
    const stageEl = byId<HTMLElement>("viewport-stage");
    const gizmoCanvas = byId<HTMLCanvasElement>("axis-gizmo");
    const tooltipEl = byId<HTMLElement>("hover-tooltip");

    this.viewer = new PipingViewer3D(stageEl, gizmoCanvas, tooltipEl, {
      onSelect: (target) => this.handleSelect(target),
    });

    this.resizeObserver = new ResizeObserver(() => {
      this.viewer.resize();
    });
    this.resizeObserver.observe(stageEl);

    populateSelects(["add-dn", "rt-dn"], STANDARD_DNS, 150);
    populateSelects(["add-schedule", "rt-sched"], STANDARD_SCHEDULES, "40");
    byId<HTMLTextAreaElement>("rt-obs-json").value = JSON.stringify(DEFAULT_ROUTE_OBSTACLES, null, 2);

    this.bindEvents();
    this.viewer.setColorMode(this.mode);
    this.viewer.setShowLabels(this.showLabels);
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    const init = await engine.init();
    this.updateEngineStatus(0);

    try {
      const res = await engine.loadExample("pump-to-vessel");
      this.loadBundle(res.bundle, false, res.solveMs);
      if (init.mode === "static") {
        this.toast("warn", "Static Preview", "WASM engine unavailable — showing fallback bundle.");
      }
    } catch (err) {
      this.loadBundle(structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE), false, 0);
      this.toast("fail", "Load Error", err instanceof Error ? err.message : String(err));
    }
  }

  private bindEvents(): void {
    // Example switcher
    document.querySelectorAll<HTMLButtonElement>("[data-example]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = btn.dataset.example;
        if (ex !== "pump-to-vessel" && ex !== "loop-network") return;
        document.querySelectorAll("[data-example]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        void this.loadExample(ex);
      });
    });

    // View color mode
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as ViewColorMode | undefined;
        if (!mode) return;
        this.setMode(mode);
      });
    });

    // Camera presets
    document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.preset as CameraPreset | undefined;
        if (!preset) return;
        this.viewer.setViewPreset(preset);
      });
    });

    // Labels toggle
    byId<HTMLButtonElement>("btn-toggle-labels").addEventListener("click", (e) => {
      this.showLabels = !this.showLabels;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.classList.toggle("active", this.showLabels);
      btn.setAttribute("aria-pressed", String(this.showLabels));
      this.viewer.setShowLabels(this.showLabels);
    });

    // Inspector collapse toggle
    byId<HTMLButtonElement>("btn-toggle-inspector").addEventListener("click", () => {
      this.inspectorCollapsed = !this.inspectorCollapsed;
      byId<HTMLElement>("workspace").classList.toggle("inspector-collapsed", this.inspectorCollapsed);
      const btn = byId<HTMLButtonElement>("btn-toggle-inspector");
      btn.textContent = this.inspectorCollapsed ? "◂ Inspector" : "Inspector ▸";
      btn.setAttribute("aria-expanded", String(!this.inspectorCollapsed));
      requestAnimationFrame(() => this.viewer.resize());
    });

    // Topbar actions
    byId<HTMLInputElement>("file-upload").addEventListener("change", (e) => {
      const input = e.currentTarget as HTMLInputElement;
      const file = input.files?.[0];
      if (file) {
        void this.importFile(file);
        input.value = "";
      }
    });

    byId<HTMLButtonElement>("btn-optimize-dn").addEventListener("click", () => void this.runOptimizeDn());
    byId<HTMLButtonElement>("btn-place-supports").addEventListener("click", () => void this.runPlaceSupports());
    byId<HTMLButtonElement>("btn-open-route").addEventListener("click", () => this.openModal("route-modal"));
    byId<HTMLButtonElement>("btn-open-checks").addEventListener("click", () => {
      this.openModal("checks-modal");
      void this.runOccasionalAndHydrotest();
    });
    byId<HTMLButtonElement>("btn-export-md").addEventListener("click", () => this.exportMarkdown());
    byId<HTMLButtonElement>("btn-open-mcp").addEventListener("click", () => {
      this.openModal("mcp-modal");
      if (!this.mcpLoaded) void this.loadMcpCatalog();
    });

    // Inspector tabs
    document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab as InspectorTab | undefined;
        if (tab) this.switchTab(tab);
      });
    });

    // Hydraulics sub-pills
    document.querySelectorAll<HTMLButtonElement>("[data-htab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const htab = btn.dataset.htab as HydraulicsSubTab | undefined;
        if (htab) this.switchHydraulicsTab(htab);
      });
    });

    // Operating condition live inputs
    const onOpChange = () => {
      this.syncInputsToOperatingCondition();
      this.scheduleLiveResolve();
    };
    byId<HTMLInputElement>("op-temp").addEventListener("input", onOpChange);
    byId<HTMLInputElement>("op-press").addEventListener("input", onOpChange);
    byId<HTMLInputElement>("op-install").addEventListener("input", onOpChange);
    byId<HTMLButtonElement>("btn-solve").addEventListener("click", () => {
      this.syncInputsToOperatingCondition();
      void this.resolveCurrentNetwork(true);
    });

    // Selection jump to Edit
    byId<HTMLButtonElement>("btn-jump-edit").addEventListener("click", () => this.switchTab("edit"));

    // Quick element picker in Edit tab
    byId<HTMLSelectElement>("quick-select").addEventListener("change", (e) => {
      const val = (e.currentTarget as HTMLSelectElement).value;
      if (!val) {
        this.handleSelect(null);
        return;
      }
      const [kind, rawId] = val.split(":");
      if (kind === "edge") this.handleSelect({ kind: "edge", id: Number(rawId) });
      else if (kind === "node") this.handleSelect({ kind: "node", id: Number(rawId) });
      else if (kind === "obstacle") this.handleSelect({ kind: "obstacle", id: rawId });
    });

    // Add pipe & obstacle forms
    byId<HTMLFormElement>("add-pipe-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleAddPipeLeg();
    });
    byId<HTMLFormElement>("add-obs-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleAddObstacle();
    });

    // Report & JSON exports in Edit disclosures
    byId<HTMLButtonElement>("btn-dl-md-2").addEventListener("click", () => this.exportMarkdown());
    byId<HTMLButtonElement>("btn-copy-md").addEventListener("click", () => {
      const md = this.bundle.report ?? "";
      if (!md) return;
      void navigator.clipboard.writeText(md).then(
        () => this.toast("ok", "Copied", "Markdown report copied to clipboard."),
        () => this.toast("warn", "Clipboard", "Unable to copy to clipboard."),
      );
    });
    byId<HTMLButtonElement>("btn-export-json").addEventListener("click", () => this.exportJson());

    // Route modal
    byId<HTMLButtonElement>("btn-rt-use-current").addEventListener("click", () => {
      byId<HTMLTextAreaElement>("rt-obs-json").value = JSON.stringify(
        this.bundle.network.obstacles,
        null,
        2,
      );
    });
    byId<HTMLFormElement>("route-form").addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submitAutoRoute();
    });

    // Checks modal
    byId<HTMLButtonElement>("btn-rerun-checks").addEventListener("click", () => {
      void this.runOccasionalAndHydrotest();
    });

    // MCP modal
    byId<HTMLButtonElement>("btn-mcp-run").addEventListener("click", () => void this.runMcpCommand());
    byId<HTMLButtonElement>("btn-mcp-inject").addEventListener("click", () => this.injectCurrentNetworkIntoMcp());
    byId<HTMLButtonElement>("btn-mcp-apply").addEventListener("click", () => {
      if (!this.mcpReturnedNetwork) return;
      this.bundle.network = structuredClone(this.mcpReturnedNetwork);
      this.closeModal("mcp-modal");
      void this.resolveCurrentNetwork(false);
      this.toast("ok", "Network Applied", "Evaluated returned MCP network live.");
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll<HTMLElement>("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.closeModal;
        if (id) this.closeModal(id);
      });
    });
    document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.hidden = true;
      });
    });

    // Global keyboard shortcuts (Escape closes modals, R resets view when not typing)
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((m) => {
          m.hidden = true;
        });
      } else if (
        (e.key === "r" || e.key === "R") &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        this.viewer.resetView();
      }
    });

    // Drag & drop import
    this.bindDragAndDrop();

    // Cleanup on unload
    window.addEventListener("beforeunload", () => {
      this.resizeObserver.disconnect();
      this.viewer.dispose();
    });
  }

  private bindDragAndDrop(): void {
    const overlay = byId<HTMLElement>("drop-overlay");
    let depth = 0;

    window.addEventListener("dragenter", (e) => {
      e.preventDefault();
      depth += 1;
      overlay.hidden = false;
    });
    window.addEventListener("dragover", (e) => {
      e.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.hidden = true;
    });
    window.addEventListener("drop", (e) => {
      e.preventDefault();
      depth = 0;
      overlay.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.importFile(file);
    });
  }

  private openModal(id: string): void {
    byId<HTMLElement>(id).hidden = false;
  }

  private closeModal(id: string): void {
    byId<HTMLElement>(id).hidden = true;
  }

  private switchTab(tab: InspectorTab): void {
    document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    (["overview", "stress", "hydraulics", "edit"] as const).forEach((t) => {
      byId<HTMLElement>(`tab-${t}`).hidden = t !== tab;
    });
  }

  private switchHydraulicsTab(tab: HydraulicsSubTab): void {
    document.querySelectorAll<HTMLButtonElement>("[data-htab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.htab === tab);
    });
    byId<HTMLElement>("hydraulics-nodes-wrap").hidden = tab !== "nodes";
    byId<HTMLElement>("hydraulics-edges-wrap").hidden = tab !== "edges";
    byId<HTMLElement>("hydraulics-pumps-wrap").hidden = tab !== "pumps";
  }

  private setMode(mode: ViewColorMode): void {
    this.mode = mode;
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === mode);
    });
    this.viewer.setColorMode(mode);
    this.renderLegend();
  }

  private updateEngineStatus(solveMs: number): void {
    const pill = byId<HTMLElement>("engine-status");
    const txt = byId<HTMLElement>("engine-status-text");
    pill.classList.toggle("live", engine.mode === "wasm");
    pill.classList.toggle("static", engine.mode !== "wasm");
    if (engine.mode === "wasm") {
      const ms = solveMs > 0 ? `${Math.round(solveMs)} ms` : "ready";
      txt.textContent = `WASM · ${ms}`;
    } else {
      txt.textContent = "Static";
    }
  }

  private toast(kind: ToastKind, title: string, message: string): void {
    const stack = byId<HTMLElement>("toast-stack");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.innerHTML = `<span class="toast-title">${escapeHtml(title)}</span><span class="toast-msg">${escapeHtml(message)}</span>`;
    stack.appendChild(el);
    window.setTimeout(() => {
      el.remove();
    }, 4200);
  }

  // ── Engine Actions ────────────────────────────────────────────────

  private async loadExample(name: "pump-to-vessel" | "loop-network"): Promise<void> {
    try {
      const res = await engine.loadExample(name);
      this.selection = null;
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, false, res.solveMs);
    } catch (err) {
      this.toast("fail", "Example Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async importFile(file: File): Promise<void> {
    try {
      const content = await file.text();
      const res = await engine.importText(content);
      this.selection = null;
      this.renderedEditorKey = "";
      document.querySelectorAll("[data-example]").forEach((b) => b.classList.remove("active"));
      this.loadBundle(res.bundle, false, res.solveMs);
      this.toast(
        res.warnings.length > 0 ? "warn" : "ok",
        `Imported ${res.format.toUpperCase()}`,
        `${file.name} (${res.bundle.network.edges.length} segs · ${Math.round(res.solveMs)} ms)`,
      );
    } catch (err) {
      this.toast("fail", "Import Error", err instanceof Error ? err.message : String(err));
    }
  }

  private syncInputsToOperatingCondition(): void {
    const net = this.bundle.network;
    if (net.conditions.length === 0) {
      net.conditions.push({
        id: "OPE1",
        name: "Operating",
        temperatureC: 150,
        pressurePa: 1_500_000,
        cycles: 7000,
      });
    }
    const t = Number(byId<HTMLInputElement>("op-temp").value);
    const pBar = Number(byId<HTMLInputElement>("op-press").value);
    const tInst = Number(byId<HTMLInputElement>("op-install").value);
    if (Number.isFinite(t)) net.conditions[0].temperatureC = t;
    if (Number.isFinite(pBar) && pBar >= 0) net.conditions[0].pressurePa = pBar * 1e5;
    if (Number.isFinite(tInst)) net.installTemperatureC = tInst;
  }

  private scheduleLiveResolve(): void {
    if (this.solveTimer !== null) window.clearTimeout(this.solveTimer);
    this.solveTimer = window.setTimeout(() => {
      this.solveTimer = null;
      void this.resolveCurrentNetwork(true);
    }, 220);
  }

  private async resolveCurrentNetwork(preserveCamera: boolean): Promise<void> {
    try {
      const res = await engine.evaluate(this.bundle.network);
      this.loadBundle(res.bundle, preserveCamera, res.solveMs);
    } catch (err) {
      this.toast("fail", "Solve Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async runOptimizeDn(): Promise<void> {
    try {
      const res = await engine.optimizeDiameters(this.bundle.network);
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      this.toast(
        res.improved ? "ok" : "warn",
        "Optimize DN",
        `${res.summary} (${res.trials} trials · ${Math.round(res.solveMs)} ms)`,
      );
    } catch (err) {
      this.toast("fail", "Optimize DN", err instanceof Error ? err.message : String(err));
    }
  }

  private async runPlaceSupports(): Promise<void> {
    try {
      const res = await engine.placeSupports(this.bundle.network);
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      this.toast(
        "ok",
        "Supports Placed",
        res.addedSupports > 0
          ? `Added ${res.addedSupports} intermediate support(s) per ASME B31.1.`
          : "All spans already satisfy ASME B31.1 spacing limits.",
      );
    } catch (err) {
      this.toast("fail", "Supports", err instanceof Error ? err.message : String(err));
    }
  }

  private async runAddExpansionLoop(edgeId: number, side: Vec3): Promise<void> {
    try {
      const res = await engine.sizeExpansionLoop(this.bundle.network, edgeId, side);
      this.selection = null;
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      this.toast("ok", "U-Loop Added", `${res.summary} (${Math.round(res.solveMs)} ms)`);
    } catch (err) {
      this.toast("fail", "U-Loop Error", err instanceof Error ? err.message : String(err));
    }
  }

  private async submitAutoRoute(): Promise<void> {
    let obstacles: ObstacleBox[] = [];
    const obsText = byId<HTMLTextAreaElement>("rt-obs-json").value.trim();
    if (obsText) {
      try {
        const parsed: unknown = JSON.parse(obsText);
        if (!Array.isArray(parsed)) throw new Error("Obstacles JSON must be an array.");
        obstacles = parsed as ObstacleBox[];
      } catch (err) {
        this.toast("fail", "Invalid Obstacles JSON", err instanceof Error ? err.message : String(err));
        return;
      }
    }

    const rackRaw = byId<HTMLInputElement>("rt-rack-z").value.trim();
    const req: RouteBuildRequest = {
      name: byId<HTMLInputElement>("rt-name").value.trim() || "Routed Line",
      start: [
        Number(byId<HTMLInputElement>("rt-sx").value) || 0,
        Number(byId<HTMLInputElement>("rt-sy").value) || 0,
        Number(byId<HTMLInputElement>("rt-sz").value) || 0,
      ],
      end: [
        Number(byId<HTMLInputElement>("rt-ex").value) || 10,
        Number(byId<HTMLInputElement>("rt-ey").value) || 0,
        Number(byId<HTMLInputElement>("rt-ez").value) || 0,
      ],
      dn: Number(byId<HTMLSelectElement>("rt-dn").value) || 150,
      schedule: byId<HTMLSelectElement>("rt-sched").value || "40",
      preferredElevationZ: rackRaw === "" ? null : Number(rackRaw),
      minClearanceM: Math.max(0.02, Number(byId<HTMLInputElement>("rt-clearance").value) || 0.2),
      bendPenaltyM: Math.max(0, Number(byId<HTMLInputElement>("rt-bend").value) || 1.5),
      obstacles,
      temperatureC: Number(byId<HTMLInputElement>("rt-temp").value) || 120,
      pressurePa: (Number(byId<HTMLInputElement>("rt-press").value) || 10) * 1e5,
      reservoirHeadM: Number(byId<HTMLInputElement>("rt-head").value) || 45,
      demandM3S: (Number(byId<HTMLInputElement>("rt-demand").value) || 120) / 3600,
      autoPlaceSupports: byId<HTMLInputElement>("rt-auto-supports").checked,
    };

    try {
      const res = await engine.routeAndBuild(req);
      this.closeModal("route-modal");
      this.selection = null;
      this.renderedEditorKey = "";
      document.querySelectorAll("[data-example]").forEach((b) => b.classList.remove("active"));
      this.loadBundle(res.bundle, false, res.solveMs);
      this.toast(
        "ok",
        "3D Route Solved",
        `${res.route.totalLengthM.toFixed(1)} m, ${res.route.bendCount} bends, min clearance ${res.route.minClearanceM.toFixed(2)} m`,
      );
    } catch (err) {
      this.toast("fail", "Auto-Route Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async runOccasionalAndHydrotest(): Promise<void> {
    const outEl = byId<HTMLElement>("checks-results");
    outEl.innerHTML = `<p class="empty-hint">Running ASME B31.3 §302.3.6 &amp; §345 checks…</p>`;

    const gx = Number(byId<HTMLInputElement>("chk-gx").value) || 0;
    const gy = Number(byId<HTMLInputElement>("chk-gy").value) || 0;
    const gz = Number(byId<HTMLInputElement>("chk-gz").value) || 0;
    const hydroRaw = byId<HTMLInputElement>("chk-hydro-p").value.trim();
    const hydroPa = hydroRaw !== "" && Number.isFinite(Number(hydroRaw)) ? Number(hydroRaw) * 1e5 : undefined;

    try {
      const [occ, hydro] = await Promise.all([
        engine.solveOccasional(this.bundle.network, [gx, gy, gz], `Seismic [${gx}, ${gy}, ${gz}]g`, 1.33),
        engine.solveHydrotest(this.bundle.network, hydroPa),
      ]);
      outEl.innerHTML = `${this.renderOccasionalCard(occ.result, occ.solveMs)}${this.renderHydrotestCard(hydro.result, hydro.solveMs)}`;
    } catch (err) {
      outEl.innerHTML = `<div class="issue-row fail">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    }
  }

  private renderOccasionalCard(r: OccasionalStressResult, ms: number): string {
    const rows = r.edges
      .slice(0, 8)
      .map(
        (e) => `
          <tr>
            <td>E${e.edgeId}</td>
            <td class="num">${e.slMpa.toFixed(1)}</td>
            <td class="num">${e.sOccMpa.toFixed(1)}</td>
            <td class="num">${(e.ratio * 100).toFixed(1)}%</td>
            <td class="center"><span class="status-dot-sm ${e.passed ? "ok" : "fail"}"></span></td>
          </tr>`,
      )
      .join("");

    return `
      <div class="check-card">
        <div class="check-card-head">
          <h3>Occasional — ${escapeHtml(r.caseName)}</h3>
          <span class="verdict-badge ${r.passed ? "pass" : "fail"}">${r.passed ? "PASS" : "FAIL"}</span>
        </div>
        <div class="kv-grid">
          <div class="kv-item"><span>Governing Ratio</span><strong>${(r.governingRatio * 100).toFixed(1)}%</strong></div>
          <div class="kv-item"><span>k-Factor / Solve</span><strong>${r.kFactor.toFixed(2)} · ${ms.toFixed(1)} ms</strong></div>
          <div class="kv-item"><span>Max Total Disp.</span><strong>${(r.maxDisplacementM * 1000).toFixed(2)} mm</strong></div>
          <div class="kv-item"><span>Max Occ. Disp.</span><strong>${(r.maxOccDisplacementM * 1000).toFixed(2)} mm</strong></div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Edge</th><th class="num">S<sub>L</sub></th><th class="num">S<sub>occ</sub></th><th class="num">Ratio</th><th class="center">OK</th></tr></thead>
            <tbody>${rows || `<tr><td colspan="5" class="empty-hint">No edge data</td></tr>`}</tbody>
          </table>
        </div>
        <div class="provenance-note">ASME B31.3 §302.3.6 — S<sub>L</sub> + S<sub>occ</sub> ≤ k · S<sub>h</sub> (k = ${r.kFactor.toFixed(2)})</div>
      </div>
    `;
  }

  private renderHydrotestCard(r: HydrotestResult, ms: number): string {
    const rows = r.edges
      .slice(0, 8)
      .map(
        (e) => `
          <tr>
            <td>E${e.edgeId}</td>
            <td class="num">${(e.slRatio * 100).toFixed(1)}%</td>
            <td class="num">${(e.hoopRatio * 100).toFixed(1)}%</td>
            <td class="num">${(e.governingRatio * 100).toFixed(1)}%</td>
            <td class="center"><span class="status-dot-sm ${e.passed ? "ok" : "fail"}"></span></td>
          </tr>`,
      )
      .join("");

    return `
      <div class="check-card">
        <div class="check-card-head">
          <h3>Hydrostatic Leak Test</h3>
          <span class="verdict-badge ${r.passed ? "pass" : "fail"}">${r.passed ? "PASS" : "FAIL"}</span>
        </div>
        <div class="kv-grid">
          <div class="kv-item"><span>Test Pressure</span><strong>${(r.testPressurePa / 1e5).toFixed(2)} bar g</strong></div>
          <div class="kv-item"><span>Governing Ratio</span><strong>${(r.governingRatio * 100).toFixed(1)}% · ${ms.toFixed(1)} ms</strong></div>
          <div class="kv-item"><span>Max S<sub>L</sub> / Hoop</span><strong>${(r.maxSlRatio * 100).toFixed(1)}% / ${(r.maxHoopRatio * 100).toFixed(1)}%</strong></div>
          <div class="kv-item"><span>Max Disp.</span><strong>${(r.maxDisplacementM * 1000).toFixed(2)} mm</strong></div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Edge</th><th class="num">S<sub>L</sub>%</th><th class="num">Hoop%</th><th class="num">Gov%</th><th class="center">OK</th></tr></thead>
            <tbody>${rows || `<tr><td colspan="5" class="empty-hint">No edge data</td></tr>`}</tbody>
          </table>
        </div>
        <div class="provenance-note">ASME B31.3 §345.4.2 — Water-filled test at ${r.recommendedPressureUsed ? "auto 1.5·P·(S_T/S)" : "custom pressure"}</div>
      </div>
    `;
  }

  // ── MCP Console ───────────────────────────────────────────────────

  private async loadMcpCatalog(): Promise<void> {
    const countEl = byId<HTMLElement>("mcp-tool-count");
    const listEl = byId<HTMLElement>("mcp-tools-list");
    try {
      const manifest = await engine.describeTools();
      this.mcpTools = manifest.tools;
      this.mcpLoaded = true;
      countEl.textContent = `${manifest.tools.length} tools · ${manifest.protocol}`;
      listEl.innerHTML = manifest.tools
        .map(
          (t) => `
            <button type="button" class="mcp-tool-btn" data-tool="${escapeHtml(t.name)}">
              <span class="mcp-tool-name">${escapeHtml(t.name)}</span>
              <span class="mcp-tool-desc">${escapeHtml(t.description)}</span>
            </button>`,
        )
        .join("");

      listEl.querySelectorAll<HTMLButtonElement>(".mcp-tool-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          listEl.querySelectorAll(".mcp-tool-btn").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          const name = btn.dataset.tool;
          if (!name) return;
          byId<HTMLTextAreaElement>("mcp-input").value = JSON.stringify(
            this.buildMcpTemplate(name),
            null,
            2,
          );
        });
      });
    } catch {
      countEl.textContent = "WASM required";
      listEl.innerHTML = `<p class="empty-hint" style="padding:8px">Build the WASM module to discover and invoke MCP tools live.</p>`;
    }
  }

  private buildMcpTemplate(toolName: string): Record<string, unknown> {
    switch (toolName) {
      case "describeTools":
        return { command: "describeTools" };
      case "loadExample":
        return { command: "loadExample", name: "pump-to-vessel" };
      case "validate":
      case "solveHydraulics":
      case "solveStress":
      case "solveCoupled":
      case "optimizeDiameters":
      case "placeSupports":
      case "generateReport":
      case "solveHydrotest":
        return { command: toolName, network: this.bundle.network };
      case "sizeExpansionLoop": {
        const edgeId = this.bundle.network.edges.find((e) => e.kind.kind === "pipe")?.id ?? 1;
        return { command: "sizeExpansionLoop", network: this.bundle.network, edgeId, side: [0, 1, 0] };
      }
      case "solveOccasional":
        return {
          command: "solveOccasional",
          network: this.bundle.network,
          conditionIndex: 0,
          loadCase: { name: "Seismic 0.3g +X", accelerationG: [0.3, 0, 0], kFactor: 1.33 },
        };
      case "routePipe3d":
        return {
          command: "routePipe3d",
          request: {
            start: [0, 0, 1.5],
            end: [16, 4, 2.5],
            obstacles: this.bundle.network.obstacles,
            options: { dn: 150, schedule: "40", preferredElevationZ: 5.0, minClearanceM: 0.2 },
          },
        };
      default: {
        const meta = this.mcpTools.find((t) => t.name === toolName);
        return { command: meta?.name ?? toolName };
      }
    }
  }

  private injectCurrentNetworkIntoMcp(): void {
    const area = byId<HTMLTextAreaElement>("mcp-input");
    try {
      const parsed = JSON.parse(area.value) as Record<string, unknown>;
      parsed.network = this.bundle.network;
      area.value = JSON.stringify(parsed, null, 2);
    } catch {
      area.value = JSON.stringify({ command: "solveCoupled", network: this.bundle.network }, null, 2);
    }
  }

  private async runMcpCommand(): Promise<void> {
    const raw = byId<HTMLTextAreaElement>("mcp-input").value;
    const outEl = byId<HTMLElement>("mcp-output");
    const metaEl = byId<HTMLElement>("mcp-run-meta");
    const applyBtn = byId<HTMLButtonElement>("btn-mcp-apply");
    this.mcpReturnedNetwork = null;
    applyBtn.hidden = true;

    try {
      const res = await engine.executeRawCommand(raw);
      metaEl.textContent = `${res.status.toUpperCase()} · ${res.solveMs.toFixed(1)} ms`;
      outEl.textContent = JSON.stringify(res.raw, null, 2);

      const dataObj =
        res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : null;
      if (dataObj) {
        if (dataObj.network && typeof dataObj.network === "object") {
          this.mcpReturnedNetwork = normalizeBundle({ network: dataObj.network }).network;
          applyBtn.hidden = false;
        } else if (Array.isArray(dataObj.nodes) && Array.isArray(dataObj.edges)) {
          this.mcpReturnedNetwork = normalizeBundle({ network: dataObj }).network;
          applyBtn.hidden = false;
        }
      }
    } catch (err) {
      metaEl.textContent = "ERROR";
      outEl.textContent = err instanceof Error ? err.message : String(err);
    }
  }

  // ── Bundle State & Rendering ──────────────────────────────────────

  private loadBundle(bundle: PipingBundle, preserveCamera: boolean, solveMs: number): void {
    this.bundle = bundle;

    if (this.selection) {
      const sel = this.selection;
      const exists =
        (sel.kind === "edge" && bundle.network.edges.some((e) => e.id === sel.id)) ||
        (sel.kind === "node" && bundle.network.nodes.some((n) => n.id === sel.id)) ||
        (sel.kind === "obstacle" && bundle.network.obstacles.some((o) => o.id === sel.id));
      if (!exists) this.selection = null;
    }

    this.updateEngineStatus(solveMs);
    this.syncOperatingInputs();

    this.viewer.setSelection(this.selection);
    this.viewer.setBundle(bundle, preserveCamera);

    this.renderKpiStrip();
    this.renderLegend();
    this.renderCertificates();
    this.renderIssues();
    this.renderSelectionOverview();
    this.renderStressTables();
    this.renderHydraulicsTables();
    this.renderQuickSelectAndAddForm();
    this.renderSelectedEditor(preserveCamera);
    this.renderReportAndJson();
    this.syncTableSelection();
  }

  private syncOperatingInputs(): void {
    const net = this.bundle.network;
    const cond = net.conditions[0];
    byId<HTMLElement>("network-title").textContent = net.name;
    const tEl = byId<HTMLInputElement>("op-temp");
    const pEl = byId<HTMLInputElement>("op-press");
    const iEl = byId<HTMLInputElement>("op-install");
    if (document.activeElement !== tEl && cond) tEl.value = String(cond.temperatureC);
    if (document.activeElement !== pEl && cond) pEl.value = (cond.pressurePa / 1e5).toFixed(1);
    if (document.activeElement !== iEl) iEl.value = String(net.installTemperatureC);
  }

  private renderKpiStrip(): void {
    const ev = this.bundle.evaluation;
    const ratioPct = (ev.stress.maxRatio * 100).toFixed(1);
    const ratioCol = stressRatioColor(ev.stress.maxRatio);

    byId<HTMLElement>("kpi-strip").innerHTML = `
      <span class="kpi-badge ${ev.overallPass ? "pass" : "fail"}">${ev.overallPass ? "PASS" : "FAIL"}</span>
      <span class="kpi-sep"></span>
      <span class="kpi-item"><span class="kpi-label">B31.3</span><span class="kpi-val" style="color:${ratioCol}">${ratioPct}%</span></span>
      <span class="kpi-sep"></span>
      <span class="kpi-item"><span class="kpi-val">${ev.maxVelocityMS.toFixed(2)} m/s</span></span>
      <span class="kpi-sep"></span>
      <span class="kpi-item"><span class="kpi-val">${fmtUsd(ev.estimatedCostUsd)}</span></span>
    `;
  }

  private renderLegend(): void {
    const legendEl = byId<HTMLElement>("color-legend");
    if (this.mode === "model") {
      legendEl.innerHTML = `
        <span class="legend-title">Model</span>
        <span class="legend-items">
          <span class="legend-item"><span class="swatch" style="background:#94a3b8"></span>Pipe</span>
          <span class="legend-item"><span class="swatch" style="background:#2563eb"></span>Pump</span>
          <span class="legend-item"><span class="swatch" style="background:#d97706"></span>Valve</span>
          <span class="legend-item"><span class="swatch" style="background:#ef4444"></span>Anchor</span>
        </span>
      `;
      return;
    }
    if (this.mode === "stress") {
      legendEl.innerHTML = `
        <span class="legend-title">B31.3</span>
        <span class="legend-items">
          ${B313_STRESS_BANDS.map(
            (b) => `<span class="legend-item"><span class="swatch" style="background:${b.color}"></span>${b.label}</span>`,
          ).join("")}
        </span>
      `;
      return;
    }
    if (this.mode === "velocity") {
      legendEl.innerHTML = `
        <span class="legend-title">Velocity</span>
        <span class="legend-items">
          ${VELOCITY_BANDS.map(
            (b) => `<span class="legend-item"><span class="swatch" style="background:${b.color}"></span>${b.label}</span>`,
          ).join("")}
        </span>
      `;
      return;
    }

    const [minH, maxH] = this.viewer.getHeadRange();
    const fracs = [0, 0.25, 0.5, 0.75, 1];
    legendEl.innerHTML = `
      <span class="legend-title">Head (m)</span>
      <span class="legend-items">
        ${fracs
          .map((f) => {
            const h = minH + (maxH - minH) * f;
            return `<span class="legend-item"><span class="swatch" style="background:${headColor(h, minH, maxH)}"></span>${h.toFixed(1)}</span>`;
          })
          .join("")}
      </span>
    `;
  }

  private renderCertificates(): void {
    const { network, evaluation } = this.bundle;
    const verdict = byId<HTMLElement>("overall-verdict");
    verdict.textContent = evaluation.overallPass ? "PASS" : "FAIL";
    verdict.className = `verdict-badge ${evaluation.overallPass ? "pass" : "fail"}`;

    const hc = evaluation.hydraulics.certificate;
    const sc = evaluation.stress.certificate;
    const clr = evaluation.clearance;
    const totalLen = this.computeTotalLength(network);

    const hydDot = hc.certified ? "ok" : "fail";
    const stressDot = !evaluation.stress.pass ? "fail" : sc.certified ? "ok" : "warn";
    const clrDot =
      clr.collisionCount > 0 ? "fail" : evaluation.longSpanEdges.length > 0 ? "warn" : "ok";

    const clrMain =
      clr.collisionCount > 0
        ? `${clr.collisionCount} Clash`
        : clr.minClearanceM >= 999
          ? "Clear"
          : `${clr.minClearanceM.toFixed(2)} m`;

    const certText = sc.certified
      ? `Cert ≤ ${fmtSci(sc.absDispBoundM ?? 0)} m`
      : evaluation.stress.usedNonlinearContact
        ? "Nonlinear friction"
        : "Uncertified";

    byId<HTMLElement>("cert-grid").innerHTML = `
      <div class="cert-tile">
        <div class="cert-tile-head">
          <span class="cert-tile-title">Hydraulics</span>
          <span class="cert-dot ${hydDot}"></span>
        </div>
        <div class="cert-tile-main">${hc.certified ? "Certified" : "Unverified"}</div>
        <div class="cert-tile-sub">Mass ${fmtSci(hc.maxMassResidual)} · E ${fmtSci(hc.maxEnergyResidual)}</div>
      </div>

      <div class="cert-tile">
        <div class="cert-tile-head">
          <span class="cert-tile-title">B31.3 Stress</span>
          <span class="cert-dot ${stressDot}"></span>
        </div>
        <div class="cert-tile-main">${(evaluation.stress.maxRatio * 100).toFixed(1)}%</div>
        <div class="cert-tile-sub">S<sub>L</sub> ${(evaluation.stress.maxSlRatio * 100).toFixed(0)}% · S<sub>E</sub> ${(evaluation.stress.maxSeRatio * 100).toFixed(0)}% · ${certText}</div>
      </div>

      <div class="cert-tile">
        <div class="cert-tile-head">
          <span class="cert-tile-title">3D Clearance</span>
          <span class="cert-dot ${clrDot}"></span>
        </div>
        <div class="cert-tile-main">${clrMain}</div>
        <div class="cert-tile-sub">${evaluation.longSpanEdges.length} long span(s) · ${network.obstacles.length} obs</div>
      </div>

      <div class="cert-tile">
        <div class="cert-tile-head">
          <span class="cert-tile-title">Est. Cost</span>
          <span class="cert-dot ok"></span>
        </div>
        <div class="cert-tile-main">${fmtUsd(evaluation.estimatedCostUsd)}</div>
        <div class="cert-tile-sub">${totalLen.toFixed(1)} m · ${network.edges.length} segs · ${network.nodes.length} nodes</div>
      </div>
    `;
  }

  private computeTotalLength(net: PipingNetwork): number {
    const map = new Map(net.nodes.map((n) => [n.id, n]));
    let sum = 0;
    for (const e of net.edges) {
      const a = map.get(e.from);
      const b = map.get(e.to);
      if (a && b) {
        sum += Math.hypot(
          b.position[0] - a.position[0],
          b.position[1] - a.position[1],
          b.position[2] - a.position[2],
        );
      }
    }
    return sum;
  }

  private renderIssues(): void {
    const ev = this.bundle.evaluation;
    const fails = ev.violations.map((m) => ({ kind: "fail", text: m }));
    const warns = [
      ...ev.hydraulics.warnings,
      ...ev.stress.warnings,
      ...(this.bundle.importWarnings ?? []),
    ].map((m) => ({ kind: "warn", text: m }));
    const all = [...fails, ...warns];

    const card = byId<HTMLElement>("issues-card");
    card.hidden = all.length === 0;
    if (all.length === 0) return;

    byId<HTMLElement>("issues-count").textContent = `${all.length}`;
    byId<HTMLElement>("issues-list").innerHTML = all
      .map((item) => `<div class="issue-row ${item.kind}">${escapeHtml(item.text)}</div>`)
      .join("");
  }

  private renderSelectionOverview(): void {
    const card = byId<HTMLElement>("selection-card");
    const sel = this.selection;
    if (!sel) {
      card.hidden = true;
      return;
    }

    const { network, evaluation } = this.bundle;
    const titleEl = byId<HTMLElement>("selection-title");
    const bodyEl = byId<HTMLElement>("selection-summary");

    if (sel.kind === "edge") {
      const edge = network.edges.find((e) => e.id === sel.id);
      if (!edge) {
        card.hidden = true;
        return;
      }
      const st = evaluation.stress.elements.find((e) => e.edgeId === edge.id);
      const hy = evaluation.hydraulics.edges.find((e) => e.edgeId === edge.id);
      titleEl.textContent = edge.name ? `${edge.name} (E${edge.id})` : `Edge E${edge.id}`;
      bodyEl.innerHTML = `
        <div class="kv-grid">
          <div class="kv-item"><span>Type / Size</span><strong>${edge.kind.kind.toUpperCase()} · DN${edge.kind.dn} Sch ${edge.kind.schedule}</strong></div>
          <div class="kv-item"><span>B31.3 Ratio</span><strong>${st ? `${(st.governingRatio * 100).toFixed(1)}%` : "—"}</strong></div>
          <div class="kv-item"><span>Flow / Velocity</span><strong>${hy ? `${(hy.flowM3S * 3600).toFixed(1)} m³/h · ${hy.velocityMS.toFixed(2)} m/s` : "—"}</strong></div>
          <div class="kv-item"><span>S<sub>L</sub> / S<sub>E</sub> (MPa)</span><strong>${st ? `${st.slMpa.toFixed(1)} / ${st.seMpa.toFixed(1)}` : "—"}</strong></div>
        </div>
      `;
      card.hidden = false;
      return;
    }

    if (sel.kind === "node") {
      const node = network.nodes.find((n) => n.id === sel.id);
      if (!node) {
        card.hidden = true;
        return;
      }
      const hy = evaluation.hydraulics.nodes.find((n) => n.nodeId === node.id);
      titleEl.textContent = node.name ? `${node.name} (N${node.id})` : `Node N${node.id}`;
      bodyEl.innerHTML = `
        <div class="kv-grid">
          <div class="kv-item"><span>Coords (m)</span><strong>${node.position.map((v) => v.toFixed(2)).join(", ")}</strong></div>
          <div class="kv-item"><span>Support</span><strong>${escapeHtml(supportLabel(node.support))}</strong></div>
          <div class="kv-item"><span>Total Head</span><strong>${hy ? `${hy.totalHeadM.toFixed(2)} m` : "—"}</strong></div>
          <div class="kv-item"><span>Pressure</span><strong>${hy ? `${(hy.pressurePa / 1e5).toFixed(2)} bar g` : "—"}</strong></div>
        </div>
      `;
      card.hidden = false;
      return;
    }

    const obs = network.obstacles.find((o) => o.id === sel.id);
    if (!obs) {
      card.hidden = true;
      return;
    }
    titleEl.textContent = obs.name;
    bodyEl.innerHTML = `
      <div class="kv-grid">
        <div class="kv-item"><span>Min [X,Y,Z]</span><strong>${obs.min.map((v) => v.toFixed(2)).join(", ")}</strong></div>
        <div class="kv-item"><span>Max [X,Y,Z]</span><strong>${obs.max.map((v) => v.toFixed(2)).join(", ")}</strong></div>
      </div>
    `;
    card.hidden = false;
  }

  private renderStressTables(): void {
    const { network, evaluation } = this.bundle;
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));

    byId<HTMLElement>("stress-meta").textContent =
      `Max ${(evaluation.stress.maxRatio * 100).toFixed(1)}% · Δmax ${(evaluation.stress.maxDisplacementM * 1000).toFixed(1)} mm`;

    const stressBody = byId<HTMLTableElement>("stress-table").tBodies[0];
    stressBody.innerHTML = evaluation.stress.elements
      .map((el) => {
        const edge = edgeMap.get(el.edgeId);
        const label = edge?.name ?? el.label ?? `E${el.edgeId}`;
        const col = stressRatioColor(el.governingRatio);
        return `
          <tr class="clickable" data-select-edge="${el.edgeId}">
            <td class="cell-name" title="${escapeHtml(label)}">${escapeHtml(label)}</td>
            <td class="num">${el.slMpa.toFixed(1)}</td>
            <td class="num">${el.seMpa.toFixed(1)}</td>
            <td class="num">${el.saMpa.toFixed(0)}</td>
            <td class="num">${el.flexibilityFactorK.toFixed(2)}</td>
            <td class="num" style="color:${col};font-weight:650">${(el.governingRatio * 100).toFixed(1)}%</td>
            <td class="center"><span class="status-dot-sm ${el.pass ? "ok" : "fail"}"></span></td>
          </tr>`;
      })
      .join("");

    stressBody.querySelectorAll<HTMLTableRowElement>("tr[data-select-edge]").forEach((row) => {
      row.addEventListener("click", () => {
        const id = Number(row.dataset.selectEdge);
        if (Number.isFinite(id)) this.handleSelect({ kind: "edge", id });
      });
    });

    const rxns = evaluation.stress.reactions;
    byId<HTMLElement>("reactions-meta").textContent = `${rxns.length} restrained`;
    const rxnBody = byId<HTMLTableElement>("reactions-table").tBodies[0];
    rxnBody.innerHTML =
      rxns.length === 0
        ? `<tr><td colspan="5" class="empty-hint">No support reactions reported.</td></tr>`
        : rxns
            .map((rx) => {
              const node = nodeMap.get(rx.nodeId);
              const name = node?.name ?? `N${rx.nodeId}`;
              const sup = node ? supportLabel(node.support) : "—";
              return `
                <tr class="clickable" data-select-node="${rx.nodeId}">
                  <td class="cell-name" title="${escapeHtml(name)}">${escapeHtml(name)}</td>
                  <td>${escapeHtml(sup)}</td>
                  <td class="num">${rx.susForceKn[2].toFixed(2)}</td>
                  <td class="num">${vec3Norm(rx.opeForceKn).toFixed(2)}</td>
                  <td class="num">${rx.reactionModulusRatio.toFixed(3)}</td>
                </tr>`;
            })
            .join("");

    rxnBody.querySelectorAll<HTMLTableRowElement>("tr[data-select-node]").forEach((row) => {
      row.addEventListener("click", () => {
        const id = Number(row.dataset.selectNode);
        if (Number.isFinite(id)) this.handleSelect({ kind: "node", id });
      });
    });
  }

  private renderHydraulicsTables(): void {
    const { network, evaluation } = this.bundle;
    const hyd = evaluation.hydraulics;
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));

    byId<HTMLElement>("hydraulics-meta").textContent =
      `${hyd.iterations ?? "—"} iter · v_max ${evaluation.maxVelocityMS.toFixed(2)} m/s`;

    const nodesBody = byId<HTMLTableElement>("hydraulics-nodes-table").tBodies[0];
    nodesBody.innerHTML = hyd.nodes
      .map((nh) => {
        const node = nodeMap.get(nh.nodeId);
        const name = node?.name ?? `N${nh.nodeId}`;
        const kind = node?.hydraulic.kind ?? "junction";
        const z = nh.elevationM ?? node?.position[2] ?? 0;
        return `
          <tr class="clickable" data-select-node="${nh.nodeId}">
            <td class="cell-name" title="${escapeHtml(name)}">${escapeHtml(name)}</td>
            <td>${escapeHtml(kind)}</td>
            <td class="num">${nh.totalHeadM.toFixed(2)}</td>
            <td class="num">${(nh.pressurePa / 1e5).toFixed(2)}</td>
            <td class="num">${z.toFixed(2)}</td>
          </tr>`;
      })
      .join("");
    nodesBody.querySelectorAll<HTMLTableRowElement>("tr[data-select-node]").forEach((row) => {
      row.addEventListener("click", () => {
        const id = Number(row.dataset.selectNode);
        if (Number.isFinite(id)) this.handleSelect({ kind: "node", id });
      });
    });

    const edgesBody = byId<HTMLTableElement>("hydraulics-edges-table").tBodies[0];
    edgesBody.innerHTML = hyd.edges
      .map((eh) => {
        const edge = edgeMap.get(eh.edgeId);
        const name = edge?.name ?? `E${eh.edgeId}`;
        const dn = edge ? edge.kind.dn : 0;
        return `
          <tr class="clickable" data-select-edge="${eh.edgeId}">
            <td class="cell-name" title="${escapeHtml(name)}">${escapeHtml(name)}</td>
            <td class="num">${dn || "—"}</td>
            <td class="num">${(eh.flowM3S * 3600).toFixed(1)}</td>
            <td class="num">${eh.velocityMS.toFixed(2)}</td>
            <td class="num">${eh.headLossM.toFixed(2)}</td>
          </tr>`;
      })
      .join("");
    edgesBody.querySelectorAll<HTMLTableRowElement>("tr[data-select-edge]").forEach((row) => {
      row.addEventListener("click", () => {
        const id = Number(row.dataset.selectEdge);
        if (Number.isFinite(id)) this.handleSelect({ kind: "edge", id });
      });
    });

    const pumpsBody = byId<HTMLTableElement>("hydraulics-pumps-table").tBodies[0];
    pumpsBody.innerHTML =
      hyd.pumps.length === 0
        ? `<tr><td colspan="5" class="empty-hint">No pumps in this network.</td></tr>`
        : hyd.pumps
            .map(
              (p) => `
                <tr class="clickable" data-select-edge="${p.edgeId}">
                  <td class="cell-name">${escapeHtml(p.name ?? `Pump #${p.edgeId}`)}</td>
                  <td class="num">${p.headGainM.toFixed(2)}</td>
                  <td class="num">${p.npshAvailableM.toFixed(2)}</td>
                  <td class="num">${p.npshRequiredM.toFixed(2)}</td>
                  <td class="num" style="color:${p.cavitating ? "var(--fail)" : "var(--ok)"};font-weight:600">
                    ${p.marginM >= 0 ? "+" : ""}${p.marginM.toFixed(2)} m
                  </td>
                </tr>`,
            )
            .join("");
    pumpsBody.querySelectorAll<HTMLTableRowElement>("tr[data-select-edge]").forEach((row) => {
      row.addEventListener("click", () => {
        const id = Number(row.dataset.selectEdge);
        if (Number.isFinite(id)) this.handleSelect({ kind: "edge", id });
      });
    });
  }

  private renderQuickSelectAndAddForm(): void {
    const net = this.bundle.network;
    const qs = byId<HTMLSelectElement>("quick-select");
    const curVal = this.selection ? `${this.selection.kind}:${this.selection.id}` : "";

    qs.innerHTML = [
      `<option value="">Pick element…</option>`,
      `<optgroup label="Pipes / Components">${net.edges
        .map(
          (e) =>
            `<option value="edge:${e.id}" ${curVal === `edge:${e.id}` ? "selected" : ""}>E${e.id} · ${escapeHtml(e.name ?? e.kind.kind)}</option>`,
        )
        .join("")}</optgroup>`,
      `<optgroup label="Nodes">${net.nodes
        .map(
          (n) =>
            `<option value="node:${n.id}" ${curVal === `node:${n.id}` ? "selected" : ""}>N${n.id} · ${escapeHtml(n.name ?? "Node")}</option>`,
        )
        .join("")}</optgroup>`,
      net.obstacles.length > 0
        ? `<optgroup label="Obstacles">${net.obstacles
            .map(
              (o) =>
                `<option value="obstacle:${escapeHtml(o.id)}" ${curVal === `obstacle:${o.id}` ? "selected" : ""}>${escapeHtml(o.name)}</option>`,
            )
            .join("")}</optgroup>`
        : "",
    ].join("");

    const fromSel = byId<HTMLSelectElement>("add-from-node");
    const prevFrom = fromSel.value;
    fromSel.innerHTML = net.nodes
      .map(
        (n) =>
          `<option value="${n.id}" ${String(n.id) === prevFrom ? "selected" : ""}>N${n.id} · ${escapeHtml(n.name ?? "Node")}</option>`,
      )
      .join("");
  }

  private renderSelectedEditor(preserveIfSame: boolean): void {
    const sel = this.selection;
    const key = sel ? `${sel.kind}:${sel.id}` : "none";
    if (preserveIfSame && key === this.renderedEditorKey) return;
    this.renderedEditorKey = key;

    const titleEl = byId<HTMLElement>("editor-title");
    const bodyEl = byId<HTMLElement>("editor-body");

    if (!sel) {
      titleEl.textContent = "Selection Editor";
      bodyEl.innerHTML = `<p class="empty-hint">Click any pipe, node, or obstacle in 3D (or choose above) to edit it live.</p>`;
      return;
    }

    const net = this.bundle.network;

    if (sel.kind === "edge") {
      const edge = net.edges.find((e) => e.id === sel.id);
      if (!edge) return;
      this.renderEdgeEditor(titleEl, bodyEl, net, edge);
      return;
    }

    if (sel.kind === "node") {
      const node = net.nodes.find((n) => n.id === sel.id);
      if (!node) return;
      this.renderNodeEditor(titleEl, bodyEl, node);
      return;
    }

    const obs = net.obstacles.find((o) => o.id === sel.id);
    if (!obs) return;
    this.renderObstacleEditor(titleEl, bodyEl, net, obs);
  }

  private renderEdgeEditor(
    titleEl: HTMLElement,
    bodyEl: HTMLElement,
    net: PipingNetwork,
    edge: PipingEdge,
  ): void {
    titleEl.textContent = `Edit E${edge.id}`;
    const dnOpts = STANDARD_DNS.map(
      (d) => `<option value="${d}" ${edge.kind.dn === d ? "selected" : ""}>DN${d}</option>`,
    ).join("");
    const schedOpts = STANDARD_SCHEDULES.map(
      (s) => `<option value="${s}" ${edge.kind.schedule === s ? "selected" : ""}>Sch ${s}</option>`,
    ).join("");

    let specificHtml = "";
    if (edge.kind.kind === "pipe") {
      const insMm = Math.round((edge.kind.insulationThicknessM ?? 0) * 1000);
      specificHtml = `
        <div class="form-grid-3">
          <label class="field"><span>Insulation (mm)</span><input type="number" id="ed-e-ins" step="10" min="0" value="${insMm}" /></label>
          <label class="field"><span>Minor Loss K</span><input type="number" id="ed-e-k" step="0.1" min="0" value="${edge.kind.minorLossK ?? 0}" /></label>
          <label class="field"><span>Bend R (m)</span><input type="number" id="ed-e-bend" step="0.05" min="0" value="${edge.kind.bendRadiusM ?? 0}" /></label>
        </div>
        <div class="loop-bar">
          <select id="ed-loop-side" aria-label="Loop side direction">
            <option value="0,1,0">Side +Y</option>
            <option value="0,-1,0">Side -Y</option>
            <option value="1,0,0">Side +X</option>
            <option value="-1,0,0">Side -X</option>
            <option value="0,0,1">Side +Z</option>
          </select>
          <button type="button" class="btn btn-xs tb-btn-accent" id="btn-ed-add-loop">Add U-Loop</button>
        </div>
      `;
    } else if (edge.kind.kind === "valve") {
      const isOpen = edge.kind.open !== false;
      specificHtml = `
        <div class="form-grid-2">
          <label class="field">
            <span>Valve State</span>
            <select id="ed-e-open">
              <option value="1" ${isOpen ? "selected" : ""}>Open</option>
              <option value="0" ${!isOpen ? "selected" : ""}>Closed</option>
            </select>
          </label>
          <label class="field"><span>Minor Loss K</span><input type="number" id="ed-e-vk" step="0.5" min="0" value="${edge.kind.minorLossK}" /></label>
        </div>
      `;
    } else {
      specificHtml = `
        <div class="form-grid-2">
          <label class="field"><span>Shutoff Head (m)</span><input type="number" id="ed-e-shutoff" step="1" value="${edge.kind.curve.shutoffHeadM}" /></label>
          <label class="field"><span>Design Head (m)</span><input type="number" id="ed-e-dhead" step="1" value="${edge.kind.curve.designHeadM}" /></label>
        </div>
      `;
    }

    bodyEl.innerHTML = `
      <label class="field"><span>Name</span><input type="text" id="ed-e-name" value="${escapeHtml(edge.name ?? "")}" /></label>
      <div class="form-grid-2">
        <label class="field"><span>Diameter</span><select id="ed-e-dn">${dnOpts}</select></label>
        <label class="field"><span>Schedule</span><select id="ed-e-sched">${schedOpts}</select></label>
      </div>
      ${specificHtml}
      <div class="row-actions">
        <button type="button" class="btn btn-xs btn-danger" id="btn-ed-del-edge" ${net.edges.length <= 1 ? "disabled" : ""}>Delete Edge</button>
      </div>
    `;

    const commitEdge = () => {
      edge.name = byId<HTMLInputElement>("ed-e-name").value.trim() || undefined;
      edge.kind.dn = Number(byId<HTMLSelectElement>("ed-e-dn").value) || edge.kind.dn;
      edge.kind.schedule = byId<HTMLSelectElement>("ed-e-sched").value;
      if (edge.kind.kind === "pipe") {
        const insM = Math.max(0, Number(byId<HTMLInputElement>("ed-e-ins").value) || 0) / 1000;
        edge.kind.insulationThicknessM = insM;
        if (insM > 0 && (!edge.kind.insulationDensityKgM3 || edge.kind.insulationDensityKgM3 <= 0)) {
          edge.kind.insulationDensityKgM3 = 128;
        }
        edge.kind.minorLossK = Math.max(0, Number(byId<HTMLInputElement>("ed-e-k").value) || 0);
        const br = Math.max(0, Number(byId<HTMLInputElement>("ed-e-bend").value) || 0);
        edge.kind.bendRadiusM = br > 0 ? br : undefined;
      } else if (edge.kind.kind === "valve") {
        edge.kind.open = byId<HTMLSelectElement>("ed-e-open").value === "1";
        edge.kind.minorLossK = Math.max(0, Number(byId<HTMLInputElement>("ed-e-vk").value) || 0);
      } else {
        const sh = Number(byId<HTMLInputElement>("ed-e-shutoff").value);
        const dh = Number(byId<HTMLInputElement>("ed-e-dhead").value);
        if (Number.isFinite(dh) && dh > 0) edge.kind.curve.designHeadM = dh;
        if (Number.isFinite(sh) && sh > edge.kind.curve.designHeadM) {
          edge.kind.curve.shutoffHeadM = sh;
        }
      }
      this.scheduleLiveResolve();
    };

    bodyEl.querySelectorAll("input, select").forEach((ctrl) => {
      if (ctrl.id === "ed-loop-side") return;
      ctrl.addEventListener("change", commitEdge);
    });

    const loopBtn = document.getElementById("btn-ed-add-loop");
    if (loopBtn) {
      loopBtn.addEventListener("click", () => {
        const parts = byId<HTMLSelectElement>("ed-loop-side").value.split(",").map(Number);
        const side: Vec3 = [parts[0] ?? 0, parts[1] ?? 1, parts[2] ?? 0];
        void this.runAddExpansionLoop(edge.id, side);
      });
    }

    byId<HTMLButtonElement>("btn-ed-del-edge").addEventListener("click", () => {
      net.edges = net.edges.filter((e) => e.id !== edge.id);
      this.selection = null;
      this.renderedEditorKey = "";
      void this.resolveCurrentNetwork(true);
    });
  }

  private renderNodeEditor(titleEl: HTMLElement, bodyEl: HTMLElement, node: PipingNode): void {
    titleEl.textContent = `Edit N${node.id}`;
    const supKind = node.support.kind;
    let supParam = 0.3;
    if (
      node.support.kind === "rest" ||
      node.support.kind === "guide" ||
      node.support.kind === "lineStop"
    ) {
      supParam = node.support.friction ?? 0.3;
    } else if (node.support.kind === "spring") {
      supParam = node.support.rateKnM;
    }

    const isReservoir = node.hydraulic.kind === "reservoir";
    const hydVal =
      node.hydraulic.kind === "reservoir"
        ? node.hydraulic.totalHeadM
        : node.hydraulic.kind === "junction"
          ? node.hydraulic.demandM3S * 3600
          : node.hydraulic.levelM;

    bodyEl.innerHTML = `
      <div class="form-grid-2">
        <label class="field"><span>Name</span><input type="text" id="ed-n-name" value="${escapeHtml(node.name ?? "")}" /></label>
        <label class="field">
          <span>Support</span>
          <select id="ed-n-sup">
            <option value="free" ${supKind === "free" ? "selected" : ""}>Free</option>
            <option value="anchor" ${supKind === "anchor" ? "selected" : ""}>Anchor</option>
            <option value="rest" ${supKind === "rest" ? "selected" : ""}>Rest</option>
            <option value="guide" ${supKind === "guide" ? "selected" : ""}>Guide</option>
            <option value="lineStop" ${supKind === "lineStop" ? "selected" : ""}>Line Stop</option>
            <option value="spring" ${supKind === "spring" ? "selected" : ""}>Spring</option>
          </select>
        </label>
      </div>
      <div class="form-grid-3">
        <label class="field"><span>X (m)</span><input type="number" id="ed-n-x" step="0.5" value="${node.position[0]}" /></label>
        <label class="field"><span>Y (m)</span><input type="number" id="ed-n-y" step="0.5" value="${node.position[1]}" /></label>
        <label class="field"><span>Z (m)</span><input type="number" id="ed-n-z" step="0.5" value="${node.position[2]}" /></label>
      </div>
      <div class="form-grid-3">
        <label class="field"><span>μ / Rate</span><input type="number" id="ed-n-sup-param" step="0.05" min="0" value="${supParam}" /></label>
        <label class="field">
          <span>Hydraulic BC</span>
          <select id="ed-n-hyd">
            <option value="junction" ${!isReservoir ? "selected" : ""}>Junction</option>
            <option value="reservoir" ${isReservoir ? "selected" : ""}>Reservoir</option>
          </select>
        </label>
        <label class="field">
          <span id="ed-n-hyd-lbl">${isReservoir ? "Head (m)" : "Demand (m³/h)"}</span>
          <input type="number" id="ed-n-hyd-val" step="1" value="${hydVal.toFixed(1)}" />
        </label>
      </div>
    `;

    const commitNode = () => {
      node.name = byId<HTMLInputElement>("ed-n-name").value.trim() || undefined;
      node.position = [
        Number(byId<HTMLInputElement>("ed-n-x").value) || 0,
        Number(byId<HTMLInputElement>("ed-n-y").value) || 0,
        Number(byId<HTMLInputElement>("ed-n-z").value) || 0,
      ];
      const sk = byId<HTMLSelectElement>("ed-n-sup").value;
      const param = Math.max(0, Number(byId<HTMLInputElement>("ed-n-sup-param").value) || 0);
      node.support = buildSupport(sk, param);

      const hk = byId<HTMLSelectElement>("ed-n-hyd").value;
      const hv = Number(byId<HTMLInputElement>("ed-n-hyd-val").value) || 0;
      if (hk === "reservoir") {
        node.hydraulic = { kind: "reservoir", totalHeadM: hv };
        byId<HTMLElement>("ed-n-hyd-lbl").textContent = "Head (m)";
      } else {
        node.hydraulic = { kind: "junction", demandM3S: hv / 3600 };
        byId<HTMLElement>("ed-n-hyd-lbl").textContent = "Demand (m³/h)";
      }
      this.scheduleLiveResolve();
    };

    bodyEl.querySelectorAll("input, select").forEach((ctrl) => {
      ctrl.addEventListener("change", commitNode);
    });
  }

  private renderObstacleEditor(
    titleEl: HTMLElement,
    bodyEl: HTMLElement,
    net: PipingNetwork,
    obs: ObstacleBox,
  ): void {
    titleEl.textContent = `Edit ${obs.id}`;
    bodyEl.innerHTML = `
      <div class="form-grid-2">
        <label class="field"><span>Name</span><input type="text" id="ed-o-name" value="${escapeHtml(obs.name)}" /></label>
        <label class="field"><span>Margin (m)</span><input type="number" id="ed-o-m" step="0.05" min="0" value="${obs.marginM ?? 0}" /></label>
      </div>
      <div class="form-grid-3">
        <label class="field"><span>Min X</span><input type="number" id="ed-o-x0" step="0.5" value="${obs.min[0]}" /></label>
        <label class="field"><span>Min Y</span><input type="number" id="ed-o-y0" step="0.5" value="${obs.min[1]}" /></label>
        <label class="field"><span>Min Z</span><input type="number" id="ed-o-z0" step="0.5" value="${obs.min[2]}" /></label>
      </div>
      <div class="form-grid-3">
        <label class="field"><span>Max X</span><input type="number" id="ed-o-x1" step="0.5" value="${obs.max[0]}" /></label>
        <label class="field"><span>Max Y</span><input type="number" id="ed-o-y1" step="0.5" value="${obs.max[1]}" /></label>
        <label class="field"><span>Max Z</span><input type="number" id="ed-o-z1" step="0.5" value="${obs.max[2]}" /></label>
      </div>
      <div class="row-actions">
        <button type="button" class="btn btn-xs btn-danger" id="btn-ed-del-obs">Delete Obstacle</button>
      </div>
    `;

    const commitObs = () => {
      obs.name = byId<HTMLInputElement>("ed-o-name").value.trim() || obs.id;
      obs.marginM = Math.max(0, Number(byId<HTMLInputElement>("ed-o-m").value) || 0);
      obs.min = [
        Number(byId<HTMLInputElement>("ed-o-x0").value) || 0,
        Number(byId<HTMLInputElement>("ed-o-y0").value) || 0,
        Number(byId<HTMLInputElement>("ed-o-z0").value) || 0,
      ];
      obs.max = [
        Number(byId<HTMLInputElement>("ed-o-x1").value) || 0,
        Number(byId<HTMLInputElement>("ed-o-y1").value) || 0,
        Number(byId<HTMLInputElement>("ed-o-z1").value) || 0,
      ];
      this.scheduleLiveResolve();
    };

    bodyEl.querySelectorAll("input").forEach((ctrl) => ctrl.addEventListener("change", commitObs));
    byId<HTMLButtonElement>("btn-ed-del-obs").addEventListener("click", () => {
      net.obstacles = net.obstacles.filter((o) => o.id !== obs.id);
      this.selection = null;
      this.renderedEditorKey = "";
      void this.resolveCurrentNetwork(true);
    });
  }

  private handleAddPipeLeg(): void {
    const net = this.bundle.network;
    const fromId = Number(byId<HTMLSelectElement>("add-from-node").value);
    const fromNode = net.nodes.find((n) => n.id === fromId);
    if (!fromNode) return;

    const dx = Number(byId<HTMLInputElement>("add-dx").value) || 0;
    const dy = Number(byId<HTMLInputElement>("add-dy").value) || 0;
    const dz = Number(byId<HTMLInputElement>("add-dz").value) || 0;
    if (Math.hypot(dx, dy, dz) < 0.05) {
      this.toast("warn", "Zero Length", "Enter a non-zero ΔX, ΔY, or ΔZ offset.");
      return;
    }

    const nextNodeId = net.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
    const nextEdgeId = net.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    const dn = Number(byId<HTMLSelectElement>("add-dn").value) || 150;
    const schedule = byId<HTMLSelectElement>("add-schedule").value || "40";
    const supKind = byId<HTMLSelectElement>("add-support").value;
    const nodeName = byId<HTMLInputElement>("add-node-name").value.trim() || `Node-${nextNodeId}`;

    net.nodes.push({
      id: nextNodeId,
      name: nodeName,
      position: [fromNode.position[0] + dx, fromNode.position[1] + dy, fromNode.position[2] + dz],
      hydraulic: { kind: "junction", demandM3S: 0 },
      support: buildSupport(supKind, supKind === "rest" || supKind === "guide" ? 0.3 : 0),
    });

    net.edges.push({
      id: nextEdgeId,
      name: `L-${nextEdgeId}`,
      from: fromId,
      to: nextNodeId,
      material: Object.keys(net.materials)[0] ?? "a106",
      kind: { kind: "pipe", dn, schedule, roughnessM: 4.5e-5, minorLossK: 0.3 },
    });

    byId<HTMLInputElement>("add-node-name").value = "";
    this.selection = { kind: "edge", id: nextEdgeId };
    this.renderedEditorKey = "";
    void this.resolveCurrentNetwork(true);
    this.toast("ok", "Pipe Added", `Appended E${nextEdgeId} (DN${dn} Sch ${schedule}).`);
  }

  private handleAddObstacle(): void {
    const net = this.bundle.network;
    const idx = net.obstacles.length + 1;
    const name = byId<HTMLInputElement>("obs-name").value.trim() || `Obstacle ${idx}`;
    const marginM = Math.max(0, Number(byId<HTMLInputElement>("obs-margin").value) || 0);
    const min: Vec3 = [
      Number(byId<HTMLInputElement>("obs-min-x").value) || 0,
      Number(byId<HTMLInputElement>("obs-min-y").value) || 0,
      Number(byId<HTMLInputElement>("obs-min-z").value) || 0,
    ];
    const max: Vec3 = [
      Number(byId<HTMLInputElement>("obs-max-x").value) || 1,
      Number(byId<HTMLInputElement>("obs-max-y").value) || 1,
      Number(byId<HTMLInputElement>("obs-max-z").value) || 1,
    ];

    const id = `OBS-${idx}`;
    net.obstacles.push({ id, name, min, max, marginM });
    this.selection = { kind: "obstacle", id };
    this.renderedEditorKey = "";
    void this.resolveCurrentNetwork(true);
    this.toast("ok", "Obstacle Added", `Added ${name} and re-checked 3D clearance.`);
  }

  private renderReportAndJson(): void {
    const md = this.bundle.report ?? "# No report available";
    byId<HTMLElement>("report-preview").innerHTML = renderMarkdownLite(md);
    const net = this.bundle.network;
    byId<HTMLElement>("json-summary-text").textContent =
      `${net.nodes.length} nodes · ${net.edges.length} edges · ${net.obstacles.length} obstacles`;
  }

  private handleSelect(target: SelectionTarget): void {
    this.selection = target;
    this.viewer.setSelection(target);
    this.renderSelectionOverview();
    this.renderQuickSelectAndAddForm();
    this.renderSelectedEditor(false);
    this.syncTableSelection();
  }

  private syncTableSelection(): void {
    document.querySelectorAll<HTMLTableRowElement>(".data-table tbody tr").forEach((row) => {
      const sel = this.selection;
      const isEdge =
        sel?.kind === "edge" && Number(row.dataset.selectEdge) === sel.id;
      const isNode =
        sel?.kind === "node" && Number(row.dataset.selectNode) === sel.id;
      row.classList.toggle("selected", isEdge || isNode);
    });
  }

  private exportMarkdown(): void {
    const md = this.bundle.report ?? "# Engineering Report\n\nNo report generated.";
    downloadText(`${slugify(this.bundle.network.name)}-report.md`, md, "text/markdown;charset=utf-8");
    this.toast("ok", "Exported Report", "Downloaded Markdown engineering report.");
  }

  private exportJson(): void {
    downloadText(
      `${slugify(this.bundle.network.name)}.json`,
      JSON.stringify(this.bundle, null, 2),
      "application/json;charset=utf-8",
    );
    this.toast("ok", "Exported JSON", "Downloaded PipingBundle JSON.");
  }
}

new PipingWorkbenchApp();
