import "./styles.css";
import { engine } from "./engine.ts";
import {
  normalizeBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  STANDARD_DNS,
  STANDARD_SCHEDULES,
  type ColorMode,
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
  headColor,
  IsometricPipeViewer,
  stressRatioColor,
  VELOCITY_BANDS,
} from "./viewer.ts";

type InspectorTab = "overview" | "stress" | "hydraulics" | "edit" | "report";

function byId<T extends HTMLElement | SVGSVGElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as T;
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
  return Math.abs(v) < 1e-3 || Math.abs(v) >= 1e4 ? v.toExponential(2) : v.toFixed(4);
}

function vec3Norm(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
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

function renderMarkdownLite(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inList = false;
  let inTable = false;
  let tableHeaderDone = false;

  const closeOpen = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
      tableHeaderDone = false;
    }
  };

  const fmtInline = (text: string): string =>
    escapeHtml(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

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
      if (cells.every((c) => /^:?-+:?$/.test(c))) {
        tableHeaderDone = true;
        continue;
      }
      if (!inTable) {
        inTable = true;
        tableHeaderDone = false;
        out.push(
          `<table><thead><tr>${cells.map((c) => `<th>${fmtInline(c)}</th>`).join("")}</tr></thead><tbody>`,
        );
      } else {
        if (!tableHeaderDone) tableHeaderDone = true;
        out.push(`<tr>${cells.map((c) => `<td>${fmtInline(c)}</td>`).join("")}</tr>`);
      }
      continue;
    }

    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
      tableHeaderDone = false;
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

function defaultPerpSide(net: PipingNetwork, edge: PipingEdge): Vec3 {
  const a = net.nodes.find((n) => n.id === edge.from);
  const b = net.nodes.find((n) => n.id === edge.to);
  if (!a || !b) return [0, 1, 0];
  const dx = Math.abs(b.position[0] - a.position[0]);
  const dy = Math.abs(b.position[1] - a.position[1]);
  const dz = Math.abs(b.position[2] - a.position[2]);
  if (dx >= dy && dx >= dz) return [0, 1, 0];
  if (dy >= dx && dy >= dz) return [1, 0, 0];
  return [0, 1, 0];
}

