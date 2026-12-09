import "./styles.css";
import { commandInputs } from "./command-inputs.ts";
import { COMMAND_TITLES, renderCommandResult, renderPipelineCode, renderSurge } from "./command-results.ts";
import { engine, networkCommandPayload, toWasmNetwork, type NetworkCommand, type SurgeEventInput } from "./engine.ts";
import { collectIssues, issueReason, issueTarget } from "./issues.ts";
import {
  normalizeBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  STANDARD_DNS,
  STANDARD_SCHEDULES,
  type HydrotestResult,
  type Issue,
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

const INSPECTOR_WIDTH_KEY = "stabileo.inspectorWidth";
const INSPECTOR_MIN = 320;
const INSPECTOR_MAX = 640;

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
  private mcpLoaded = false;
  private mcpReturnedNetwork: PipingNetwork | null = null;

  private readonly viewer: PipingViewer3D;

  constructor() {
    const stageEl = byId<HTMLElement>("viewport-stage");
    const gizmoCanvas = byId<HTMLCanvasElement>("axis-gizmo");
    const tooltipEl = byId<HTMLElement>("hover-tooltip");

    this.viewer = new PipingViewer3D(stageEl, gizmoCanvas, tooltipEl, {
      onSelect: (target) => this.handleSelect(target),
    });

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
    if (init.mode === "wasm") void this.loadMcpCatalog();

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
    this.bindToolbarMenus();
    this.bindInspectorResize();

    // Example switcher
    document.querySelectorAll<HTMLButtonElement>("[data-example]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = btn.dataset.example;
        if (ex !== "pump-to-vessel" && ex !== "loop-network") return;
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
      btn.setAttribute("aria-expanded", String(!this.inspectorCollapsed));
    });

    // Topbar actions
    byId<HTMLButtonElement>("btn-import").addEventListener("click", () => byId<HTMLInputElement>("file-upload").click());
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
    byId<HTMLButtonElement>("btn-optimize-supports").addEventListener("click", () => void this.runOptimizeSupports());
    byId<HTMLButtonElement>("btn-exact-supports").addEventListener("click", () => void this.runExactSupports());
    byId<HTMLButtonElement>("btn-open-route").addEventListener("click", () => this.openModal("route-modal"));
    byId<HTMLButtonElement>("btn-open-checks").addEventListener("click", () => {
      this.openModal("checks-modal");
      void this.runOccasionalAndHydrotest();
    });
    byId<HTMLButtonElement>("btn-open-surge").addEventListener("click", () => this.openSurgeDialog());
    byId<HTMLButtonElement>("btn-open-pipeline").addEventListener("click", () => this.openPipelineDialog());
    byId<HTMLButtonElement>("btn-export-md").addEventListener("click", () => this.exportMarkdown());
    byId<HTMLButtonElement>("btn-export-json").addEventListener("click", () => this.exportJson());
    document.querySelectorAll<HTMLButtonElement>("[data-network-command]").forEach((button) => {
      button.addEventListener("click", () => this.openCommandDialog(button.dataset.networkCommand as NetworkCommand));
    });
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

    // Report actions in the Edit disclosure
    byId<HTMLButtonElement>("btn-dl-md-2").addEventListener("click", () => this.exportMarkdown());
    byId<HTMLButtonElement>("btn-copy-md").addEventListener("click", () => {
      const md = this.bundle.report ?? "";
      if (!md) return;
      void navigator.clipboard.writeText(md).then(
        () => this.toast("ok", "Copied", "Markdown report copied to clipboard."),
        () => this.toast("warn", "Clipboard", "Unable to copy to clipboard."),
      );
    });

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
      this.viewer.dispose();
    });
  }

  private bindToolbarMenus(): void {
    for (const menu of document.querySelectorAll<HTMLElement>(".toolbar-menu")) {
      const toggle = menu.querySelector<HTMLButtonElement>(".toolbar-menu-toggle")!;
      const panel = byId<HTMLElement>(toggle.getAttribute("aria-controls")!);
      const close = (restoreFocus = false) => {
        toggle.setAttribute("aria-expanded", "false");
        if (restoreFocus) toggle.focus();
        panel.hidden = true;
      };
      toggle.addEventListener("click", () => {
        if (!panel.hidden) {
          close();
          return;
        }
        panel.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
        panel.style.setProperty("--menu-offset", "0px");
        const bounds = panel.getBoundingClientRect();
        const inset = 8;
        const left = Math.max(inset, Math.min(bounds.left, document.documentElement.clientWidth - bounds.width - inset));
        panel.style.setProperty("--menu-offset", `${left - bounds.left}px`);
        panel.style.setProperty("--menu-max-height", `${Math.max(48, window.innerHeight - bounds.top - inset)}px`);
      });
      document.addEventListener("click", (event) => {
        if (panel.hidden || !(event.target instanceof Element)) return;
        if (!menu.contains(event.target)) close();
        else if (panel.contains(event.target) && event.target.closest("button")) close(true);
      }, true);
      menu.addEventListener("focusout", (event) => {
        if (!panel.hidden && event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) close();
      });
      menu.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || panel.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      });
      window.addEventListener("resize", () => {
        if (!panel.hidden) close(panel.contains(document.activeElement));
      });
    }
  }

  private bindInspectorResize(): void {
    const workspace = byId<HTMLElement>("workspace");
    const inspector = byId<HTMLElement>("inspector");
    const grip = byId<HTMLElement>("inspector-resize");
    let width = 360;
    const setWidth = (value: number) => {
      if (!Number.isFinite(value)) return;
      width = Math.round(Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, value)));
      workspace.style.setProperty("--inspector-width", `${width}px`);
      grip.setAttribute("aria-valuenow", String(width));
    };
    const save = () => {
      try { localStorage.setItem(INSPECTOR_WIDTH_KEY, String(width)); } catch { /* Storage may be disabled. */ }
    };
    try {
      const saved = localStorage.getItem(INSPECTOR_WIDTH_KEY);
      if (saved !== null) setWidth(Number(saved));
    } catch { /* Use the default width. */ }

    let drag: { id: number; x: number; width: number } | undefined;
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      drag = { id: event.pointerId, x: event.clientX, width: inspector.getBoundingClientRect().width };
      grip.setPointerCapture(event.pointerId);
      workspace.classList.add("resizing-inspector");
    });
    grip.addEventListener("pointermove", (event) => {
      if (drag?.id === event.pointerId) setWidth(drag.width + drag.x - event.clientX);
    });
    grip.addEventListener("lostpointercapture", () => {
      drag = undefined;
      workspace.classList.remove("resizing-inspector");
      save();
    });
    grip.addEventListener("keydown", (event) => {
      const current = inspector.getBoundingClientRect().width;
      switch (event.key) {
        case "ArrowLeft": setWidth(current + 16); break;
        case "ArrowRight": setWidth(current - 16); break;
        case "Home": setWidth(INSPECTOR_MIN); break;
        case "End": setWidth(INSPECTOR_MAX); break;
        default: return;
      }
      event.preventDefault();
      save();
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
      this.updateExampleSelection(name);
    } catch (err) {
      this.toast("fail", "Example Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private updateExampleSelection(name?: string): void {
    let label = "Examples";
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-example]")) {
      const active = button.dataset.example === name;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      if (active) label = button.textContent?.trim() || label;
    }
    byId<HTMLElement>("example-summary").textContent = label;
  }

  private async importFile(file: File): Promise<void> {
    try {
      const content = await file.text();
      const res = await engine.importText(content);
      this.selection = null;
      this.renderedEditorKey = "";
      this.updateExampleSelection();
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

  private async runOptimizeSupports(): Promise<void> {
    this.toast("ok", "Optimizing Supports", "Local search on the coupled evaluation…");
    try {
      const res = await engine.optimizeSupports(this.bundle.network);
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      const repaired = res.changes.filter((c) => c.phase === "repair").length;
      const pruned = res.changes.filter((c) => c.phase === "prune").length;
      const cost = `support cost $${Math.round(res.initialSupportCostUsd)} → $${Math.round(res.finalSupportCostUsd)}`;
      this.toast(
        res.bundle.evaluation.feasible ? "ok" : "warn",
        "Supports Optimized",
        res.changes.length
          ? `${repaired} added/upgraded, ${pruned} removed/downgraded · ${cost} · ${res.evaluations} evaluations`
          : `No single support change improves the layout (${res.evaluations} evaluations).`,
      );
    } catch (err) {
      this.toast("fail", "Support Optimization", err instanceof Error ? err.message : String(err));
    }
  }

  private async runExactSupports(): Promise<void> {
    this.toast("ok", "Exact Supports", "Branch and bound on the sustained model…");
    try {
      const res = await engine.optimizeSupportsExact(this.bundle.network);
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      const proof = res.optimal ? "proven optimal" : "best found (gap open)";
      const verdict = res.bundle.evaluation.feasible ? "passes the full evaluation" : "fails the full evaluation (see issues)";
      this.toast(
        res.bundle.evaluation.feasible ? "ok" : "warn",
        "Exact Supports",
        `${res.supported.length} of ${res.candidates.length} candidate rests · $${Math.round(res.supportCostUsd)} · ${proof} in ${res.nodesExplored} nodes · ` +
          `sustained SL ${(res.predictedMaxSlRatio * 100).toFixed(0)} % of the limit · ${verdict}`,
      );
    } catch (err) {
      this.toast("fail", "Exact Supports", err instanceof Error ? err.message : String(err));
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

  // ── Command dialogs ───────────────────────────────────────────────

  private openCommandDialog(command: NetworkCommand): void {
    const network = this.bundle.network;
    const dialog = byId<HTMLDialogElement>("command-dialog");
    const out = byId<HTMLElement>("command-result");
    const actions = byId<HTMLElement>("command-actions");
    const downloadButton = byId<HTMLButtonElement>("command-download");
    const applyButton = byId<HTMLButtonElement>("command-apply");
    const form = document.createElement("form");
    form.className = "command-inputs";
    const readRequest = commandInputs(command, network, form, this.selection?.kind === "edge" ? this.selection.id : undefined);
    const results = document.createElement("div");
    results.className = "surge-results";
    results.setAttribute("aria-live", "polite");
    const showError = (err: unknown) => {
      const error = document.createElement("p");
      error.className = "issue-row fail";
      error.textContent = err instanceof Error ? err.message : String(err);
      results.replaceChildren(error);
    };
    const clearActions = () => {
      actions.hidden = true;
      downloadButton.hidden = true;
      downloadButton.onclick = null;
      applyButton.hidden = true;
      applyButton.onclick = null;
    };
    const runButton = document.createElement("button");
    runButton.type = "submit";
    runButton.className = "btn btn-primary";
    runButton.textContent = "Run";
    const run = async () => {
      clearActions();
      runButton.disabled = true;
      results.textContent = "Running solver…";
      try {
        const data = await engine.runNetworkCommand(network, readRequest());
        if (!dialog.open || results.parentElement !== out) return;
        const { download, updatedNetwork } = renderCommandResult(command, data, results);
        if (download) {
          downloadButton.textContent = download.label;
          downloadButton.onclick = () => downloadText(`${slugify(network.name)}.${download.extension}`, download.text, download.mime);
          downloadButton.hidden = false;
        }
        if (updatedNetwork) {
          applyButton.hidden = false;
          applyButton.onclick = async () => {
            applyButton.disabled = true;
            runButton.disabled = true;
            try {
              const result = await engine.evaluateWireNetwork(updatedNetwork);
              if (!dialog.open || results.parentElement !== out) return;
              this.selection = null;
              this.renderedEditorKey = "";
              this.loadBundle(result.bundle, true, result.solveMs);
              dialog.close();
              this.toast("ok", "Network Updated", "Applied the command’s returned network.");
            } catch (err) {
              clearActions();
              showError(err);
            } finally {
              applyButton.disabled = false;
              runButton.disabled = false;
            }
          };
        }
        actions.hidden = downloadButton.hidden && applyButton.hidden;
      } catch (err) {
        showError(err);
      } finally {
        runButton.disabled = false;
      }
    };
    byId<HTMLElement>("command-title").textContent = COMMAND_TITLES[command];
    clearActions();
    const hasInputs = form.childElementCount > 0;
    if (hasInputs) {
      form.append(runButton);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void run();
      });
    }
    out.replaceChildren(...(hasInputs ? [form, results] : [results]));
    if (!dialog.open) dialog.showModal();
    if (!hasInputs || command === "solveModal" || command === "renderIsometricSvg") void run();
  }

  /** Water hammer: pick a valve to close or a pump to trip, then run the MOC transient. */
  private openSurgeDialog(): void {
    const network = this.bundle.network;
    const dialog = byId<HTMLDialogElement>("command-dialog");
    const out = byId<HTMLElement>("command-result");
    byId<HTMLElement>("command-title").textContent = "Water Hammer (Method of Characteristics)";
    byId<HTMLElement>("command-actions").hidden = true;
    const edgeName = (id: number) => network.edges.find((e) => e.id === id)?.name ?? `Edge ${id}`;
    const nodeName = (id: number) => network.nodes.find((n) => n.id === id)?.name ?? `Node ${id}`;
    const events = network.edges.flatMap((e) =>
      e.kind.kind === "valve" && e.kind.open !== false
        ? [{ value: `valve:${e.id}`, label: `Close valve ${edgeName(e.id)}` }]
        : e.kind.kind === "pump"
          ? [{ value: `pump:${e.id}`, label: `Trip pump ${edgeName(e.id)}` }]
          : [],
    );
    // Surge tanks and air valves go on plain junctions (no valve or pump attached).
    const lumped = new Set(
      network.edges.flatMap((e) => (e.kind.kind === "valve" || e.kind.kind === "pump" ? [e.from, e.to] : [])),
    );
    const junctions = network.nodes.filter((n) => n.hydraulic.kind === "junction" && !lumped.has(n.id));
    const protections = junctions.flatMap((n) => [
      { value: `air:${n.id}`, label: `Air valve at ${nodeName(n.id)}` },
      { value: `sized:${n.id}`, label: `Air valve with orifices at ${nodeName(n.id)}` },
      { value: `tank:${n.id}`, label: `Surge tank at ${nodeName(n.id)}` },
      { value: `vessel:${n.id}`, label: `Air vessel at ${nodeName(n.id)}` },
    ]);
    out.replaceChildren();
    if (!events.length) {
      out.innerHTML = `<p class="empty-hint">The network has no open valve or pump to start a transient.</p>`;
      if (!dialog.open) dialog.showModal();
      return;
    }
    const form = document.createElement("form");
    form.className = "surge-form";
    form.innerHTML = `
      <label class="field"><span>Event</span><select id="surge-event">${events
        .map((e) => `<option value="${e.value}">${escapeHtml(e.label)}</option>`)
        .join("")}</select></label>
      <label class="field"><span>Closure time (s)</span><input type="number" id="surge-tc" min="0" step="any" value="2" /></label>
      <label class="field"><span>Pump WR² (kg·m²)</span><input type="number" id="surge-wr2" min="0" step="any" placeholder="zero inertia" title="Rotating inertia of pump, coupling and motor. Empty: the head drops to zero at once (worst downsurge)." /></label>
      <label class="field"><span>Pump speed (rpm)</span><input type="number" id="surge-rpm" min="1" step="any" value="1480" title="Rated speed, used with the inertia." /></label>
      <label class="field"><span>Protection</span><select id="surge-protect"><option value="">None</option>${protections
        .map((p) => `<option value="${p.value}">${escapeHtml(p.label)}</option>`)
        .join("")}</select></label>
      <label class="field"><span>Tank area (m²)</span><input type="number" id="surge-tank-area" min="0.001" step="any" value="1" title="Free-surface area of the open surge tank." /></label>
      <label class="field"><span>Gas volume (m³)</span><input type="number" id="surge-gas" min="0.001" step="any" value="1" title="Air vessel gas volume at the steady state (p·V^1.2 = constant)." /></label>
      <label class="field"><span>Air in / out (mm)</span><span class="field-pair"><input type="number" id="surge-air-in" min="0.1" step="any" value="50" title="Inflow orifice diameter of the air valve." /><input type="number" id="surge-air-out" min="0.1" step="any" value="5" title="Outflow orifice diameter: small cushions the column's return (anti-slam)." /></span></label>
      <label class="field"><span>Orifice area (m²)</span><input type="number" id="surge-orifice" min="0" step="any" placeholder="none" title="Throttling orifice between the line and the tank or vessel (loss K = 2.6 on the orifice velocity head). Empty: no throttling." /></label>
      <label class="field"><span>Pipe stress DLF</span><input type="number" id="surge-dlf" min="0" step="any" value="2" title="Dynamic load factor on the peak leg forces for the B31.3 occasional check; 0 skips the check." /></label>
      <label class="field field-check"><input type="checkbox" id="surge-dlf-modal" /><span>DLF per leg from the piping modes</span></label>
      <button type="submit" class="btn btn-primary">Run</button>`;
    const results = document.createElement("div");
    results.className = "surge-results";
    out.append(form, results);
    const select = form.querySelector<HTMLSelectElement>("#surge-event")!;
    const tcInput = form.querySelector<HTMLInputElement>("#surge-tc")!;
    const dlfInput = form.querySelector<HTMLInputElement>("#surge-dlf")!;
    const wr2Input = form.querySelector<HTMLInputElement>("#surge-wr2")!;
    const rpmInput = form.querySelector<HTMLInputElement>("#surge-rpm")!;
    const modalInput = form.querySelector<HTMLInputElement>("#surge-dlf-modal")!;
    modalInput.title =
      "Compute each leg's load factor from its force history: peak response of a 3 % damped oscillator at each of the first 20 natural frequencies of the piping, never below 1.";
    const protectSelect = form.querySelector<HTMLSelectElement>("#surge-protect")!;
    const areaInput = form.querySelector<HTMLInputElement>("#surge-tank-area")!;
    const gasInput = form.querySelector<HTMLInputElement>("#surge-gas")!;
    const orificeInput = form.querySelector<HTMLInputElement>("#surge-orifice")!;
    const airInInput = form.querySelector<HTMLInputElement>("#surge-air-in")!;
    const airOutInput = form.querySelector<HTMLInputElement>("#surge-air-out")!;
    const syncTc = () => {
      tcInput.disabled = select.value.startsWith("pump:");
      wr2Input.disabled = !select.value.startsWith("pump:");
      rpmInput.disabled = wr2Input.disabled;
      dlfInput.disabled = modalInput.checked;
      areaInput.disabled = !protectSelect.value.startsWith("tank:");
      gasInput.disabled = !protectSelect.value.startsWith("vessel:");
      airInInput.disabled = !protectSelect.value.startsWith("sized:");
      airOutInput.disabled = airInInput.disabled;
      orificeInput.disabled = !(protectSelect.value.startsWith("tank:") || protectSelect.value.startsWith("vessel:"));
    };
    select.addEventListener("change", syncTc);
    protectSelect.addEventListener("change", syncTc);
    modalInput.addEventListener("change", syncTc);
    syncTc();
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const [kind, id] = select.value.split(":");
      const edgeId = Number(id);
      const closureTimeS = Math.max(0, Number(tcInput.value) || 0);
      const event: SurgeEventInput =
        kind === "valve"
          ? { kind: "valveClosure", edgeId, closureTimeS }
          : Number(wr2Input.value) > 0 && Number(rpmInput.value) > 0
            ? { kind: "pumpTrip", edgeId, inertia: { inertiaKgM2: Number(wr2Input.value), speedRpm: Number(rpmInput.value) } }
            : { kind: "pumpTrip", edgeId };
      const dlf = Number(dlfInput.value);
      const [protKind, protId] = protectSelect.value.split(":");
      const options: Record<string, unknown> = {};
      if (protKind === "air") options.airValves = [Number(protId)];
      if (protKind === "sized") {
        options.sizedAirValves = [
          {
            nodeId: Number(protId),
            inflowDiameterM: Math.max(1e-4, Number(airInInput.value) || 50) / 1000,
            outflowDiameterM: Math.max(1e-4, Number(airOutInput.value) || 5) / 1000,
          },
        ];
      }
      const orifice = Number(orificeInput.value);
      const throttle = orificeInput.value !== "" && orifice > 0 ? { orificeAreaM2: orifice } : {};
      if (protKind === "tank") {
        options.surgeTanks = [{ nodeId: Number(protId), areaM2: Math.max(1e-3, Number(areaInput.value) || 1), ...throttle }];
      }
      if (protKind === "vessel") {
        options.airVessels = [{ nodeId: Number(protId), gasVolumeM3: Math.max(1e-3, Number(gasInput.value) || 1), ...throttle }];
      }
      results.innerHTML = `<p class="empty-hint">Running transient…</p>`;
      engine
        .analyzeSurge(
          network,
          event,
          options,
          modalInput.checked ? { computeDlf: true } : dlf > 0 ? { dynamicLoadFactor: dlf } : undefined,
        )
        .then((data) => renderSurge(results, data, nodeName))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          results.innerHTML = `<p class="issue-row fail">${escapeHtml(message)}</p>`;
        });
    });
    if (!dialog.open) dialog.showModal();
    form.requestSubmit();
  }

  private openPipelineDialog(): void {
    const network = this.bundle.network;
    const dialog = byId<HTMLDialogElement>("command-dialog");
    const out = byId<HTMLElement>("command-result");
    byId<HTMLElement>("command-title").textContent = "Pipeline Code Check";
    byId<HTMLElement>("command-actions").hidden = true;
    out.replaceChildren();
    const form = document.createElement("form");
    form.className = "surge-form";
    form.innerHTML = `
      <label class="field"><span>Code</span><select id="pl-code">
        <option value="B31.4">ASME B31.4 (liquids)</option>
        <option value="B31.8">ASME B31.8 (gas)</option></select></label>
      <label class="field"><span>Location class</span><select id="pl-class">
        <option value="class1Div1">Class 1 Div 1 (F 0.80)</option>
        <option value="class1Div2">Class 1 Div 2 (F 0.72)</option>
        <option value="class2">Class 2 (F 0.60)</option>
        <option value="class3">Class 3 (F 0.50)</option>
        <option value="class4">Class 4 (F 0.40)</option></select></label>
      <label class="field"><span>Axial restraint</span><select id="pl-restraint">
        <option value="unrestrained">Unrestrained (above ground)</option>
        <option value="restrained">Restrained (buried / rigid)</option></select></label>
      <label class="field"><span>Weld joint factor E</span><input type="number" id="pl-e" min="0.1" max="1" step="0.05" value="1" /></label>
      <label class="field"><span>Occasional lateral (g)</span><input type="number" id="pl-occ" min="0" step="any" value="0" title="Uniform horizontal acceleration for wind/earthquake occasional cases (+X and +Y run separately); 0 skips them." /></label>
      <button type="submit" class="btn btn-primary">Run</button>`;
    const results = document.createElement("div");
    results.className = "surge-results";
    out.append(form, results);
    const code = form.querySelector<HTMLSelectElement>("#pl-code")!;
    const cls = form.querySelector<HTMLSelectElement>("#pl-class")!;
    const syncClass = () => {
      cls.disabled = code.value !== "B31.8";
    };
    code.addEventListener("change", syncClass);
    syncClass();
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const pipeline: Record<string, unknown> = {
        code: code.value,
        restraint: form.querySelector<HTMLSelectElement>("#pl-restraint")!.value,
        weldJointFactor: Number(form.querySelector<HTMLInputElement>("#pl-e")!.value) || 1,
      };
      if (code.value === "B31.8") pipeline.locationClass = cls.value;
      const g = Number(form.querySelector<HTMLInputElement>("#pl-occ")!.value) || 0;
      const occasional =
        g > 0
          ? [
              { name: `Lateral +X ${g} g`, accelerationG: [g, 0, 0] },
              { name: `Lateral +Y ${g} g`, accelerationG: [0, g, 0] },
            ]
          : [];
      results.innerHTML = `<p class="empty-hint">Running…</p>`;
      engine
        .checkPipelineCode(network, pipeline, occasional)
        .then((data) => renderPipelineCode(results, data))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          results.innerHTML = `<p class="issue-row fail">${escapeHtml(message)}</p>`;
        });
    });
    if (!dialog.open) dialog.showModal();
    form.requestSubmit();
  }

  private async loadMcpCatalog(): Promise<void> {
    const countEl = byId<HTMLElement>("mcp-tool-count");
    const listEl = byId<HTMLElement>("mcp-tools-list");
    try {
      const manifest = await engine.describeTools();
      this.mcpLoaded = true;
      countEl.textContent = `${manifest.tools.length} tools · ${manifest.protocol}`;
      byId<HTMLButtonElement>("btn-open-mcp").title = `MCP catalog · ${manifest.tools.length} tools · Live JSON console`;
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
          const tool = manifest.tools.find((item) => item.name === btn.dataset.tool);
          if (!tool) return;
          byId<HTMLTextAreaElement>("mcp-input").value = JSON.stringify(this.buildMcpTemplate(tool), null, 2);
          const schema = byId<HTMLDetailsElement>("mcp-schema");
          schema.hidden = !tool.inputSchema;
          byId<HTMLElement>("mcp-schema-output").textContent = JSON.stringify(tool.inputSchema, null, 2) ?? "";
        });
      });
    } catch {
      countEl.textContent = "WASM required";
      listEl.innerHTML = `<p class="empty-hint" style="padding:8px">Build the WASM module to discover and invoke MCP tools live.</p>`;
    }
  }

  private buildMcpTemplate(tool: McpToolDefinition): Record<string, unknown> {
    const command = tool.name;
    const network = this.bundle.network;
    const required = tool.inputSchema?.required;
    const base = Array.isArray(required) && required.includes("network")
      ? { command, network: toWasmNetwork(network) }
      : { command };
    if (Object.hasOwn(COMMAND_TITLES, command)) {
      try {
        const read = commandInputs(command as NetworkCommand, network, document.createElement("form"));
        const payload = networkCommandPayload(network, read());
        if (command === "evaluateExpansionJoints") return { ...payload, displacements: [], forces: [] };
        return payload;
      } catch {
        // A model with no suitable pipe can still use the catalog and inspect the schema.
        return base;
      }
    }
    switch (command) {
      case "loadExample":
        return { ...base, name: "pump-to-vessel" };
      case "importPcf":
      case "importCii":
        return { ...base, content: "" };
      case "analyzeSurge": {
        const valve = network.edges.find((edge) => edge.kind.kind === "valve" && edge.kind.open !== false);
        const pump = network.edges.find((edge) => edge.kind.kind === "pump");
        return { ...base, event: valve || !pump
          ? { kind: "valveClosure", edgeId: valve?.id ?? 0, closureTimeS: 2 }
          : { kind: "pumpTrip", edgeId: pump.id } };
      }
      case "checkPipelineCode":
        return { ...base, pipeline: { code: "B31.4", restraint: "unrestrained", weldJointFactor: 1 } };
      case "solveOccasional":
        return {
          ...base,
          conditionIndex: 0,
          loadCase: { name: "Seismic 0.3g +X", accelerationG: [0.3, 0, 0], kFactor: 1.33 },
        };
      case "checkApi610":
        return { ...base, shaftAxis: [1, 0, 0], pumpCenter: [0, 0, 0],
          suction: { name: "Suction", dn: 150, axis: [1, 0, 0], at: [-0.4, 0, 0],
            load: { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 } } };
      case "sizeSpringHanger":
        return { ...base, hotLoadKn: 5, thermalTravelM: 0.01, maxVariability: 0.25 };
      case "routePipe3d":
        return {
          ...base,
          request: {
            start: [0, 0, 1.5],
            end: [16, 4, 2.5],
            obstacles: network.obstacles,
            options: { dn: 150, schedule: "40", preferredElevationZ: 5.0, minClearanceM: 0.2 },
          },
        };
      case "routeManifold3d":
        return { ...base, request: {
          name: "Two-source manifold",
          sources: [
            { id: "A", position: [0, -3, 1.5], flowM3S: 0.02, reservoirHeadM: 40 },
            { id: "B", position: [0, 3, 1.5], flowM3S: 0.02, reservoirHeadM: 40 },
          ],
          destination: { name: "Vessel", position: [18, 0, 2.5] },
        } };
      default:
        return base;
    }
  }

  private injectCurrentNetworkIntoMcp(): void {
    const area = byId<HTMLTextAreaElement>("mcp-input");
    try {
      const parsed = JSON.parse(area.value) as Record<string, unknown>;
      parsed.network = toWasmNetwork(this.bundle.network);
      area.value = JSON.stringify(parsed, null, 2);
    } catch {
      area.value = JSON.stringify({ command: "solveCoupled", network: toWasmNetwork(this.bundle.network) }, null, 2);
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
        const nested = dataObj.result as Record<string, unknown> | undefined;
        const network = dataObj.network ?? dataObj.updatedNetwork ?? nested?.network;
        if (network || (Array.isArray(dataObj.nodes) && Array.isArray(dataObj.edges))) {
          this.mcpReturnedNetwork = normalizeBundle({ network: network ?? dataObj }).network;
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

    const issues = collectIssues(bundle);
    this.renderKpiStrip(issues);
    this.renderLegend();
    this.renderCertificates(issues);
    this.renderIssues(issues);
    this.renderSelectionOverview();
    this.renderStressTables();
    this.renderHydraulicsTables();
    this.renderQuickSelectAndAddForm();
    this.renderSelectedEditor(preserveCamera);
    this.renderReport();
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

  private renderVerdict(issues: Issue[]): string {
    const failures = issues.filter((issue) => issue.severity === "fail");
    const warnings = issues.filter((issue) => issue.severity === "warn").length;
    const passed = failures.length === 0;
    const reason = passed
      ? warnings ? `${warnings} warning${warnings === 1 ? "" : "s"}` : ""
      : issueReason(failures[0]);
    const more = failures.length > 1 ? ` (+${failures.length - 1} more)` : "";
    return `<span class="verdict-line">
      <strong class="verdict-badge ${passed ? "pass" : "fail"}">${passed ? "PASS" : "FAIL"}</strong>
      ${reason ? `<span class="verdict-reason" title="${escapeHtml(reason + more)}">· ${escapeHtml(reason + more)}</span>` : ""}
    </span>`;
  }

  private renderKpiStrip(issues: Issue[]): void {
    const ev = this.bundle.evaluation;
    const ratioPct = (ev.stress.maxRatio * 100).toFixed(1);
    const ratioCol = stressRatioColor(ev.stress.maxRatio);

    byId<HTMLElement>("kpi-strip").innerHTML = `
      ${this.renderVerdict(issues)}
      <span class="kpi-item"><span class="kpi-label">B31.3</span><span class="kpi-val" style="color:${ratioCol}">${ratioPct}%</span></span>
      <span class="kpi-item"><span class="kpi-val">${ev.maxVelocityMS.toFixed(2)} m/s</span></span>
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

  private renderCertificates(issues: Issue[]): void {
    const { network, evaluation } = this.bundle;
    byId<HTMLElement>("overall-verdict").innerHTML = this.renderVerdict(issues);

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
      ? sc.maxRatioUpperBound !== undefined
        ? `Cert ratio ≤ ${(sc.maxRatioUpperBound * 100).toFixed(4)}%`
        : `Cert ≤ ${fmtSci(sc.absDispBoundM ?? 0)} m`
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

  private renderIssues(issues: Issue[]): void {
    const card = byId<HTMLElement>("issues-card");
    const list = byId<HTMLElement>("issues-list");
    const openSections = new Map([...list.querySelectorAll("details")].map((section) => [section.dataset.severity, section.open]));
    list.replaceChildren();
    card.hidden = issues.length === 0;
    byId<HTMLElement>("issues-count").textContent = String(issues.length);

    for (const [severity, label] of [["fail", "Fail"], ["warn", "Warning"], ["info", "Info"]] as const) {
      const group = issues.filter((issue) => issue.severity === severity);
      if (!group.length) continue;
      const section = document.createElement("details");
      section.className = `issue-group ${severity}`;
      section.dataset.severity = severity;
      section.open = openSections.get(severity) ?? severity !== "info";
      const summary = document.createElement("summary");
      summary.textContent = `${label} (${group.length})`;
      section.append(summary);
      for (const issue of group) {
        const target = issueTarget(issue, this.bundle.network);
        const row = target ? document.createElement("button") : document.createElement("div");
        row.className = `issue-row ${severity}`;
        row.textContent = issue.message;
        if (row instanceof HTMLButtonElement && target) {
          row.type = "button";
          row.title = `${issue.source} · Focus ${target.kind} ${target.id}`;
          row.addEventListener("click", () => {
            this.handleSelect(target);
            if (target.kind === "node") this.viewer.focusNode(target.id);
            else if (target.kind === "edge") this.viewer.focusEdge(target.id);
          });
        } else row.title = issue.source;
        section.append(row);
      }
      list.append(section);
    }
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
            <td class="center"><span class="table-status ${el.pass ? "ok" : "fail"}" role="img" aria-label="${el.pass ? "Pass" : "Fail"}">${el.pass ? "✓" : "✗"}</span></td>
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

  private renderReport(): void {
    const md = this.bundle.report ?? "# No report available";
    byId<HTMLElement>("report-preview").innerHTML = renderMarkdownLite(md);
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
