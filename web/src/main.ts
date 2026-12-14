import { editEdgeHydraulics, editFluid } from "./process-hydraulics.ts";
import "./styles.css";
import "./workbench.css";
import { ProjectExplorer } from "./project-explorer.ts";
import { ModelHistory, describeChange, readAutosave, snapshotNetwork, writeAutosave } from "./history.ts";
import { commandInputs } from "./command-inputs.ts";
import { COMMAND_TITLES, renderCommandResult, renderPipelineCode, renderSurge } from "./command-results.ts";
import { engine, networkCommandPayload, toWasmNetwork, type ImportOptions, type NetworkCommand, type SurgeEventInput } from "./engine.ts";
import { checkModelInputs, collectIssues, issueTarget } from "./issues.ts";
import {
  buildLoadCases,
  caseGoverning,
  defaultCaseKey,
  parseOccasional,
  type LoadCase,
  type LoadCaseSet,
  type OccasionalKind,
  type OccasionalRecord,
} from "./load-cases.ts";
import {
  buildReport, REPORTS, supportTypeLabel, tablesToCsv, tableToHtml, type ReportId, type SupportSheets,
} from "./reports.ts";
import { Units, type UnitSystem } from "./units.ts";
import {
  formatLoadComponents,
  normalizeBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  STANDARD_DNS,
  STANDARD_SCHEDULES,
  type ElementStressResult,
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
  type StabileoExportOptions,
  type SupportKind,
  type ValveControl,
  type ValveEdgeResult,
  type ValveType,
  type Vec3,
} from "./types.ts";
import {
  B313_STRESS_BANDS,
  VELOCITY_BANDS,
  PipingViewer3D,
  SUPPORT_SYMBOLS,
  supportGlyph,
  headColor,
  stressRatioColor,
  type CameraPreset,
  type ViewColorMode,
  type ViewerDisplayOptions,
} from "./viewer3d.ts";

const DOCK_TABS = ["line", "supports", "cases", "results", "issues", "tool"] as const;
type DockTab = typeof DOCK_TABS[number];
type DockTool = "add-pipe" | "add-obstacle" | "route" | "checks" | "command";
type LineGrid = "runs" | "points";
type ResultGrid = "stress" | "reports" | "hydraulics";
type SolveState = "loading" | "ready" | "solving" | "solved" | "failed" | "preview";
type HydraulicsSubTab = "nodes" | "edges" | "pumps";
type ToastKind = "ok" | "warn" | "fail";

const DOCK_HEIGHT_KEY = "stabileo.dockHeight";
const UNITS_KEY = "stabileo.units";
const SELECTED_CASE = "__selected";
const ALL_CASES = "__all";
const OCCASIONAL_COMMANDS: Partial<Record<NetworkCommand, OccasionalKind>> = {
  solveWindAsce7: "WIN",
  solveCirsocWind: "WIN",
  solveSeismicAsce7: "U",
  solveCirsocSeismic: "U",
};

function readStoredUnits(): UnitSystem {
  try {
    return window.localStorage.getItem(UNITS_KEY) === "English" ? "English" : "SI";
  } catch {
    return "SI";
  }
}

/** Display name of the check that raised an issue. */
function issueSourceLabel(source: string): string {
  const labels: Record<string, string> = {
    stress: "B31.3", api610: "API 610", supports: "Supports", hydraulics: "Hydraulics",
    thermal: "Thermal", contact: "Supports · contact", clearance: "Clearance",
  };
  return labels[source.toLowerCase()] ?? source;
}