class PipingWorkbenchApp {
  private bundle: PipingBundle = structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE);
  private mode: ColorMode = "stress";
  private selection: SelectionTarget = null;
  private renderedEditorKey = "";
  private readonly viewer: IsometricPipeViewer;

  private solveTimer: number | null = null;
  private routeObstacles: ObstacleBox[] = [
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
      min: [12.5, 0.5, 0.0],
      max: [14.0, 5.0, 4.8],
      marginM: 0.2,
    },
  ];

  private lastOccasional: OccasionalStressResult | null = null;
  private lastHydrotest: HydrotestResult | null = null;
  private mcpTools: McpToolDefinition[] = [];
  private mcpReturnedNetwork: PipingNetwork | null = null;

  constructor() {
    this.viewer = new IsometricPipeViewer(
      byId<SVGSVGElement>("iso-svg"),
      byId<HTMLElement>("svg-stage"),
      byId<HTMLElement>("hover-tooltip"),
      {
        onSelect: (target) => this.selectTarget(target),
      },
    );

    this.populateStaticSelects();
    this.bindControls();
    this.loadBundle(this.bundle, false, 0);
    void this.bootstrapWasm();
  }

  private async bootstrapWasm(): Promise<void> {
    const status = await engine.init();
    this.updateEngineBadge(status.mode, status.version);

    if (status.mode === "wasm") {
      try {
        const res = await engine.loadExample("pump-to-vessel");
        this.loadBundle(res.bundle, false, res.solveMs);
        this.toast(
          "ok",
          `Rust WASM v${status.version} Active`,
          `Solved pump-to-vessel live in ${res.solveMs.toFixed(1)} ms`,
        );
        void this.loadMcpCatalog();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.toast("warn", "WASM Example Load Warning", msg);
      }
    } else {
      this.toast(
        "warn",
        "Static Preview Mode",
        "WASM module unavailable — run npm run build:wasm for live Rust solvers.",
      );
      this.renderMcpCatalogStatic();
    }
  }

  private updateEngineBadge(mode: "wasm" | "static", version: string): void {
    const badge = byId<HTMLElement>("engine-badge");
    const text = byId<HTMLElement>("engine-badge-text");
    badge.className = `engine-badge ${mode}`;
    text.textContent = mode === "wasm" ? `WASM Live v${version}` : "Static Preview";
  }

  private updateSolvePill(ms: number): void {
    const pill = byId<HTMLElement>("solve-time-pill");
    pill.textContent = ms > 0 ? `Solved in ${ms.toFixed(1)} ms` : "Preview";
  }

  private populateStaticSelects(): void {
    const dnHtml = STANDARD_DNS.map(
      (dn) => `<option value="${dn}" ${dn === 150 ? "selected" : ""}>DN${dn}</option>`,
    ).join("");
    const schedHtml = STANDARD_SCHEDULES.map(
      (s) => `<option value="${s}" ${s === "40" ? "selected" : ""}>Sch ${s}</option>`,
    ).join("");
    byId<HTMLSelectElement>("add-dn").innerHTML = dnHtml;
    byId<HTMLSelectElement>("add-schedule").innerHTML = schedHtml;
    byId<HTMLSelectElement>("rt-dn").innerHTML = dnHtml;
    byId<HTMLSelectElement>("rt-sched").innerHTML = schedHtml;
  }

  private bindControls(): void {
    // Benchmarks
    document.querySelectorAll<HTMLButtonElement>("[data-example]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.example as "pump-to-vessel" | "loop-network" | undefined;
        if (!name) return;
        void this.switchBenchmark(name, btn);
      });
    });

    // Color modes
    document.querySelectorAll<HTMLButtonElement>(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as ColorMode | undefined;
        if (!mode) return;
        this.mode = mode;
        document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
        this.viewer.setColorMode(mode);
        this.renderLegend();
      });
    });

    // Inspector main tabs
    document.querySelectorAll<HTMLButtonElement>(".itab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab as InspectorTab | undefined;
        if (tab) this.switchTab(tab);
      });
    });

    // Hydraulics sub-tabs
    document.querySelectorAll<HTMLButtonElement>("[data-htab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.htab;
        if (!target) return;
        document
          .querySelectorAll("[data-htab]")
          .forEach((t) => t.classList.toggle("active", t === tab));
        byId<HTMLElement>("hydraulics-nodes-wrap").hidden = target !== "nodes";
        byId<HTMLElement>("hydraulics-edges-wrap").hidden = target !== "edges";
        byId<HTMLElement>("hydraulics-pumps-wrap").hidden = target !== "pumps";
      });
    });

    // Report / MCP sub-tabs
    document.querySelectorAll<HTMLButtonElement>("[data-rtab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.rtab;
        if (!target) return;
        this.switchReportSubTab(target === "mcp" ? "mcp" : "md");
      });
    });

    byId<HTMLButtonElement>("btn-reset-view").addEventListener("click", () => {
      this.viewer.fitAndResetView();
    });

    // File import (.pcf, .cii, .json)
    const fileInput = byId<HTMLInputElement>("file-upload");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (file) {
        void this.importFile(file);
        fileInput.value = "";
      }
    });

    // Drag & drop
    const overlay = byId<HTMLElement>("drop-overlay");
    let dragDepth = 0;
    window.addEventListener("dragenter", (ev) => {
      ev.preventDefault();
      dragDepth += 1;
      overlay.hidden = false;
    });
    window.addEventListener("dragover", (ev) => {
      ev.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.hidden = true;
    });
    window.addEventListener("drop", (ev) => {
      ev.preventDefault();
      dragDepth = 0;
      overlay.hidden = true;
      const file = ev.dataTransfer?.files?.[0];
      if (file) void this.importFile(file);
    });

    // Exports
    const exportMd = () => {
      const md =
        this.bundle.report ??
        `# ${this.bundle.network.name}\n\nNo Markdown report available in current bundle.`;
      downloadText(`${slugify(this.bundle.network.name)}-report.md`, md, "text/markdown;charset=utf-8");
      this.toast("ok", "Report Exported", "Downloaded Markdown engineering calculation report.");
    };
    byId<HTMLButtonElement>("btn-export-md").addEventListener("click", exportMd);
    byId<HTMLButtonElement>("btn-dl-md-2").addEventListener("click", exportMd);
    byId<HTMLButtonElement>("btn-copy-md").addEventListener("click", () => {
      const md = this.bundle.report ?? "";
      void navigator.clipboard.writeText(md).then(() => {
        this.toast("ok", "Copied", "Markdown report copied to clipboard.");
      });
    });

    byId<HTMLButtonElement>("btn-export-json").addEventListener("click", () => {
      const payload = JSON.stringify(
        { network: this.bundle.network, evaluation: this.bundle.evaluation },
        null,
        2,
      );
      downloadText(`${slugify(this.bundle.network.name)}-bundle.json`, payload, "application/json");
      this.toast("ok", "JSON Exported", "Downloaded PipingNetwork + Evaluation bundle.");
    });

    // Action Bar buttons
    byId<HTMLButtonElement>("btn-optimize-dn").addEventListener("click", () => {
      void this.runOptimizeDiameters();
    });
    byId<HTMLButtonElement>("btn-place-supports").addEventListener("click", () => {
      void this.runPlaceSupports();
    });
    byId<HTMLButtonElement>("btn-add-loop").addEventListener("click", () => {
      void this.runAddExpansionLoop();
    });
    byId<HTMLButtonElement>("btn-open-route").addEventListener("click", () => {
      this.openRouteModal();
    });
    byId<HTMLButtonElement>("btn-run-checks").addEventListener("click", () => {
      this.openChecksModal();
    });
    byId<HTMLButtonElement>("btn-edit-run-checks").addEventListener("click", () => {
      this.openChecksModal();
    });
    byId<HTMLButtonElement>("btn-open-mcp").addEventListener("click", () => {
      this.switchTab("report");
      this.switchReportSubTab("mcp");
    });

    // Operating condition quick bar
    const onOpChange = () => {
      this.applyOperatingConditionFromBar();
      this.scheduleLiveResolve();
    };
    byId<HTMLInputElement>("op-temp").addEventListener("input", onOpChange);
    byId<HTMLInputElement>("op-press").addEventListener("input", onOpChange);
    byId<HTMLInputElement>("op-install").addEventListener("input", onOpChange);
    byId<HTMLButtonElement>("btn-resolve").addEventListener("click", () => {
      this.applyOperatingConditionFromBar();
      void this.resolveCurrentNetwork(true);
    });

    // Edit selected shortcut from Overview
    byId<HTMLButtonElement>("btn-edit-selected").addEventListener("click", () => {
      this.switchTab("edit");
    });

    // Quick select dropdown in Edit tab
    byId<HTMLSelectElement>("quick-select").addEventListener("change", (ev) => {
      const val = (ev.target as HTMLSelectElement).value;
      if (!val) {
        this.selectTarget(null);
        return;
      }
      const [kind, idStr] = val.split(":");
      if (kind === "edge") this.selectTarget({ kind: "edge", id: Number(idStr) });
      else if (kind === "node") this.selectTarget({ kind: "node", id: Number(idStr) });
      else if (kind === "obstacle") this.selectTarget({ kind: "obstacle", id: idStr });
    });

    // Toggle Add Pipe / Add Obstacle drawers
    byId<HTMLButtonElement>("btn-toggle-add-pipe").addEventListener("click", () => {
      const f = byId<HTMLElement>("add-pipe-form");
      f.hidden = !f.hidden;
    });
    byId<HTMLButtonElement>("btn-toggle-add-obs").addEventListener("click", () => {
      const f = byId<HTMLElement>("add-obs-form");
      f.hidden = !f.hidden;
    });

    byId<HTMLFormElement>("add-pipe-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      this.handleAddPipeLeg();
    });

    byId<HTMLFormElement>("add-obs-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      this.handleAddObstacle();
    });

    // Route modal
    const routeModal = byId<HTMLElement>("route-modal");
    byId<HTMLButtonElement>("btn-close-route").addEventListener("click", () => {
      routeModal.hidden = true;
    });
    byId<HTMLButtonElement>("btn-cancel-route").addEventListener("click", () => {
      routeModal.hidden = true;
    });
    routeModal.addEventListener("click", (ev) => {
      if (ev.target === routeModal) routeModal.hidden = true;
    });
    byId<HTMLButtonElement>("btn-rt-add-obs").addEventListener("click", () => {
      const idx = this.routeObstacles.length + 1;
      this.routeObstacles.push({
        id: `OBS-${idx}`,
        name: `Obstacle ${idx}`,
        min: [5, -1, 0],
        max: [7, 1, 3.5],
        marginM: 0.2,
      });
      this.renderRouteObstacles();
    });
    byId<HTMLButtonElement>("btn-rt-copy-obs").addEventListener("click", () => {
      this.routeObstacles = structuredClone(this.bundle.network.obstacles);
      this.renderRouteObstacles();
    });
    byId<HTMLFormElement>("route-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      void this.submitRouteModal();
    });

    // Checks modal
    const checksModal = byId<HTMLElement>("checks-modal");
    const closeChecks = () => {
      checksModal.hidden = true;
    };
    byId<HTMLButtonElement>("btn-close-checks").addEventListener("click", closeChecks);
    byId<HTMLButtonElement>("btn-close-checks-2").addEventListener("click", closeChecks);
    checksModal.addEventListener("click", (ev) => {
      if (ev.target === checksModal) closeChecks();
    });
    byId<HTMLButtonElement>("btn-rerun-checks").addEventListener("click", () => {
      void this.executeSeismicAndHydroChecks();
    });

    // MCP Console controls
    byId<HTMLButtonElement>("btn-mcp-run").addEventListener("click", () => {
      void this.runMcpCommand();
    });
    byId<HTMLButtonElement>("btn-mcp-inject-net").addEventListener("click", () => {
      this.injectCurrentNetworkIntoMcpEditor();
    });
    byId<HTMLButtonElement>("btn-mcp-apply").addEventListener("click", () => {
      if (this.mcpReturnedNetwork) {
        this.bundle.network = structuredClone(this.mcpReturnedNetwork);
        void this.resolveCurrentNetwork(false);
        this.toast("ok", "Applied MCP Network", "Evaluated and rendered returned network.");
      }
    });
  }

  private switchTab(tab: InspectorTab): void {
    document
      .querySelectorAll<HTMLButtonElement>(".itab")
      .forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    (["overview", "stress", "hydraulics", "edit", "report"] as const).forEach((t) => {
      byId<HTMLElement>(`tab-${t}`).hidden = t !== tab;
    });
  }

  private switchReportSubTab(sub: "md" | "mcp"): void {
    document
      .querySelectorAll<HTMLButtonElement>("[data-rtab]")
      .forEach((b) => b.classList.toggle("active", b.dataset.rtab === sub));
    byId<HTMLElement>("report-md-panel").hidden = sub !== "md";
    byId<HTMLElement>("mcp-panel").hidden = sub !== "mcp";
  }

  private async switchBenchmark(
    name: "pump-to-vessel" | "loop-network",
    btn: HTMLButtonElement,
  ): Promise<void> {
    document
      .querySelectorAll<HTMLButtonElement>("[data-example]")
      .forEach((b) => b.classList.toggle("active", b === btn));
    try {
      const res = await engine.loadExample(name);
      this.lastOccasional = null;
      this.lastHydrotest = null;
      this.loadBundle(res.bundle, false, res.solveMs);
      this.toast(
        "ok",
        `Loaded ${name}`,
        `${res.bundle.network.nodes.length} nodes · ${res.bundle.network.edges.length} edges (${res.solveMs.toFixed(1)} ms)`,
      );
    } catch (err) {
      this.toast("fail", "Load Example Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async importFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const res = await engine.importText(text);
      this.lastOccasional = null;
      this.lastHydrotest = null;
      this.loadBundle(res.bundle, false, res.solveMs);
      const warnSuffix = res.warnings.length > 0 ? ` · ${res.warnings.length} warning(s)` : "";
      this.toast(
        res.warnings.length > 0 ? "warn" : "ok",
        `Imported ${res.format.toUpperCase()} (${file.name})`,
        `${res.bundle.network.nodes.length} nodes, ${res.bundle.network.edges.length} edges in ${res.solveMs.toFixed(1)} ms${warnSuffix}`,
      );
      if (res.warnings.length > 0 || res.bundle.evaluation.violations.length > 0) {
        this.switchTab("overview");
      }
    } catch (err) {
      this.toast(
        "fail",
        `Import Failed (${file.name})`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private applyOperatingConditionFromBar(): void {
    const temp = Number(byId<HTMLInputElement>("op-temp").value);
    const pressBar = Number(byId<HTMLInputElement>("op-press").value);
    const installTemp = Number(byId<HTMLInputElement>("op-install").value);

    if (Number.isFinite(installTemp)) {
      this.bundle.network.installTemperatureC = installTemp;
    }
    if (this.bundle.network.conditions.length === 0) {
      this.bundle.network.conditions.push({
        id: "OPE1",
        name: "Operating",
        temperatureC: Number.isFinite(temp) ? temp : 150,
        pressurePa: Number.isFinite(pressBar) ? Math.max(0, pressBar) * 1e5 : 1_000_000,
        cycles: 7000,
      });
    } else {
      const c0 = this.bundle.network.conditions[0];
      if (Number.isFinite(temp)) c0.temperatureC = temp;
      if (Number.isFinite(pressBar)) c0.pressurePa = Math.max(0, pressBar) * 1e5;
    }
  }

  private syncOperatingConditionBar(): void {
    const c0 = this.bundle.network.conditions[0];
    const tempIn = byId<HTMLInputElement>("op-temp");
    const pressIn = byId<HTMLInputElement>("op-press");
    const instIn = byId<HTMLInputElement>("op-install");
    if (document.activeElement !== tempIn) {
      tempIn.value = c0 ? String(Number(c0.temperatureC.toFixed(1))) : "21";
    }
    if (document.activeElement !== pressIn) {
      pressIn.value = c0 ? String(Number((c0.pressurePa / 1e5).toFixed(2))) : "0";
    }
    if (document.activeElement !== instIn) {
      instIn.value = String(Number(this.bundle.network.installTemperatureC.toFixed(1)));
    }
  }

  private scheduleLiveResolve(): void {
    if (engine.mode !== "wasm") return;
    if (this.solveTimer !== null) {
      window.clearTimeout(this.solveTimer);
    }
    this.solveTimer = window.setTimeout(() => {
      this.solveTimer = null;
      void this.resolveCurrentNetwork(true);
    }, 240);
  }

  private async resolveCurrentNetwork(preserveCamera: boolean): Promise<void> {
    try {
      const res = await engine.evaluate(this.bundle.network);
      this.loadBundle(res.bundle, preserveCamera, res.solveMs);
    } catch (err) {
      this.toast("fail", "Solver Error", err instanceof Error ? err.message : String(err));
    }
  }

  private async runOptimizeDiameters(): Promise<void> {
    const costBefore = this.bundle.evaluation.estimatedCostUsd;
    const ratioBefore = this.bundle.evaluation.stress.maxRatio;
    try {
      const res = await engine.optimizeDiameters(this.bundle.network);
      this.loadBundle(res.bundle, true, res.solveMs);
      const costAfter = res.bundle.evaluation.estimatedCostUsd;
      const ratioAfter = res.bundle.evaluation.stress.maxRatio;
      this.toast(
        res.bundle.evaluation.feasible ? "ok" : "warn",
        `DN Optimized (${res.trials} trials · ${res.solveMs.toFixed(1)} ms)`,
        `Cost ${fmtUsd(costBefore)} → ${fmtUsd(costAfter)} · Max Ratio ${(ratioBefore * 100).toFixed(1)}% → ${(ratioAfter * 100).toFixed(1)}%`,
      );
    } catch (err) {
      this.toast("fail", "Optimize DN Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async runPlaceSupports(): Promise<void> {
    try {
      const res = await engine.placeSupports(this.bundle.network);
      this.loadBundle(res.bundle, true, res.solveMs);
      this.toast(
        "ok",
        `B31.1 Auto-Supports (${res.solveMs.toFixed(1)} ms)`,
        res.addedSupports > 0
          ? `Inserted ${res.addedSupports} intermediate rest support(s) on long spans.`
          : "All horizontal pipe spans already satisfy ASME B31.1 Table 121.5.",
      );
    } catch (err) {
      this.toast("fail", "Place Supports Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async runAddExpansionLoop(explicitEdgeId?: number, explicitSide?: Vec3): Promise<void> {
    const net = this.bundle.network;
    let targetEdge: PipingEdge | undefined;

    if (explicitEdgeId !== undefined) {
      targetEdge = net.edges.find((e) => e.id === explicitEdgeId && e.kind.kind === "pipe");
    } else if (this.selection?.kind === "edge") {
      targetEdge = net.edges.find((e) => e.id === this.selection!.id && e.kind.kind === "pipe");
    }
    if (!targetEdge) {
      // Pick highest-expansion-stress pipe edge automatically
      let bestRatio = -1;
      for (const e of net.edges) {
        if (e.kind.kind !== "pipe") continue;
        const st = this.bundle.evaluation.stress.elements.find((s) => s.edgeId === e.id);
        const r = st?.expansionRatio ?? 0;
        if (r > bestRatio) {
          bestRatio = r;
          targetEdge = e;
        }
      }
    }
    if (!targetEdge) {
      this.toast("warn", "No Pipe Edge Found", "Select a pipe edge to insert an expansion U-loop.");
      return;
    }

    const side = explicitSide ?? defaultPerpSide(net, targetEdge);
    const seBefore = this.bundle.evaluation.stress.maxSeRatio;

    try {
      const res = await engine.sizeExpansionLoop(net, targetEdge.id, side);
      this.loadBundle(res.bundle, true, res.solveMs);
      const seAfter = res.bundle.evaluation.stress.maxSeRatio;
      this.toast(
        "ok",
        `U-Loop Inserted on Edge #${targetEdge.id} (${res.solveMs.toFixed(1)} ms)`,
        `Max SE/SA ${(seBefore * 100).toFixed(1)}% → ${(seAfter * 100).toFixed(1)}% · ${res.summary}`,
      );
    } catch (err) {
      this.toast("fail", "Add U-Loop Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private openRouteModal(): void {
    this.renderRouteObstacles();
    byId<HTMLElement>("route-modal").hidden = false;
  }

  private renderRouteObstacles(): void {
    const wrap = byId<HTMLElement>("rt-obs-list");
    if (this.routeObstacles.length === 0) {
      wrap.innerHTML = `<p class="muted">No obstacle envelopes (click "+ Add Box" to add one).</p>`;
      return;
    }
    wrap.innerHTML = this.routeObstacles
      .map(
        (o, idx) => `
        <div class="rt-obs-row" data-idx="${idx}">
          <input type="text" data-f="name" value="${escapeHtml(o.name)}" title="Name" />
          <input type="number" step="0.5" data-f="x0" value="${o.min[0]}" title="Min X" />
          <input type="number" step="0.5" data-f="y0" value="${o.min[1]}" title="Min Y" />
          <input type="number" step="0.5" data-f="z0" value="${o.min[2]}" title="Min Z" />
          <input type="number" step="0.5" data-f="x1" value="${o.max[0]}" title="Max X" />
          <input type="number" step="0.5" data-f="y1" value="${o.max[1]}" title="Max Y" />
          <input type="number" step="0.5" data-f="z1" value="${o.max[2]}" title="Max Z" />
          <button type="button" class="btn btn-xs btn-danger" data-del="${idx}">✕</button>
        </div>
      `,
      )
      .join("");

    wrap.querySelectorAll<HTMLInputElement>("input").forEach((inp) => {
      inp.addEventListener("change", () => {
        const row = inp.closest<HTMLElement>(".rt-obs-row");
        if (!row) return;
        const idx = Number(row.dataset.idx);
        const obs = this.routeObstacles[idx];
        if (!obs) return;
        const f = inp.dataset.f;
        if (f === "name") obs.name = inp.value;
        else if (f === "x0") obs.min[0] = Number(inp.value) || 0;
        else if (f === "y0") obs.min[1] = Number(inp.value) || 0;
        else if (f === "z0") obs.min[2] = Number(inp.value) || 0;
        else if (f === "x1") obs.max[0] = Number(inp.value) || 0;
        else if (f === "y1") obs.max[1] = Number(inp.value) || 0;
        else if (f === "z1") obs.max[2] = Number(inp.value) || 0;
      });
    });
    wrap.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.routeObstacles.splice(Number(btn.dataset.del), 1);
        this.renderRouteObstacles();
      });
    });
  }

  private async submitRouteModal(): Promise<void> {
    const rackZStr = byId<HTMLInputElement>("rt-rack-z").value.trim();
    const req: RouteBuildRequest = {
      name: byId<HTMLInputElement>("rt-name").value.trim() || "Routed 3D Line",
      start: [
        Number(byId<HTMLInputElement>("rt-sx").value) || 0,
        Number(byId<HTMLInputElement>("rt-sy").value) || 0,
        Number(byId<HTMLInputElement>("rt-sz").value) || 0,
      ],
      end: [
        Number(byId<HTMLInputElement>("rt-ex").value) || 10,
        Number(byId<HTMLInputElement>("rt-ey").value) || 0,
        Number(byId<HTMLInputElement>("rt-ez").value) || 2,
      ],
      dn: Number(byId<HTMLSelectElement>("rt-dn").value) || 150,
      schedule: byId<HTMLSelectElement>("rt-sched").value || "40",
      preferredElevationZ: rackZStr === "" ? null : Number(rackZStr),
      minClearanceM: Number(byId<HTMLInputElement>("rt-clearance").value) || 0.15,
      bendPenaltyM: Number(byId<HTMLInputElement>("rt-bend").value) || 1.5,
      obstacles: structuredClone(this.routeObstacles),
      temperatureC: Number(byId<HTMLInputElement>("rt-temp").value) || 120,
      pressurePa: (Number(byId<HTMLInputElement>("rt-press").value) || 10) * 1e5,
      reservoirHeadM: Number(byId<HTMLInputElement>("rt-head").value) || 45,
      demandM3S: (Number(byId<HTMLInputElement>("rt-demand").value) || 120) / 3600,
      autoPlaceSupports: byId<HTMLInputElement>("rt-auto-supports").checked,
    };

    try {
      const res = await engine.routeAndBuild(req);
      byId<HTMLElement>("route-modal").hidden = true;
      this.lastOccasional = null;
      this.lastHydrotest = null;
      this.loadBundle(res.bundle, false, res.solveMs);
      this.toast(
        "ok",
        `3D Route Solved (${res.solveMs.toFixed(1)} ms)`,
        `Length ${res.route.totalLengthM.toFixed(1)} m · ${res.route.bendCount} bends · Min clearance ${res.route.minClearanceM.toFixed(2)} m`,
      );
    } catch (err) {
      this.toast("fail", "3D Auto-Route Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private openChecksModal(): void {
    byId<HTMLElement>("checks-modal").hidden = false;
    void this.executeSeismicAndHydroChecks();
  }

  private async executeSeismicAndHydroChecks(): Promise<void> {
    const body = byId<HTMLElement>("checks-modal-body");
    body.innerHTML = `<p class="muted">Running ASME B31.3 §302.3.6 Seismic &amp; §345 Hydrotest solvers in WASM…</p>`;

    const gx = Number(byId<HTMLInputElement>("chk-gx").value) || 0;
    const gy = Number(byId<HTMLInputElement>("chk-gy").value) || 0;
    const gz = Number(byId<HTMLInputElement>("chk-gz").value) || 0;
    const hydroStr = byId<HTMLInputElement>("chk-hydro-p").value.trim();
    const explicitHydroPa = hydroStr === "" ? undefined : Number(hydroStr) * 1e5;

    try {
      const [occRes, hydroRes] = await Promise.all([
        engine.solveOccasional(
          this.bundle.network,
          [gx, gy, gz],
          `Seismic (${gx.toFixed(2)}, ${gy.toFixed(2)}, ${gz.toFixed(2)})g`,
          1.33,
        ),
        engine.solveHydrotest(this.bundle.network, explicitHydroPa),
      ]);

      this.lastOccasional = occRes.result;
      this.lastHydrotest = hydroRes.result;
      const totalMs = occRes.solveMs + hydroRes.solveMs;
      this.updateSolvePill(totalMs);

      const occ = occRes.result;
      const hyd = hydroRes.result;
      const worstOcc = [...occ.edges].sort((a, b) => b.ratio - a.ratio).slice(0, 4);
      const worstHyd = [...hyd.edges].sort((a, b) => b.governingRatio - a.governingRatio).slice(0, 4);

      body.innerHTML = `
        <div class="cert-card ${occ.passed ? "ok" : "fail"}">
          <div class="cert-top">
            <span class="cert-name">ASME B31.3 §302.3.6 Occasional</span>
            <span class="badge-chip ${occ.passed ? "ok" : "fail"}">${occ.passed ? "PASS" : "FAIL"}</span>
          </div>
          <div class="cert-metrics">
            <span>Case: ${escapeHtml(occ.caseName)}</span>
            <span>Limit: S<sub>L</sub>+S<sub>occ</sub> ≤ ${occ.kFactor.toFixed(2)}·S<sub>h</sub></span>
            <span>Governing: <strong>${(occ.governingRatio * 100).toFixed(1)}%</strong></span>
            <span>Max Disp: ${(occ.maxDisplacementM * 1000).toFixed(2)} mm</span>
          </div>
          <table class="data-table" style="margin-top:6px">
            <thead><tr><th>Edge</th><th class="num">S<sub>L</sub>+S<sub>occ</sub></th><th class="num">Allow</th><th class="num">Ratio</th></tr></thead>
            <tbody>
              ${worstOcc
                .map(
                  (e) =>
                    `<tr><td>E${e.edgeId}</td><td class="num">${e.totalStressMpa.toFixed(1)}</td><td class="num">${e.allowableMpa.toFixed(1)}</td><td class="num" style="color:${stressRatioColor(e.ratio)}">${(e.ratio * 100).toFixed(1)}%</td></tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>

        <div class="cert-card ${hyd.passed ? "ok" : "fail"}">
          <div class="cert-top">
            <span class="cert-name">ASME B31.3 §345 Hydrotest</span>
            <span class="badge-chip ${hyd.passed ? "ok" : "fail"}">${hyd.passed ? "PASS" : "FAIL"}</span>
          </div>
          <div class="cert-metrics">
            <span>P<sub>test</sub>: ${(hyd.testPressurePa / 1e5).toFixed(2)} bar g ${hyd.recommendedPressureUsed ? "(§345.4.2 auto)" : "(manual)"}</span>
            <span>Max S<sub>L</sub>/0.9S<sub>y</sub>: ${(hyd.maxSlRatio * 100).toFixed(1)}%</span>
            <span>Max Hoop/S<sub>y</sub>: ${(hyd.maxHoopRatio * 100).toFixed(1)}%</span>
            <span>Governing: <strong>${(hyd.governingRatio * 100).toFixed(1)}%</strong></span>
          </div>
          <table class="data-table" style="margin-top:6px">
            <thead><tr><th>Edge</th><th class="num">S<sub>L,hyd</sub></th><th class="num">Hoop</th><th class="num">Ratio</th></tr></thead>
            <tbody>
              ${worstHyd
                .map(
                  (e) =>
                    `<tr><td>E${e.edgeId}</td><td class="num">${e.slHydroMpa.toFixed(1)}</td><td class="num">${e.hoopMpa.toFixed(1)}</td><td class="num" style="color:${stressRatioColor(e.governingRatio)}">${(e.governingRatio * 100).toFixed(1)}%</td></tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;

      this.renderQuickChecksCard();
      this.toast(
        occ.passed && hyd.passed ? "ok" : "warn",
        `Code Checks Complete (${totalMs.toFixed(1)} ms)`,
        `Seismic ${(occ.governingRatio * 100).toFixed(1)}% (${occ.passed ? "PASS" : "FAIL"}) · Hydrotest ${(hyd.governingRatio * 100).toFixed(1)}% (${hyd.passed ? "PASS" : "FAIL"})`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      body.innerHTML = `<div class="issue-item">${escapeHtml(msg)}</div>`;
      this.toast("fail", "Code Checks Failed", msg);
    }
  }

  private renderQuickChecksCard(): void {
    const el = byId<HTMLElement>("quick-checks-card");
    if (!this.lastOccasional && !this.lastHydrotest) {
      el.innerHTML = `<span class="muted">Run Seismic 0.3g &amp; Hydrotest checks from the action bar to inspect §302.3.6 &amp; §345 compliance.</span>`;
      return;
    }
    const parts: string[] = [];
    if (this.lastOccasional) {
      const o = this.lastOccasional;
      parts.push(
        `<div class="cert-card ${o.passed ? "ok" : "fail"}"><div class="cert-top"><span class="cert-name">${escapeHtml(o.caseName)}</span><span class="badge-chip ${o.passed ? "ok" : "fail"}">${(o.governingRatio * 100).toFixed(1)}% ${o.passed ? "PASS" : "FAIL"}</span></div><div class="cert-metrics"><span>k=${o.kFactor.toFixed(2)}</span><span>Max Disp ${(o.maxDisplacementM * 1000).toFixed(2)} mm</span></div></div>`,
      );
    }
    if (this.lastHydrotest) {
      const h = this.lastHydrotest;
      parts.push(
        `<div class="cert-card ${h.passed ? "ok" : "fail"}"><div class="cert-top"><span class="cert-name">Hydrotest ${(h.testPressurePa / 1e5).toFixed(1)} bar g</span><span class="badge-chip ${h.passed ? "ok" : "fail"}">${(h.governingRatio * 100).toFixed(1)}% ${h.passed ? "PASS" : "FAIL"}</span></div><div class="cert-metrics"><span>SL ${(h.maxSlRatio * 100).toFixed(1)}%</span><span>Hoop ${(h.maxHoopRatio * 100).toFixed(1)}%</span></div></div>`,
      );
    }
    el.innerHTML = `<div class="cert-grid">${parts.join("")}</div>`;
  }

  private async loadMcpCatalog(): Promise<void> {
    try {
      const manifest = await engine.describeTools();
      this.mcpTools = manifest.tools;
      byId<HTMLElement>("mcp-tool-count").textContent = `${manifest.tools.length} tools · ${manifest.protocol}`;
      const listEl = byId<HTMLElement>("mcp-tools-list");
      listEl.innerHTML = manifest.tools
        .map(
          (t) => `
          <button type="button" class="mcp-tool-btn" data-tool="${escapeHtml(t.name)}" title="${escapeHtml(t.description)}">
            <span class="mcp-tool-name">${escapeHtml(t.name)}</span>
            <span class="mcp-tool-std">${escapeHtml(t.provenance?.standard ?? "Core Engine")}</span>
          </button>
        `,
        )
        .join("");

      listEl.querySelectorAll<HTMLButtonElement>(".mcp-tool-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const name = btn.dataset.tool;
          if (!name) return;
          byId<HTMLTextAreaElement>("mcp-input").value = JSON.stringify(
            this.buildToolTemplate(name),
            null,
            2,
          );
        });
      });
    } catch {
      this.renderMcpCatalogStatic();
    }
  }

  private renderMcpCatalogStatic(): void {
    byId<HTMLElement>("mcp-tool-count").textContent = "WASM required";
    byId<HTMLElement>("mcp-tools-list").innerHTML =
      `<p class="muted">Build the Rust WASM module to discover and execute all 19 MCP tools live in browser.</p>`;
  }

  private buildToolTemplate(toolName: string): Record<string, unknown> {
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
      case "solveHydrotest":
        return { command: "solveHydrotest", network: this.bundle.network };
      case "checkFlangeLeakage":
        return {
          command: "checkFlangeLeakage",
          flangeClass: "class300",
          materialGroup: "group1_1",
          temperatureC: 200,
          designPressurePa: 1500000,
          gasketDiameterM: 0.21,
          axialForceKn: 10,
          bendingMomentKnm: 2.5,
        };
      case "checkApi610":
        return {
          command: "checkApi610",
          shaftAxis: [1, 0, 0],
          pumpCenter: [3.6, 0, 1.5],
          suction: {
            name: "Suction",
            dn: 200,
            axis: [-1, 0, 0],
            at: [3.0, 0, 1.5],
            load: { fx: 1.2, fy: 0.8, fz: 1.5, mx: 0.4, my: 0.6, mz: 0.5 },
          },
          discharge: {
            name: "Discharge",
            dn: 150,
            axis: [0, 0, 1],
            at: [4.2, 0, 1.5],
            load: { fx: 0.9, fy: 0.6, fz: 1.1, mx: 0.3, my: 0.4, mz: 0.3 },
          },
        };
      case "checkBranchTee":
        return {
          command: "checkBranchTee",
          spec: { nodeId: 1, type: "weldingTee" },
          run: { od: 0.2191, wall: 0.00818 },
          branch: { od: 0.1683, wall: 0.00711 },
          flangesOnRun: 0,
        };
      case "sizeSpringHanger":
        return {
          command: "sizeSpringHanger",
          hotLoadKn: 12.5,
          thermalTravelM: 0.025,
          maxVariability: 0.25,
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
      case "importPcf":
        return {
          command: "importPcf",
          content:
            "UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE P-101\nPIPE\n  END-POINT 0 0 0 150\n  END-POINT 4000 0 0 150\nSUPPORT\n  CO-ORDS 0 0 0 150\n  NAME ANC-1\n",
        };
      case "importCii":
        return { command: "importCii", content: "#$ VERSION\n 5.0 11.0 1256.0\n" };
      default: {
        const meta = this.mcpTools.find((t) => t.name === toolName);
        return { command: meta?.name ?? toolName };
      }
    }
  }

  private injectCurrentNetworkIntoMcpEditor(): void {
    const area = byId<HTMLTextAreaElement>("mcp-input");
    try {
      const parsed = JSON.parse(area.value) as Record<string, unknown>;
      parsed.network = this.bundle.network;
      area.value = JSON.stringify(parsed, null, 2);
      this.toast("ok", "Network Injected", "Replaced payload.network with the live workbench model.");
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

      // Detect if response contains a PipingNetwork
      const dataObj = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : null;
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

  private loadBundle(bundle: PipingBundle, preserveCamera: boolean, solveMs: number): void {
    this.bundle = bundle;

    // Validate existing selection still exists in updated bundle
    if (this.selection) {
      const exists =
        (this.selection.kind === "edge" &&
          bundle.network.edges.some((e) => e.id === this.selection!.id)) ||
        (this.selection.kind === "node" &&
          bundle.network.nodes.some((n) => n.id === this.selection!.id)) ||
        (this.selection.kind === "obstacle" &&
          bundle.network.obstacles.some((o) => o.id === this.selection!.id));
      if (!exists) this.selection = null;
    }

    byId<HTMLElement>("network-title").textContent = bundle.network.name;
    this.updateSolvePill(solveMs);
    this.syncOperatingConditionBar();

    this.viewer.setSelection(this.selection);
    this.viewer.setBundle(bundle, preserveCamera);

    this.renderSummaryStrip();
    this.renderLegend();
    this.renderCertificates();
    this.renderIssues();
    this.renderStressTable();
    this.renderReactionsTable();
    this.renderHydraulicsTables();
    this.renderSelectionDetail();
    this.renderQuickSelectAndAddForm();
    this.renderSelectedEditor(preserveCamera);
    this.renderQuickChecksCard();
    this.renderReportPreview();
    this.syncTableHighlights();
  }

  private renderSummaryStrip(): void {
    const { network, evaluation } = this.bundle;
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
    let totalLen = 0;
    for (const e of network.edges) {
      const a = nodeMap.get(e.from);
      const b = nodeMap.get(e.to);
      if (a && b) {
        totalLen += Math.hypot(
          b.position[0] - a.position[0],
          b.position[1] - a.position[1],
          b.position[2] - a.position[2],
        );
      }
    }

    const peakVel = evaluation.maxVelocityMS;
    const peakFlowM3h =
      evaluation.hydraulics.edges.reduce((m, e) => Math.max(m, Math.abs(e.flowM3S)), 0) * 3600;
    const maxRatio = evaluation.stress.maxRatio;
    const ratioColor = stressRatioColor(maxRatio);
    const clr = evaluation.clearance;
    const clrColor = clr.collisionCount > 0 ? "var(--fail)" : "var(--ok)";
    const clrText =
      clr.collisionCount > 0
        ? `${clr.collisionCount} CLASH`
        : clr.minClearanceM >= 999
          ? "Clear"
          : `${clr.minClearanceM.toFixed(2)} m`;

    byId<HTMLElement>("summary-strip").innerHTML = `
      <div class="kpi-pill">
        <span class="label">Max B31.3 Ratio</span>
        <span class="val" style="color:${ratioColor}">${(maxRatio * 100).toFixed(1)}%</span>
      </div>
      <div class="kpi-pill">
        <span class="label">Peak Flow / Vel</span>
        <span class="val">${peakFlowM3h.toFixed(1)} m³/h · ${peakVel.toFixed(2)} m/s</span>
      </div>
      <div class="kpi-pill">
        <span class="label">Est. Cost</span>
        <span class="val">${fmtUsd(evaluation.estimatedCostUsd)}</span>
      </div>
      <div class="kpi-pill">
        <span class="label">3D Clearance</span>
        <span class="val" style="color:${clrColor}">${clrText}</span>
      </div>
      <div class="kpi-pill">
        <span class="label">Line Length</span>
        <span class="val">${totalLen.toFixed(1)} m (${network.edges.length} segs)</span>
      </div>
    `;
  }

  private renderLegend(): void {
    const legendEl = byId<HTMLElement>("color-legend");
    if (this.mode === "stress") {
      legendEl.innerHTML = `
        <div class="legend-title">ASME B31.3 Governing Stress Ratio</div>
        <div class="legend-items">
          ${B313_STRESS_BANDS.map(
            (b) =>
              `<span class="legend-item"><span class="swatch" style="background:${b.color}"></span>${b.label}</span>`,
          ).join("")}
        </div>
      `;
    } else if (this.mode === "velocity") {
      legendEl.innerHTML = `
        <div class="legend-title">Hydraulic Flow Velocity (m/s)</div>
        <div class="legend-items">
          ${VELOCITY_BANDS.map(
            (b) =>
              `<span class="legend-item"><span class="swatch" style="background:${b.color}"></span>${b.label}</span>`,
          ).join("")}
        </div>
      `;
    } else {
      const [minH, maxH] = this.viewer.getHeadRange();
      const steps = [0, 0.25, 0.5, 0.75, 1];
      legendEl.innerHTML = `
        <div class="legend-title">Total Hydraulic Head (m)</div>
        <div class="legend-items">
          ${steps
            .map((t) => {
              const h = minH + (maxH - minH) * t;
              const col = headColor(h, minH, maxH);
              return `<span class="legend-item"><span class="swatch" style="background:${col}"></span>${h.toFixed(1)} m</span>`;
            })
            .join("")}
        </div>
      `;
    }
  }

  private renderCertificates(): void {
    const { hydraulics, stress, clearance, longSpanEdges, estimatedCostUsd, feasible } =
      this.bundle.evaluation;
    const hc = hydraulics.certificate;
    const fc = stress.certificate;

    const verdictEl = byId<HTMLElement>("overall-verdict");
    verdictEl.className = `badge-chip ${feasible ? "ok" : "fail"}`;
    verdictEl.textContent = feasible ? "FEASIBLE · PASS" : "VIOLATIONS";

    const stressCardClass = !stress.pass
      ? "fail"
      : fc.linearCertified
        ? "ok"
        : stress.usedNonlinearContact
          ? "ok"
          : "warn";
    const stressBadgeText = !stress.pass
      ? "B31.3 FAIL"
      : fc.linearCertified
        ? "Interval Certified"
        : stress.usedNonlinearContact
          ? "Nonlinear Contact"
          : "B31.3 PASS";

    const clrOk = clearance.collisionCount === 0 && longSpanEdges.length === 0;

    byId<HTMLElement>("cert-cards").innerHTML = `
      <div class="cert-card ${hc.certified ? "ok" : "fail"}">
        <div class="cert-top">
          <span class="cert-name">Hydraulics Certificate</span>
          <span class="badge-chip ${hc.certified ? "ok" : "fail"}">
            ${hc.certified ? "Certified" : "Uncertified"}
          </span>
        </div>
        <div class="cert-metrics">
          <span>|r<sub>mass</sub>| = ${fmtSci(hc.maxMassResidual)} m³/s</span>
          <span>|r<sub>E</sub>| = ${fmtSci(hc.maxEnergyResidual)} m</span>
          ${hc.iterations !== undefined ? `<span>${hc.iterations} iters</span>` : ""}
          ${hc.solverBackend ? `<span>${escapeHtml(hc.solverBackend.split("::").pop() ?? hc.solverBackend)}</span>` : ""}
        </div>
        <div class="cert-theorem">Lean 4: ${escapeHtml(hc.leanTheorem ?? "PipingVerify.cert_sound_mass_and_energy")}</div>
      </div>

      <div class="cert-card ${stressCardClass}">
        <div class="cert-top">
          <span class="cert-name">ASME B31.3 Structural &amp; FEM</span>
          <span class="badge-chip ${stressCardClass}">${stressBadgeText}</span>
        </div>
        <div class="cert-metrics">
          <span>S<sub>L</sub>/S<sub>h</sub> = ${(stress.maxSlRatio * 100).toFixed(1)}%</span>
          <span>S<sub>E</sub>/S<sub>A</sub> = ${(stress.maxSeRatio * 100).toFixed(1)}%</span>
          <span>Max Δ = ${(stress.maxDisplacementM * 1000).toFixed(2)} mm</span>
          ${fc.absDispBoundM !== undefined ? `<span>‖e‖ ≤ ${fmtSci(fc.absDispBoundM)} m</span>` : ""}
        </div>
        <div class="cert-theorem">${escapeHtml(fc.note ?? fc.leanTheorem ?? "ASME B31.3 / B31J")}</div>
      </div>

      <div class="cert-card ${clrOk ? "ok" : clearance.collisionCount > 0 ? "fail" : "warn"}">
        <div class="cert-top">
          <span class="cert-name">3D Clearance, Spans &amp; CapEx</span>
          <span class="badge-chip ${clrOk ? "ok" : clearance.collisionCount > 0 ? "fail" : "warn"}">
            ${clrOk ? "Clear · Supported" : clearance.collisionCount > 0 ? `${clearance.collisionCount} Clash` : `${longSpanEdges.length} Long Span`}
          </span>
        </div>
        <div class="cert-metrics">
          <span>Min Clr: ${clearance.minClearanceM >= 999 ? "No pairs" : `${clearance.minClearanceM.toFixed(3)} m`}</span>
          <span>Long Spans: ${longSpanEdges.length}</span>
          <span>Est. Cost: ${fmtUsd(estimatedCostUsd)}</span>
        </div>
      </div>
    `;
  }

  private renderIssues(): void {
    const { evaluation, importWarnings } = this.bundle;
    const violations = evaluation.violations;
    const warnings = [
      ...(importWarnings ?? []),
      ...evaluation.hydraulics.warnings,
      ...evaluation.stress.warnings,
    ];
    const panel = byId<HTMLElement>("issues-panel");
    const total = violations.length + warnings.length;
    panel.hidden = total === 0;
    if (total === 0) return;

    byId<HTMLElement>("issues-count").textContent =
      `${violations.length} violation(s) · ${warnings.length} warning(s)`;
    byId<HTMLElement>("issues-list").innerHTML = [
      ...violations.map((v) => `<div class="issue-item">✕ ${escapeHtml(v)}</div>`),
      ...warnings.map((w) => `<div class="issue-item warn">⚠ ${escapeHtml(w)}</div>`),
    ].join("");
  }

  private renderStressTable(): void {
    const { network, evaluation } = this.bundle;
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));
    const tbody = byId<HTMLTableElement>("stress-table").tBodies[0];
    byId<HTMLElement>("stress-meta").textContent =
      `${evaluation.stress.conditionId ?? "OPE1"} · Max ${(evaluation.stress.maxRatio * 100).toFixed(1)}%`;

    tbody.innerHTML = evaluation.stress.elements
      .map((s) => {
        const edge = edgeMap.get(s.edgeId);
        const name = s.label ?? edge?.name ?? `E${s.edgeId}`;
        const col = stressRatioColor(s.governingRatio);
        const sif = `${s.sifInPlane.toFixed(2)}/${s.sifOutPlane.toFixed(2)}`;
        return `
          <tr data-kind="edge" data-id="${s.edgeId}">
            <td>${escapeHtml(name)}</td>
            <td class="num">${s.slMpa.toFixed(1)}</td>
            <td class="num">${s.seMpa.toFixed(1)}</td>
            <td class="num">${s.saMpa.toFixed(1)}</td>
            <td class="num">${s.flexibilityFactorK.toFixed(2)}</td>
            <td class="num">${sif}</td>
            <td class="num" style="color:${col};font-weight:650">${(s.governingRatio * 100).toFixed(1)}%</td>
            <td><span class="badge-chip ${s.pass ? "ok" : "fail"}">${s.pass ? "OK" : "FAIL"}</span></td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        this.selectTarget({ kind: "edge", id: Number(tr.dataset.id) });
      });
    });
  }

  private renderReactionsTable(): void {
    const { network, evaluation } = this.bundle;
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
    const reactions = evaluation.stress.reactions;
    const tbody = byId<HTMLTableElement>("reactions-table").tBodies[0];
    byId<HTMLElement>("reactions-meta").textContent = `${reactions.length} support(s)`;

    if (reactions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="color:var(--muted)">No support reactions reported</td></tr>`;
      return;
    }

    tbody.innerHTML = reactions
      .map((r) => {
        const node = nodeMap.get(r.nodeId);
        const label = node?.name ? `N${r.nodeId} ${node.name}` : `N${r.nodeId}`;
        const susMag = vec3Norm(r.susForceKn);
        const opeF = `[${r.opeForceKn.map((v) => v.toFixed(1)).join(", ")}]`;
        const opeM = vec3Norm(r.opeMomentKnm);
        return `
          <tr data-kind="node" data-id="${r.nodeId}">
            <td>${escapeHtml(label)}</td>
            <td class="num">${r.reactionModulusRatio.toFixed(3)}</td>
            <td class="num">${susMag.toFixed(2)}</td>
            <td class="num">${opeF}</td>
            <td class="num">${opeM.toFixed(2)}</td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        this.selectTarget({ kind: "node", id: Number(tr.dataset.id) });
      });
    });
  }

  private renderHydraulicsTables(): void {
    const { network, evaluation } = this.bundle;
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));
    const hyd = evaluation.hydraulics;

    byId<HTMLElement>("hydraulics-meta").textContent =
      `${hyd.converged ? "Converged" : "Not converged"} · ${hyd.nodes.length} nodes`;

    const nodesTbody = byId<HTMLTableElement>("hydraulics-nodes-table").tBodies[0];
    nodesTbody.innerHTML = hyd.nodes
      .map((hn) => {
        const node = nodeMap.get(hn.nodeId);
        const label = node?.name ? `N${hn.nodeId} ${node.name}` : `N${hn.nodeId}`;
        const elev = node ? node.position[2].toFixed(2) : "—";
        const kind = node?.hydraulic.kind ?? "junction";
        return `
          <tr data-kind="node" data-id="${hn.nodeId}">
            <td>${escapeHtml(label)}</td>
            <td>${escapeHtml(kind)}</td>
            <td class="num">${hn.totalHeadM.toFixed(2)}</td>
            <td class="num">${(hn.pressurePa / 1e5).toFixed(2)}</td>
            <td class="num">${elev}</td>
          </tr>
        `;
      })
      .join("");

    nodesTbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        this.selectTarget({ kind: "node", id: Number(tr.dataset.id) });
      });
    });

    const edgesTbody = byId<HTMLTableElement>("hydraulics-edges-table").tBodies[0];
    edgesTbody.innerHTML = hyd.edges
      .map((he) => {
        const edge = edgeMap.get(he.edgeId);
        const label = edge?.name ?? `E${he.edgeId}`;
        const dn = edge ? `DN${edge.kind.dn}` : "—";
        return `
          <tr data-kind="edge" data-id="${he.edgeId}">
            <td>${escapeHtml(label)}</td>
            <td class="num">${dn}</td>
            <td class="num">${(he.flowM3S * 3600).toFixed(1)}</td>
            <td class="num">${he.velocityMS.toFixed(2)}</td>
            <td class="num">${he.headLossM.toFixed(2)}</td>
          </tr>
        `;
      })
      .join("");

    edgesTbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        this.selectTarget({ kind: "edge", id: Number(tr.dataset.id) });
      });
    });

    const pumpsTbody = byId<HTMLTableElement>("hydraulics-pumps-table").tBodies[0];
    if (hyd.pumps.length === 0) {
      pumpsTbody.innerHTML = `<tr><td colspan="5" style="color:var(--muted)">No pumps in network</td></tr>`;
    } else {
      pumpsTbody.innerHTML = hyd.pumps
        .map((p) => {
          const edge = edgeMap.get(p.edgeId);
          const label = p.name ?? edge?.name ?? `Pump #${p.edgeId}`;
          const statusClass = p.cavitating ? "fail" : p.marginM < 1.0 ? "warn" : "ok";
          return `
            <tr data-kind="edge" data-id="${p.edgeId}">
              <td>${escapeHtml(label)}</td>
              <td class="num">${p.headGainM.toFixed(2)}</td>
              <td class="num">${p.npshAvailableM.toFixed(2)}</td>
              <td class="num">${p.npshRequiredM.toFixed(2)}</td>
              <td><span class="badge-chip ${statusClass}">${p.marginM >= 0 ? "+" : ""}${p.marginM.toFixed(2)} m</span></td>
            </tr>
          `;
        })
        .join("");
      pumpsTbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
        tr.addEventListener("click", () => {
          this.selectTarget({ kind: "edge", id: Number(tr.dataset.id) });
        });
      });
    }
  }

  private selectTarget(target: SelectionTarget): void {
    this.selection = target;
    this.viewer.setSelection(target);
    this.renderSelectionDetail();
    this.renderSelectedEditor();
    this.syncQuickSelectValue();
    this.syncTableHighlights();
  }

  private syncTableHighlights(): void {
    document.querySelectorAll<HTMLTableRowElement>(".data-table tbody tr").forEach((tr) => {
      const k = tr.dataset.kind;
      const id = Number(tr.dataset.id);
      const active =
        (this.selection?.kind === "edge" && k === "edge" && this.selection.id === id) ||
        (this.selection?.kind === "node" && k === "node" && this.selection.id === id);
      tr.classList.toggle("selected", active);
    });
  }

  private renderSelectionDetail(): void {
    const kindEl = byId<HTMLElement>("selection-kind");
    const bodyEl = byId<HTMLElement>("selection-body");
    const editBtn = byId<HTMLButtonElement>("btn-edit-selected");
    const { network, evaluation } = this.bundle;

    if (!this.selection) {
      kindEl.textContent = "None";
      editBtn.hidden = true;
      bodyEl.innerHTML = `<p class="muted">Click any pipe, pump, node, or obstacle in the 3D view.</p>`;
      return;
    }

    editBtn.hidden = false;

    if (this.selection.kind === "edge") {
      const edge = network.edges.find((e) => e.id === this.selection!.id);
      if (!edge) return;
      const he = evaluation.hydraulics.edges.find((e) => e.edgeId === edge.id);
      const se = evaluation.stress.elements.find((e) => e.edgeId === edge.id);
      kindEl.textContent = `${edge.kind.kind.toUpperCase()} #${edge.id}`;
      bodyEl.innerHTML = kvList([
        ["Name", edge.name ?? `Edge #${edge.id}`],
        ["Nodes", `N${edge.from} → N${edge.to}`],
        ["Size / Material", `DN${edge.kind.dn} Sch ${edge.kind.schedule} · ${edge.material}`],
        [
          "Flow / Velocity",
          he ? `${(he.flowM3S * 3600).toFixed(1)} m³/h · ${he.velocityMS.toFixed(2)} m/s` : "—",
        ],
        ["Head Loss Δh", he ? `${he.headLossM.toFixed(3)} m` : "—"],
        [
          "Sustained SL / Sh",
          se
            ? `${se.slMpa.toFixed(1)} / ${se.shMpa.toFixed(1)} MPa (${(se.sustainedRatio * 100).toFixed(1)}%)`
            : "—",
        ],
        [
          "Expansion SE / SA",
          se
            ? `${se.seMpa.toFixed(1)} / ${se.saMpa.toFixed(1)} MPa (${(se.expansionRatio * 100).toFixed(1)}%)`
            : "—",
        ],
        [
          "B31J k / SIF",
          se
            ? `k=${se.flexibilityFactorK.toFixed(2)} · i=${se.sifInPlane.toFixed(2)}/${se.sifOutPlane.toFixed(2)}`
            : "—",
        ],
      ]);
      return;
    }

    if (this.selection.kind === "node") {
      const node = network.nodes.find((n) => n.id === this.selection!.id);
      if (!node) return;
      const hn = evaluation.hydraulics.nodes.find((n) => n.nodeId === node.id);
      const rx = evaluation.stress.reactions.find((r) => r.nodeId === node.id);
      kindEl.textContent = `NODE N${node.id}`;
      bodyEl.innerHTML = kvList([
        ["Name", node.name ?? `N${node.id}`],
        ["Coordinates (m)", `(${node.position.map((v) => v.toFixed(2)).join(", ")})`],
        ["Hydraulic Kind", node.hydraulic.kind],
        ["Support Kind", node.support.kind],
        ["Total Head", hn ? `${hn.totalHeadM.toFixed(2)} m` : "—"],
        ["Gauge Pressure", hn ? `${(hn.pressurePa / 1e5).toFixed(2)} bar g` : "—"],
        [
          "OPE Reaction |F|",
          rx ? `${vec3Norm(rx.opeForceKn).toFixed(2)} kN (Em/Ea=${rx.reactionModulusRatio.toFixed(3)})` : "—",
        ],
      ]);
      return;
    }

    const obs = network.obstacles.find((o) => o.id === this.selection!.id);
    if (!obs) return;
    kindEl.textContent = `OBSTACLE ${obs.id}`;
    bodyEl.innerHTML = kvList([
      ["Name", obs.name],
      ["Min Corner (m)", `(${obs.min.map((v) => v.toFixed(2)).join(", ")})`],
      ["Max Corner (m)", `(${obs.max.map((v) => v.toFixed(2)).join(", ")})`],
      ["Clearance Margin", `${(obs.marginM ?? 0).toFixed(2)} m`],
    ]);
  }

  private renderQuickSelectAndAddForm(): void {
    const { nodes, edges, obstacles } = this.bundle.network;
    const quick = byId<HTMLSelectElement>("quick-select");
    quick.innerHTML = [
      `<option value="">Pick element…</option>`,
      `<optgroup label="Pipes / Edges">${edges
        .map(
          (e) =>
            `<option value="edge:${e.id}">E${e.id} ${escapeHtml(e.name ?? e.kind.kind)} (DN${e.kind.dn})</option>`,
        )
        .join("")}</optgroup>`,
      `<optgroup label="Nodes">${nodes
        .map(
          (n) => `<option value="node:${n.id}">N${n.id} ${escapeHtml(n.name ?? "")} [${n.support.kind}]</option>`,
        )
        .join("")}</optgroup>`,
      obstacles.length > 0
        ? `<optgroup label="Obstacles">${obstacles
            .map((o) => `<option value="obstacle:${escapeHtml(o.id)}">${escapeHtml(o.id)} ${escapeHtml(o.name)}</option>`)
            .join("")}</optgroup>`
        : "",
    ].join("");
    this.syncQuickSelectValue();

    const fromSel = byId<HTMLSelectElement>("add-from-node");
    const prevVal = fromSel.value;
    fromSel.innerHTML = nodes
      .map((n) => `<option value="${n.id}">N${n.id} ${escapeHtml(n.name ?? "")}</option>`)
      .join("");
    if (prevVal && nodes.some((n) => String(n.id) === prevVal)) {
      fromSel.value = prevVal;
    } else if (nodes.length > 0) {
      fromSel.value = String(nodes[nodes.length - 1].id);
    }
  }

  private syncQuickSelectValue(): void {
    const quick = byId<HTMLSelectElement>("quick-select");
    if (!this.selection) {
      quick.value = "";
    } else {
      quick.value = `${this.selection.kind}:${this.selection.id}`;
    }
  }

  private renderSelectedEditor(preserveFocus = false): void {
    const titleEl = byId<HTMLElement>("editor-title");
    const bodyEl = byId<HTMLElement>("editor-body");
    const net = this.bundle.network;
    const key = this.selection ? `${this.selection.kind}:${this.selection.id}` : "none";
    if (
      preserveFocus &&
      key === this.renderedEditorKey &&
      document.activeElement instanceof HTMLElement &&
      bodyEl.contains(document.activeElement)
    ) {
      return;
    }
    this.renderedEditorKey = key;

    if (!this.selection) {
      titleEl.textContent = "Selected Element Editor";
      bodyEl.innerHTML = `<p class="muted">Click any pipe, node, or obstacle in the 3D view (or pick from the dropdown) to edit its properties live in WASM.</p>`;
      return;
    }

    if (this.selection.kind === "edge") {
      const edge = net.edges.find((e) => e.id === this.selection!.id);
      if (!edge) return;
      titleEl.textContent = `Edit ${edge.kind.kind.toUpperCase()} #${edge.id}`;
      const dnOptions = STANDARD_DNS.map(
        (dn) => `<option value="${dn}" ${edge.kind.dn === dn ? "selected" : ""}>DN${dn}</option>`,
      ).join("");
      const schedSet = new Set<string>([...STANDARD_SCHEDULES, edge.kind.schedule]);
      const schedOptions = [...schedSet]
        .map(
          (s) =>
            `<option value="${escapeHtml(s)}" ${edge.kind.schedule === s ? "selected" : ""}>Sch ${escapeHtml(s)}</option>`,
        )
        .join("");

      const edgeKind = edge.kind;
      const isPipe = edgeKind.kind === "pipe";
      const insMm = edgeKind.kind === "pipe" ? Math.round((edgeKind.insulationThicknessM ?? 0) * 1000) : 0;
      const minorK = edgeKind.kind === "pipe" || edgeKind.kind === "valve" ? (edgeKind.minorLossK ?? 0) : 0;
      const bendR = edgeKind.kind === "pipe" ? (edgeKind.bendRadiusM ?? 0) : 0;

      bodyEl.innerHTML = `
        <div class="form-grid-2">
          <label class="field">
            <span>Name</span>
            <input type="text" id="ed-e-name" value="${escapeHtml(edge.name ?? "")}" />
          </label>
          <label class="field">
            <span>Material Key</span>
            <input type="text" id="ed-e-mat" value="${escapeHtml(edge.material)}" disabled />
          </label>
        </div>
        <div class="form-grid-3">
          <label class="field">
            <span>Nominal DN</span>
            <select id="ed-e-dn">${dnOptions}</select>
          </label>
          <label class="field">
            <span>Schedule</span>
            <select id="ed-e-sched">${schedOptions}</select>
          </label>
          ${
            edgeKind.kind === "pipe"
              ? `<label class="field"><span>Insulation (mm)</span><input type="number" id="ed-e-ins" min="0" step="10" value="${insMm}" /></label>`
              : edgeKind.kind === "valve"
                ? `<label class="field"><span>Valve State</span><select id="ed-e-open"><option value="1" ${edgeKind.open !== false ? "selected" : ""}>Open</option><option value="0" ${edgeKind.open === false ? "selected" : ""}>Closed</option></select></label>`
                : `<label class="field"><span>Shutoff H (m)</span><input type="number" id="ed-e-shutoff" step="1" value="${edgeKind.curve.shutoffHeadM}" /></label>`
          }
        </div>
        ${
          isPipe
            ? `<div class="form-grid-2">
                <label class="field"><span>Minor Loss K</span><input type="number" id="ed-e-k" min="0" step="0.1" value="${minorK}" /></label>
                <label class="field"><span>Bend Radius (m, 0=none)</span><input type="number" id="ed-e-bend" min="0" step="0.05" value="${bendR}" /></label>
              </div>`
            : ""
        }
        <div class="editor-actions">
          ${
            isPipe
              ? `<select id="ed-loop-side" class="input-xs" title="U-Loop offset direction">
                  <option value="0,1,0">Side +Y</option>
                  <option value="0,-1,0">Side -Y</option>
                  <option value="1,0,0">Side +X</option>
                  <option value="-1,0,0">Side -X</option>
                  <option value="0,0,1">Side +Z</option>
                </select>
                <button type="button" class="btn btn-xs accent" id="btn-ed-add-loop">⊔ Add U-Loop Here</button>`
              : ""
          }
          <button type="button" class="btn btn-xs btn-danger" id="btn-ed-del-edge" ${net.edges.length <= 1 ? "disabled" : ""}>Delete Edge</button>
        </div>
      `;

      const commitEdge = () => {
        edge.name = byId<HTMLInputElement>("ed-e-name").value.trim() || undefined;
        edge.kind.dn = Number(byId<HTMLSelectElement>("ed-e-dn").value) || edge.kind.dn;
        edge.kind.schedule = byId<HTMLSelectElement>("ed-e-sched").value;
        if (edge.kind.kind === "pipe") {
          const ins = Math.max(0, Number(byId<HTMLInputElement>("ed-e-ins").value) || 0) / 1000;
          edge.kind.insulationThicknessM = ins;
          if (ins > 0 && (!edge.kind.insulationDensityKgM3 || edge.kind.insulationDensityKgM3 <= 0)) {
            edge.kind.insulationDensityKgM3 = 128;
          }
          edge.kind.minorLossK = Math.max(0, Number(byId<HTMLInputElement>("ed-e-k").value) || 0);
          const br = Math.max(0, Number(byId<HTMLInputElement>("ed-e-bend").value) || 0);
          edge.kind.bendRadiusM = br > 0 ? br : undefined;
        } else if (edge.kind.kind === "valve") {
          edge.kind.open = byId<HTMLSelectElement>("ed-e-open").value === "1";
        } else if (edge.kind.kind === "pump") {
          const sh = Number(byId<HTMLInputElement>("ed-e-shutoff").value);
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
          const [sx, sy, sz] = byId<HTMLSelectElement>("ed-loop-side")
            .value.split(",")
            .map(Number);
          void this.runAddExpansionLoop(edge.id, [sx, sy, sz]);
        });
      }

      byId<HTMLButtonElement>("btn-ed-del-edge").addEventListener("click", () => {
        net.edges = net.edges.filter((e) => e.id !== edge.id);
        this.selection = null;
        void this.resolveCurrentNetwork(true);
      });
      return;
    }

    if (this.selection.kind === "node") {
      const node = net.nodes.find((n) => n.id === this.selection!.id);
      if (!node) return;
      titleEl.textContent = `Edit Node N${node.id}`;
      const supKind = node.support.kind;
      const friction =
        node.support.kind === "rest" ||
        node.support.kind === "guide" ||
        node.support.kind === "lineStop"
          ? (node.support.friction ?? 0.3)
          : 0.3;
      const springRate = node.support.kind === "spring" ? node.support.rateKnM : 100;
      const hydKind = node.hydraulic.kind;
      const headVal = node.hydraulic.kind === "reservoir" ? node.hydraulic.totalHeadM : 40;
      const demandM3h = node.hydraulic.kind === "junction" ? node.hydraulic.demandM3S * 3600 : 0;

      bodyEl.innerHTML = `
        <div class="form-grid-2">
          <label class="field">
            <span>Node Name</span>
            <input type="text" id="ed-n-name" value="${escapeHtml(node.name ?? "")}" />
          </label>
          <label class="field">
            <span>Support Type</span>
            <select id="ed-n-sup">
              <option value="free" ${supKind === "free" ? "selected" : ""}>Free</option>
              <option value="anchor" ${supKind === "anchor" ? "selected" : ""}>Anchor</option>
              <option value="rest" ${supKind === "rest" ? "selected" : ""}>Rest</option>
              <option value="guide" ${supKind === "guide" ? "selected" : ""}>Guide</option>
              <option value="lineStop" ${supKind === "lineStop" ? "selected" : ""}>Line Stop</option>
              <option value="spring" ${supKind === "spring" ? "selected" : ""}>Spring Hanger</option>
            </select>
          </label>
        </div>
        <div class="form-grid-3">
          <label class="field"><span>X (m)</span><input type="number" id="ed-n-x" step="0.5" value="${node.position[0]}" /></label>
          <label class="field"><span>Y (m)</span><input type="number" id="ed-n-y" step="0.5" value="${node.position[1]}" /></label>
          <label class="field"><span>Z (m)</span><input type="number" id="ed-n-z" step="0.5" value="${node.position[2]}" /></label>
        </div>
        <div class="form-grid-3">
          <label class="field">
            <span>Friction μ / Rate</span>
            <input type="number" id="ed-n-sup-param" step="0.05" min="0" value="${supKind === "spring" ? springRate : friction}" />
          </label>
          <label class="field">
            <span>Hydraulic BC</span>
            <select id="ed-n-hyd">
              <option value="junction" ${hydKind === "junction" ? "selected" : ""}>Junction</option>
              <option value="reservoir" ${hydKind === "reservoir" ? "selected" : ""}>Reservoir</option>
            </select>
          </label>
          <label class="field">
            <span id="ed-n-hyd-lbl">${hydKind === "reservoir" ? "Total Head (m)" : "Demand (m³/h)"}</span>
            <input type="number" id="ed-n-hyd-val" step="1" value="${hydKind === "reservoir" ? headVal.toFixed(2) : demandM3h.toFixed(1)}" />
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
          byId<HTMLElement>("ed-n-hyd-lbl").textContent = "Total Head (m)";
        } else {
          node.hydraulic = { kind: "junction", demandM3S: hv / 3600 };
          byId<HTMLElement>("ed-n-hyd-lbl").textContent = "Demand (m³/h)";
        }
        this.scheduleLiveResolve();
      };

      bodyEl.querySelectorAll("input, select").forEach((ctrl) => {
        ctrl.addEventListener("change", commitNode);
      });
      return;
    }

    // Obstacle editor
    const obs = net.obstacles.find((o) => o.id === this.selection!.id);
    if (!obs) return;
    titleEl.textContent = `Edit Obstacle ${obs.id}`;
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
      <div class="editor-actions">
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
    bodyEl.querySelectorAll("input").forEach((i) => i.addEventListener("change", commitObs));
    byId<HTMLButtonElement>("btn-ed-del-obs").addEventListener("click", () => {
      net.obstacles = net.obstacles.filter((o) => o.id !== obs.id);
      this.selection = null;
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
      this.toast("warn", "Zero-Length Pipe", "Specify a non-zero ΔX, ΔY, or ΔZ offset.");
      return;
    }

    const nextNodeId = net.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
    const nextEdgeId = net.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    const dn = Number(byId<HTMLSelectElement>("add-dn").value) || 150;
    const schedule = byId<HTMLSelectElement>("add-schedule").value || "40";
    const supKind = byId<HTMLSelectElement>("add-support").value;
    const name = byId<HTMLInputElement>("add-node-name").value.trim() || `Node-${nextNodeId}`;
    const matKey = net.edges[0]?.material ?? Object.keys(net.materials)[0] ?? "a106";

    const newNode: PipingNode = {
      id: nextNodeId,
      name,
      position: [
        fromNode.position[0] + dx,
        fromNode.position[1] + dy,
        fromNode.position[2] + dz,
      ],
      hydraulic: { kind: "junction", demandM3S: 0 },
      support: buildSupport(supKind, 0.3),
    };
    const newEdge: PipingEdge = {
      id: nextEdgeId,
      name: `P-${nextEdgeId}`,
      from: fromId,
      to: nextNodeId,
      material: matKey,
      kind: {
        kind: "pipe",
        dn,
        schedule,
        roughnessM: 4.5e-5,
        minorLossK: 0.25,
      },
    };

    net.nodes.push(newNode);
    net.edges.push(newEdge);
    this.selection = { kind: "edge", id: nextEdgeId };
    void this.resolveCurrentNetwork(true);
    this.toast("ok", `Added Pipe #${nextEdgeId}`, `N${fromId} → N${nextNodeId} (DN${dn} Sch ${schedule})`);
  }

  private handleAddObstacle(): void {
    const net = this.bundle.network;
    const idx = net.obstacles.length + 1;
    const obs: ObstacleBox = {
      id: `OBS-${idx}`,
      name: byId<HTMLInputElement>("obs-name").value.trim() || `Obstacle ${idx}`,
      min: [
        Number(byId<HTMLInputElement>("obs-min-x").value) || 0,
        Number(byId<HTMLInputElement>("obs-min-y").value) || 0,
        Number(byId<HTMLInputElement>("obs-min-z").value) || 0,
      ],
      max: [
        Number(byId<HTMLInputElement>("obs-max-x").value) || 2,
        Number(byId<HTMLInputElement>("obs-max-y").value) || 2,
        Number(byId<HTMLInputElement>("obs-max-z").value) || 2,
      ],
      marginM: Math.max(0, Number(byId<HTMLInputElement>("obs-margin").value) || 0),
    };
    net.obstacles.push(obs);
    this.selection = { kind: "obstacle", id: obs.id };
    void this.resolveCurrentNetwork(true);
    this.toast("ok", `Added Obstacle ${obs.id}`, "Re-evaluated 3D capsule-vs-AABB clearance.");
  }

  private renderReportPreview(): void {
    const md =
      this.bundle.report ??
      `# ${this.bundle.network.name}\n\nRun in live WASM mode to generate the full engineering calculation report.`;
    byId<HTMLElement>("report-preview").innerHTML = renderMarkdownLite(md);
  }

  private toast(kind: "ok" | "warn" | "fail", title: string, msg: string): void {
    const stack = byId<HTMLElement>("toast-stack");
    const node = document.createElement("div");
    node.className = `toast ${kind}`;
    node.innerHTML = `<div class="toast-title">${escapeHtml(title)}</div><div class="toast-msg">${escapeHtml(msg)}</div>`;
    stack.appendChild(node);
    window.setTimeout(() => {
      node.remove();
    }, 5200);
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
      return { kind: "spring", rateKnM: param > 0 ? param : 100 };
    default:
      return { kind: "free" };
  }
}

function kvList(entries: [string, string][]): string {
  return entries
    .map(
      ([k, v]) =>
        `<div class="detail-kv"><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></div>`,
    )
    .join("");
}

new PipingWorkbenchApp();