const DOCK_MIN_HEIGHT = 168;
const DOCK_MAX_HEIGHT = 600;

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
  private mode: ViewColorMode = "model";
  private dockTab: DockTab = "line";
  private resultGrid: ResultGrid = "stress";
  private inputIssues: Issue[] = [];
  private lastDataTab: Exclude<DockTab, "tool"> = "line";
  private dockTool: DockTool | null = null;
  private solveState: SolveState = "loading";
  private solveError?: string;
  private selection: SelectionTarget = null;
  private showLabels = true;
  private inspectorCollapsed = false;
  private renderedEditorKey = "";
  private solveTimer: number | null = null;
  private mcpLoaded = false;
  private mcpReturnedNetwork: PipingNetwork | null = null;

  // Load cases & reports
  private units = new Units(readStoredUnits());
  private occasionalRuns: OccasionalRecord[] = [];
  private hydroResult: HydrotestResult | undefined;
  private caseSet: LoadCaseSet = { basic: [], cases: [] };
  private selectedCaseKey: string | undefined;
  private showDeformed = false;
  private deformAuto = true;
  private deformScale = 1;
  private deformAnimated = false;
  private readonly history = new ModelHistory();
  /** The next loaded bundle starts a new history (a new model, not an edit of this one). */
  private historyResetPending = true;
  private restoringHistory = false;
  private reportId: ReportId = "summary";
  private reportCase = SELECTED_CASE;
  /** Support load sheets of `bundle`, computed when the report is first opened. */
  private supportSheets: { bundle: PipingBundle; state: SupportSheets } | null = null;
  /** Structural model (Stabileo model code) the support loads are attached to. */
  private stabileoModel: { name: string; text: string } | null = null;
  private stabileoTimer: number | undefined;
  private showSupportLegend = false;
  private rankedRuns: [number, number][] = [];
  private stressFilter: "all" | "near" | "fail" = "all";
  private stressSortByRatio = false;
  private reviewIndex = 0;

  private readonly viewer: PipingViewer3D;
  private readonly explorer = new ProjectExplorer(target => {
    if (target.kind === "case") {
      this.selectCase(target.id);
      this.switchTab("cases");
    } else {
      this.handleSelect(target, true);
    }
    if (window.innerWidth < 1000) this.setPanel("project", false);
  }, () => this.viewer.zoomToSelection());

  constructor() {
    const stageEl = byId<HTMLElement>("viewport-stage");
    const gizmoCanvas = byId<HTMLCanvasElement>("axis-gizmo");
    const tooltipEl = byId<HTMLElement>("hover-tooltip");

    this.viewer = new PipingViewer3D(stageEl, gizmoCanvas, tooltipEl, {
      onSelect: (target) => this.handleSelect(target, true),
    });
    // Dev-only handle for browser automation (screenshots, FPS); Vite strips it from builds.
    if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
      (window as unknown as { __pipingViewer?: PipingViewer3D }).__pipingViewer = this.viewer;
    }

    populateSelects(["add-dn", "rt-dn"], STANDARD_DNS, 150);
    populateSelects(["add-schedule", "rt-sched"], STANDARD_SCHEDULES, "40");
    byId<HTMLTextAreaElement>("rt-obs-json").value = JSON.stringify(DEFAULT_ROUTE_OBSTACLES, null, 2);

    this.bindEvents();
    this.setSolveState("loading");
    this.viewer.setShowLabels(this.showLabels);
    this.applyViewerUnits();
    this.syncDisplayControls();
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    const init = await engine.init();
    this.updateEngineStatus(0);
    if (init.mode === "wasm") void this.loadMcpCatalog();

    const saved = init.mode === "wasm" ? readAutosave() : null;
    if (saved) {
      try {
        const res = await engine.evaluate(saved.network);
        this.historyResetPending = true;
        this.loadBundle(res.bundle, false, res.solveMs);
        this.updateExampleSelection();
        const at = saved.savedAt ? new Date(saved.savedAt) : null;
        const when = at && !Number.isNaN(at.getTime())
          ? at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "earlier";
        this.toast("ok", "Session restored", `${saved.network.name} (autosaved ${when}).`, {
          label: "Open the example instead",
          run: () => void this.loadExample("pump-to-vessel"),
        });
        return;
      } catch {
        /* The autosaved model no longer solves: fall back to the example. */
      }
    }
    try {
      const res = await engine.loadExample("pump-to-vessel");
      this.historyResetPending = true;
      this.loadBundle(res.bundle, false, res.solveMs);
      this.updateExampleSelection("pump-to-vessel");
      if (init.mode === "static") {
        this.toast("warn", "Static Preview", "WASM engine unavailable — showing fallback bundle.");
      }
    } catch (err) {
      this.loadBundle(structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE), false, 0);
      this.toast("fail", "Load Error", err instanceof Error ? err.message : String(err));
    }
  }

  private setPanel(panel: "project" | "properties", open: boolean): void {
    if (open && window.innerWidth < 1000) this.setPanel(panel === "project" ? "properties" : "project", false);
    byId(panel).hidden = !open;
    byId("toggle-" + panel).setAttribute("aria-expanded", String(open));
  }

  private bindEvents(): void {
    for (const panel of ["project", "properties"] as const) {
      byId("toggle-" + panel).onclick = () => this.setPanel(panel, byId(panel).hidden);
      byId(panel).querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => this.setPanel(panel, false);
      const narrow = matchMedia(panel === "project" ? "(max-width: 999px)" : "(max-width: 1139px)");
      this.setPanel(panel, !narrow.matches);
      narrow.onchange = () => this.setPanel(panel, !narrow.matches);
    }
    document.querySelectorAll<HTMLButtonElement>("[data-stress-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.stressFilter = btn.dataset.stressFilter as "all" | "near" | "fail";
        document.querySelectorAll("[data-stress-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        this.renderStressTables();
      });
    });
    const sortBtn = document.querySelector<HTMLButtonElement>("[data-stress-sort]");
    if (sortBtn) sortBtn.onclick = () => {
      this.stressSortByRatio = !this.stressSortByRatio;
      sortBtn.classList.toggle("active", this.stressSortByRatio);
      sortBtn.setAttribute("aria-pressed", String(this.stressSortByRatio));
      this.renderStressTables();
    };
    byId("review-prev").onclick = () => this.reviewRun(-1);
    byId("review-next").onclick = () => this.reviewRun(1);
    byId("review-focus").onclick = () => this.reviewRun(0);
    byId("project-fit").onclick = () => this.viewer.resetView();
    byId("project-issues").onclick = () => {
      this.switchTab("issues");
      if (window.innerWidth < 1000) this.setPanel("project", false);
    };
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

    // Node-number toggle (mirrors the "Node numbers" entry of the display menu)
    byId<HTMLButtonElement>("btn-toggle-labels").addEventListener("click", () => {
      this.showLabels = !this.showLabels;
      this.viewer.setShowLabels(this.showLabels);
      this.syncDisplayControls();
    });

    // Solid / single-line rendering and the display menu
    document.querySelectorAll<HTMLButtonElement>("[data-render-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const style = btn.dataset.renderStyle === "centerline" ? "centerline" : "solid";
        this.viewer.setDisplayOptions({ style });
        this.syncDisplayControls();
      });
    });
    document.querySelectorAll<HTMLInputElement>("[data-display]").forEach((input) => {
      input.addEventListener("change", () => {
        const key = input.dataset.display as keyof ViewerDisplayOptions | undefined;
        if (!key || key === "style") return;
        this.viewer.setDisplayOptions({ [key]: input.checked });
        if (key === "nodeNumbers") this.showLabels = input.checked;
        this.syncDisplayControls();
      });
    });
    document.addEventListener("click", (e) => {
      const menu = byId<HTMLDetailsElement>("display-menu");
      if (menu.open && e.target instanceof Node && !menu.contains(e.target)) menu.open = false;
    });
    byId<HTMLButtonElement>("btn-zoom-selection").addEventListener("click", () => this.viewer.zoomToSelection());

    this.bindLoadCaseControls();

    byId<HTMLButtonElement>("btn-toggle-inspector").addEventListener("click", () => {
      this.setDockCollapsed(!this.inspectorCollapsed);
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
    byId<HTMLButtonElement>("btn-open-route").addEventListener("click", () => this.openDockTool("route", "Routing"));
    byId<HTMLButtonElement>("btn-open-checks").addEventListener("click", () => {
      this.openDockTool("checks", "Occasional & hydrotest");
      void this.runOccasionalAndHydrotest();
    });
    byId<HTMLButtonElement>("btn-open-surge").addEventListener("click", () => this.openSurgeTool());
    byId<HTMLButtonElement>("btn-open-pipeline").addEventListener("click", () => this.openPipelineTool());
    byId<HTMLButtonElement>("btn-export-md").addEventListener("click", () => this.exportMarkdown());
    byId<HTMLButtonElement>("btn-export-html").addEventListener("click", () => this.exportHtml());
    byId<HTMLButtonElement>("btn-export-json").addEventListener("click", () => this.exportJson());
    byId<HTMLButtonElement>("btn-save").addEventListener("click", () => this.exportJson());
    byId<HTMLButtonElement>("btn-undo").addEventListener("click", () => this.stepHistory(-1));
    byId<HTMLButtonElement>("btn-redo").addEventListener("click", () => this.stepHistory(1));
    document.querySelectorAll<HTMLButtonElement>("[data-network-command]").forEach((button) => {
      button.addEventListener("click", () => this.openCommandTool(button.dataset.networkCommand as NetworkCommand));
    });
    byId<HTMLButtonElement>("btn-open-mcp").addEventListener("click", () => {
      this.openModal("mcp-modal");
      if (!this.mcpLoaded) void this.loadMcpCatalog();
    });

    for (const tab of DOCK_TABS) {
      const button = byId<HTMLButtonElement>(`tab-button-${tab}`);
      button.addEventListener("click", () => this.switchTab(tab));
      button.addEventListener("keydown", (event) => {
        const tabs = DOCK_TABS.filter((id) => !byId(`tab-button-${id}`).hidden);
        const index = tabs.indexOf(tab);
        const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1)
          : event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length]
          : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length]
          : undefined;
        if (!next) return;
        event.preventDefault();
        this.switchTab(next);
        byId<HTMLButtonElement>(`tab-button-${next}`).focus();
      });
    }
    document.querySelectorAll<HTMLButtonElement>("[data-line-grid]").forEach((button) => {
      button.addEventListener("click", () => this.switchLineGrid(button.dataset.lineGrid as LineGrid));
    });
    document.querySelectorAll<HTMLButtonElement>("[data-result-grid]").forEach((button) => {
      button.addEventListener("click", () => this.switchResultGrid(button.dataset.resultGrid as ResultGrid));
    });
    byId("btn-add-pipe").addEventListener("click", () => this.openDockTool("add-pipe", "Append pipe"));
    byId("btn-add-obstacle").addEventListener("click", () => this.openDockTool("add-obstacle", "Add obstacle"));
    byId("btn-model-check").addEventListener("click", () => this.runModelCheck());
    byId("solve-status").addEventListener("click", () => {
      if (this.solveState === "ready") byId<HTMLButtonElement>("btn-solve").click();
      else this.switchTab("issues");
    });
    byId("btn-show-results").addEventListener("click", () => this.showResults("stress"));
    byId("btn-show-hydraulics").addEventListener("click", () => this.showResults("hydraulics"));
    byId("btn-hydraulic-fluid").addEventListener("click", () => void this.editHydraulicFluid());
    document.querySelectorAll<HTMLButtonElement>("[data-close-tool]").forEach((button) => {
      button.addEventListener("click", () => this.closeDockTool());
    });
    byId("inspector-body").addEventListener("click", (event) => {
      const caseRow = (event.target as Element).closest<HTMLTableRowElement>("tr[data-case-key]");
      if (caseRow?.dataset.caseKey) {
        this.selectCase(caseRow.dataset.caseKey);
        return;
      }
      const row = (event.target as Element).closest<HTMLTableRowElement>("tr.clickable");
      if (row) this.selectTableRow(row);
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
      this.renderCases();
    };
    byId<HTMLInputElement>("op-temp").addEventListener("input", onOpChange);
    byId<HTMLInputElement>("op-press").addEventListener("input", onOpChange);
    byId<HTMLInputElement>("op-install").addEventListener("input", onOpChange);
    byId<HTMLButtonElement>("btn-solve").addEventListener("click", () => {
      if (this.solveTimer !== null) {
        window.clearTimeout(this.solveTimer);
        this.solveTimer = null;
      }
      void this.resolveCurrentNetwork(true, true);
    });

    // Quick element picker in Edit tab
    byId<HTMLSelectElement>("quick-select").addEventListener("change", (e) => {
      const val = (e.currentTarget as HTMLSelectElement).value;
      if (!val) {
        this.handleSelect(null);
        return;
      }
      const kind = val.slice(0, val.indexOf(":"));
      const rawId = val.slice(kind.length + 1);
      if (kind === "edge") this.handleSelect({ kind: "edge", id: Number(rawId) }, true);
      else if (kind === "node") this.handleSelect({ kind: "node", id: Number(rawId) }, true);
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
    byId<HTMLButtonElement>("btn-dl-html-2").addEventListener("click", () => this.exportHtml());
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

    // Global keyboard shortcuts, listed in the viewport "?" panel (SHORTCUTS).
    window.addEventListener("keydown", (e) => this.handleShortcut(e));

    // Drag & drop import
    this.bindDragAndDrop();

    // Cleanup on unload
    window.addEventListener("beforeunload", () => {
      this.viewer.dispose();
    });
  }

  private handleShortcut(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((m) => {
        m.hidden = true;
      });
      return;
    }
    const modalOpen = [...document.querySelectorAll<HTMLElement>(".modal-backdrop")].some((m) => !m.hidden);
    if (modalOpen) return;
    const click = (id: string) => {
      const el = document.getElementById(id);
      if (el instanceof HTMLButtonElement && !el.disabled) el.click();
    };
    const command = e.ctrlKey || e.metaKey;
    // Commands that also work while a field has focus.
    if (e.key === "F5" || (command && e.key === "Enter")) {
      e.preventDefault();
      click("btn-solve");
      return;
    }
    if (command && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      this.exportJson();
      return;
    }
    if (command && (e.key === "e" || e.key === "E")) {
      e.preventDefault();
      click("btn-model-check");
      return;
    }
    if (command && (e.key === "f" || e.key === "F")) {
      e.preventDefault();
      this.setPanel("project", true);
      byId<HTMLInputElement>("project-filter").focus();
      return;
    }
    const t = e.target;
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement
      || (t instanceof HTMLElement && t.isContentEditable);
    if (typing) return;
    // Outside text fields, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y step the model history.
    if (command && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      this.stepHistory(e.shiftKey ? 1 : -1);
      return;
    }
    if (command && (e.key === "y" || e.key === "Y")) {
      e.preventDefault();
      this.stepHistory(1);
      return;
    }
    if (command || e.altKey) return;
    const preset = (name: string) => document.querySelector<HTMLButtonElement>(`[data-preset="${name}"]`)?.click();
    const display = (key: string) => {
      const input = document.querySelector<HTMLInputElement>(`[data-display="${key}"]`);
      if (!input) return;
      input.checked = !input.checked;
      input.dispatchEvent(new Event("change"));
    };
    const actions: Record<string, () => void> = {
      r: () => this.viewer.resetView(),
      f: () => this.viewer.zoomToSelection(),
      "1": () => preset("iso"),
      "2": () => preset("top"),
      "3": () => preset("front"),
      "4": () => preset("right"),
      "0": () => preset("fit"),
      v: () => {
        const solid = this.viewer.getDisplayOptions().style === "solid";
        document.querySelector<HTMLButtonElement>(`[data-render-style="${solid ? "centerline" : "solid"}"]`)?.click();
      },
      n: () => click("btn-toggle-labels"),
      l: () => display("dimensions"),
      s: () => display("supportTags"),
      d: () => click("btn-deformed"),
      a: () => {
        if (!byId("deform-controls").hidden) click("btn-deform-animate");
      },
      "[": () => this.reviewRun(-1),
      "]": () => this.reviewRun(1),
      "?": () => {
        const help = document.querySelector<HTMLDetailsElement>(".viewport-help");
        if (help) help.open = !help.open;
      },
    };
    const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (action) {
      e.preventDefault();
      action();
    }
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
        const anchor = toggle.getBoundingClientRect();
        panel.style.top = `${anchor.bottom + 6}px`;
        panel.style.left = `${anchor.left}px`;
        const bounds = panel.getBoundingClientRect();
        const inset = 8;
        const left = Math.max(inset, Math.min(bounds.left, document.documentElement.clientWidth - bounds.width - inset));
        panel.style.left = `${left}px`;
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
      byId("ribbon").addEventListener("scroll", () => {
        if (!panel.hidden) close();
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
    let height = Math.round(Math.max(200, Math.min(300, innerHeight * 0.29)));
    const setHeight = (value: number) => {
      const max = Math.max(DOCK_MIN_HEIGHT, Math.min(DOCK_MAX_HEIGHT, workspace.clientHeight - 300));
      height = Math.round(Math.min(max, Math.max(DOCK_MIN_HEIGHT, value)));
      workspace.style.setProperty("--dock-height", `${height}px`);
      grip.setAttribute("aria-valuemax", String(max));
      grip.setAttribute("aria-valuenow", String(height));
    };
    const save = () => {
      try { localStorage.setItem(DOCK_HEIGHT_KEY, String(height)); } catch { /* Storage may be disabled. */ }
    };
    try {
      const saved = Number(localStorage.getItem(DOCK_HEIGHT_KEY));
      if (Number.isFinite(saved) && saved > 0) height = saved;
    } catch { /* Use the default height. */ }
    setHeight(height);
    window.addEventListener("resize", () => setHeight(height));

    let drag: { id: number; y: number; height: number } | undefined;
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      drag = { id: event.pointerId, y: event.clientY, height: inspector.getBoundingClientRect().height };
      grip.setPointerCapture(event.pointerId);
      workspace.classList.add("resizing-inspector");
    });
    grip.addEventListener("pointermove", (event) => {
      if (drag?.id === event.pointerId) setHeight(drag.height + drag.y - event.clientY);
    });
    grip.addEventListener("lostpointercapture", () => {
      drag = undefined;
      workspace.classList.remove("resizing-inspector");
      save();
    });
    grip.addEventListener("keydown", (event) => {
      switch (event.key) {
        case "ArrowUp": setHeight(height + 16); break;
        case "ArrowDown": setHeight(height - 16); break;
        case "Home": setHeight(DOCK_MIN_HEIGHT); break;
        case "End": setHeight(DOCK_MAX_HEIGHT); break;
        default: return;
      }
      event.preventDefault();
      save();
    });
  }

  private setDockCollapsed(collapsed: boolean): void {
    this.inspectorCollapsed = collapsed;
    byId("workspace").classList.toggle("inspector-collapsed", collapsed);
    byId("btn-toggle-inspector").setAttribute("aria-expanded", String(!collapsed));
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

  private switchTab(tab: DockTab): void {
    this.setDockCollapsed(false);
    if (this.dockTab !== tab) {
      byId("inspector-body").scrollTop = 0;
      if (tab === "results") this.setMode(this.resultGrid === "hydraulics" ? "velocity" : "stress");
    }
    this.dockTab = tab;
    if (tab !== "tool") this.lastDataTab = tab;
    for (const id of DOCK_TABS) {
      const active = id === tab;
      const button = byId<HTMLButtonElement>(`tab-button-${id}`);
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      byId(`tab-${id}`).hidden = !active;
    }
    if (tab === "line") this.revealLineSelection();
  }

  private switchLineGrid(grid: LineGrid): void {
    byId("line-grid-title").textContent = grid === "runs" ? "Runs" : "Points";
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-line-grid]")) {
      const active = button.dataset.lineGrid === grid;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    byId("runs-grid").hidden = grid !== "runs";
    byId("points-grid").hidden = grid !== "points";
  }

  private switchResultGrid(grid: ResultGrid): void {
    this.resultGrid = grid;
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-result-grid]")) {
      const active = button.dataset.resultGrid === grid;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    byId("stress-result-grid").hidden = grid !== "stress";
    byId("reports-result-grid").hidden = grid !== "reports";
    byId("hydraulics-result-grid").hidden = grid !== "hydraulics";
    byId("stress-verdict").hidden = grid === "hydraulics";
    byId("result-heading").textContent = grid === "hydraulics" ? "Hydraulic results" : "ASME B31.3 results";
    this.setMode(grid === "hydraulics" ? "velocity" : "stress");
    if (grid === "reports") this.renderReports();
  }

  private showResults(grid: ResultGrid): void {
    this.switchResultGrid(grid);
    this.switchTab("results");
  }

  private openDockTool(tool: DockTool, title: string): void {
    this.dockTool = tool;
    for (const section of byId("tab-tool").querySelectorAll<HTMLElement>(".dock-tool")) {
      section.hidden = section.id !== `${tool}-tool`;
    }
    byId("tool-tab-label").textContent = title;
    const tab = byId<HTMLButtonElement>("tab-button-tool");
    tab.hidden = false;
    this.switchTab("tool");
    byId("inspector-body").scrollTop = 0;
    tab.focus();
  }

  private closeDockTool(restoreFocus = true): void {
    this.dockTool = null;
    byId("tab-button-tool").hidden = true;
    if (this.dockTab !== "tool") return;
    this.switchTab(this.lastDataTab);
    if (restoreFocus) byId<HTMLButtonElement>(`tab-button-${this.lastDataTab}`).focus();
  }

  private clearPreviousChecks(): void {
    this.inputIssues = [];
    byId("model-check-results").hidden = true;
    if (this.dockTool === "command" || this.dockTool === "checks") this.closeDockTool(false);
  }

  private switchHydraulicsTab(tab: HydraulicsSubTab): void {
    document.querySelectorAll<HTMLButtonElement>("[data-htab]").forEach((btn) => {
      const active = btn.dataset.htab === tab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    byId<HTMLElement>("hydraulics-nodes-wrap").hidden = tab !== "nodes";
    byId<HTMLElement>("hydraulics-edges-wrap").hidden = tab !== "edges";
    byId<HTMLElement>("hydraulics-pumps-wrap").hidden = tab !== "pumps";
  }

  private setMode(mode: ViewColorMode): void {
    this.mode = mode;
    const hasResults = this.solveState === "solved" || this.solveState === "preview";
    const visibleMode = hasResults ? mode : "model";
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      const active = btn.dataset.mode === visibleMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
      btn.disabled = !hasResults && btn.dataset.mode !== "model";
    });
    this.viewer.setColorMode(visibleMode);
    this.syncExplorerRatios();
    this.renderLegend();
  }

  private updateEngineStatus(solveMs: number): void {
    const pill = byId<HTMLElement>("engine-status");
    const txt = byId<HTMLElement>("engine-status-text");
    pill.classList.toggle("live", engine.mode === "wasm");
    pill.classList.toggle("static", engine.mode !== "wasm");
    if (engine.mode === "wasm") {
      txt.textContent = solveMs > 0 ? `Engine ready · solved in ${Math.round(solveMs)} ms` : "Engine ready";
    } else {
      txt.textContent = "Engine offline · static results";
    }
  }

  private toast(
    kind: ToastKind,
    title: string,
    message: string,
    action?: { label: string; run: () => void },
  ): void {
    const stack = byId<HTMLElement>("toast-stack");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.innerHTML = `<span class="toast-title">${escapeHtml(title)}</span><span class="toast-msg">${escapeHtml(message)}</span>`;
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toast-action";
      button.textContent = action.label;
      button.addEventListener("click", () => {
        el.remove();
        action.run();
      });
      el.appendChild(button);
    }
    stack.appendChild(el);
    window.setTimeout(() => {
      el.remove();
    }, action ? 12000 : 4200);
  }

  // ── Engine Actions ────────────────────────────────────────────────

  private async loadExample(name: "pump-to-vessel" | "loop-network"): Promise<void> {
    try {
      const res = await engine.loadExample(name);
      this.selection = null;
      this.renderedEditorKey = "";
      this.historyResetPending = true;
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
    byId("example-summary").title = name ? `Built-in examples · ${label}` : "Built-in examples";
  }

  private async importFile(file: File): Promise<void> {
    try {
      await this.importContent(file.name, await file.text());
    } catch (err) {
      this.toast("fail", "Import Error", err instanceof Error ? err.message : String(err));
    }
  }

  private async importContent(name: string, content: string, options: ImportOptions = {}): Promise<void> {
    const res = await engine.importText(content, options);
    this.selection = null;
    this.renderedEditorKey = "";
    this.updateExampleSelection();
    this.historyResetPending = true;
    this.loadBundle(res.bundle, false, res.solveMs);
    const detail = `${name} (${res.bundle.network.edges.length} segs · ${Math.round(res.solveMs)} ms)`;
    const xml = /\.xml$/i.test(name) || content.trimStart().startsWith("<");
    const title = `Imported ${res.format === "cii" && xml ? "CAESAR II XML" : res.format.toUpperCase()}`;
    // CAESAR II XML carries no reducer records; offer to read B16.9 reducer lengths as reducers.
    if (res.warningCodes.includes("ciiXmlReducerCandidates") && !options.inferB169Reducers) {
      this.toast("warn", title, `${detail}. Some elements match ASME B16.9 reducer lengths and were kept as pipe.`, {
        label: "Read as reducers",
        run: () => {
          this.importContent(name, content, { ...options, inferB169Reducers: true }).catch((err) =>
            this.toast("fail", "Import Error", err instanceof Error ? err.message : String(err)),
          );
        },
      });
      return;
    }
    const n = res.warnings.length;
    this.toast(n > 0 ? "warn" : "ok", title, n > 0 ? `${detail}. ${n} import warning${n === 1 ? "" : "s"}: see Issues.` : detail);
  }

  private async editHydraulicFluid(): Promise<void> {
    const net = this.bundle.network;
    const condition = net.conditions[0];
    try {
      const edit = await editFluid(net.fluid, condition?.temperatureC ?? net.installTemperatureC,
        (condition?.pressurePa ?? 0) / 1e5);
      if (!edit || this.bundle.network !== net) return;
      net.fluid = edit.fluid;
      if (condition) {
        condition.temperatureC = edit.temperatureC;
        condition.pressurePa = edit.pressureBarGauge * 1e5;
      } else if (edit.fluid.propertyModel) {
        net.conditions.push({ id: "OPE1", name: "Operating", temperatureC: edit.temperatureC,
          pressurePa: edit.pressureBarGauge * 1e5, cycles: 7000 });
      }
      byId("hydraulic-fluid-name").textContent = net.fluid.name;
      this.scheduleLiveResolve();
      if (edit.warnings.length) this.toast("warn", "Fluid validity", edit.warnings[0]);
    } catch (err) {
      this.toast("fail", "Hydraulic fluid", err instanceof Error ? err.message : String(err));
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
    const t = byId<HTMLInputElement>("op-temp").valueAsNumber;
    const pBar = byId<HTMLInputElement>("op-press").valueAsNumber;
    const tInst = byId<HTMLInputElement>("op-install").valueAsNumber;
    if (Number.isFinite(t)) net.conditions[0].temperatureC = t;
    if (Number.isFinite(pBar) && pBar >= 0) net.conditions[0].pressurePa = pBar * 1e5;
    if (Number.isFinite(tInst)) net.installTemperatureC = tInst;
  }

  private scheduleLiveResolve(): void {
    this.clearPreviousChecks();
    this.setSolveState("ready");
    if (this.solveTimer !== null) window.clearTimeout(this.solveTimer);
    this.solveTimer = window.setTimeout(() => {
      this.solveTimer = null;
      void this.resolveCurrentNetwork(true);
    }, 220);
  }

  private async resolveCurrentNetwork(preserveCamera: boolean, showResults = false): Promise<void> {
    this.clearPreviousChecks();
    this.setSolveState("solving");
    try {
      const res = await engine.evaluate(this.bundle.network);
      this.loadBundle(res.bundle, preserveCamera, res.solveMs);
      if (showResults) this.showResults("stress");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.viewer.setBundle(this.bundle, true, false);
      this.renderInputGrids();
      this.renderStatusCounts();
      this.renderQuickSelectAndAddForm();
      this.renderSelectedEditor(true);
      this.syncTableSelection();
      this.setSolveState("failed", message);
      this.syncHistoryButtons();
      this.toast("fail", "Solve Failed", message, this.history.current ? { label: "Undo the edit", run: () => this.stepHistory(-1) } : undefined);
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

    const readNumber = (id: string, fallback: number) => {
      const number = byId<HTMLInputElement>(id).valueAsNumber;
      return Number.isFinite(number) ? number : fallback;
    };
    const rackZ = byId<HTMLInputElement>("rt-rack-z").valueAsNumber;
    const req: RouteBuildRequest = {
      name: byId<HTMLInputElement>("rt-name").value.trim() || "Routed Line",
      start: [readNumber("rt-sx", 0), readNumber("rt-sy", 0), readNumber("rt-sz", 0)],
      end: [readNumber("rt-ex", 10), readNumber("rt-ey", 0), readNumber("rt-ez", 0)],
      dn: Number(byId<HTMLSelectElement>("rt-dn").value) || 150,
      schedule: byId<HTMLSelectElement>("rt-sched").value || "40",
      preferredElevationZ: Number.isFinite(rackZ) ? rackZ : null,
      minClearanceM: Math.max(0.02, readNumber("rt-clearance", 0.2)),
      bendPenaltyM: Math.max(0, readNumber("rt-bend", 1.5)),
      obstacles,
      temperatureC: readNumber("rt-temp", 120),
      pressurePa: readNumber("rt-press", 10) * 1e5,
      reservoirHeadM: readNumber("rt-head", 45),
      demandM3S: readNumber("rt-demand", 120) / 3600,
      autoPlaceSupports: byId<HTMLInputElement>("rt-auto-supports").checked,
    };

    try {
      const res = await engine.routeAndBuild(req);
      if (this.dockTool === "route") this.closeDockTool();
      this.selection = null;
      this.renderedEditorKey = "";
      this.updateExampleSelection();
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
      this.upsertOccasional({ source: "checks-seismic", kind: "U", title: occ.result.caseName, result: occ.result });
      this.hydroResult = hydro.result;
      this.rebuildCases();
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

  // ── Docked commands ───────────────────────────────────────────────

  private openCommandTool(command: NetworkCommand): void {
    const network = this.bundle.network;
    const out = byId<HTMLElement>("command-result");
    const actions = byId<HTMLElement>("command-actions");
    const downloadButton = byId<HTMLButtonElement>("command-download");
    const applyButton = byId<HTMLButtonElement>("command-apply");
    const form = document.createElement("form");
    form.className = "command-inputs";
    const readRequest = commandInputs(command, network, form, this.selection?.kind === "edge" ? this.selection.id : undefined,
      this.selection?.kind === "node" ? this.selection.id : undefined);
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
        const request = readRequest();
        // Declared vessel nozzles have no place in the model; the viewer draws them while this model is open.
        if (request.command === "checkVesselNozzles") this.viewer.setVesselNozzles(request.nozzles);
        const data = await engine.runNetworkCommand(network, request);
        if (results.parentElement !== out) return;
        this.recordOccasional(command, data);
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
              if (results.parentElement !== out) return;
              this.selection = null;
              this.renderedEditorKey = "";
              if (this.dockTool === "command") this.closeDockTool();
              this.loadBundle(result.bundle, true, result.solveMs);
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
    this.openDockTool("command", COMMAND_TITLES[command]);
    if (!hasInputs || command === "solveModal" || command === "renderIsometricSvg") void run();
  }

  /** Water hammer: pick a valve to close or a pump to trip, then run the MOC transient. */
  private openSurgeTool(): void {
    const network = this.bundle.network;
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
      this.openDockTool("command", byId("command-title").textContent ?? "Analysis");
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
    this.openDockTool("command", byId("command-title").textContent ?? "Analysis");
    form.requestSubmit();
  }

  private openPipelineTool(): void {
    const network = this.bundle.network;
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
    this.openDockTool("command", byId("command-title").textContent ?? "Analysis");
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
    if (this.solveTimer !== null) {
      window.clearTimeout(this.solveTimer);
      this.solveTimer = null;
    }
    this.clearPreviousChecks();
    this.bundle = bundle;
    // Occasional and hydrotest runs belong to the previous model.
    this.occasionalRuns = [];
    this.hydroResult = undefined;
    // A new model (not a re-solve of this one) opens on its governing operating case.
    if (!preserveCamera) this.selectedCaseKey = undefined;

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
    if (!preserveCamera) this.viewer.setVesselNozzles([]);
    this.viewer.setBundle(bundle, preserveCamera);
    byId<HTMLButtonElement>("btn-zoom-selection").disabled = !this.selection;

    this.setSolveState(engine.mode === "wasm" ? "solved" : "preview");
    this.renderCertificates();
    this.renderInputGrids();
    this.renderStressSummary();
    this.renderStressTables();
    this.renderHydraulicsTables();
    this.renderQuickSelectAndAddForm();
    this.renderSelectedEditor(preserveCamera);
    this.renderReport();
    this.renderStatusCounts();
    this.rebuildCases();
    this.syncTableSelection();
    this.recordHistory();
  }

  /** Records the model state just loaded (a new model, an edit, or an undo/redo step) and autosaves it. */
  private recordHistory(): void {
    const network = this.bundle.network;
    const snapshot = snapshotNetwork(network);
    if (this.historyResetPending) {
      this.history.reset(snapshot);
      this.historyResetPending = false;
    } else if (!this.restoringHistory) {
      const before = this.history.current;
      this.history.record(snapshot, before ? describeChange(JSON.parse(before.snapshot), network) : "Edit model");
    }
    if (engine.mode === "wasm") writeAutosave(network);
    this.syncHistoryButtons();
  }

  private syncHistoryButtons(): void {
    const undo = byId<HTMLButtonElement>("btn-undo");
    const redo = byId<HTMLButtonElement>("btn-redo");
    const undoLabel = this.history.undoLabel;
    const redoLabel = this.history.redoLabel;
    const dirty = this.history.current !== undefined && this.history.current.snapshot !== snapshotNetwork(this.bundle.network);
    undo.disabled = !undoLabel && !dirty;
    redo.disabled = !redoLabel;
    undo.title = dirty ? "Undo the unsolved edit (Ctrl+Z)" : undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : "Nothing to undo";
    redo.title = redoLabel ? `Redo: ${redoLabel} (Ctrl+Shift+Z)` : "Nothing to redo";
  }

  private stepHistory(direction: -1 | 1): void {
    const current = this.history.current;
    if (!current) return;
    let snapshot: string;
    let message: string;
    if (direction < 0 && current.snapshot !== snapshotNetwork(this.bundle.network)) {
      // An edit that failed to solve was never recorded: undo returns to the last solved state.
      snapshot = current.snapshot;
      message = "Unsolved edit";
    } else if (direction < 0) {
      const step = this.history.undo();
      if (!step) return;
      snapshot = step.entry.snapshot;
      message = step.undone;
    } else {
      const entry = this.history.redo();
      if (!entry) return;
      snapshot = entry.snapshot;
      message = entry.label;
    }
    this.restoringHistory = true;
    this.bundle.network = JSON.parse(snapshot);
    this.renderedEditorKey = "";
    void this.resolveCurrentNetwork(true).finally(() => {
      this.restoringHistory = false;
      this.syncHistoryButtons();
    });
    this.toast("ok", direction < 0 ? "Undo" : "Redo", message);
  }

  private syncOperatingInputs(): void {
    const net = this.bundle.network;
    const cond = net.conditions[0];
    byId<HTMLElement>("network-title").textContent = net.name;
    document.title = net.name + " · Stabileo Piping";
    const tEl = byId<HTMLInputElement>("op-temp");
    const pEl = byId<HTMLInputElement>("op-press");
    const iEl = byId<HTMLInputElement>("op-install");
    if (document.activeElement !== tEl) tEl.value = cond ? String(cond.temperatureC) : "";
    if (document.activeElement !== pEl) pEl.value = cond ? String(cond.pressurePa / 1e5) : "";
    if (document.activeElement !== iEl) iEl.value = String(net.installTemperatureC);
  }

  private setSolveState(state: SolveState, problem?: string): void {
    this.solveState = state;
    this.solveError = problem;
    const hasResults = state === "solved" || state === "preview";
    const issues = hasResults ? collectIssues(this.bundle) : problem ? [
      { severity: "fail", source: "Solve", message: problem } satisfies Issue,
    ] : [];
    const hasIssues = [...issues, ...this.inputIssues].some((issue) => issue.severity !== "info");
    const label = {
      loading: "Loading…", ready: "Ready to solve", solving: "Solving…",
      solved: hasIssues ? "Issues" : "Solved", failed: "Issues", preview: "Static preview",
    }[state];
    const chip = byId<HTMLButtonElement>("solve-status");
    chip.dataset.state = state === "solved" && hasIssues ? "failed" : state;
    chip.disabled = state === "loading" || state === "solving" || state === "preview" || (state === "solved" && !hasIssues);
    chip.title = state === "failed" ? "Open solve error" : state === "ready" ? "Solve current line"
      : state === "solved" && hasIssues ? "Open issues" : "";
    byId("solve-status-text").textContent = label;
    byId<HTMLButtonElement>("btn-solve").disabled = state === "solving" || state === "loading";
    byId<HTMLButtonElement>("btn-export-md").disabled = !hasResults;
    // The model can always be saved, also while it does not solve.
    byId<HTMLButtonElement>("btn-export-json").disabled = false;
    byId("result-data").hidden = !hasResults;
    byId("results-unavailable").hidden = hasResults;
    byId("results-unavailable").textContent = problem ? "Solve failed. See Issues for details." : "Solve the line to update results.";
    byId("support-reactions").hidden = !hasResults;
    byId("nodal-displacements").hidden = !hasResults;
    byId("load-cases-card").hidden = !hasResults;
    byId("case-hud").hidden = !hasResults;
    this.viewer.setResultsAvailable(hasResults);
    if (!hasResults) {
      this.viewer.setDeformedShape(null);
      this.viewer.setCaseRatios(null);
      this.viewer.setCaseDisplacements(null);
    } else if (this.caseSet.cases.length) {
      this.applyCase();
    }
    this.renderIssues(issues);
    if (!hasResults) this.refreshProject();
    this.setMode(this.mode);
  }

  private runModelCheck(): void {
    this.inputIssues = checkModelInputs(this.bundle.network);
    const output = byId("model-check-results");
    output.hidden = false;
    const heading = document.createElement("h3");
    heading.textContent = "Input check";
    output.replaceChildren(heading);
    if (this.inputIssues.length) {
      output.append(...this.inputIssues.map((issue) => this.createIssueRow(issue)));
    } else {
      const message = document.createElement("p");
      message.className = "issue-row info";
      message.textContent = "Input check found no missing connections or invalid dimensions.";
      output.append(message);
    }
    this.setSolveState(this.solveState, this.solveError);
    this.switchTab("issues");
  }

  private renderStatusCounts(): void {
    const { nodes, edges, conditions } = this.bundle.network;
    const supports = nodes.filter((node) => node.support.kind !== "free").length;
    const bends = this.viewer.bendCount;
    const label = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
    byId("line-count").textContent = String(edges.length);
    byId("support-count").textContent = String(supports);
    byId("case-count").textContent = String(conditions.length);
    byId("status-counts").innerHTML = [
      label(edges.length, "run"), label(nodes.length, "point"), label(bends, "bend"), label(supports, "support"),
    ].map((text) => `<span>${text}</span>`).join("");
  }

  private renderInputGrids(): void {
    const { network } = this.bundle;
    const nodes = new Map(network.nodes.map((node) => [node.id, node]));
    const num = (value: number | undefined, digits = 2) => value?.toFixed(digits) ?? "—";
    const numCell = (value: number | undefined) => `<td class="num">${num(value)}</td>`;
    this.setGridRows("line-table", network.edges.map((edge) => {
      const start = nodes.get(edge.from);
      const end = nodes.get(edge.to);
      const offsets = start && end ? end.position.map((value, i) => numCell(value - start.position[i])).join("")
        : numCell(undefined).repeat(3);
      const bend = edge.kind.kind === "pipe" ? edge.kind.bendRadiusM : undefined;
      return `<tr class="clickable" data-select-edge="${edge.id}">
        <td>${this.rowButton(`E${edge.id}`, edge.name ?? edge.kind.kind)}</td>
        <td>N${edge.from}</td><td>N${edge.to}</td>${offsets}<td class="num">${edge.kind.dn}</td>
        <td>${escapeHtml(edge.kind.schedule)}</td><td class="num">${bend ? num(bend * 1000, 0) : "—"}</td>
        <td>${end ? escapeHtml(supportLabel(end.support)) : "—"}</td></tr>`;
    }), 10, "No runs in this line.");
    this.setGridRows("points-table", network.nodes.map((node) => `<tr class="clickable" data-select-node="${node.id}">
      <td>${this.rowButton(`N${node.id}`)}</td><td>${escapeHtml(node.name ?? "—")}</td>
      ${node.position.map(numCell).join("")}<td>${escapeHtml(supportLabel(node.support))}</td>
      <td>${escapeHtml(formatLoadComponents(node.externalLoadKn).join(" · ") || "—")}</td></tr>`),
    7, "No points in this line.");
    const restraints = network.nodes.filter((node) => node.support.kind !== "free");
    this.setGridRows("supports-table", restraints.map((node) => {
      const s = node.support;
      const clearance = "clearanceM" in s && s.clearanceM !== undefined ? s.clearanceM * 1000 : undefined;
      return `<tr class="clickable" data-select-node="${node.id}"><td>${this.rowButton(`N${node.id}`)}</td>
        <td>${escapeHtml(node.name ?? "—")}</td><td>${escapeHtml(supportLabel(s))}</td>
        <td>${num(clearance)}</td><td>${num("friction" in s ? s.friction : undefined)}</td>
        <td>${num(s.kind === "spring" ? s.rateKnM : undefined)}</td></tr>`;
    }), 6, "No supports in this line.");
    this.renderCases();
  }

  private renderCases(): void {
    const { network, evaluation } = this.bundle;
    const condition = network.conditions.find((item) => item.id === evaluation.stress.conditionId);
    byId("governing-condition").textContent = condition && ["solved", "preview"].includes(this.solveState)
      ? `Stress result · ${condition.name || condition.id}` : "";
    this.setGridRows("cases-table", network.conditions.map((item, index) => `<tr><td>${escapeHtml(item.name || item.id)}
      ${index === 0 ? '<span class="row-detail">(Primary)</span>' : ""}</td>
      <td class="num">${item.temperatureC.toFixed(1)}</td><td class="num">${(item.pressurePa / 1e5).toFixed(2)}</td>
      <td class="num">${item.cycles?.toLocaleString("en-US") ?? "—"}</td></tr>`), 4, "No operating conditions.");
  }

  private rowButton(identifier: string, detail?: string): string {
    return `<button type="button" class="row-select"><strong>${escapeHtml(identifier)}</strong>${detail
      ? `<span class="row-detail">${escapeHtml(detail)}</span>` : ""}</button>`;
  }

  private setGridRows(id: string, rows: string[], columns: number, empty: string): void {
    byId<HTMLTableElement>(id).tBodies[0].innerHTML = rows.length ? rows.join("")
      : `<tr><td colspan="${columns}" class="empty-hint">${escapeHtml(empty)}</td></tr>`;
  }

  private renderStressSummary(): void {
    const { network, evaluation: { stress } } = this.bundle;
    const edgeNames = new Map(network.edges.map((edge) => [edge.id, edge.name]));
    const checks = [
      { name: "Sustained (SL / Sh)", key: "sustainedRatio" },
      { name: "Expansion (SE / SA)", key: "expansionRatio" },
    ] as const;
    const governing = checks.flatMap(({ name, key }) => {
      const row = stress.elements.reduce<(typeof stress.elements)[number] | undefined>(
        (max, el) => !max || el[key] > max[key] ? el : max, undefined);
      return row ? [{ name, id: row.edgeId, ratio: row[key] }] : [];
    });
    const worstRun = stress.elements.reduce<(typeof stress.elements)[number] | undefined>(
      (max, el) => !max || el.governingRatio > max.governingRatio ? el : max, undefined);
    const worstCheck = worstRun && checks.filter(({ key }) => Math.abs(worstRun[key] - worstRun.governingRatio) < 1e-8)
      .map(({ name }) => name).join(" and ");
    const ratio = (value: number) => `${(value * 100).toFixed(1)}%`;
    const run = (id: number) => edgeNames.get(id) ? `E${id} (${edgeNames.get(id)})` : `E${id}`;
    const prefix = this.solveState === "preview" ? "Bundled results · "
      : !stress.converged ? "Solver reported incomplete convergence · " : "";
    const verdict = byId("stress-verdict");
    const matchesWorst = worstRun && Math.abs(stress.maxRatio - worstRun.governingRatio) < 1e-8;
    verdict.textContent = !worstRun ? `${prefix}No B31.3 stress ratios reported.`
      : matchesWorst ? `${prefix}Worst B31.3 ratio is ${ratio(stress.maxRatio)} at ${run(worstRun.edgeId)}${worstCheck ? ` for ${worstCheck}` : ""}.`
      : `${prefix}Worst reported B31.3 ratio is ${ratio(stress.maxRatio)}. Governing run was unavailable.`;
    // The stress verdict also covers API 610 nozzles and Table A-1M temperature limits, so a
    // B31.3 ratio under 100 % does not by itself mean the check passed.
    if (worstRun && !stress.pass) {
      const failingPumps = (stress.pumpChecks ?? []).filter((p) => p.passed !== true).map((p) => p.label);
      verdict.textContent += failingPumps.length
        ? ` Stress check FAILS: API 610 nozzle loads not met at ${failingPumps.join(", ")}.`
        : stress.maxRatio > 1 ? "" : " Stress check FAILS: see Issues.";
    }
    verdict.dataset.tone = stress.maxRatio > 1 || !stress.pass ? "fail" : (!stress.converged ? "warn" : "neutral");
    this.setGridRows("stress-summary", governing.map((item) => `<tr class="clickable" data-select-edge="${item.id}">
      <td>${item.name}</td><td>${this.rowButton(`E${item.id}`, edgeNames.get(item.id) || undefined)}</td>
      <td class="num"><span class="ratio-value"><span class="swatch" style="background:${stressRatioColor(item.ratio)}"></span>${ratio(item.ratio)}</span></td></tr>`),
    3, "No governing runs reported.");
  }

  // ── Load cases ────────────────────────────────────────────────────

  private bindLoadCaseControls(): void {
    byId<HTMLSelectElement>("case-select").addEventListener("change", (e) => {
      this.selectCase((e.currentTarget as HTMLSelectElement).value);
    });
    byId<HTMLButtonElement>("btn-deformed").addEventListener("click", () => {
      this.showDeformed = !this.showDeformed;
      this.applyCase();
    });
    const slider = byId<HTMLInputElement>("deform-scale");
    slider.addEventListener("input", () => {
      this.deformAuto = false;
      this.deformScale = Math.round(Math.pow(10, Number(slider.value)));
      this.viewer.setDeformedScale(this.deformScale);
      this.syncDeformControls();
    });
    byId<HTMLButtonElement>("btn-deform-animate").addEventListener("click", () => {
      this.deformAnimated = !this.deformAnimated;
      this.viewer.setDeformedAnimation(this.deformAnimated);
      this.syncDeformControls();
    });
    byId<HTMLButtonElement>("btn-deform-auto").addEventListener("click", () => {
      this.deformAuto = true;
      this.applyCase();
    });
    byId<HTMLButtonElement>("btn-support-legend").addEventListener("click", () => {
      this.showSupportLegend = !this.showSupportLegend;
      this.renderSupportLegend();
    });
    byId<HTMLButtonElement>("btn-units").addEventListener("click", () => {
      this.units = new Units(this.units.system === "SI" ? "English" : "SI");
      try {
        window.localStorage.setItem(UNITS_KEY, this.units.system);
      } catch {
        // Display preference only.
      }
      this.renderUnitsStatus();
      this.applyViewerUnits();
      this.renderCaseTables();
      this.renderReports();
    });
    const reportSelect = byId<HTMLSelectElement>("report-select");
    reportSelect.innerHTML = REPORTS.map((r) => `<option value="${r.id}">${escapeHtml(r.label)}</option>`).join("");
    reportSelect.addEventListener("change", () => {
      this.reportId = reportSelect.value as ReportId;
      this.renderReports();
    });
    byId<HTMLSelectElement>("report-case-select").addEventListener("change", (e) => {
      this.reportCase = (e.currentTarget as HTMLSelectElement).value;
      this.renderReports();
    });
    byId<HTMLButtonElement>("btn-report-csv").addEventListener("click", () => {
      const tables = buildReport(this.reportId, this.bundle, this.caseSet, this.units, this.reportCaseKeys(), this.currentSupportSheets());
      downloadText(`${slugify(this.bundle.network.name)}-${this.reportId}.csv`, tablesToCsv(tables), "text/csv;charset=utf-8");
    });
    byId<HTMLButtonElement>("btn-report-csv-all").addEventListener("click", () => {
      const keys = this.caseSet.cases.map((c) => c.key);
      const tables = REPORTS.flatMap((r) => buildReport(r.id, this.bundle, this.caseSet, this.units, keys, this.currentSupportSheets()));
      downloadText(`${slugify(this.bundle.network.name)}-stress-report.csv`, tablesToCsv(tables), "text/csv;charset=utf-8");
    });
    byId<HTMLButtonElement>("btn-report-stabileo").addEventListener("click", () => {
      const slug = slugify(this.bundle.network.name);
      const state = this.currentSupportSheets();
      (state?.sheets ?? []).forEach((sheet, i) => {
        const name = `${slug}-support-loads-${slugify(sheet.conditionId)}`;
        const e = state?.exports?.[i];
        downloadText(`${name}.stabileo.txt`, e?.fragment ?? sheet.stabileoFragment, "text/plain;charset=utf-8");
        if (e?.mergedModel) downloadText(`${name}-merged.stabileo.txt`, e.mergedModel, "text/plain;charset=utf-8");
      });
    });
    for (const id of ["stabileo-dx", "stabileo-dy", "stabileo-dz", "stabileo-rot", "stabileo-tol"]) {
      byId<HTMLInputElement>(id).addEventListener("input", () => {
        window.clearTimeout(this.stabileoTimer);
        this.stabileoTimer = window.setTimeout(() => this.refreshStabileoExports(), 250);
      });
    }
    const modelFile = byId<HTMLInputElement>("stabileo-model-file");
    byId<HTMLButtonElement>("btn-stabileo-model").addEventListener("click", () => modelFile.click());
    modelFile.addEventListener("change", async () => {
      const file = modelFile.files?.[0];
      modelFile.value = "";
      if (!file) return;
      this.stabileoModel = { name: file.name, text: await file.text() };
      this.renderStabileoModelName();
      this.refreshStabileoExports();
    });
    byId<HTMLButtonElement>("btn-stabileo-model-clear").addEventListener("click", () => {
      this.stabileoModel = null;
      this.renderStabileoModelName();
      this.refreshStabileoExports();
    });
    byId<HTMLButtonElement>("btn-report-sheet-json").addEventListener("click", () => {
      const sheets = this.currentSupportSheets()?.sheets ?? [];
      if (!sheets.length) return;
      const body = sheets.length === 1 ? sheets[0] : sheets;
      downloadText(`${slugify(this.bundle.network.name)}-support-loads.json`, JSON.stringify(body, null, 2), "application/json");
    });
    byId<HTMLButtonElement>("btn-report-print").addEventListener("click", () => this.printReports());
    window.addEventListener("afterprint", () => document.body.classList.remove("printing-report"));
    this.renderUnitsStatus();
    this.renderSupportLegend();
  }

  private renderUnitsStatus(): void {
    byId("units-name").textContent = this.units.system;
    byId("units-detail").textContent = ` · ${this.units.describe()}`;
  }

  private renderSupportLegend(): void {
    const el = byId<HTMLElement>("support-legend");
    const button = byId<HTMLButtonElement>("btn-support-legend");
    button.classList.toggle("active", this.showSupportLegend);
    button.setAttribute("aria-pressed", String(this.showSupportLegend));
    el.hidden = !this.showSupportLegend;
    if (el.hidden) return;
    const present = new Set(this.bundle.network.nodes.map((n) => n.support.kind));
    el.innerHTML = `<span class="legend-title">Supports</span>${SUPPORT_SYMBOLS.map((s) => `
      <span class="support-legend-item"${present.has(s.kind) ? "" : ' style="opacity:.45"'}>${supportGlyph(s.kind, s.color)}
        <span><strong>${escapeHtml(s.label)}</strong> · ${escapeHtml(s.detail)}</span></span>`).join("")}
      ${this.viewer.hasDeformedShape ? `<span class="support-legend-item"><span class="legend-deformed"></span><span>Deformed (×${this.deformScale})</span></span>
      <span class="support-legend-item"><span class="legend-ghost"></span><span>Undeformed</span></span>` : ""}`;
  }

  private recordOccasional(command: NetworkCommand, data: unknown): void {
    const kind = OCCASIONAL_COMMANDS[command];
    if (!kind) return;
    const result = parseOccasional(data, COMMAND_TITLES[command]);
    if (!result) return;
    this.upsertOccasional({ source: command, kind, title: `${COMMAND_TITLES[command]} — ${result.caseName}`, result });
    this.rebuildCases();
    this.toast("ok", "Load case added", `${COMMAND_TITLES[command]} is now an OCC case in the Cases tab.`);
  }

  private upsertOccasional(record: OccasionalRecord): void {
    const at = this.occasionalRuns.findIndex((r) => r.source === record.source);
    if (at >= 0) this.occasionalRuns[at] = record;
    else this.occasionalRuns.push(record);
    // The support load sheet takes its W and E columns from these runs.
    this.supportSheets = null;
  }

  private selectedCase(): LoadCase | undefined {
    return this.caseSet.cases.find((c) => c.key === this.selectedCaseKey);
  }

  private rebuildCases(): void {
    this.caseSet = buildLoadCases(this.bundle, this.occasionalRuns, this.hydroResult);
    if (!this.caseSet.cases.some((c) => c.key === this.selectedCaseKey)) {
      this.selectedCaseKey = defaultCaseKey(this.bundle, this.caseSet);
    }
    const options = this.caseSet.cases.map((c) =>
      `<option value="${escapeHtml(c.key)}">${escapeHtml(`${c.name} ${c.type} · ${c.combo}`)}</option>`).join("");
    byId<HTMLSelectElement>("case-select").innerHTML = options;
    const reportCase = byId<HTMLSelectElement>("report-case-select");
    reportCase.innerHTML = `<option value="${SELECTED_CASE}">Selected case</option><option value="${ALL_CASES}">All cases</option>${options}`;
    if (this.reportCase !== SELECTED_CASE && this.reportCase !== ALL_CASES && !this.caseSet.cases.some((c) => c.key === this.reportCase)) {
      this.reportCase = SELECTED_CASE;
    }
    reportCase.value = this.reportCase;
    byId("case-count").textContent = String(this.caseSet.cases.length);
    this.applyCase();
    this.refreshProject();
  }

  private syncExplorerRatios(): void {
    const ready = this.solveState === "solved" || this.solveState === "preview";
    const ratios = new Map<number, number>();
    if (ready && this.mode === "stress") {
      const stresses = this.selectedCase()?.stresses;
      if (stresses) {
        for (const {edgeId, ratio} of stresses) ratios.set(edgeId, ratio);
      } else {
        for (const e of this.bundle.evaluation.stress.elements) ratios.set(e.edgeId, e.governingRatio);
      }
    }
    this.explorer.setRatios(ratios);
    this.rankedRuns = Array.from(ratios).filter(([,ratio]) => Number.isFinite(ratio))
      .sort(([a,x],[b,y]) => y - x || a - b);
    this.viewer.setStressTags(this.rankedRuns.slice(0, 3));
    this.reviewIndex = 0;
    this.syncReview();
  }

  private syncReview(): void {
    const runs = this.rankedRuns;
    byId("stress-review").hidden = !runs.length;
    if (!runs.length) return;
    const [id,ratio] = runs[this.reviewIndex];
    const button = byId("review-focus");
    button.textContent = `${this.reviewIndex+1}/${runs.length} · E${id} · ${(ratio*100).toFixed(1)}%`;
    button.classList.toggle("over",ratio > 1);
    button.title = `Focus E${id} · ranked by ${this.selectedCase()?.stresses ? "active case" : "code envelope"}`;
    for (const key of ["review-prev","review-next"]) byId<HTMLButtonElement>(key).disabled = runs.length === 1;
  }

  private reviewRun(step: number): void {
    const n = this.rankedRuns.length;
    if (!n) return;
    this.reviewIndex = (this.reviewIndex + step + n) % n;
    const [id] = this.rankedRuns[this.reviewIndex];
    this.syncReview();
    this.handleSelect({kind:"edge",id},true);
    this.viewer.focusEdge(id);
  }

  private refreshProject(): void {
    const ready = this.solveState === "solved" || this.solveState === "preview";
    this.explorer.update(this.bundle.network, ready ? this.caseSet.cases : [], supportLabel);
    this.renderProjectOverview();
  }

  private renderProjectOverview(): void {
    const net = this.bundle.network;
    const ready = this.solveState === "solved" || this.solveState === "preview";
    const lc = ready ? this.selectedCase() : undefined;
    this.explorer.sync(this.selection, lc?.key);
    const overview = byId("project-overview");
    overview.hidden = !!this.selection;
    if (this.selection) return;
    const row = (k: string, v: string) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`;
    const sections = new Map<string, number>();
    for (const {kind} of net.edges) if (kind.kind === "pipe") {
      const spec = `DN${kind.dn} · Sch ${kind.schedule}`;
      sections.set(spec, (sections.get(spec) ?? 0) + 1);
    }
    const critical = lc && caseGoverning(lc);
    const elements = this.bundle.evaluation.stress.elements;
    const envelope = ready ? elements.reduce<(typeof elements)[number] | undefined>(
      (best,e) => !best || e.governingRatio > best.governingRatio ? e : best, undefined) : undefined;
    const peak = lc?.stresses ? critical : envelope && {edgeId: envelope.edgeId, ratio: envelope.governingRatio};
    overview.innerHTML = `<h3>Model</h3><dl>${row("Design code", "ASME B31.3")}
      ${row("Nodes", String(net.nodes.length))}${row("Components", String(net.edges.length))}
      ${row("Supports", String(net.nodes.filter(n => n.support.kind !== "free").length))}
      ${row("Installation", net.installTemperatureC + " °C")}</dl>
      ${lc ? `<h3>Active case</h3><dl>${row(lc.name + " · " + lc.type, lc.combo)}${row("Check", lc.codeCheck || lc.stressStatus || "—")}</dl>` : ""}
      ${peak ? `<h3>${critical ? "Case utilization" : "Code envelope"}</h3>
        <button id="focus-critical" title="Locate governing run" class="critical-run ${peak.ratio>1?"over":""}">
        <span>E${peak.edgeId} · Focus run</span><strong>${(peak.ratio*100).toFixed(1)}%</strong>
        <i style="width:${Math.min(100,Math.max(0,peak.ratio*100))}%"></i></button>` : ""}
      <h3>Pipe specifications</h3><dl>${Array.from(sections, ([spec,n]) => row(spec, String(n))).join("")}</dl>`;
    if (peak) overview.querySelector<HTMLButtonElement>("#focus-critical")!.onclick = () => {
      this.setMode("stress");
      this.handleSelect({kind:"edge",id:peak.edgeId},true);
      this.viewer.focusEdge(peak.edgeId);
    };
  }

  private selectCase(key: string): void {
    if (!this.caseSet.cases.some((c) => c.key === key)) return;
    this.selectedCaseKey = key;
    this.applyCase();
    this.renderProjectOverview();
  }

  /** Pushes the selected case to the viewport, the case tables, the legend and the reports. */
  private applyCase(): void {
    const lc = this.selectedCase();
    const hasResults = this.solveState === "solved" || this.solveState === "preview";
    byId<HTMLSelectElement>("case-select").value = this.selectedCaseKey ?? "";
    this.syncExplorerRatios();
    this.viewer.setCaseRatios(hasResults && lc?.stresses ? new Map(lc.stresses.map((s) => [s.edgeId, s.ratio])) : null);
    this.viewer.setCaseDisplacements(hasResults ? lc?.displacements ?? null : null);
    const points = hasResults && this.showDeformed ? lc?.displacements ?? null : null;
    if (this.deformAuto) this.deformScale = this.viewer.autoDeformScale(points ?? lc?.displacements ?? null);
    this.viewer.setDeformedScale(this.deformScale);
    this.viewer.setDeformedShape(points);
    const deformedButton = byId<HTMLButtonElement>("btn-deformed");
    deformedButton.setAttribute("aria-pressed", String(this.showDeformed));
    deformedButton.disabled = !lc?.displacements;
    deformedButton.title = lc?.displacements ? "Show the deformed shape of the selected case"
      : lc?.displacementsNA ?? "No displacements for this case";
    this.syncDeformControls();
    this.renderLoadCaseTable();
    this.renderCaseTables();
    this.renderLegend();
    this.renderSupportLegend();
    if (this.resultGrid === "reports") this.renderReports();
  }

  private syncDeformControls(): void {
    const lc = this.selectedCase();
    byId("deform-controls").hidden = !(this.showDeformed && lc?.displacements);
    byId<HTMLInputElement>("deform-scale").value = String(Math.log10(Math.max(1, this.deformScale)));
    byId("btn-deform-animate").setAttribute("aria-pressed", String(this.deformAnimated));
    byId("deform-scale-value").textContent = `×${this.deformScale.toLocaleString("en-US")}${this.deformAuto ? " auto" : ""}`;
    if (this.showSupportLegend) this.renderSupportLegend();
  }

  private renderLoadCaseTable(): void {
    const set = this.caseSet;
    const governing = this.bundle.evaluation.stress.governingConditionId;
    byId("load-cases-meta").textContent = `${set.cases.length} cases${governing ? ` · governing condition ${governing}` : ""}`;
    const avail = (ok: boolean, label: string, na?: string) =>
      `<span class="${ok ? "" : "na"}" title="${escapeHtml(ok ? label : na ?? "Not available")}">${label}</span>`;
    this.setGridRows("load-cases-table", set.cases.map((lc) => {
      const g = caseGoverning(lc);
      const edge = g ? this.bundle.network.edges.find((e) => e.id === g.edgeId) : undefined;
      const gov = g ? `<span class="ratio-value"><span class="swatch" style="background:${stressRatioColor(g.ratio)}"></span>${(g.ratio * 100).toFixed(1)}%</span>
        <span class="row-detail">${edge ? `${edge.from}–${edge.to}` : `E${g.edgeId}`}</span>`
        : `<span class="na-hint" title="${escapeHtml(lc.stressNA ?? "")}">${escapeHtml(lc.stressStatus ?? "n/a")}</span>`;
      return `<tr class="case-row${lc.key === this.selectedCaseKey ? " case-selected" : ""}${lc.variantOf ? " case-variant" : ""}"
          data-case-key="${escapeHtml(lc.key)}" title="${escapeHtml(lc.description)}" aria-selected="${lc.key === this.selectedCaseKey}">
        <td><strong>${escapeHtml(lc.name)}</strong></td>
        <td>${escapeHtml(lc.combo)}<span class="row-detail">${escapeHtml(lc.description)}</span></td>
        <td><span class="case-type" data-type="${lc.type}">${lc.type}</span></td>
        <td class="case-code">${escapeHtml(lc.codeCheck)}</td>
        <td class="num">${gov}</td>
        <td><span class="case-avail">${avail(!!lc.stresses, "σ", lc.stressNA)}${avail(!!lc.displacements, "Δ", lc.displacementsNA)}${avail(!!lc.reactions, "R", lc.reactionsNA)}</span></td>
      </tr>`;
    }), 6, "No load cases.");
    byId("basic-loads").innerHTML = set.basic.length
      ? `Basic loads: ${set.basic.map((b) => `<code title="${escapeHtml(b.description)}">${escapeHtml(b.name)}</code> ${escapeHtml(b.description)}`).join(" · ")}`
      : "";
  }

  /** Restraint loads and displacements of the selected case (Supports tab). */
  private renderCaseTables(): void {
    const lc = this.selectedCase();
    const u = this.units;
    const nodeMap = new Map(this.bundle.network.nodes.map((n) => [n.id, n]));
    const head = (cells: string[]) => cells.map((c, i) => `<th${i > 1 ? ' class="num"' : ""}>${escapeHtml(c)}</th>`).join("");
    const caseLabel = lc ? `${lc.name} ${lc.type} · ${lc.combo}` : "No case";

    byId<HTMLTableElement>("reactions-table").tHead!.rows[0].innerHTML = head(["Node", "Type",
      u.head("FX", "force"), u.head("FY", "force"), u.head("FZ", "force"),
      u.head("MX", "moment"), u.head("MY", "moment"), u.head("MZ", "moment")]);
    byId("reactions-meta").textContent = caseLabel;
    const reactions = lc?.reactions ?? [];
    byId<HTMLTableElement>("reactions-table").tBodies[0].innerHTML = reactions.length
      ? reactions.map((r) => {
        const node = nodeMap.get(r.nodeId);
        return `<tr class="clickable" data-select-node="${r.nodeId}">
          <td>${this.rowButton(`N${r.nodeId}`, node?.name)}</td><td>${escapeHtml(node ? supportTypeLabel(node.support) : "—")}</td>
          ${r.forceKn.map((v) => `<td class="num">${u.fmt("force", v)}</td>`).join("")}
          ${r.momentKnm.map((v) => `<td class="num">${u.fmt("moment", v)}</td>`).join("")}</tr>`;
      }).join("")
      : `<tr><td colspan="8" class="empty-hint">${escapeHtml(lc?.reactionsNA ?? "No support reactions reported.")}</td></tr>`;

    byId<HTMLTableElement>("displacements-table").tHead!.rows[0].innerHTML = head(["Node", "Point",
      u.head("DX", "displacement"), u.head("DY", "displacement"), u.head("DZ", "displacement"),
      u.head("RX", "rotation"), u.head("RY", "rotation"), u.head("RZ", "rotation")]);
    const points = lc?.displacements ?? [];
    byId("displacements-meta").textContent = points.length ? `${caseLabel} · ${points.length} points` : caseLabel;
    byId<HTMLTableElement>("displacements-table").tBodies[0].innerHTML = points.length
      ? points.map((d) => {
        const node = nodeMap.get(d.nodeId);
        return `<tr class="clickable" data-select-node="${d.nodeId}">
          <td>${this.rowButton(`N${d.nodeId}`, node?.name)}</td><td>${d.bendPoint ? `bend ${d.bendPoint}` : "node"}</td>
          ${d.disp.translationM.map((v) => `<td class="num">${u.fmt("displacement", v)}</td>`).join("")}
          ${d.disp.rotationRad.map((v) => `<td class="num">${u.fmt("rotation", v)}</td>`).join("")}</tr>`;
      }).join("")
      : `<tr><td colspan="8" class="empty-hint">${escapeHtml(lc?.displacementsNA ?? "No displacements reported.")}</td></tr>`;
    this.syncTableSelection();
  }

  private reportCaseKeys(): string[] {
    if (this.reportCase === ALL_CASES) return this.caseSet.cases.map((c) => c.key);
    if (this.reportCase === SELECTED_CASE) return this.selectedCaseKey ? [this.selectedCaseKey] : [];
    return [this.reportCase];
  }

  private renderStabileoModelName(): void {
    byId("stabileo-model-name").textContent = this.stabileoModel ? this.stabileoModel.name : "";
    byId<HTMLButtonElement>("btn-stabileo-model-clear").hidden = !this.stabileoModel;
  }

  /** Export options from the placement inputs; null when there is nothing beyond the plain fragment. */
  private stabileoOptions(): StabileoExportOptions | null {
    const value = (id: string) => {
      const v = Number.parseFloat(byId<HTMLInputElement>(id).value);
      return Number.isFinite(v) ? v : 0;
    };
    const translationM: [number, number, number] = [value("stabileo-dx"), value("stabileo-dy"), value("stabileo-dz")];
    const rotationZDeg = value("stabileo-rot");
    const tolMm = Number.parseFloat(byId<HTMLInputElement>("stabileo-tol").value);
    if (!this.stabileoModel && rotationZDeg === 0 && translationM.every((v) => v === 0)) return null;
    return {
      placement: { translationM, rotationZDeg },
      ...(this.stabileoModel ? { structuralModel: this.stabileoModel.text } : {}),
      ...(Number.isFinite(tolMm) && tolMm >= 0 ? { toleranceM: tolMm / 1000 } : {}),
    };
  }

  /** Re-exports the computed sheets with the current placement and structural model (no solve). */
  private refreshStabileoExports(): void {
    const state = this.currentSupportSheets();
    if (!state || !state.sheets.length) return;
    const options = this.stabileoOptions();
    const sheets = state.sheets;
    void (async () => {
      if (!options) {
        state.exports = undefined;
        state.exportStatus = undefined;
      } else {
        try {
          const exports = [];
          for (const sheet of sheets) exports.push(await engine.exportStabileoLoads(sheet, options));
          state.exports = exports;
          state.exportStatus = undefined;
        } catch (err) {
          state.exports = undefined;
          state.exportStatus = `Stabileo export not available: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (this.currentSupportSheets() === state) this.renderReports();
    })();
  }

  private currentSupportSheets(): SupportSheets | undefined {
    return this.supportSheets?.bundle === this.bundle ? this.supportSheets.state : undefined;
  }

  /** Computes the support load sheet of every operating condition once per solved bundle. */
  private ensureSupportSheets(): void {
    if (this.currentSupportSheets()) return;
    const bundle = this.bundle;
    const state: SupportSheets = { sheets: [], status: "Computing the support load sheet…" };
    this.supportSheets = { bundle, state };
    const count = Math.max(1, bundle.network.conditions.length);
    void (async () => {
      try {
        const sheets = [];
        // Pure occasional reactions use the 21 °C modulus, so a wind or seismic run of one
        // condition is the same W or E column in every condition's sheet.
        const occasional = this.occasionalRuns.map((run) => ({
          kind: run.kind === "WIN" ? ("wind" as const) : ("seismic" as const),
          result: run.result,
        }));
        for (let i = 0; i < count; i++) sheets.push(await engine.supportLoadSheet(bundle.network, i, occasional));
        state.sheets = sheets;
        state.status = undefined;
        if (sheets.length > 1) {
          try {
            state.envelope = await engine.supportLoadEnvelope(sheets);
          } catch (err) {
            state.envelopeStatus = `Support load envelope not available: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        this.refreshStabileoExports();
      } catch (err) {
        state.status = `Support load sheet not available: ${err instanceof Error ? err.message : String(err)}`;
      }
      if (this.bundle === bundle) this.renderReports();
    })();
  }

  private renderReports(): void {
    const perCase = REPORTS.find((r) => r.id === this.reportId)?.perCase ?? false;
    byId("report-case-field").hidden = !perCase;
    byId<HTMLSelectElement>("report-select").value = this.reportId;
    const sheetReport = this.reportId === "supportLoads";
    const sheetReady = sheetReport && (this.currentSupportSheets()?.sheets.length ?? 0) > 0;
    byId<HTMLButtonElement>("btn-report-stabileo").hidden = !sheetReport;
    byId<HTMLButtonElement>("btn-report-sheet-json").hidden = !sheetReport;
    byId("stabileo-placement").hidden = !sheetReport;
    byId<HTMLButtonElement>("btn-report-stabileo").disabled = !sheetReady;
    byId<HTMLButtonElement>("btn-report-sheet-json").disabled = !sheetReady;
    if (this.resultGrid !== "reports") return;
    if (sheetReport) this.ensureSupportSheets();
    const tables = buildReport(this.reportId, this.bundle, this.caseSet, this.units, this.reportCaseKeys(), this.currentSupportSheets());
    byId("report-body").innerHTML = tables.map((t) => tableToHtml(t, stressRatioColor)).join("");
  }

  /** Every report for every case on one printable page (the browser can save it as PDF). */
  private printReports(): void {
    const keys = this.caseSet.cases.map((c) => c.key);
    const root = byId("print-root");
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    root.innerHTML = `<h1>${escapeHtml(this.bundle.network.name)} — ASME B31.3 stress report</h1>
      <p class="print-meta">Stabileo Piping (engine ${escapeHtml(engine.version)}) · ${stamp} · units ${this.units.system} (${escapeHtml(this.units.describe())})
        · verdict ${this.bundle.evaluation.stress.pass ? "PASS" : "FAIL"}</p>
      ${REPORTS.flatMap((r) => buildReport(r.id, this.bundle, this.caseSet, this.units, keys, this.currentSupportSheets())).map((t) => tableToHtml(t, stressRatioColor, "h2")).join("")}`;
    document.body.classList.add("printing-report");
    window.print();
  }

  private renderLegend(): void {
    const legendEl = byId<HTMLElement>("color-legend");
    legendEl.hidden = this.mode === "model" || !["solved", "preview"].includes(this.solveState);
    if (legendEl.hidden) return;
    if (this.mode === "stress") {
      const lc = this.selectedCase();
      const basis = lc?.stresses ? `${lc.name} ${lc.type}` : lc ? `code envelope (${lc.name} ${lc.type} has no code check)` : "code envelope";
      // Runs per band (same cuts as stressRatioColor), as the legends of CAESAR II and
      // AutoPIPE count them, and the governing run.
      const counts = B313_STRESS_BANDS.map(() => 0);
      const cuts = [0.2, 0.4, 0.6, 0.8, 1.0];
      for (const [, ratio] of this.rankedRuns) {
        const band = cuts.findIndex((cut) => ratio <= cut);
        counts[band < 0 ? counts.length - 1 : band] += 1;
      }
      const unchecked = this.bundle.network.edges.length - this.rankedRuns.length;
      const top = this.rankedRuns[0];
      legendEl.innerHTML = `
        <span class="legend-title">B31.3 utilization · ${escapeHtml(basis)}${top ? ` <span class="legend-max${top[1] > 1 ? " over" : ""}">max ${(top[1] * 100).toFixed(1)}% at E${top[0]}</span>` : ""}</span>
        <span class="legend-items">
          ${B313_STRESS_BANDS.map(
            (b, i) => `<span class="legend-item${counts[i] ? "" : " empty"}"><span class="swatch" style="background:${b.color}"></span>${b.label}<span class="legend-count">${counts[i]}</span></span>`,
          ).join("")}
          ${unchecked > 0 ? `<span class="legend-item"><span class="swatch" style="background:#8c949c"></span>No ratio<span class="legend-count">${unchecked}</span></span>` : ""}
        </span>
      `;
      return;
    }
    if (this.mode === "displacement") {
      const lc = this.selectedCase();
      const maxMm = this.viewer.getDisplacementMaxMm();
      if (!lc?.displacements?.length || maxMm <= 0) {
        legendEl.innerHTML = `<span class="legend-title">Displacement · ${escapeHtml(lc ? `${lc.name} ${lc.type}` : "no case")}</span>
          <span class="legend-items"><span class="legend-item">${escapeHtml(lc?.displacementsNA ?? "No displacements for this case")}</span></span>`;
        return;
      }
      let top = lc.displacements[0];
      const mag = (p: typeof top) => Math.hypot(...p.disp.translationM) * 1000;
      for (const p of lc.displacements) if (mag(p) > mag(top)) top = p;
      const fracs = [0, 0.25, 0.5, 0.75, 1];
      legendEl.innerHTML = `
        <span class="legend-title">Displacement (mm) · ${escapeHtml(`${lc.name} ${lc.type}`)} <span class="legend-max">max ${mag(top).toFixed(1)} mm at N${top.nodeId}</span></span>
        <span class="legend-items">
          ${fracs.map((f) => `<span class="legend-item"><span class="swatch" style="background:${headColor(maxMm * f, 0, maxMm)}"></span>${(maxMm * f).toFixed(1)}</span>`).join("")}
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
        <div class="cert-tile-main">${hc.certified ? "Balance verified" : "Unverified"}</div>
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
    const list = byId<HTMLElement>("issues-list");
    const openSections = new Map([...list.querySelectorAll("details")].map((section) => [section.dataset.severity, section.open]));
    list.replaceChildren();
    const count = byId("issues-count");
    count.textContent = String(issues.length + this.inputIssues.length);
    count.classList.toggle("has-issues", [...issues, ...this.inputIssues].some((issue) => issue.severity !== "info"));
    if (!issues.length) {
      const empty = document.createElement("p");
      empty.className = "empty-hint";
      empty.textContent = this.solveState === "solved" ? "The solver reported no issues." : "No solver issues to display.";
      list.append(empty);
    }

    for (const [severity, label] of [["fail", "Fail"], ["warn", "Warning"], ["info", "Info"]] as const) {
      const group = issues.filter((issue) => issue.severity === severity);
      if (!group.length) continue;
      const section = document.createElement("details");
      section.className = `issue-group ${severity}`;
      section.dataset.severity = severity;
      section.open = openSections.get(severity) ?? severity !== "info";
      const summary = document.createElement("summary");
      summary.innerHTML = `<span>${label}</span><span class="issue-count">${group.length}</span>`;
      section.append(summary);
      section.append(...group.map((issue) => this.createIssueRow(issue)));
      list.append(section);
    }
  }

  private createIssueRow(issue: Issue): HTMLElement {
    const network = this.bundle.network;
    const target = issueTarget(issue, network);
    const row = target ? document.createElement("button") : document.createElement("div");
    row.className = `issue-item ${issue.severity}`;
    const cell = (className: string, text: string) => {
      const span = document.createElement("span");
      span.className = className;
      span.textContent = text;
      return span;
    };
    let element = "";
    let message = issue.message;
    if (target) {
      const item = target.kind === "edge"
        ? network.edges.find((e) => e.id === target.id)
        : target.kind === "node" ? network.nodes.find((n) => n.id === target.id) : undefined;
      const id = `${target.kind === "edge" ? "E" : "N"}${target.id}`;
      element = item?.name ? `${id} · ${item.name}` : id;
      // A message that lists several runs points at the first; say how many more.
      const listed = issue.edgeId == null && issue.nodeId == null
        ? new Set(issue.message.match(/\bE\d+\b/g) ?? []) : new Set<string>();
      if (listed.size > 1) element = `${[...listed][0]} +${listed.size - 1}`;
      // The element column names it, so drop a leading "E4:", "Node 3:", "Pump edge 4:"
      // or "PUMP_A:" that only repeats it.
      const lead = message.match(/^\s*(?:E\d+|N\d+|Node \d+|Pump edge \d+|[\p{L}\p{N}_.\- ]{1,40}?)\s*:\s+/u);
      if (lead) {
        const head = lead[0].replace(/:\s*$/, "").trim().toLowerCase();
        const names = [id.toLowerCase(), item?.name?.toLowerCase(), `node ${target.id}`, `pump edge ${target.id}`];
        if (names.includes(head)) message = message.slice(lead[0].length);
      }
    }
    message = message.charAt(0).toUpperCase() + message.slice(1);
    const severityLabel = { fail: "Fail", warn: "Warning", info: "Info" }[issue.severity];
    row.append(
      cell("issue-sev", severityLabel),
      cell("issue-source", issueSourceLabel(issue.source)),
      cell("issue-element", element || "—"),
      cell("issue-message", message),
    );
    row.title = issue.message;
    if (row instanceof HTMLButtonElement && target) {
      row.type = "button";
      row.title = `${issue.message}\nClick to select and frame ${element}.`;
      row.addEventListener("click", () => {
        this.handleSelect(target);
        if (target.kind === "node") this.viewer.focusNode(target.id);
        else if (target.kind === "edge") this.viewer.focusEdge(target.id);
      });
    }
    return row;
  }

  private renderStressTables(): void {
    const { network, evaluation } = this.bundle;
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));

    const stressBody = byId<HTMLTableElement>("stress-table").tBodies[0];
    const filter = this.stressFilter;
    let elements = evaluation.stress.elements.filter((el) =>
      filter === "fail" ? el.governingRatio > 1 || !el.pass
        : filter === "near" ? el.governingRatio >= 0.8 : true);
    if (this.stressSortByRatio) elements = [...elements].sort((a, b) => b.governingRatio - a.governingRatio);
    const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
    const ratioCell = (r: number, governs: boolean, equation: string) =>
      `<td class="num ratio-cell${governs ? " governs" : ""}${r > 1 ? " over" : ""}" title="${escapeHtml(equation)}">${pct(r)}</td>`;
    stressBody.innerHTML = elements
      .map((el) => {
        const edge = edgeMap.get(el.edgeId);
        const label = edge?.name ?? el.label ?? `E${el.edgeId}`;
        const col = stressRatioColor(el.governingRatio);
        const sustainedGoverns = el.sustainedRatio >= el.expansionRatio;
        const sl = `S_L = ${el.slMpa.toFixed(1)} MPa, S_h = ${el.shMpa.toFixed(1)} MPa: S_L / S_h = ${pct(el.sustainedRatio)} (B31.3 §302.3.5(c), S_L ≤ S_h)`;
        const se = `S_E = ${el.seMpa.toFixed(1)} MPa, S_A = ${el.saMpa.toFixed(1)} MPa: S_E / S_A = ${pct(el.expansionRatio)} (B31.3 §302.3.5(d), S_E ≤ S_A)`
          + (el.seEquivalentCycles ? `; S_A at N = ${Math.round(el.seEquivalentCycles)} equivalent cycles` : "");
        const width = Math.min(100, el.governingRatio * 100);
        const failing = el.governingRatio > 1 || !el.pass;
        return `
          <tr class="clickable${failing ? " row-fail" : ""}" data-select-edge="${el.edgeId}">
            <td>${this.rowButton(`E${el.edgeId}`, label)}</td>
            <td class="num">${el.slMpa.toFixed(1)}</td>
            <td class="num">${el.shMpa.toFixed(1)}</td>
            ${ratioCell(el.sustainedRatio, sustainedGoverns, sl)}
            <td class="num">${el.seMpa.toFixed(1)}</td>
            <td class="num">${el.saMpa.toFixed(1)}</td>
            ${ratioCell(el.expansionRatio, !sustainedGoverns, se)}
            <td class="num">${el.sifInPlane.toFixed(2)} / ${el.sifOutPlane.toFixed(2)}</td>
            <td class="num">${el.flexibilityFactorK.toFixed(2)}</td>
            <td class="governing" title="${escapeHtml(sustainedGoverns ? sl : se)}"><span class="ratio-bar"><span style="width:${width}%;background:${col}"></span></span><span class="ratio-text${el.governingRatio > 1 ? " over" : ""}">${pct(el.governingRatio)}</span><span class="governing-check">${sustainedGoverns ? "SUS" : "EXP"}</span></td>
            <td class="center">${this.pressureCell(el)}</td>
          </tr>`;
      })
      .join("") || `<tr><td colspan="11" class="empty-hint">No runs match this filter.</td></tr>`;
    const total = evaluation.stress.elements.length;
    byId<HTMLElement>("stress-meta").textContent =
      `${elements.length === total ? `${total} runs` : `${elements.length} of ${total} runs`} · max ${(evaluation.stress.maxRatio * 100).toFixed(1)}% · Δmax ${(evaluation.stress.maxDisplacementM * 1000).toFixed(1)} mm`;
  }

  /** Wall check cell: UG-28 margin under vacuum, otherwise the internal pressure flag. */
  private pressureCell(el: ElementStressResult): string {
    const x = el.externalPressure;
    if (x) {
      const text = `UG-28 ${x.chart}: ${x.externalKpa.toFixed(0)} / ${x.allowableKpa.toFixed(0)} kPa`;
      return x.pass ? text : `${text} — flagged`;
    }
    return el.pressureThicknessOk ? "—" : "Thickness flagged";
  }

  private renderHydraulicsTables(): void {
    const { network, evaluation } = this.bundle;
    const hyd = evaluation.hydraulics;
    byId("hydraulic-fluid-name").textContent = network.fluid.name;
    const number = (value: number | undefined, digits: number, suffix = "") =>
      value === undefined ? "—" : value.toFixed(digits) + suffix;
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
            <td>${this.rowButton(`N${nh.nodeId}`, name)}</td>
            <td>${escapeHtml(kind)}</td>
            <td class="num">${nh.totalHeadM.toFixed(2)}</td>
            <td class="num">${(nh.pressurePa / 1e5).toFixed(2)}</td>
            <td class="num">${z.toFixed(2)}</td>
          </tr>`;
      })
      .join("");

    const edgesBody = byId<HTMLTableElement>("hydraulics-edges-table").tBodies[0];
    edgesBody.innerHTML = hyd.edges
      .map((eh) => {
        const edge = edgeMap.get(eh.edgeId);
        const name = edge?.name ?? `E${eh.edgeId}`;
        const dn = edge ? edge.kind.dn : 0;
        return `
          <tr class="clickable" data-select-edge="${eh.edgeId}">
            <td>${this.rowButton(`E${eh.edgeId}`, name)}</td>
            <td class="num">${dn || "—"}</td>
            <td class="num">${(eh.flowM3S * 3600).toFixed(1)}</td>
            <td class="num">${eh.velocityMS.toFixed(2)}</td>
            <td class="num">${eh.reynolds === undefined ? "—" : eh.reynolds.toExponential(2)}</td>
            <td class="num">${number(eh.frictionFactor, 4)}</td>
            <td class="num">${number(eh.minorLossHeadM, 3)}</td>
            <td class="num">${eh.headLossM.toFixed(2)}</td>
            <td>${valveStatusCell(eh.valve)}</td>
          </tr>`;
      })
      .join("");

    const pumpsBody = byId<HTMLTableElement>("hydraulics-pumps-table").tBodies[0];
    pumpsBody.innerHTML =
      hyd.pumps.length === 0
        ? `<tr><td colspan="8" class="empty-hint">No pumps in this network.</td></tr>`
        : hyd.pumps
            .map(
              (p) => `
                <tr class="clickable" data-select-edge="${p.edgeId}">
                  <td>${this.rowButton(`E${p.edgeId}`, p.name ?? "Pump")}</td>
                  <td class="num">${number(p.flowM3S === undefined ? undefined : p.flowM3S * 3600, 2)}</td>
                  <td class="num">${p.closed ? "Shut" : number(p.headGainM, 2)}</td>
                  <td class="num">${number(p.efficiency === undefined ? undefined : p.efficiency * 100, 1, "%")}</td>
                  <td class="num">${number(p.bepPercent, 1, "%")}</td>
                  <td class="num">${p.npshAvailableM.toFixed(2)}</td>
                  <td class="num">${number(p.npshRequiredM, 2)}</td>
                  <td class="num ${p.cavitating ? "text-fail" : ""}">${number(p.marginM, 2, " m")}</td>
                </tr>`,
            )
            .join("");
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
      titleEl.textContent = "Inspect";
      bodyEl.innerHTML = `<p class="empty-hint">Select a run or point to inspect and edit its properties.</p>`;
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
    this.renderObstacleEditor(titleEl, bodyEl, obs);
  }

  private renderEdgeEditor(
    titleEl: HTMLElement,
    bodyEl: HTMLElement,
    net: PipingNetwork,
    edge: PipingEdge,
  ): void {
    titleEl.textContent = `Edit E${edge.id}`;
    const dnOpts = [...new Set<number>([...STANDARD_DNS, edge.kind.dn])].sort((a, b) => a - b).map(
      (d) => `<option value="${d}" ${edge.kind.dn === d ? "selected" : ""}>DN${d}</option>`,
    ).join("");
    const schedOpts = [...new Set([...STANDARD_SCHEDULES, edge.kind.schedule])].map(
      (s) => `<option value="${escapeHtml(s)}" ${edge.kind.schedule === s ? "selected" : ""}>Sch ${escapeHtml(s)}</option>`,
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
          <button type="button" class="btn btn-xs" id="btn-ed-add-loop">Add U-Loop</button>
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
        ${valveControlHtml(edge.kind.control)}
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
        <button type="button" class="btn btn-xs" id="btn-ed-hydraulics">Hydraulic properties</button>
        <button type="button" class="btn btn-xs btn-danger" id="btn-ed-del-edge" ${net.edges.length <= 1 ? "disabled" : ""}>Delete run</button>
      </div>
    `;

    const edgeId = edge.id;
    const commitEdge = () => {
      const edge = this.bundle.network.edges.find((item) => item.id === edgeId);
      if (!edge) return;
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
        const previousType = edge.kind.control?.type;
        const control = readValveControl(edge.kind.control);
        if (control) edge.kind.control = control;
        else delete edge.kind.control;
        if (control?.type !== previousType) {
          // The parameter fields depend on the valve type.
          this.renderedEditorKey = "";
          this.renderSelectedEditor(false);
        }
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

    byId<HTMLButtonElement>("btn-ed-hydraulics").addEventListener("click", async () => {
      try {
        const data = await editEdgeHydraulics(edge);
        const current = this.bundle.network.edges.find((item) => item.id === edgeId);
        if (!data || !current || this.bundle.network !== net) return;
        current.hydraulicData = data;
        this.scheduleLiveResolve();
      } catch (err) {
        this.toast("fail", "Edge hydraulics", err instanceof Error ? err.message : String(err));
      }
    });

    byId<HTMLButtonElement>("btn-ed-del-edge").addEventListener("click", () => {
      const current = this.bundle.network;
      if (current.edges.length <= 1) return;
      current.edges = current.edges.filter((item) => item.id !== edgeId);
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

    const hydraulicLabel = { reservoir: "Head (m)", junction: "Demand (m³/h)", tank: "Level (m)" } as const;
    const hydraulicKind = node.hydraulic.kind;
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
            ${supKind === "flexible" ? '<option value="flexible" selected>Flexible</option>' : ""}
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
            <option value="junction" ${hydraulicKind === "junction" ? "selected" : ""}>Junction</option>
            <option value="reservoir" ${hydraulicKind === "reservoir" ? "selected" : ""}>Reservoir</option>
            ${hydraulicKind === "tank" ? '<option value="tank" selected>Tank</option>' : ""}
          </select>
        </label>
        <label class="field">
          <span id="ed-n-hyd-lbl">${hydraulicLabel[hydraulicKind]}</span>
          <input type="number" id="ed-n-hyd-val" step="1" value="${hydVal}" />
        </label>
      </div>
    `;

    const nodeId = node.id;
    const commitNode = () => {
      const node = this.bundle.network.nodes.find((item) => item.id === nodeId);
      if (!node) return;
      node.name = byId<HTMLInputElement>("ed-n-name").value.trim() || undefined;
      node.position = [
        Number(byId<HTMLInputElement>("ed-n-x").value) || 0,
        Number(byId<HTMLInputElement>("ed-n-y").value) || 0,
        Number(byId<HTMLInputElement>("ed-n-z").value) || 0,
      ];
      const sk = byId<HTMLSelectElement>("ed-n-sup").value;
      const param = Math.max(0, Number(byId<HTMLInputElement>("ed-n-sup-param").value) || 0);
      const support = node.support;
      if (support.kind !== sk) node.support = buildSupport(sk, param);
      else if (support.kind === "rest" || support.kind === "guide" || support.kind === "lineStop") support.friction = param;
      else if (support.kind === "spring") support.rateKnM = Math.max(1, param);

      const hk = byId<HTMLSelectElement>("ed-n-hyd").value;
      const hv = byId<HTMLInputElement>("ed-n-hyd-val").valueAsNumber;
      if (Number.isFinite(hv)) {
        if (hk === "reservoir") node.hydraulic = { kind: "reservoir", totalHeadM: hv };
        else if (hk === "tank" && node.hydraulic.kind === "tank") node.hydraulic.levelM = hv;
        else if (hk === "junction") node.hydraulic = { kind: "junction", demandM3S: hv / 3600 };
      }
      byId("ed-n-hyd-lbl").textContent = hydraulicLabel[node.hydraulic.kind];
      this.scheduleLiveResolve();
    };

    bodyEl.querySelectorAll("input, select").forEach((ctrl) => {
      ctrl.addEventListener("change", commitNode);
    });
  }

  private renderObstacleEditor(
    titleEl: HTMLElement,
    bodyEl: HTMLElement,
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

    const obstacleId = obs.id;
    const commitObs = () => {
      const obs = this.bundle.network.obstacles.find((item) => item.id === obstacleId);
      if (!obs) return;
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
      const network = this.bundle.network;
      network.obstacles = network.obstacles.filter((item) => item.id !== obstacleId);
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
    // Keep drawing from the new end, as a polyline: the next leg starts where this one ended.
    byId<HTMLSelectElement>("add-from-node").add(new Option(`N${nextNodeId} · ${nodeName}`, String(nextNodeId), true, true));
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

  /** Lengths and diameters in the 3D callouts and selection card follow the unit system. */
  private applyViewerUnits(): void {
    const u = this.units;
    this.viewer.setFormatters(
      (m) => `${u.fmt("length", m)} ${u.label("length")}`,
      (m) => u.fmt("diameter", m),
      u.label("diameter"),
    );
  }

  private syncDisplayControls(): void {
    const d = this.viewer.getDisplayOptions();
    document.querySelectorAll<HTMLButtonElement>("[data-render-style]").forEach((btn) => {
      const on = btn.dataset.renderStyle === d.style;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll<HTMLInputElement>("[data-display]").forEach((input) => {
      const key = input.dataset.display as keyof ViewerDisplayOptions | undefined;
      if (key && key !== "style") input.checked = d[key];
    });
    const labels = byId<HTMLButtonElement>("btn-toggle-labels");
    labels.classList.toggle("active", d.nodeNumbers);
    labels.setAttribute("aria-pressed", String(d.nodeNumbers));
  }

  private handleSelect(target: SelectionTarget, reveal = false): void {
    this.selection = target;
    // Picking a point while drawing makes it the start of the next leg.
    if (target?.kind === "node") byId<HTMLSelectElement>("add-from-node").value = String(target.id);
    if (target && window.innerWidth >= 1140) this.setPanel("properties", true);
    if (target?.kind === "edge" && this.rankedRuns.length) {
      const rank = this.rankedRuns.findIndex(([id]) => id === target.id);
      if (rank >= 0) this.reviewIndex = rank;
      this.syncReview();
    }
    this.viewer.setSelection(target);
    byId<HTMLButtonElement>("btn-zoom-selection").disabled = !target;
    byId<HTMLSelectElement>("quick-select").value = target ? `${target.kind}:${target.id}` : "";
    this.renderSelectedEditor(false);
    this.syncTableSelection();
    if (reveal) this.revealLineSelection();
    if (target) this.explorer.sync(target, this.selectedCaseKey, true);
    byId("properties").querySelector(".property-scroll")!.scrollTop = 0;
  }

  private revealLineSelection(): void {
    const selection = this.selection;
    if (this.inspectorCollapsed || this.dockTab !== "line" || !selection || selection.kind === "obstacle") return;
    this.switchLineGrid(selection.kind === "node" ? "points" : "runs");
    byId("tab-line").querySelector(`tr[data-select-${selection.kind}="${selection.id}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private selectTableRow(row: HTMLTableRowElement): void {
    if (row.dataset.selectEdge !== undefined) this.handleSelect({ kind: "edge", id: Number(row.dataset.selectEdge) });
    else if (row.dataset.selectNode !== undefined) this.handleSelect({ kind: "node", id: Number(row.dataset.selectNode) });
  }

  private syncTableSelection(): void {
    const sel = this.selection;
    for (const row of document.querySelectorAll<HTMLTableRowElement>("tr.clickable")) {
      const selected = (sel?.kind === "edge" && Number(row.dataset.selectEdge) === sel.id) ||
        (sel?.kind === "node" && Number(row.dataset.selectNode) === sel.id);
      row.classList.toggle("selected", selected);
      row.querySelector(".row-select")?.setAttribute("aria-pressed", String(selected));
    }
    this.renderProjectOverview();
    const status = byId("status-selection");
    const item = sel?.kind === "edge" ? this.bundle.network.edges.find((edge) => edge.id === sel.id)
      : sel?.kind === "node" ? this.bundle.network.nodes.find((node) => node.id === sel.id)
      : this.bundle.network.obstacles.find((obs) => obs.id === sel?.id);
    const id = sel?.kind === "edge" ? `Run E${sel.id}` : sel?.kind === "node" ? `Point N${sel.id}` : sel?.id;
    status.textContent = id ? `${id}${item?.name ? ` · ${item.name}` : ""}` : "No selection";
    status.title = status.textContent;
  }

  private exportMarkdown(): void {
    const md = this.bundle.report ?? "# Engineering Report\n\nNo report generated.";
    downloadText(`${slugify(this.bundle.network.name)}-report.md`, md, "text/markdown;charset=utf-8");
    this.toast("ok", "Exported Report", "Downloaded Markdown engineering report.");
  }

  private exportHtml(): void {
    if (!this.bundle.report) {
      this.toast("warn", "No report", "Solve the network first: there is no calculation report to export.");
      return;
    }
    try {
      const html = engine.reportHtml(`Calculation report — ${this.bundle.network.name}`, this.bundle.report);
      downloadText(`${slugify(this.bundle.network.name)}-report.html`, html, "text/html;charset=utf-8");
      this.toast("ok", "Exported Report", "Downloaded the printable HTML report: open it and use the browser's Save as PDF.");
    } catch (err) {
      this.toast("fail", "HTML report not available", err instanceof Error ? err.message : String(err));
    }
  }

  private exportJson(): void {
    downloadText(
      `${slugify(this.bundle.network.name)}.json`,
      JSON.stringify({ ...this.bundle, network: toWasmNetwork(this.bundle.network) }, null, 2),
      "application/json;charset=utf-8",
    );
    this.toast("ok", "Model saved", `Downloaded ${slugify(this.bundle.network.name)}.json. Import it to continue later; the browser also keeps an autosave.`);
  }
}

new PipingWorkbenchApp();

const VALVE_TYPE_LABELS: Record<ValveType | "none", string> = {
  none: "None (open/closed)",
  throttle: "Throttle (Cv/Kv)",
  prv: "PRV (downstream setpoint)",
  psv: "PSV (upstream setpoint)",
  fcv: "FCV (flow setpoint)",
  check: "Check valve",
};

/** Control fields of the valve editor; empty inputs mean "not given". */
function valveControlHtml(control: ValveControl | undefined): string {
  const type = control?.type ?? "none";
  const typeOpts = (Object.keys(VALVE_TYPE_LABELS) as (ValveType | "none")[])
    .map((t) => `<option value="${t}" ${t === type ? "selected" : ""}>${VALVE_TYPE_LABELS[t]}</option>`)
    .join("");
  const typeRow = `<label class="field"><span>Control</span><select id="ed-e-vtype" title="Process-plant valve behaviour in the steady-state solver">${typeOpts}</select></label>`;
  if (!control) return typeRow;

  const coeff = control.flowCoeff;
  const unit = coeff ? ("cv" in coeff ? "cv" : "kv") : "none";
  const coeffValue = coeff ? ("cv" in coeff ? coeff.cv : coeff.kv) : "";
  const num = (v: number | undefined) => (v === undefined ? "" : String(v));
  const rows: string[] = [
    `<div class="form-grid-2">
      <label class="field"><span>Flow coeff.</span>
        <select id="ed-e-vcoeff-unit" title="Rated (fully open) coefficient: Cv in US gpm at 1 psi, Kv in m³/h at 1 bar. Incompressible, non-choked relation Δp = SG·(Q/Cv)².">
          <option value="none" ${unit === "none" ? "selected" : ""}>— (K only)</option>
          <option value="cv" ${unit === "cv" ? "selected" : ""}>Cv</option>
          <option value="kv" ${unit === "kv" ? "selected" : ""}>Kv</option>
        </select>
      </label>
      <label class="field"><span>Value</span><input type="number" id="ed-e-vcoeff" step="any" min="0" value="${coeffValue}" /></label>
    </div>`,
  ];
  if (control.type === "throttle") {
    const ch = control.characteristic ?? "linear";
    rows.push(`<div class="form-grid-2">
      <label class="field"><span>Opening (%)</span><input type="number" id="ed-e-vopening" step="5" min="0" max="100" value="${Math.round((control.opening ?? 1) * 1000) / 10}" title="Relative travel; below 100 % needs a flow coefficient." /></label>
      <label class="field"><span>Characteristic</span>
        <select id="ed-e-vchar">
          <option value="linear" ${ch === "linear" ? "selected" : ""}>Linear</option>
          <option value="equalPercentage" ${ch === "equalPercentage" ? "selected" : ""}>Equal % (R ${control.rangeability ?? 50})</option>
          <option value="quickOpening" ${ch === "quickOpening" ? "selected" : ""}>Quick opening</option>
        </select>
      </label>
    </div>`);
  } else if (control.type === "prv" || control.type === "psv") {
    const bar = control.setpointPa === undefined ? "" : String(control.setpointPa / 1e5);
    const side = control.type === "prv" ? "downstream" : "upstream";
    rows.push(`<label class="field"><span>Setpoint (bar g)</span><input type="number" id="ed-e-vsetpa" step="0.1" value="${bar}" title="Gauge pressure the valve holds at its ${side} node." /></label>`);
  } else if (control.type === "fcv") {
    const m3h = control.setpointM3S === undefined ? "" : String(control.setpointM3S * 3600);
    rows.push(`<label class="field"><span>Setpoint (m³/h)</span><input type="number" id="ed-e-vsetq" step="0.5" min="0" value="${m3h}" title="Flow the valve holds in the run direction (from → to)." /></label>`);
  }
  rows.push(`<label class="field"><span>F<sub>L</sub> (optional)</span><input type="number" id="ed-e-vfl" step="0.05" min="0" max="1" value="${num(control.fl)}" title="Liquid pressure recovery factor: flags choked flow when Δp > F_L²(P1 − F_F·Pv). Leave empty to skip the check." /></label>`);
  return typeRow + rows.join("");
}

function optionalNumber(id: string): number | undefined {
  const el = document.getElementById(id) as HTMLInputElement | null;
  if (!el || el.value.trim() === "") return undefined;
  const v = Number(el.value);
  return Number.isFinite(v) ? v : undefined;
}

/** Valve control from the editor fields, carrying over what the new type keeps. */
function readValveControl(previous: ValveControl | undefined): ValveControl | undefined {
  const typeEl = document.getElementById("ed-e-vtype") as HTMLSelectElement | null;
  const type = (typeEl?.value ?? previous?.type ?? "none") as ValveType | "none";
  if (type === "none") return undefined;
  const sameType = previous?.type === type;
  const control: ValveControl = { type };

  const unitEl = document.getElementById("ed-e-vcoeff-unit") as HTMLSelectElement | null;
  const coeff = optionalNumber("ed-e-vcoeff");
  if (unitEl) {
    if (unitEl.value === "cv" && coeff !== undefined) control.flowCoeff = { cv: coeff };
    if (unitEl.value === "kv" && coeff !== undefined) control.flowCoeff = { kv: coeff };
  } else if (previous?.flowCoeff) {
    control.flowCoeff = previous.flowCoeff;
  }
  const fl = previous ? optionalNumber("ed-e-vfl") : undefined;
  if (fl !== undefined) control.fl = fl;
  if (previous?.ff !== undefined) control.ff = previous.ff;

  if (type === "throttle") {
    const opening = sameType ? optionalNumber("ed-e-vopening") : undefined;
    if (opening !== undefined) control.opening = Math.min(1, Math.max(0, opening / 100));
    const ch = sameType ? (document.getElementById("ed-e-vchar") as HTMLSelectElement | null)?.value : undefined;
    if (ch === "linear" || ch === "equalPercentage" || ch === "quickOpening") control.characteristic = ch;
    if (sameType && previous?.rangeability !== undefined) control.rangeability = previous.rangeability;
  } else if (type === "prv" || type === "psv") {
    const bar = sameType ? optionalNumber("ed-e-vsetpa") : undefined;
    control.setpointPa = bar !== undefined ? bar * 1e5 : previous?.setpointPa ?? 3e5;
  } else if (type === "fcv") {
    const m3h = sameType ? optionalNumber("ed-e-vsetq") : undefined;
    control.setpointM3S = m3h !== undefined ? m3h / 3600 : previous?.setpointM3S ?? 0.01;
  }
  return control;
}

/** Valve status in the hydraulics table: type, status and, on hover, Δp and residual. */
function valveStatusCell(valve: ValveEdgeResult | undefined): string {
  if (!valve) return "";
  const label = valve.valveType === "throttle" ? "Throttle" : valve.valveType === "check" ? "Check" : valve.valveType.toUpperCase();
  const details = [`Δp ${(valve.dpPa / 1e5).toFixed(3)} bar`];
  if (valve.controlResidualPa !== undefined) details.push(`p − setpoint ${(valve.controlResidualPa / 1e5).toFixed(3)} bar`);
  if (valve.controlResidualM3S !== undefined) details.push(`Q − setpoint ${(valve.controlResidualM3S * 3600).toFixed(3)} m³/h`);
  if (valve.equivalentCv !== undefined) details.push(`Cv eq. ${valve.equivalentCv.toFixed(1)}`);
  if (valve.choked !== undefined) details.push(valve.choked ? "choked (flagged)" : "not choked");
  const color = valve.choked ? "var(--fail)" : valve.status === "closed" ? "var(--warn)" : "var(--ok)";
  return `<span title="${escapeHtml(details.join(" · "))}" style="color:${color};font-weight:600">${label} · ${valve.status}${valve.choked ? " · choked" : ""}</span>`;
}
