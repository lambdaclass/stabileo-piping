import { GridEditors } from "./run-editors.ts";
import { boundaryValue, hydraulicLabel, hydraulicValue, requestBoundary } from "./hydraulic-boundary.ts";
import { importedReducers } from "./imported-reducer.ts";
import { ResultRows } from "./result-rows.ts";
import { ReportWindow } from "./report-window.ts";
import { ReportFind } from "./report-find.ts";
import { editStrainer } from "./strainer-view.ts";
import { recordMismatch } from "./calculation-record.ts";
import { moveAlongAxis } from "./pump-position.ts";
import { openStressSteps } from "./stress-steps.ts";
import { compareElementCases } from "./element-comparison.ts";
import { compareStationCases } from "./station-comparison.ts";
import { compareSupportCases } from "./support-comparison.ts";
import { designSummary, ignoredBendReview } from "./design-check.ts";
import { issueRuns } from "./issue-runs.ts";
import { openCommercialBenchmark } from "./commercial-benchmark-view.ts";
import { bindNavigationTiming } from "./viewer-timing.ts";
import { DEFAULT_LIGHTING, formatLighting, isDefaultLighting, type LightingKey } from "./viewer-lighting.ts";
import { openProjectStudies } from "./project-studies.ts";
import { discoverCatalog } from "./mcp-catalog.ts";
import { fullPrint, omittedFindings, openPrintTemplate, printPlan, printScope } from "./print-template.ts";
import { openStationStudies } from "./station-studies.ts";
import { setStopRate } from "./line-stop-input.ts";
import { replacePlan } from "./line-plan.ts";
import { openPlantEquipment } from "./plant-equipment-view.ts";
import { openPipingClasses } from "./piping-class-view.ts";
import { openLineDrawings } from "./line-drawing-view.ts";
import { displayedPipeLosses } from "./pipe-loss.ts";
import { liquidJoinProblem, localLiquid, splitLiquidProblem, splitLosses } from "./pipe-edit-liquid.ts";
import { restoreLineSpecs, restoreLoopLine, restoreSupportLines } from "./line-spec.ts";
import { drawPipe } from "./draw-pipe-view.ts";
import { pipeSheet } from "./pipe-sheet-view.ts";
import { describeReturn, returnedNetwork } from "./console-network.ts";
import { computeSheets } from "./support-sheets.ts";
import { checkReturnedNetwork, importProject, largeModel, prepareSheets, solveStoredInputs, solveWorksheet } from "./worksheet-solve.ts";
import { draftStore, draftKey } from "./node-recovery.ts";
import { nodeSheet } from "./node-sheet-view.ts";
import { bindEndpoints, endpointCell, type ElementEntry } from "./element-endpoints.ts";
import { runOffset, sameOffset } from "./run-offset.ts";
import { inlineSupport } from "./node-sheet.ts";
import { pumpInsertion } from "./pump-insert-view.ts";
import { suggestRoutes } from "./pump-routing-view.ts";
import { moveEquipment } from "./equipment-move-view.ts";
import { openAccess } from "./equipment-access-view.ts";
import { traceOccasional, traceHydrotest, renderLoadTrace, loadTraceJson } from "./code-trace-load.ts";
import { codeTracePanel } from "./code-trace-view.ts";
import { openImportAudit } from "./import-audit-view.ts";
import { captureLinks, compareLinks, readLinks, writeLinks, type SupportLinks } from "./support-links.ts";
import { bindStructureExchange } from "./structure-exchange-view.ts";
import { StrokeReview } from "./hanger-stroke-view.ts";
import { offerSupportHistory } from "./surge-support-view.ts";
import { offerTimeGrid } from "./surge-grid.ts";
import { offerRefinement } from "./surge-refinement.ts";
import { captureSurgeSettings, resolveSurgeRun, surgeTrace } from "./surge-trace.ts";
import { sites as flangeSites, FlangeBook, type Cut as FlangeCut } from "./flange-data.ts";
import { showTemperatures } from "./temperature-map.ts";
import "./support-seats.css";
import { memberPanel } from "./member-diagram.ts";
import { waveControls } from "./wave-playback.ts";
import { modalControls } from "./modal-playback.ts";
import { revisionPanel } from "./revisions.ts";
import station from "../../docs/examples/industrial-station.json";
import stationCatalog from "../../docs/examples/industrial-station.catalog.json";
import stationBraces from "../../docs/examples/industrial-station.braces.txt?raw";
import stationSeats from "../../docs/examples/industrial-station.seats.txt?raw";
import { openSeatResponse } from "./seat-response-view.ts";
import { stationSeatOption } from "./station-seats.ts";
import stationFrame from "../../docs/examples/industrial-station.frame.txt?raw";
import { addPressureExamples, pressureExamples } from "./pressure-examples.ts";
import { StructuralReview } from "./structural-review.ts";
import { reviewReducers } from "./reducer-review.ts";
import {bindWorkbenchLayout} from "./workbench-layout.ts";
import { bindMotion } from "./rack-motion.ts";
import { catalogFile, editCatalog } from "./catalog-editor.ts";
import { openShoeSheets } from "./shoe-sheet-view.ts";
import { parseCatalog, type VisualCatalog } from "./catalog.ts";
import { relativeMotion } from "./spatial.ts";
import { pipingReport } from "./piping-scan.ts";
import { rackReport } from "./rack-report.ts";
import { ClearanceReview } from "./clearance.ts";
import { ViewReview } from "./view-review.ts";
import { editEdgeHydraulics, editFluid } from "./process-hydraulics.ts";
import { editRigidSnubbers, importedBendEdits, isArcPiece, joinStressData, pointReference, pruneStressData, rigidSnubberAxis, sameStressData, splitStressData } from "./stress-data";
import { previewSupports, type SupportPreview } from "./support-preview.ts";
import "./styles.css";
import "./workbench.css";
import "./walk-view.css";
import "./desk.css";
import "./review-side.css";
import "./direct-move-search.css";
import { ReviewSide, setReviewVisibility } from "./review-side.ts";
import {bindWorkbenchTools, openContextMenu, type Action} from "./workbench-tools.ts";
import { EXAMPLE_RACK, StructuralLayer } from "./structure.ts";
import { editPumpInstallation } from "./pump-installation.ts";
import { openVerticalModel } from "./vertical-model-review.ts";
import { openVerticalPump, verticalExample } from "./vertical-pump.ts";
import { pumpCriterion, renderPumpReview } from "./pump-review.ts";
import { showSection } from "./pipe-study-view.ts";
import { routeRack } from "./bypass-rack.ts";
import { RunSelection } from "./run-selection.ts";
import { ProjectExplorer } from "./project-explorer.ts";
import { offsetIds, planLeg, readOffsets } from "./append-pipe.ts";
import { editNumber } from "./edit-number.ts";
import { openNewModelDialog } from "./new-model.ts";
import { editReportInfo, isometricSheetOptions, localToday, withTitleBlock, type ReportInfo } from "./report-info.ts";
import { historyPanel } from "./history-panel.ts";
import { ModelHistory, type HistoryEntry, type AutosavedModel, type StorageStatus, describeChange, importNotes, parseAutosave, readAutosave, snapshotNetwork, writeAutosave } from "./history.ts";
import { commandInputs } from "./command-inputs.ts";
import { buildSnapshot, fingerprint, offlinePackageHtml } from "./offline/snapshot.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { reviewCommentsPanel, type CommentActions } from "./review-comments-panel.ts";
import offlineViewerUrl from "./offline/viewer.ts?worker&url";
import { COMMAND_TITLES, renderCommandResult, renderPipelineCode, renderSurge } from "./command-results.ts";
import { engine, networkCommandPayload, toProjectNetwork, toWasmNetwork, type CommandRequest, type NetworkCommand, type SurgeEventInput } from "./engine.ts";
import { checkModelInputs, collectIssues, importIssues, issueTarget, missingHeadIssues } from "./issues.ts";
import {
  baseResultWarning, buildLoadCases,
  caseCombination,
  caseGoverning,
  defaultCaseKey,
  parseOccasional,
  hydrotestReview,
  type CasePoint,
  type LoadCase,
  type LoadCaseSet,
  type OccasionalKind,
  type OccasionalRecord,
  allowableSustainedNote,
} from "./load-cases.ts";
import { vesselPoints } from "./nozzle-schedule.ts";
import {
  buildReport, REPORTS, sifReview, stressVerdict, supportTypeLabel, tablesToCsv, tableToHtml, type ReportId, type SupportSheets,
} from "./reports.ts";
import { Units, type UnitSystem } from "./units.ts";
import {
  formatLoadComponents,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  STANDARD_DNS,
  STANDARD_SCHEDULES,
  type ElementStressResult,
  type HydrotestResult,
  type Issue,
  isReviewSource,
  type McpToolDefinition,
  type ObstacleBox,
  type OccasionalStressResult,
  type PipingBundle,
  type Fitting,
  type BranchType,
  type MaterialSpec,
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
  type ColorProperty,
  type ViewerDisplayOptions,
} from "./viewer3d.ts";

function layerPreset(name: string): Partial<ViewerDisplayOptions> {
  return {
    nodeNumbers: name === "nodes", equipmentTags: name !== "clean", supportTags: name === "supports",
    dimensions: false, lineLabels: false, elementNumbers: false, supports: true, stressTags: name !== "clean",
  };
}

// Both editors use bar gauge, with the same full vacuum datum as the solver.
const validGaugePressure = (bar: number) => Number.isFinite(bar * 1e5) && bar >= -1.01325;
const validTemperature = (celsius: number) => Number.isFinite(celsius) && celsius > -273.15;
const pressurePrompt = "Enter a pressure of −1.01325 bar g or higher.";
const temperaturePrompt = "Enter a temperature above −273.15 °C.";

const DOCK_TABS = ["line", "supports", "cases", "results", "issues", "tool"] as const;
type DockTab = typeof DOCK_TABS[number];
type DockTool = "add-pipe" | "add-obstacle" | "route" | "checks" | "command";
type LineGrid = "runs" | "points";
type ResultGrid = "stress" | "reports" | "hydraulics" | "pumps";
type Workspace = "model" | "stress" | "analysis" | "results" | "deliverables";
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
    stress: "B31.3", ignoredbend: "Bend geometry", range: "Operating range", api610: "API 610", supports: "Supports", hydraulics: "Hydraulics",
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

/**
 * Name for a piece split off the run called `name`: a run that is already a numbered piece
 * (`L-1_2`, with `L-1_1` beside it) gets the next number of its family, any other `{name}_2`
 * or the next free number. Same rule as the engine's support placement.
 */
function nextPieceName(net: PipingNetwork, name: string): string {
  const used = (candidate: string) => net.edges.some((e) => e.name === candidate);
  const m = /^(.+)_(\d+)$/.exec(name);
  const root = m && used(`${m[1]}_1`) ? m[1] : name;
  let k = 2;
  while (used(`${root}_${k}`)) k++;
  return `${root}_${k}`;
}

/** ASME B31J-2017 Table 1-1 sketches 2.1–2.6; empty means not declared (fabricated tee, Note (7)). */
const BRANCH_TYPES: [BranchType | "", string][] = [
  ["", "Not declared (taken as a fabricated tee)"],
  ["weldingTee", "Welding tee meeting ASME B16.9 (2.1)"],
  ["reinforcedTee", "Reinforced fabricated tee (2.2)"],
  ["fabricatedTee", "Fabricated tee (2.3)"],
  ["extrudedOutlet", "Extruded outlet (2.4)"],
  ["contourInsert", "Welded-in contour insert (2.5)"],
  ["weldedOnFitting", "Integrally reinforced branch welded-on fitting (2.6)"],
];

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

/**
 * Points beyond the `to` end of a run: everything reachable from it without crossing the run.
 * When the run closes a loop (its start is reachable that way) only its end point.
 */
function downstreamNodes(net: PipingNetwork, edge: PipingEdge): Set<number> {
  const seen = new Set([edge.to]);
  const stack = [edge.to];
  while (stack.length) {
    const id = stack.pop()!;
    for (const e of net.edges) {
      if (e.id === edge.id || (e.from !== id && e.to !== id)) continue;
      const other = e.from === id ? e.to : e.from;
      if (other === edge.from) return new Set([edge.to]);
      if (!seen.has(other)) {
        seen.add(other);
        stack.push(other);
      }
    }
  }
  return seen;
}

/** Whether every node is reachable from the first through the edges. */
function isConnected(nodeIds: number[], edges: { from: number; to: number }[]): boolean {
  if (nodeIds.length === 0) return true;
  const adjacent = new Map<number, number[]>(nodeIds.map((id) => [id, []]));
  for (const e of edges) {
    adjacent.get(e.from)?.push(e.to);
    adjacent.get(e.to)?.push(e.from);
  }
  const seen = new Set([nodeIds[0]]);
  const stack = [nodeIds[0]];
  while (stack.length) {
    for (const next of adjacent.get(stack.pop()!) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return seen.size === nodeIds.length;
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
  downloadBlob(filename, new Blob([content], { type: mime }));
}

function downloadBlob(filename: string, blob: Blob): void {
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
      return `Spring (${s.rateKnM} kN/m)`;
    case "flexible":
      return "Flexible";
  }
}

/** Support at a run's end in the Line table: a selector for the simple kinds, text otherwise. */
function supportCell(edgeId: number, support: SupportKind): string {
  const kinds: [string, string][] = [["free", "Free"], ["rest", "Rest"], ["guide", "Guide"], ["lineStop", "Line Stop"], ["anchor", "Anchor"]];
  if (!kinds.some(([k]) => k === support.kind)) return escapeHtml(supportLabel(support));
  return `<select class="cell-input" data-edit="sup" data-edge="${edgeId}" aria-label="Support at the end of E${edgeId}">${
    kinds.map(([k, label]) => `<option value="${k}"${k === support.kind ? " selected" : ""}>${label}</option>`).join("")}</select>`;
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

/** Keep aligned decimal places when they preserve the input, including sub-mm moves. */
function inputNumber(value: number, digits: number): string {
  const shown = value.toFixed(digits);
  return Number(shown) === value ? shown : String(value);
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

type AppendedLeg = {
  from: number; to: number; offsets: string[]; name: string;
  dn: number; schedule: string; support: string; elbow: boolean;
};

class PipingWorkbenchApp {
  private bundle: PipingBundle = structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE);
  private mode: ViewColorMode = "model";
  private dockTab: DockTab = "line";
  private resultGrid: ResultGrid = "stress";
  private returnRun?: number;
  private scope: "case" | "envelope" = "case";
  private readonly envelopeHead = byId<HTMLTableElement>("stress-table").tHead!.innerHTML;
  private readonly runs: RunSelection;
  private groupPicking = false;
  private inputIssues: Issue[] = [];
  private lastDataTab: Exclude<DockTab, "tool"> = "line";
  private dockTool: DockTool | null = null;
  private solveState: SolveState = "loading";
  private solveError?: string;
  private stressDraft?: "validated" | "invalid";
  private flangeBook = new FlangeBook();
  private sideReview = new ReviewSide((pick, zoom) => {
    this.handleSelect(pick);
    if (zoom) {
      if (pick.kind === "edge") this.viewer.focusEdge(pick.id);
      else this.viewer.focusNode(pick.id);
    }
  }, marks => this.viewer.setReviewMarks(marks), () => this.units);
  private structuralReview = new StructuralReview(issue => this.createIssueRow(issue), visible => {
    if (!visible) { this.sideReview.close(); this.viewer.clearPressure(); }
    if (this.solveState !== "failed" || (this.bundle.importFormat !== "cii" && this.bundle.importFormat !== "stress")) return;
    byId("solve-status-text").textContent = visible ? "Stress only · Issues" : "Geometry only · Issues";
    byId("engine-status-text").textContent = visible ? "Stress only · no sign-off" : "Geometry only · no coupled results";
  }, downloadText, (tees, automatic) => {
    if (this.drawingFocus || this.dockTab !== "issues" || this.layout === "drawing"
        || window.innerWidth < (automatic ? 1300 : 1000)) return;
    this.viewer.clearMode();
    if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
    this.viewer.move.close();
    this.sideReview.tees(tees, id => this.bundle.network.nodes.some(n => n.id === id && n.support.kind === "rest"), () => {
      this.sideReview.close();
      byId("structural-review").scrollIntoView({block:"nearest"});
    });
    this.viewer.resize();
    if (automatic) this.viewer.setViewPreset("fit");
  }, (path,source,scope) => {
    this.viewer.clearMode();
    if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
    this.viewer.move.close();
    this.sideReview.contacts(path,source,id=>this.bundle.network.nodes.some(n=>n.id===id && n.support.kind==="rest"),scope);
    this.viewer.resize();
    this.viewer.setViewPreset("fit");
  }, () => {
    this.sideReview.close();
    this.viewer.move.close();
    this.viewer.measure.setActive(false);
    if (this.layout === "table") this.setLayout("split");
    if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
    this.setMode("model", false);
    return this.viewer;
  });
  private selection: SelectionTarget = null;
  private showLabels = true;
  private layout: "drawing" | "split" | "table" = "drawing";
  private restoreProject = false;
  private renderedEditorKey = "";
  private solveTimer: number | null = null;
  private mcpCatalog: "idle" | "loading" | "ready" = "idle";
  private consoleGeneration = 0;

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
  private splitCases = false;
  private readonly history = new ModelHistory();
  // UI state only. Until the solve succeeds, Undo discards the modified
  // network. Afterwards the matching entry identifies this exact append.
  private readonly appendedLegs = new WeakMap<PipingNetwork | HistoryEntry, AppendedLeg>();
  // Only untouched, automatically prepared inputs follow the model's undo cursor.
  private appendCursor?: { leg: AppendedLeg; retry: boolean };
  /** Report title block (project, client, document, sign-offs); saved with the model file. */
  private reportInfo: ReportInfo | undefined;
  // A preview may copy the original calculation. It cannot issue a new one.
  private previewSource?: File;
  /** Row of the operating conditions table whose temperature takes the focus after the next render. */
  private pendingConditionFocus: number | undefined;
  /** Built-in B31.3 materials, offered next to the model's own in the run editor. */
  private materialCatalog: { key: string; spec: MaterialSpec }[] = [];
  /** The next loaded bundle starts a new history (a new model, not an edit of this one). */
  private historyResetPending = true;
  private autosavePaused = false;
  private historyStorage: StorageStatus = "unavailable";
  private solveGeneration = 0;
  private readonly strokeReview = new StrokeReview();
  private readonly scheduledVessels = new Map<number, string>();
  private readonly reportWindow = new ReportWindow();
  private readonly reportFind = new ReportFind(() => ({
    edges: this.bundle.network.edges, cases: this.caseSet.cases,
  }));
  private readonly resultRows = new ResultRows(body => this.syncRowSelection(body));
  private reportId: ReportId = "summary";
  private reportCase = SELECTED_CASE;
  /** One calculation per solved bundle, shared by the view, print and CSV. */
  private supportSheets: { bundle: PipingBundle; state: SupportSheets; controller: AbortController; pending?: Promise<void> } | null = null;
  private reportRequest = 0;
  private printTemplate = fullPrint;
  /** Structural model (Stabileo model code) the support loads are attached to. */
  private savedLinks?: SupportLinks;
  private linkRead = 0;
  private linkProblem = "";
  private stabileoModel: { name: string; text: string } | null = null;
  private stabileoTimer: number | undefined;
  private studySource?: string;
  private reference?: { layer: StructuralLayer; text: string; name: string; source: "demo" | "file" | "loads" };
  private clearance: ClearanceReview;
  private exportRevision=0;
  private referenceRead = 0;
  private pendingReference?: number;
  private loadModelRead = 0;
  private readingLoadModel = false;
  private showSupportLegend = false;
  private supportDetail = false;
  private supportFilter: SupportKind["kind"] | "all" = "all";
  private rankedRuns: [number, number][] = [];
  private band?: number;
  private nozzleMode: "off" | "axes" | "force" | "moment" = "off";
  private nozzleIndex = 0;
  private stressFilter: "all" | "near" | "fail" | "sif" = "all";
  private stressSortByRatio = true;
  private reviewIndex = 0;

  private readonly viewer: PipingViewer3D;
  private readonly viewReview: ViewReview;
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
      onContext: (ev, target) => this.contextActions(ev,target),
      onReportPointCleared: () => this.markCurrentCaseRow(),
      onWindow: ids => {
        if (this.solveState !== "solved") return;
        if (ids.length && byId("app").dataset.stage !== "model") this.goToWorkspace("model");
        if (ids.length && this.selection) this.handleSelect(null, false, true);
        this.runs.select(ids);
      },
      onSelect: (target, extend) => {
        if (this.viewer.move.pickSnapTarget(target)) return;
        if (target?.kind === "edge" && (extend || this.groupPicking)) this.pickRun(target.id);
        else this.handleSelect(target, true);
      },
    });
    this.viewReview = new ViewReview(this.viewer, property => {
      const selector = byId<HTMLSelectElement>("color-property");
      if (property && [...selector.options].some(option => option.value === property)) {
        selector.value = property;
        this.viewer.setColorProperty(property);
        this.setMode("property");
      }
      this.syncDisplayControls();
      this.syncIsolation();
    }, () => {
      if (this.solveState !== "solved" || this.pendingDesign || this.importController ||
          this.pendingReference === this.referenceRead ||
          this.history.current?.snapshot !== snapshotNetwork(this.bundle.network)) return;
      return JSON.stringify([this.history.current.revision, this.units.system, this.reportInfo, this.viewer.reportGeometry()]);
    });
    // Dev-only handle for browser automation (screenshots, FPS); Vite strips it from builds.
    if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
      (window as unknown as { __pipingViewer?: PipingViewer3D }).__pipingViewer = this.viewer;
    }

    this.runs = new RunSelection(byId("run-selection"), ids => {
      this.viewer.move.close();
      this.viewer.setGroupedRuns(ids);
      this.syncOverview();
      byId("btn-zoom-selection").toggleAttribute("disabled", !ids.size && !this.selection);
      byId("status-selection").textContent = ids.size ? `${ids.size} pipe runs selected` : "No selection";
      this.explorer.highlightGroup(ids);
      byId("properties").classList.toggle("group-edit", ids.size > 0);
      for (const row of document.querySelectorAll<HTMLElement>("tr[data-select-edge]")) {
        row.classList.toggle("group-picked", ids.has(Number(row.dataset.selectEdge)));
      }
      if (ids.size) {
        this.setDrawingFocus(false);
        this.setPanel("properties", true);
        byId("properties").querySelector(".property-scroll")!.scrollTop = 0;
      } else this.setGroupPicking(false);
    }, (network,seats) => {
      if (seats?.length) this.viewer.placeRackSeats(seats);
      this.bundle.network = network;
      this.renderedEditorKey = "";
      void this.resolveCurrentNetwork(true);
    }, () => this.solveState === "solved" ? this.bundle.network : undefined, () => importNotes(this.bundle), downloadText, () => this.visibleRack(), () => {
      const ref=this.reference;
      if (ref?.source==="file" && ref.layer.visible && this.pendingReference!==this.referenceRead &&
          ref.layer.matrixWorld.equals(ref.layer.matrixWorld.clone().identity()))
        return {model:ref.text,preview:ref.layer.data};
    });
    populateSelects(["add-dn", "rt-dn"], STANDARD_DNS, 150);
    populateSelects(["add-schedule", "rt-sched"], STANDARD_SCHEDULES, "40");
    byId<HTMLTextAreaElement>("rt-obs-json").value = JSON.stringify(DEFAULT_ROUTE_OBSTACLES, null, 2);

    this.bindEvents();
    bindWorkbenchTools();
    byId("isolation-note").onclick = () => {
      this.viewer.setIsolation(null);
      this.syncIsolation();
      this.viewer.setViewPreset("pipes");
    };
    byId("project-tree").oncontextmenu = ev => {
      const row = (ev.target as HTMLElement).closest<HTMLElement>("[data-target]");
      const [kind,id] = row?.dataset.target?.split(":") ?? [];
      if (kind !== "edge" && kind !== "node") return;
      ev.preventDefault();
      this.contextActions(ev,{kind,id:Number(id)});
    };
    byId("line-summary").onclick=()=>{ this.pinOverview=true; this.syncOverview(); };
    this.clearance=new ClearanceReview(this.viewer,this.units,target=>this.handleSelect(target,true),(scan,layer)=>{
      if(this.reference?.layer!==layer) return;
      const report=rackReport(scan,this.bundle.network,layer,this.reference.name,this.catalog);
      downloadText("rack-review.json",JSON.stringify(report,null,2),"application/json");
    },scan=>{
      const report=pipingReport(scan,this.bundle.network,this.catalog);
      downloadText("piping-review.json",JSON.stringify(report,null,2),"application/json");
    });
    this.bindStructure();
    this.bindCatalog();
    this.setLayout("drawing");
    this.setSolveState("loading");
    this.viewer.setShowLabels(this.showLabels);
    this.applyViewerUnits();
    this.syncDisplayControls();
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    const init = await engine.init();
    this.updateEngineStatus(0);
    if (init.mode === "wasm") {
      engine.materialCatalog().then((list) => (this.materialCatalog = list), () => undefined);
    }
    // A user can open Automation before WASM settles. Otherwise leave its
    // schema discovery and tool buttons until the console is actually used.
    if (!byId("mcp-modal").hidden) void this.loadMcpCatalog();

    let raw: string | null = null;
    if (init.mode === "wasm") {
      try {
        raw = readAutosave();
      } catch {
        this.autosavePaused = true;
        this.showStorageWarning();
      }
    }
    if (raw !== null) {
      let stopped = false;
      try {
        const saved = parseAutosave(raw);
        if (!saved) throw new Error("Invalid autosave");
        const format = saved.importFormat;
        const res = await solveStoredInputs("restore", saved.network,
          format === "pcf" || format === "cii" || format === "stress" ? format : undefined);
        if (!res) {
          stopped = true;
          throw new Error("Recovery stopped");
        }
        const problem = res.solveError;
        Object.assign(res.bundle, importNotes(saved));
        this.reportInfo = saved.reportInfo;
        this.historyResetPending = true;
        this.loadBundle(res.bundle, false, problem ? 0 : res.solveMs, false, problem, false, saved);
        if (this.stressDraft || (problem && saved.importFormat === "pcf")) this.switchTab("issues");
        this.updateExampleSelection();
        const at = saved.savedAt ? new Date(saved.savedAt) : null;
        const when = at && !Number.isNaN(at.getTime())
          ? at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "earlier";
        this.toast(problem ? "warn" : "ok", problem ? "Geometry restored · no results" : "Session restored", `${saved.network.name} (autosaved ${when}).`, {
          label: "Open the example instead",
          run: () => void this.loadExample("pump-to-vessel"),
        });
        if (!problem || this.history.current?.state === "geometry") {
          const key = draftKey(this.history.journal);
          try {
            if (sessionStorage.getItem(key) !== null) {
              this.toast("warn", "Node worksheet", "A draft was found in this tab. Reopen the sheet to check it.", {
                label: "Open worksheet", run: () => {
                  if (key === draftKey(this.history.journal)) byId("btn-node-sheet").click();
                },
              });
            }
          } catch { /* Worksheet recovery is independent from model autosave. */ }
        }
        return;
      } catch {
        this.reportInfo = undefined;
        this.protectAutosave(raw, stopped);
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

  private pinOverview=false;
  private keepDrawingWide=false;
  private syncOverview() {
    const panel=byId("properties");
    const compact=!this.pinOverview && !this.selection && !this.runs?.active && !byId("project").hidden &&
      !panel.hidden && byId("app").dataset.stage==="model" && window.innerWidth>=1140;
    const quick = byId("quick-select"), slot = byId("pickup-slot");
    const inExplorer = compact || (panel.hidden && !byId("project").hidden);
    if (inExplorer && quick.parentElement !== slot) slot.append(quick);
    if (!inExplorer && quick.parentElement === slot) byId("editor-title").after(quick);
    if (compact === panel.classList.contains("compact-overview")) return;
    panel.classList.toggle("compact-overview", compact);
    const summary = byId("project-overview");
    if (compact) byId("review-slot").append(summary);
    else byId("load-inspector").after(summary);
  }

  private drawingFocus = false;

  // Mask the workspace chrome without changing the dock, ribbon or panel preferences.
  private setDrawingFocus(on: boolean): void {
    if (on === this.drawingFocus) return;
    this.sideReview.close();
    this.drawingFocus = on;
    byId("app").classList.toggle("drawing-focus", on);
    const button = byId("toggle-focus");
    button.setAttribute("aria-pressed", String(on));
    button.title = on ? "Restore workspace (Z)" : "Focus drawing (Z)";
    button.querySelector("span")!.textContent = on ? "Restore workspace" : "Focus";
    if (this.showSupportLegend) {
      if (!on && innerWidth >= 1140 && byId("properties").hidden) this.showSupportLegend = false;
      this.renderSupportLegend();
    }
    this.viewer.resize();
  }

  private setPanel(panel: "project" | "properties", open: boolean): void {
    this.sideReview.close();
    if (open && window.innerWidth < 1000) this.setPanel(panel === "project" ? "properties" : "project", false);
    if (panel === "properties" && !open && this.showSupportLegend && innerWidth >= 1140 && !document.fullscreenElement) {
      this.showSupportLegend = false;
      this.renderSupportLegend();
    }
    if (panel === "properties") {
      if (!open) this.pinOverview = false;
      else this.keepDrawingWide = false;
    }
    byId(panel).hidden = !open;
    this.syncOverview();
    byId("toggle-" + panel).setAttribute("aria-expanded", String(open));
  }

  private setGroupPicking(on: boolean): void {
    this.groupPicking = on;
    byId("btn-group").setAttribute("aria-pressed", String(on));
    if (!on) this.runs.clear();
  }

  private pickRun(id: number): void {
    const edge = this.bundle.network.edges.find(e => e.id === id);
    if (edge?.kind.kind !== "pipe") {
      this.toast("warn", "Pipe selection", "Select pipe runs, not equipment.");
      return;
    }
    if (this.solveState !== "solved") {
      this.toast("warn", "Group edit unavailable", "Solve the model before editing a group of pipes.");
      return;
    }
    if (byId("app").dataset.stage !== "model") this.goToWorkspace("model");
    if (this.selection) this.handleSelect(null, false, true);
    this.runs.toggle(id);
  }

  private activateWorkspace(stage: Workspace): void {
    this.viewer.move.close();
    this.sideReview.close();
    const previous = byId("app").dataset.stage;
    // Leave room for the drawing and its contextual inspector on laptops.
    if (previous !== stage) {
      if (this.layout === "table") this.setLayout("split");
      if (stage === "results" && window.innerWidth < 1500 && !byId("project").hidden) {
        this.restoreProject = true;
        this.setPanel("project", false);
      } else if (this.restoreProject) {
        this.setPanel("project", window.innerWidth >= 1000);
        this.restoreProject = false;
      }
    }
    byId("app").dataset.stage = stage;
    byId("btn-sheet").textContent = stage === "stress" ? "Pipe properties…" : "Worksheet…";
    this.syncOverview();
    const hints = { stress: "From → To · Global XYZ · Z up · F5 to solve", model: "Ctrl / ⌘ + click pipes to edit a group", analysis: "Define conditions and review load combinations",
      results: "Review a case or the code envelope", deliverables: "Review, print and export the current model" };
    byId("workspace-hint").textContent = hints[stage];
    byId("stress-steps").hidden = stage !== "stress";
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-workspace]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.workspace === stage));
    }
    for (const group of document.querySelectorAll<HTMLElement>("[data-tools]")) {
      group.hidden = !group.dataset.tools!.split(" ").includes(stage);
    }
    if (stage !== "model") this.setGroupPicking(false);
    byId("ribbon").scrollLeft = 0;
  }

  private goToWorkspace(stage: Workspace): void {
    this.activateWorkspace(stage);
    if (stage === "model" || stage === "stress" || stage === "analysis") {
      this.setMode("model");
      if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
      this.switchTab(stage === "analysis" ? "cases" : "line");
      if (stage === "stress") this.switchLineGrid("runs");
    } else {
      this.showResults(stage === "results" ? "stress" : "reports");
    }
  }

  private bindEvents(): void {
    byId("line-isolate").onclick = () => this.toggleIsolation();
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-inspect]")) {
      btn.onclick = () => {
        byId("properties").dataset.section = btn.dataset.inspect;
        this.renderLoadInspector();
        for (const other of document.querySelectorAll("[data-inspect]")) {
          other.setAttribute("aria-pressed", String(btn === other));
        }
        byId("properties").querySelector(".property-scroll")!.scrollTop = 0;
      };
    }
    byId("btn-move-node").onclick = () => {
      const move = this.viewer.move;
      if (move.active) { move.close(); return; }
      const group = this.runs.active ? this.runs.selectedIds : undefined;
      const issue = move.edit(()=>this.bundle.network,this.selection,()=>{
        this.sideReview.close();
        if (this.layout==="table") this.setLayout("split");
        this.viewer.clearMode();
        this.viewer.measure.setActive(false);
        if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
      },network=>{
        this.bundle.network = network;
        this.renderedEditorKey = "";
        this.scheduleLiveResolve();
      },group,()=>this.visibleRack());
      if (issue) this.toast("warn",group ? "Move group" : "Move point",issue);
    };
    byId("deform-compare").onchange = () => this.applyCase();
    byId("btn-compare-split").onclick = () => {
      this.splitCases = !this.splitCases;
      this.applyCase();
    };
    byId("btn-measure").addEventListener("click", () => {
      this.viewer.move.close();
      if (this.splitCases) { this.splitCases = false; this.applyCase(); }
    }, true);
    byId("toggle-focus").onclick = () => this.setDrawingFocus(!this.drawingFocus);
    const toggle = byId("toggle-ribbon");
    const ribbon = byId("ribbon");
    const expand = (open: boolean) => {
      ribbon.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.title = toggle.ariaLabel = open ? "Collapse commands" : "Show commands";
    };
    toggle.onclick = () => expand(ribbon.hidden);
    this.activateWorkspace("model");
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-workspace]")) {
      btn.onclick = () => {
        expand(true);
        this.goToWorkspace(btn.dataset.workspace as Workspace);
      };
    }
    for (const [id, grid] of [["stress-elements", "runs"], ["stress-nodes", "points"]] as const) {
      byId(id).onclick = () => {
        this.switchTab("line");
        this.switchLineGrid(grid);
      };
    }
    byId("stress-steps").onclick = () => {
      if (byId("app").dataset.stage !== "stress") this.goToWorkspace("stress");
      const ready = this.solveState === "solved" || this.solveState === "preview";
      const preview = this.solveState === "preview";
      openStressSteps({
        name: this.bundle.network.name,
        live: engine.mode === "wasm",
        status: preview ? "Saved preview · Live calculation unavailable" : ready ? designSummary(this.bundle.evaluation).text
          : byId("solve-status-text").textContent ?? "",
        warning: ready ? baseResultWarning(this.bundle.evaluation) : "",
        cases: ready ? this.caseSet.cases : [],
        active: this.selectedCaseKey,
        openResult: (key, kind) => this.openCaseResult(key, kind, false),
      });
    };
    byId("stress-restraints").onclick = () => {
      this.switchTab("supports");
      byId("inspector-body").scrollTop = 0;
    };
    byId("stress-conditions").onclick = () => {
      this.switchTab("cases");
      byId("inspector-body").scrollTop = 0;
    };
    byId("stress-cases").onclick = () => {
      this.switchTab("cases");
      const card = byId("load-cases-card");
      if (card.hidden) {
        this.toast("warn", "Load cases unavailable", byId("results-unavailable").textContent ?? "Review Issues.");
        return;
      }
      card.scrollIntoView({block:"start"});
    };
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-dock]")) {
      btn.onclick = () => this.switchTab(btn.dataset.dock as DockTab);
    }
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-tool-command]")) {
      btn.onclick = () => this.openCommandTool(btn.dataset.toolCommand as NetworkCommand);
    }
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-invoke]")) {
      btn.onclick = () => byId(btn.dataset.invoke!).click();
    }
    byId("btn-group").onclick = () => {
      this.setGroupPicking(!this.groupPicking);
      if (this.groupPicking) this.toast("ok", "Select pipe runs", "Click runs in the drawing, model tree or table. Esc clears the group.");
    };
    byId("workspace").addEventListener("click", e => {
      if (!(e.ctrlKey || e.metaKey || this.groupPicking) || !(e.target instanceof Element)) return;
      const row = e.target.closest<HTMLElement>("#project-tree button[data-edge], tr[data-select-edge]");
      if (!row || e.target.closest("input, select")) return;
      e.preventDefault();
      e.stopPropagation();
      this.pickRun(Number(row.dataset.edge ?? row.dataset.selectEdge));
    }, true);
    byId("pump-result-grid").addEventListener("change", () => this.selectReviewPump());
    byId("btn-pump-loads").onclick = () => this.showResults("pumps");
    const locateItem = (kind: "edge" | "node", id: number) => {
      if (this.layout === "table") this.setLayout("split");
      this.handleSelect({kind, id}, true);
      this.viewer.resize();
      if (kind === "edge") this.viewer.focusEdge(id);
      else this.viewer.focusNode(id);
    };
    const locateRun = (id: number) => locateItem("edge", id);
    const reviewImport = (boundaries: boolean) => openImportAudit(this.bundle, () => this.bundle, locateRun,
      downloadText, engine.mode === "wasm", (id:number) => locateItem("node", id), boundaries);
    byId("btn-import-audit").onclick = () => reviewImport(false);
    byId("btn-import-boundaries").onclick = () => reviewImport(true);
    byId("btn-code-trace").onclick = () => this.openReviewPanel("Code trace",
      codeTracePanel(this.bundle, this.selection?.kind === "edge" ? this.selection.id : undefined, {
        download: downloadText,
        solved: () => this.solveState === "solved" && engine.mode === "wasm" &&
          this.history.current?.snapshot === snapshotNetwork(this.bundle.network),
        locate: locateRun,
      }));
    byId("btn-member-diagram").onclick = () => this.openReviewPanel("Member diagrams",
      memberPanel(this.bundle.network, engine, this.selection?.kind === "edge" ? this.selection.id : undefined));
    byId("btn-history").onclick = () => {
      const current = this.history.current;
      if (!current) return;
      this.openReviewPanel("Edit history", historyPanel(this.history, {
        name: this.bundle.network.name,
        dirty: current.snapshot !== snapshotNetwork(this.bundle.network),
        storage: this.historyStorage,
        download: downloadText,
        step: direction => void this.stepHistory(direction),
      }));
    };
    byId("btn-compare-revisions").onclick = () => this.openReviewPanel("Compare revisions",
      revisionPanel(this.bundle.network, this.history, {
        download: downloadText,
        solved: () => this.solveState === "solved" && engine.mode === "wasm" &&
          this.history.current?.snapshot === snapshotNetwork(this.bundle.network),
        locate: target => {
          if (this.layout === "table") this.setLayout("split");
          this.handleSelect(target);
          this.viewer.resize();
          if (target.kind === "edge") this.viewer.focusEdge(target.id);
          else this.viewer.focusNode(target.id);
        },
      }));
    byId("btn-case-stress").onclick = () => this.setStressScope("case");
    byId("btn-envelope").onclick = () => this.setStressScope("envelope");
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-stress-scope]")) {
      b.onclick = () => this.setStressScope(b.dataset.stressScope as "case" | "envelope");
    }
    for (const [button, report] of [["btn-reactions", "restraints"], ["btn-motion", "displacements"]] as const) {
      byId(button).onclick = () => {
        this.reportId = report;
        this.reportCase = SELECTED_CASE;
        byId<HTMLSelectElement>("report-case-select").value = SELECTED_CASE;
        this.showResults("reports");
        if (report === "displacements") this.setMode("displacement");
        else if (byId("app").dataset.stage === "stress") this.setMode("model");
      };
    }
    for (const panel of ["project", "properties"] as const) {
      byId("toggle-" + panel).onclick = () => this.setPanel(panel, byId(panel).hidden);
      byId(panel).querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => this.setPanel(panel, false);
      const narrow = matchMedia(panel === "project" ? "(max-width: 999px)" : "(max-width: 1139px)");
      this.setPanel(panel, !narrow.matches);
      narrow.onchange = () => {
        this.setPanel(panel, !narrow.matches);
        if (panel === "properties" && this.showSupportLegend) this.renderSupportLegend();
      };
    }
    document.querySelectorAll<HTMLButtonElement>("[data-stress-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.band = undefined;
        this.viewer.setStressBand();
        this.syncExplorerRatios();
        this.renderLegend();
        this.stressFilter = btn.dataset.stressFilter as "all" | "near" | "fail" | "sif";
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
    byId("project-fit").onclick = () => this.fitPiping();
    byId("project-issues").onclick = () => {
      this.switchTab("issues");
      if (window.innerWidth < 1000) this.setPanel("project", false);
    };
    this.bindToolbarMenus();
    bindWorkbenchLayout({
      pinned: () => this.pinOverview,
      panels: (project, properties, pin) => {
        this.restoreProject = false;
        this.pinOverview = pin;
        this.keepDrawingWide = !properties && innerWidth >= 1140;
        this.setPanel("project", project);
        this.setPanel("properties", properties);
      },
      ribbon: expand, dock: layout => this.setLayout(layout), height: this.bindInspectorResize(),
    });

    // Example switcher
    addPressureExamples(byId("example-menu"));
    document.querySelectorAll<HTMLButtonElement>("[data-example]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = btn.dataset.example;
        if (!ex) return;
        void this.loadExample(ex);
      });
    });

    byId<HTMLSelectElement>("color-property").addEventListener("change", (e) => {
      this.viewer.setColorProperty((e.target as HTMLSelectElement).value as ColorProperty);
      this.renderLegend();
    });
    // View color mode
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as ViewColorMode | undefined;
        if (!mode) return;
        // Keep the results card on the matching table: flow colours with the
        // hydraulic results, B31.3 colours with the stress results.
        const solved = this.solveState === "solved" || this.solveState === "preview";
        const hydraulic = mode === "velocity" || mode === "head";
        if (solved && hydraulic && this.resultGrid !== "hydraulics") this.switchResultGrid("hydraulics");
        else if (solved && mode === "stress" && (this.resultGrid === "hydraulics" || this.resultGrid === "pumps")) this.switchResultGrid("stress");
        this.setMode(mode);
      });
    });

    const pane = document.querySelector<HTMLElement>(".viewport-pane")!;
    const maximize = byId<HTMLButtonElement>("btn-maximize");
    maximize.hidden = !document.fullscreenEnabled;
    maximize.onclick = async () => {
      try {
        if (document.fullscreenElement === pane) await document.exitFullscreen();
        else await pane.requestFullscreen();
      } catch { this.toast("warn", "Full screen", "The browser did not allow full screen."); }
    };
    document.addEventListener("fullscreenchange", () => {
      const full = document.fullscreenElement === pane;
      maximize.setAttribute("aria-pressed", String(full));
      this.renderSupportLegend();
      maximize.title = full ? "Exit full screen (Esc)" : "Full screen drawing";
    });
    byId("btn-projection").addEventListener("click", () => {
      this.viewer.setDisplayOptions({ orthographic: !this.viewer.getDisplayOptions().orthographic });
      this.syncDisplayControls();
    });
    byId("btn-four-views").onclick = () => {
      const issue = this.viewer.openFourViews(this.bundle.network.name);
      if (issue) this.toast("warn", "Four views", issue);
    };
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

    // Rendering styles and the display menu
    document.querySelectorAll<HTMLButtonElement>("[data-render-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const style = btn.dataset.renderStyle as ViewerDisplayOptions["style"];
        this.viewer.setDisplayOptions({ style });
        this.syncDisplayControls();
      });
    });
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-layers]")) {
      button.onclick = () => {
        this.viewer.setDisplayOptions(layerPreset(button.dataset.layers!));
        this.syncDisplayControls();
      };
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-finish]")) {
      button.onclick = () => {
        const finish = button.dataset.finish as ViewerDisplayOptions["finish"];
        this.viewer.setDisplayOptions({ finish, drafting: finish !== "paper" });
        this.syncDisplayControls();
      };
    }
    document.querySelectorAll<HTMLInputElement>("[data-display]").forEach((input) => {
      input.addEventListener("change", () => {
        const key = input.dataset.display as keyof ViewerDisplayOptions | undefined;
        if (!key || key === "style" || key === "finish") return;
        const leavePaper = key === "drafting" && this.viewer.getDisplayOptions().finish === "paper";
        this.viewer.setDisplayOptions(leavePaper ? { drafting: input.checked, finish: "cad" } : { [key]: input.checked });
        if (key === "supports" && !input.checked && this.showSupportLegend) {
          this.showSupportLegend = false;
          this.renderSupportLegend();
        }
        if (key === "nodeNumbers") this.showLabels = input.checked;
        this.syncDisplayControls();
      });
    });
    // Light sliders act while dragged: the viewer changes light uniforms only, so nothing is rebuilt or solved.
    document.querySelectorAll<HTMLInputElement>("[data-light]").forEach((input) => {
      input.addEventListener("input", () => {
        this.viewer.setDisplayOptions({ [input.dataset.light as LightingKey]: input.valueAsNumber });
        this.syncLightControls();
      });
    });
    byId<HTMLButtonElement>("light-reset").onclick = () => {
      this.viewer.setDisplayOptions({ ...DEFAULT_LIGHTING });
      this.syncLightControls();
      // The button disables itself at the defaults: keep keyboard focus inside the menu.
      byId<HTMLInputElement>("light-key").focus();
    };
    bindNavigationTiming(this.viewer, byId("viewport-stage"), byId("show-nav-timing"), byId("nav-timing"));
    byId<HTMLDetailsElement>("display-menu").addEventListener("toggle", () => this.syncLightControls());
    document.addEventListener("click", (e) => {
      const menu = byId<HTMLDetailsElement>("display-menu");
      if (menu.open && e.target instanceof Node && !menu.contains(e.target)) menu.open = false;
    });
    byId<HTMLButtonElement>("btn-zoom-selection").addEventListener("click", () => this.viewer.zoomToSelection());
    byId<HTMLButtonElement>("btn-isolate").addEventListener("click", () => this.toggleIsolation());

    this.bindLoadCaseControls();

    byId<HTMLButtonElement>("btn-toggle-inspector").addEventListener("click", () => {
      this.setLayout(this.layout === "drawing" ? "split" : "drawing");
    });
    for (const layout of ["drawing", "split", "table"] as const) {
      document.querySelector<HTMLButtonElement>(`[data-layout="${layout}"]`)!.onclick = () => this.setLayout(layout);
    }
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
    byId<HTMLButtonElement>("btn-export-html").addEventListener("click", () => void this.exportHtml());
    byId<HTMLButtonElement>("btn-export-png").addEventListener("click", () => void this.exportViewImage());
    byId<HTMLButtonElement>("btn-export-offline").addEventListener("click", () => void this.exportOfflineReview());
    // Appended last so it never precedes the model and catalog file inputs.
    const commentsFile = document.createElement("input");
    commentsFile.type = "file";
    commentsFile.id = "review-comments-file";
    commentsFile.accept = ".json,application/json";
    commentsFile.hidden = true;
    commentsFile.setAttribute("aria-label", "Review comment file");
    document.body.append(commentsFile);
    byId<HTMLButtonElement>("btn-open-comments").addEventListener("click", () => commentsFile.click());
    byId("btn-review-comments").onclick = () => this.openComments();
    commentsFile.onchange = () => {
      const file = commentsFile.files?.[0];
      commentsFile.value = "";
      if (file) this.openComments(file);
    };
    byId<HTMLButtonElement>("btn-title-block").addEventListener("click", () => void this.editTitleBlock());
    byId<HTMLButtonElement>("btn-export-json").addEventListener("click", () => this.exportJson());
    byId<HTMLButtonElement>("btn-save").addEventListener("click", () => this.exportJson());
    byId<HTMLButtonElement>("btn-new").addEventListener("click", () => void this.newModel());
    byId<HTMLButtonElement>("btn-undo").addEventListener("click", () => this.stepHistory(-1));
    byId<HTMLButtonElement>("btn-redo").addEventListener("click", () => this.stepHistory(1));
    document.querySelectorAll<HTMLButtonElement>("[data-network-command]").forEach((button) => {
      button.addEventListener("click", () => this.openCommandTool(button.dataset.networkCommand as NetworkCommand));
    });
    byId<HTMLButtonElement>("btn-open-mcp").addEventListener("click", () => {
      this.clearConsoleResult();
      this.openModal("mcp-modal");
      if (engine.ready) void this.loadMcpCatalog();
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
    const editRegister = (key: "pipingClasses" | "plantEquipment") => {
      const net = this.bundle.network;
      if (this.solveState !== "solved") return this.toast("warn", "Project", "Solve the model first.");
      const snapshot = snapshotNetwork(net);
      const valid = () => net === this.bundle.network && this.solveState === "solved" && snapshotNetwork(net) === snapshot;
      const hydraulic = this.bundle.evaluation.hydraulics;
      const open = (network: typeof net, apply: (rows: unknown[]) => void, current: () => boolean) =>
        key === "plantEquipment"
          ? openPlantEquipment(network, apply, current, this.bundle)
          : openPipingClasses(network, apply, current, hydraulic.converged ? new Map(hydraulic.nodes.map(n=>[n.nodeId,n.pressurePa])) : undefined);
      try {
        open(net, items => {
          if (!valid()) return this.toast("warn", "Model changed", "Reopen the register.");
          const next = { ...net };
          if (items.length) next[key] = structuredClone(items);
          else delete next[key];
          if (snapshotNetwork(next) === snapshot) return;
          this.bundle.network = next;
          this.renderedEditorKey = "";
          void this.resolveCurrentNetwork(key !== "plantEquipment");
        }, valid);
      } catch (error) { this.toast("warn", "Project", String(error)); }
    };
    byId("btn-piping-classes").onclick = () => editRegister("pipingClasses");
    byId("btn-plant-equipment").onclick = () => editRegister("plantEquipment");
    byId("btn-line-drawings").onclick = () => {
      const net = this.bundle.network;
      if (engine.mode !== "wasm" || this.solveState !== "solved") return this.toast("warn", "Line sheets", "Solve the network first.");
      const snapshot = snapshotNetwork(net);
      try {
        const rack = this.visibleRack();
        const reference = this.reference;
        const placement = reference?.layer.matrixWorld.clone();
        const sameReference = () => this.reference === reference && this.pendingReference !== this.referenceRead &&
          (!reference || (reference.layer.matrixWorld.equals(placement!) &&
          !!rack === (reference.layer.visible && reference.source !== "demo")));
        openLineDrawings(net, this.reportInfo?.revision ?? "", this.bundle.importWarnings?.length ?? 0,
          () => sameReference() && net === this.bundle.network && this.solveState === "solved" && snapshotNetwork(net) === snapshot, downloadText,
          this.bundle.evaluation.hydraulics.converged ? new Map(this.bundle.evaluation.hydraulics.nodes.map(n => [n.nodeId,n.pressurePa])) : undefined,
          (plan, previousLine) => {
            if (net !== this.bundle.network || this.solveState !== "solved" || snapshotNetwork(net)!==snapshot)
              throw Error("Model changed. Reopen Line sheets.");
            this.bundle.network=replacePlan(net,plan,previousLine);
            void this.resolveCurrentNetwork(true);
          }, this.bundle, id => {
            if (this.viewer.isIsolated) {
              this.viewer.setIsolation(null);
              this.syncIsolation();
            }
            this.handleSelect({kind:"node", id}, true);
            this.focusSupport(id);
          }, rack);
      } catch (error) { this.toast("warn", "Line sheets", String(error)); }
    };
    byId("btn-node-sheet").onclick = () => this.openWorksheet("nodes");
    byId("btn-sheet").onclick = () => this.openWorksheet("pipes");
    byId("btn-draw-pipe").addEventListener("click",()=>{
      if(this.solveState!=="solved")return this.toast("warn","Draw pipe","Solve the model first.");
      const net=this.bundle.network, catalog=this.catalog, layout=this.layout, focused=this.drawingFocus;
      this.viewer.move.close();
      this.viewer.measure.setActive(false);
      const restore=()=>{this.setDrawingFocus(focused);this.setLayout(layout);};
      try{
        this.setLayout("drawing");
        this.setDrawingFocus(true);
        drawPipe(net,this.viewer,this.selection?.kind==="node"?this.selection.id:undefined,
          ()=>this.visibleRack(),()=>net===this.bundle.network&&catalog===this.catalog&&this.solveState==="solved",
          (next)=>{
            restore();
            if(!next)return;
            this.bundle.network=next;
            this.renderedEditorKey="";
            this.selection={kind:"edge",id:next.edges.at(-1)!.id};
            void this.resolveCurrentNetwork(true);
          }, catalog);
      }catch(e){restore();this.toast("warn","Draw pipe",String(e));}
    });
    byId("btn-add-pipe").addEventListener("click", () => {
      const selected = this.selection;
      if (!byId<HTMLSelectElement>("add-from-node").value && selected?.kind === "edge") {
        const edge = this.bundle.network.edges.find(e => e.id === selected.id);
        if (edge) this.setAppendFrom(edge.to);
      }
      this.openDockTool("add-pipe", "Append pipe");
    });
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
    // Points table: X, Y, Z move that one point (the runs on each side change length).
    const pointsTable = byId<HTMLTableElement>("points-table");
    const lineTable = byId<HTMLTableElement>("line-table");
    bindEndpoints(lineTable, (id, end, node) => {
      const { edges, nodes } = this.bundle.network;
      const edge = edges.find(e => e.id === id);
      if (!edge || edge[end] !== node || !nodes.some(n => n.id === node))
        return this.toast("warn", "Node unavailable", "Check the current element and its endpoints.");
      this.openWorksheet("nodes", {edge, end});
    });
    // Keep the next number in the editor from the first keystroke. A pending
    // solve must never replace "0," while the operator is still typing "5".
    const supportsTable = byId<HTMLTableElement>("supports-table");
    for (const table of [pointsTable, lineTable, supportsTable]) {
      const dirty = () => { this.renderedLine = undefined; };
      table.addEventListener("input", dirty, true);
      table.addEventListener("change", dirty, true);
      table.addEventListener("input", event => {
        const field = event.target;
        if (field instanceof HTMLInputElement && !this.pendingDesign &&
            (this.solveTimer !== null || this.solveState === "solving")) this.suspendDesign(field);
      });
      // change may not fire if the user restores the original spelling.
      table.addEventListener("focusout", event => {
        if (event.target instanceof HTMLInputElement) this.restoreDesignValue(event.target);
      });
      table.addEventListener("keydown", event => {
        const field = event.target;
        if (!(field instanceof HTMLInputElement) || event.isComposing) return;
        const command = event.ctrlKey || event.metaKey;
        if (event.key === "F5" || (command && (event.key === "Enter" || event.key.toLowerCase() === "s"))) {
          if (field.value !== field.defaultValue) {
            event.preventDefault();
            event.stopPropagation();
            this.toast("warn", "Finish the cell first", "Press Enter or Tab to confirm the value, or Esc to restore it.");
          }
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          field.value = field.defaultValue;
          this.restoreDesignValue(field);
          field.select();
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        const selector = field.dataset.sup ? '[data-sup="' + field.dataset.sup + '"]'
          : field.dataset.pointName ? "[data-point-name]"
          : field.dataset.point ? '[data-axis="' + field.dataset.axis + '"]'
          : '[data-edit="' + field.dataset.edit + '"]';
        const next = field.closest("tr")?.nextElementSibling?.querySelector<HTMLInputElement>(selector);
        field.blur();
        if (next?.isConnected) {
          next.focus();
          next.select();
        }
      });
    }
    pointsTable.addEventListener("change", (event) => {
      const el = event.target as HTMLInputElement;
      if (el.dataset.pointName) {
        const named = this.bundle.network.nodes.find((n) => n.id === Number(el.dataset.pointName));
        if (!named) return;
        if (this.pendingDesign?.field === el) this.clearDesignWarning();
        named.name = el.value.trim() || undefined;
        el.defaultValue = el.value = named.name ?? "";
        if (this.selection?.kind === "node" && this.selection.id === named.id)
          byId<HTMLInputElement>("ed-n-name").value = named.name ?? "";
        this.scheduleLiveResolve();
        return;
      }
      if (!el.dataset.point) return;
      const node = this.bundle.network.nodes.find((n) => n.id === Number(el.dataset.point));
      const value = editNumber(el.value);
      if (!node || value === undefined) {
        this.toast("warn", "Points", "Enter a coordinate in metres.");
        el.value = el.defaultValue;
        return;
      }
      const axis = Number(el.dataset.axis);
      if (value === node.position[axis]) { el.value = el.defaultValue; return; }
      try {
        moveAlongAxis(this.bundle.network, axis, new Map([[node.id, value]]));
      } catch (error) {
        el.value = inputNumber(node.position[axis], 3);
        this.toast("warn", "Points", error instanceof Error ? error.message : String(error));
        return;
      }
      if (this.pendingDesign?.field === el) this.clearDesignWarning();
      el.defaultValue = el.value = inputNumber(value, 3);
      if (this.selection?.kind === "node" && this.selection.id === node.id)
        byId<HTMLInputElement>("ed-n-" + "xyz"[axis]).value = String(value);
      this.scheduleLiveResolve();
    });
    supportsTable.addEventListener("change", (event) => this.editSupportCell(event.target as HTMLInputElement | HTMLSelectElement));
    const conditionsTable = byId<HTMLTableElement>("cases-table");
    conditionsTable.addEventListener("input", (event) => {
      const field = event.target as HTMLInputElement;
      if (field.dataset.cond && !field.readOnly && !this.pendingDesign) {
        this.suspendDesign(field);
        byId("governing-condition").textContent = "";
      }
    });
    // Returning to the original text can blur without a change event.
    conditionsTable.addEventListener("focusout", event => {
      const field = event.target as HTMLInputElement;
      if (field.dataset.cond) this.restoreDesignValue(field);
    });
    conditionsTable.addEventListener("change", (event) => {
      const el = event.target as HTMLInputElement;
      if (el.dataset.cond) this.editCondition(el);
    });
    conditionsTable.addEventListener("keydown", (event) => {
      const el = event.target as HTMLInputElement;
      if (!el.dataset.cond || el.readOnly) return;
      if (event.key === "Enter") el.blur();
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        el.value = el.defaultValue;
        el.blur();
      }
    });
    conditionsTable.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-remove-cond]");
      if (!button) return;
      const net = this.bundle.network;
      const [removed] = net.conditions.splice(Number(button.dataset.removeCond), 1);
      if (!removed) return;
      // A new operating condition may legitimately reuse this ID.
      if (net.stressData?.cases) delete net.stressData.cases[removed.id];
      this.toast("ok", "Condition removed", `${removed.name} and its load cases were removed.`);
      // Re-draw now: the rows are keyed by position, and a second click before the solve
      // returns must not hit the condition that moved into this row.
      this.renderCases();
      this.scheduleLiveResolve();
    });
    byId<HTMLButtonElement>("btn-add-condition").addEventListener("click", () => this.addCondition());
    byId<HTMLTableElement>("reactions-table").addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-goto-case]");
      if (button?.dataset.gotoCase) this.selectCase(button.dataset.gotoCase);
    });
    lineTable.addEventListener("change", (event) => {
      const el = event.target as HTMLInputElement | HTMLSelectElement;
      if (el.dataset.edit && el.dataset.edge) this.editLineCell(Number(el.dataset.edge), el.dataset.edit, el);
    });
    byId("inspector-body").addEventListener("click", (event) => {
      const caseRow = (event.target as Element).closest<HTMLTableRowElement>("tr[data-case-key]");
      if (caseRow?.dataset.caseKey) {
        if (this.solveState !== "solved" && this.solveState !== "preview") return;
        const key = caseRow.dataset.caseKey;
        const button = (event.target as Element).closest<HTMLButtonElement>("button");
        this.openCaseResult(key, button?.dataset.caseResult, !!button);
        return;
      }
      const row = (event.target as Element).closest<HTMLTableRowElement>("tr.clickable");
      if (row) this.selectTableRow(row);
    });

    // Hydraulics sub-pills
    document.querySelectorAll<HTMLButtonElement>("[data-htab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const htab = btn.dataset.htab as HydraulicsSubTab | undefined;
        if (htab === "nodes") this.setMode("head");
        else if (htab === "edges") this.setMode("velocity");
        else if (htab) this.switchHydraulicsTab(htab);
      });
    });

    for (const id of ["op-temp","op-press","op-install","op-corrosion"]) {
      const field = byId<HTMLInputElement>(id);
      field.addEventListener("input", () => this.editDesignValue(field));
      // Corrosion also supports the change-only path used by the workbench.
      if (id === "op-corrosion") field.addEventListener("change", () => {
        if (field.valueAsNumber / 1000 !== (this.bundle.network.stressData?.corrosionAllowanceM ?? 0)) this.editDesignValue(field);
      });
      field.addEventListener("blur", () => this.restoreDesignValue(field));
      field.addEventListener("keydown", event => {
        if (this.pendingDesign?.field === field && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.restoreDesignValue(field);
        }
      });
    }
    byId<HTMLButtonElement>("btn-solve").addEventListener("click", () => {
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
    document.querySelectorAll<HTMLButtonElement>("#add-pipe-form [data-dir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inputs = offsetIds.map(id => byId<HTMLInputElement>(id));
        const offsets = readOffsets(inputs.map(el => el.value));
        if (!offsets.delta) {
          byId(offsets.field).focus();
          return;
        }
        const dir = btn.dataset.dir!.split(",").map(Number);
        this.appendCursor = undefined;
        inputs.forEach((el, k) => el.value = String(dir[k] * offsets.length));
        inputs[dir.findIndex(v => v !== 0)].select();
        this.refreshAppendPreview();
      });
    });
    const append = byId<HTMLFormElement>("add-pipe-form");
    append.addEventListener("input", () => {
      this.appendCursor = undefined;
      this.refreshAppendPreview();
    });
    append.addEventListener("keydown", e => {
      if (e.key === "Enter" && e.repeat) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    for (const id of offsetIds) {
      const field = byId<HTMLInputElement>(id);
      field.addEventListener("focus", () => field.select());
    }
    byId("append-reuse").onclick = () => {
      const leg = this.appendCursor?.leg;
      if (!leg || this.appendCursor?.retry) return;
      this.appendCursor = undefined;
      offsetIds.forEach((id, i) => byId<HTMLInputElement>(id).value = leg.offsets[i]);
      this.refreshAppendPreview();
      byId<HTMLInputElement>("add-dx").select();
    };
    byId<HTMLSelectElement>("add-from-node").addEventListener("change", (e) =>
      this.setAppendFrom(Number((e.target as HTMLSelectElement).value)));
    byId<HTMLFormElement>("add-pipe-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleAddPipeLeg();
    });
    byId<HTMLFormElement>("add-obs-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleAddObstacle();
    });

    // Populate the disclosure from the current solve only while it is open.
    byId("report-preview").closest("details")?.addEventListener("toggle", () => this.renderReport());
    byId<HTMLButtonElement>("btn-dl-md-2").addEventListener("click", () => this.exportMarkdown());
    byId<HTMLButtonElement>("btn-dl-html-2").addEventListener("click", () => void this.exportHtml());
    byId<HTMLButtonElement>("btn-copy-md").addEventListener("click", () => {
      const md = this.reportMarkdown() ?? "";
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

    byId("checks-tool").addEventListener("input", () => {
      byId("checks-results").textContent = "Inputs changed. Re-run to refresh the checks and export.";
    });
    // Checks modal
    byId<HTMLButtonElement>("btn-rerun-checks").addEventListener("click", () => {
      void this.runOccasionalAndHydrotest();
    });

    // MCP modal
    byId<HTMLButtonElement>("btn-mcp-run").addEventListener("click", () => void this.runMcpCommand());
    byId<HTMLButtonElement>("btn-mcp-inject").addEventListener("click", () => this.injectCurrentNetworkIntoMcp());
    byId("mcp-input").addEventListener("input", () => this.clearConsoleResult());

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
    const command = e.ctrlKey || e.metaKey;
    // Keep browser reload/save/open from interrupting a session, even when
    // a dialog temporarily owns input and the app command must not run.
    if (e.key === "F5" || (command && ["s", "o", "k", "e", "f"].includes(e.key.toLowerCase()))) e.preventDefault();
    // The non-modal edit indicator leaves the fresh continuation field usable.
    // An edited field still owns its native text undo, as do all modal dialogs.
    const undoAppend = command && !e.shiftKey && !e.altKey && !e.isComposing && !e.repeat &&
      e.key.toLowerCase() === "z" && e.target === byId("add-dx") &&
      this.appendCursor && !this.appendCursor.retry && this.solveState === "solving";
    if (document.querySelector("#model-actions:popover-open, #workspace-menu:popover-open")) return;
    if (document.querySelector(undoAppend ? "dialog[open]:not(#edit-solve.grid-calculation)" : "dialog[open]")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !document.querySelector(".modal-backdrop:not([hidden])")) {
      e.preventDefault();
      byId("open-commands").click();
      return;
    }
    if (e.key === "Escape") {
      if (this.viewer.wavePicker) { this.viewer.wavePicker.cancelPick(); return; }
      if (this.viewer.move.active) { this.viewer.move.close(); return; }
      if (this.sideReview.open && !this.viewer.measure.active && !document.querySelector(".modal-backdrop:not([hidden])")) {
        this.sideReview.close();
        return;
      }
      if (this.viewer.measure.active) this.viewer.measure.setActive(false);
      this.setGroupPicking(false);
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
    if (command && (e.key === "o" || e.key === "O")) {
      e.preventDefault();
      click("btn-import");
      return;
    }
    if (command && (e.key === "e" || e.key === "E")) {
      e.preventDefault();
      click("btn-model-check");
      return;
    }
    if (command && (e.key === "f" || e.key === "F")) {
      e.preventDefault();
      if (!e.shiftKey && e.target !== byId("project-filter") && this.dockTab === "results"
        && this.resultGrid === "reports" && this.layout !== "drawing" && this.reportFind.open()) return;
      this.setDrawingFocus(false);
      this.setPanel("project", true);
      const filter = byId<HTMLInputElement>("project-filter");
      filter.focus();
      filter.select();
      return;
    }
    const t = e.target;
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement
      || (t instanceof HTMLElement && t.isContentEditable);
    if (typing && !(this.appendCursor && t === byId("add-dx") && command && !e.altKey &&
        !e.isComposing && ["z", "y"].includes(e.key.toLowerCase()))) return;
    // A fresh ΔX follows the just-added leg until the first edit.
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
    if ((this.viewer.wavePicker || this.viewer.move.active || this.viewer.measure.active || this.runs.active) && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      return;
    }
    const preset = (name: string) => document.querySelector<HTMLButtonElement>(`[data-preset="${name}"]`)?.click();
    const display = (key: string) => {
      const input = document.querySelector<HTMLInputElement>(`[data-display="${key}"]`);
      if (!input) return;
      input.checked = !input.checked;
      input.dispatchEvent(new Event("change"));
    };
    const actions: Record<string, () => void> = {
      r: () => this.viewer.resetView(),
      z: () => {
        if (!e.repeat && !document.fullscreenElement) this.setDrawingFocus(!this.drawingFocus);
      },
      f: () => this.viewer.zoomToSelection(),
      i: () => this.toggleIsolation(),
      m: () => click("btn-measure"),
      "1": () => preset("iso"),
      "2": () => preset("top"),
      "3": () => preset("front"),
      "4": () => preset("right"),
      "0": () => preset("fit"),
      v: () => {
        const solid = this.viewer.getDisplayOptions().style !== "centerline";
        document.querySelector<HTMLButtonElement>(`[data-render-style="${solid ? "centerline" : "solid"}"]`)?.click();
      },
      n: () => click("btn-toggle-labels"),
      l: () => display("dimensions"),
      s: () => display("supportTags"),
      d: () => click("btn-deformed"),
      a: () => {
        if (!byId("deform-controls").hidden) click("btn-deform-animate");
      },
      // Delete acts on the selection through the editor's own buttons, with their checks.
      Delete: () => click(this.selection?.kind === "edge" ? "btn-ed-del-edge" : "btn-ed-merge"),
      Backspace: () => click(this.selection?.kind === "edge" ? "btn-ed-del-edge" : "btn-ed-merge"),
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

  private bindInspectorResize() {
    const workspace = byId<HTMLElement>("workspace");
    const inspector = byId<HTMLElement>("inspector");
    const grip = byId<HTMLElement>("inspector-resize");
    const defaultHeight = () => Math.round(Math.max(175, Math.min(265, innerHeight * 0.235)));
    let height = defaultHeight();
    const setHeight = (value: number) => {
      const max = Math.max(DOCK_MIN_HEIGHT, Math.min(DOCK_MAX_HEIGHT, workspace.clientHeight - 300));
      height = Math.round(Math.min(max, Math.max(DOCK_MIN_HEIGHT, value)));
      workspace.style.setProperty("--dock-height", `${height}px`);
      grip.setAttribute("aria-valuemax", String(max));
      grip.setAttribute("aria-valuenow", String(height));
    };
    const save = () => {
      workspace.classList.add("custom-height");
      try { localStorage.setItem(DOCK_HEIGHT_KEY, String(height)); } catch { /* Storage may be disabled. */ }
    };
    try {
      const saved = Number(localStorage.getItem(DOCK_HEIGHT_KEY));
      if (Number.isFinite(saved) && saved > 0) { height = saved; workspace.classList.add("custom-height"); }
    } catch { /* Use the default height. */ }
    setHeight(height);
    window.addEventListener("resize", () => setHeight(height));

    let drag: { id: number; y: number; height: number } | undefined;
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      drag = { id: event.pointerId, y: event.clientY, height: inspector.getBoundingClientRect().height };
      setHeight(drag.height);
      grip.setPointerCapture(event.pointerId);
      workspace.classList.add("resizing-inspector", "custom-height");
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
      height = inspector.offsetHeight;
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
    return (value?: number) => {
      setHeight(value ?? defaultHeight());
      if (value !== undefined) save();
      else {
        workspace.classList.remove("custom-height");
        try { localStorage.removeItem(DOCK_HEIGHT_KEY); } catch { /* Storage disabled */ }
      }
    };
  }

  private setLayout(layout: "drawing" | "split" | "table"): void {
    this.sideReview.close();
    this.layout = layout;
    const collapsed = layout === "drawing";
    byId("workspace").dataset.layout = layout;
    byId("inspector-body").hidden = collapsed;
    byId("inspector-resize").hidden = layout !== "split";
    byId("btn-toggle-inspector").setAttribute("aria-expanded", String(!collapsed));
    for (const button of document.querySelectorAll<HTMLButtonElement>(".dock-layout button")) {
      button.setAttribute("aria-pressed", String(button.dataset.layout === layout));
    }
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
      if (file && !document.querySelector("dialog[open]:not(#import-solve,#reducer-review)")) void this.importFile(file);
    });
  }

  private openModal(id: string): void {
    byId<HTMLElement>(id).hidden = false;
  }

  private closeModal(id: string): void {
    byId<HTMLElement>(id).hidden = true;
  }

  private switchTab(tab: DockTab): void {
    this.viewer.move.close();
    this.sideReview.close();
    if (tab !== "tool" || this.viewer.pressurePlayback) this.viewer.clearMode();
    this.setDrawingFocus(false);
    if (this.layout === "drawing") this.setLayout("split");
    // Switch visible content before resetting scroll positions. Otherwise
    // scrolling forces layout of the entire outgoing input table.
    for (const id of DOCK_TABS) {
      const active = id === tab;
      const button = byId<HTMLButtonElement>(`tab-button-${id}`);
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      byId(`tab-${id}`).hidden = !active;
    }
    // Pipe stress keeps input and case output commands together while changing tables.
    const stage = byId("app").dataset.stage;
    if (stage !== "stress") {
      if (tab === "line" || tab === "supports") this.activateWorkspace("model");
      if (tab === "cases") this.activateWorkspace("analysis");
      if (tab === "results") this.activateWorkspace(this.resultGrid === "reports" && stage === "deliverables" ? "deliverables" : "results");
    }
    if (this.dockTab !== tab) {
      byId("inspector-body").scrollTop = 0;
      if (tab === "results") this.setMode(this.resultGrid === "hydraulics" ? "velocity" : this.resultGrid === "pumps" ? "model" : "stress");
    }
    if (tab !== "results") this.viewer.clearReportPoint();
    this.dockTab = tab;
    if (tab !== "tool") this.lastDataTab = tab;
    if (tab === "line") this.revealLineSelection();
    if (tab === "results" && this.resultGrid === "pumps") this.selectReviewPump();
    this.renderReviewContext();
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

  private switchResultGrid(grid: ResultGrid, openingTab = false): void {
    if (grid !== this.resultGrid) {
      this.returnRun = grid === "pumps" && this.dockTab === "results" && this.resultGrid === "stress"
        && this.selection?.kind === "edge" ? this.selection.id : undefined;
    }
    // Nozzle controls live in the inspector even when this pump is already selected.
    if (grid === "pumps" && !this.drawingFocus && innerWidth >= 1140) this.setPanel("properties", true);
    if (grid !== "reports") this.viewer.clearReportPoint();
    this.resultGrid = grid;
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-result-grid]")) {
      const active = button.dataset.resultGrid === grid;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    byId("stress-result-grid").hidden = grid !== "stress";
    byId("reports-result-grid").hidden = grid !== "reports";
    byId("hydraulics-result-grid").hidden = grid !== "hydraulics";
    byId("pump-result-grid").hidden = grid !== "pumps";
    byId("stress-context").hidden = grid !== "stress";
    byId("stress-verdict").hidden = grid !== "stress" || !byId("stress-verdict").textContent;
    if (!openingTab && this.dockTab === "results" && grid !== "reports" && byId("app").dataset.stage !== "stress") this.activateWorkspace("results");
    if (grid === "pumps") {
      if (this.selection?.kind === "edge" && this.bundle.evaluation.stress.pumpChecks?.some(p => p.edgeId === this.selection?.id)) {
        byId("pump-result-grid").dataset.pump = String(this.selection.id);
      }
      this.renderPumps();
    }
    byId("result-heading").textContent = grid === "hydraulics" ? "Hydraulic results" : grid === "pumps" ? "API 610 · Pump loads" : grid === "reports" ? "Reports" : "ASME B31.3 results";
    // When entering Results, switchTab applies both after hiding the outgoing
    // grid. An earlier scroll reset would force layout of that grid as well.
    if (!openingTab || this.dockTab === "results") {
      byId("inspector-body").scrollTop = 0;
      this.setMode(grid === "hydraulics" ? "velocity" : grid === "pumps" ? "model" : "stress");
    }
    if (grid === "reports") this.renderReports();
    if (grid === "pumps" && this.dockTab === "results") this.selectReviewPump();
    if (!openingTab) this.renderReviewContext();
  }

  private selectReviewPump(): void {
    if (!["solved", "preview"].includes(this.solveState)) return;
    const id = Number(byId("pump-result-grid").dataset.pump);
    if (!this.bundle.evaluation.stress.pumpChecks?.some(p => p.edgeId === id)) return;
    if (this.selection?.kind !== "edge" || this.selection.id !== id) this.handleSelect({kind: "edge", id});
    this.renderReviewContext();
  }

  private renderReviewContext(): void {
    this.viewer.showNozzle();
    const panel = byId("review-context");
    setReviewVisibility(panel, false);
    panel.replaceChildren();
    if (this.dockTab !== "results" || !["solved", "preview"].includes(this.solveState)) return;
    const { evaluation, network } = this.bundle;
    const selected = this.selection;
    const row = (k: string, v: string) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`;
    let title: string, body: string;
    let pumpId: number | undefined;
    if (this.resultGrid === "pumps") {
      const key = byId("pump-result-grid").dataset.pump;
      const pump = evaluation.stress.pumpChecks?.find(p => String(p.edgeId ?? p.label) === key);
      pumpId = pump?.edgeId;
      title = "API 610 · Pump review";
      body = pump ? row("Equipment", pump.label) + row("Condition", pump.conditionId ?? "—")
        + row("Governing", pumpCriterion(pump)) + row("Ratio / limit", (pump.ratio?.toFixed(3) ?? "—") + " / 1.000")
        + row("Check", pump.passed == null ? "Not evaluated" : !pump.passed ? "Fail" : evaluation.stress.ignoredBendNodes?.length ? "Incomplete (ignored bend)" : pump.requiresPurchaserApproval ? "Purchaser approval required" : "Pass")
        + (pump.cases?.length ? row("Load", (pump.cases[0].operating ? "OPE" : "SUS")+" · "+pump.cases[0].supportBasis) : "")
        : row("Checks", "None available");
    } else if (this.resultGrid === "hydraulics") {
      const hyd = evaluation.hydraulics;
      title = "Hydraulics · " + network.fluid.name;
      const e = selected?.kind === "edge" && hyd.edges.find(e => e.edgeId === selected.id);
      const n = selected?.kind === "node" && hyd.nodes.find(n => n.nodeId === selected.id);
      if (e) {
        body = row("Element", "E" + e.edgeId) + row("Flow", (e.flowM3S * 3600).toFixed(1) + " m³/h")
          + row("Velocity", e.velocityMS.toFixed(2) + " m/s");
        const head = (n?: number) => n == null ? "—" : n.toFixed(3) + " m";
        body += row("ΔH ref", head(e.headLossM));
        if (network.edges.find(edge => edge.id === e.edgeId)?.kind.kind === "pipe")
          body += row("Pipe loss", head(displayedPipeLosses(this.bundle)(e.edgeId)));
        const state = e.fluidState;
        if (state) {
          body += row("Local liquid", state.temperatureC.toFixed(2) + " °C")
            + row("Density", state.properties.densityKgM3.toFixed(3) + " kg/m³");
        }
        const dp = e.valve?.dpPa ?? e.isolationDpPa;
        if (dp !== undefined) body += row("Valve Δp", (dp / 1000).toFixed(2) + " kPa");
        const pump = hyd.pumps.find(point => point.edgeId === e.edgeId);
        if (pump?.closed) body += row("Pump", "Shut");
        else if (pump?.headGainM !== undefined) body += row("Developed head", pump.headGainM.toFixed(2) + " m");
      } else if (n) {
        body = row("Node", "N" + n.nodeId) + row("Head", n.totalHeadM.toFixed(2) + " m")
          + row("Pressure", this.units.fmt("pressure", n.pressurePa) + " " + this.units.label("pressure"))
          + row("Elevation (m)", (n.elevationM ?? network.nodes.find(v => v.id === n.nodeId)?.position[2])?.toFixed(2) ?? "—");
      } else {
        body = row("Max velocity", evaluation.maxVelocityMS.toFixed(2) + " m/s")
          + row("Inspect", "Select a pipe or node");
      }
    } else return;
    panel.innerHTML = `<h3>${escapeHtml(title)}</h3><dl>${body}</dl>`;
    if (pumpId != null) {
      const views = document.createElement("div");
      views.className = "pump-views";
      for (const view of ["Pump", "Drive", "Connections", "Full line"] as const) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = view;
        button.onclick = () => this.framePump(pumpId, view);
        views.append(button);
      }
      panel.append(views);
      const pump = evaluation.stress.pumpChecks?.find(p => p.edgeId === pumpId);
      if (pump?.shaftAxis && pump.nozzles?.length === 2 && selected?.kind === "edge" && selected.id === pumpId) {
        const tools = document.createElement("div");
        tools.className = "pump-vectors";
        const nozzle = pump.nozzles[this.nozzleIndex];
        const data = nozzle.applied;
        const moments = this.nozzleMode === "moment";
        const q = moments ? "moment" : "force";
        const values = moments ? [data?.mx,data?.my,data?.mz] : [data?.fx,data?.fy,data?.fz];
        const axes = this.nozzleMode === "axes";
        const u = this.units;
        tools.innerHTML = `<div><select aria-label="Pump nozzle"><option>Suction</option><option>Discharge</option></select>
          <select aria-label="Pump arrows"><option value="off">Arrows off</option><option value="axes">Local axes</option><option value="force">Forces</option><option value="moment">Moments</option></select></div>`;
        const [port, mode] = tools.querySelectorAll("select");
        port.selectedIndex = this.nozzleIndex;
        mode.value = this.nozzleMode;
        port.onchange = () => { this.nozzleIndex = port.selectedIndex; this.renderReviewContext(); };
        mode.onchange = () => { this.nozzleMode = mode.value as "off" | "axes" | "force" | "moment"; this.renderReviewContext(); };
        if (this.nozzleMode !== "off") {
          this.viewer.showNozzle(pumpId,this.nozzleIndex,this.nozzleMode);
          const labels = ["X","Y","Z"].map((a,i) => {
            const v = values[i];
            return `<span>${a} ${axes ? ["shaft","across","up"][i] : v == null ? "—" : u.fmt(q,v/1000)}</span>`;
          });
          tools.insertAdjacentHTML("beforeend",`<div>${labels.join("")}</div><small>${axes ? "Pump axes" : u.label(q) + " · directions only"} · ${escapeHtml(pump.conditionId ?? "—")}</small>`);
        }
        panel.append(tools);
      }
    }
    const run = this.returnRun;
    if (run != null && network.edges.some(e => e.id === run)) {
      const back = document.createElement("button");
      back.type = "button";
      back.textContent = `← Back to E${run} · Stress`;
      back.onclick = () => {
        this.showResults("stress");
        this.handleSelect({ kind: "edge", id: run }, true);
        this.viewer.focusEdge(run);
      };
      panel.append(back);
    }
    setReviewVisibility(panel, true);
  }

  private renderPumps(): void {
    if (this.resultGrid !== "pumps" || !["solved", "preview"].includes(this.solveState)) return;
    const bundle = this.bundle;
    renderPumpReview(byId("pump-result-grid"), bundle, this.units, id => this.framePump(id, "Connections"),
      () => openVerticalPump(downloadText),
      this.solveState === "solved" ? id => openVerticalModel(bundle, id, downloadText,
        () => this.solveState === "solved" && this.bundle === bundle) : undefined);
  }

  private fitPiping(): void {
    if (this.reference) this.viewer.setViewPreset("pipes");
    else this.viewer.resetView();
  }

  private framePump(id: number, view: "Pump" | "Drive" | "Connections" | "Full line"): void {
    if (this.selection?.kind !== "edge" || this.selection.id !== id) this.handleSelect({ kind: "edge", id }, true);
    this.setLayout("drawing");
    this.viewer.resize();
    if (view === "Full line") this.fitPiping();
    else if (view === "Drive") this.viewer.focusPumpBody(id);
    else if (view === "Connections") this.viewer.focusConnections(id);
    else this.viewer.focusEdge(id);
  }

  private showResults(grid: ResultGrid): void {
    this.switchResultGrid(grid, true);
    this.switchTab("results");
  }

  private openDockTool(tool: DockTool, title: string): void {
    this.viewer.clearMode();
    if (this.dockTool === "command" && tool !== "command" && byId("command-result").querySelector(".revision-comparison"))
      byId("command-result").replaceChildren();
    this.dockTool = tool;
    for (const section of byId("tab-tool").querySelectorAll<HTMLElement>(".dock-tool")) {
      section.hidden = section.id !== `${tool}-tool`;
    }
    byId("tool-tab-label").textContent = title;
    const tab = byId<HTMLButtonElement>("tab-button-tool");
    tab.hidden = false;
    this.switchTab("tool");
    byId("inspector-body").scrollTop = 0;
    if (tool === "add-pipe") {
      this.refreshAppendPreview();
      const origin = byId<HTMLSelectElement>("add-from-node");
      if (origin.value) byId<HTMLInputElement>("add-dx").select();
      else origin.focus();
    } else tab.focus();
  }

  private closeDockTool(restoreFocus = true): void {
    this.viewer.clearMode();
    if (this.dockTool === "command") byId("command-result").replaceChildren();
    this.dockTool = null;
    byId("tab-button-tool").hidden = true;
    if (this.dockTab !== "tool") return;
    this.switchTab(this.lastDataTab);
    if (restoreFocus) byId<HTMLButtonElement>(`tab-button-${this.lastDataTab}`).focus();
  }

  private reviewingHistory(): boolean {
    return this.dockTab === "tool" && this.dockTool === "command" && !!document.getElementById("edit-history");
  }

  private clearPreviousChecks(keepHistory = false): void {
    this.inputIssues = [];
    byId("checks-results").replaceChildren();
    byId("model-check-results").hidden = true;
    if (keepHistory && this.reviewingHistory()) return;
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

  private setMode(mode: ViewColorMode, syncTable = true): void {
    this.viewer.clearPressure();
    if (mode !== "stress" && this.band !== undefined) {
      this.band = undefined;
      this.viewer.setStressBand();
      this.renderStressTables();
    }
    this.mode = mode;
    if (syncTable && (mode === "velocity" || mode === "head")) this.switchHydraulicsTab(mode === "velocity" ? "edges" : "nodes");
    const hasResults = this.solveState === "solved" || this.solveState === "preview";
    // Model and input-property colours need no results.
    const needsResults = (m: string | undefined) => m !== "model" && m !== "property";
    const visibleMode = hasResults || !needsResults(mode) ? mode : "model";
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      const active = btn.dataset.mode === visibleMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
      btn.disabled = !hasResults && needsResults(btn.dataset.mode);
    });
    byId("color-property").hidden = visibleMode !== "property";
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
      txt.textContent = this.bundle.evaluation.unlinkedPreview ? "Unlinked results · Recalculate"
        : this.bundle.solvedBy ? "Saved calculation · Engine " + this.bundle.solvedBy.engine : "Engine offline · static results";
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
    // A click anywhere on the notice (other than its action) puts it away at once.
    el.title = "Click to dismiss";
    el.addEventListener("click", (event) => {
      if (!(event.target as HTMLElement).closest(".toast-action")) el.remove();
    });
    stack.appendChild(el);
    // Three at most: a burst of edits should not bury the view.
    while (stack.childElementCount > 3) stack.firstElementChild?.remove();
    window.setTimeout(() => {
      el.remove();
    }, action ? 12000 : 4200);
  }

  // ── Engine Actions ────────────────────────────────────────────────

  private async loadExample(name: string): Promise<void> {
    const revision = this.nextImport();
    try {
      const example = pressureExamples.find(sample=>sample.id===name);
      const braced = name === "industrial-station-braced";
      const proposed = braced || name === "industrial-station-seats";
      const isStation = proposed || name === "industrial-station";
      const res = isStation
        ? await engine.evaluateWireNetwork(station.network, { hydraulicOptions: { includeLossDetails: true } })
        : example ? await engine.evaluateWireNetwork(example.network)
        : name==="pump-to-vessel" || name==="loop-network" ? await engine.loadExample(name) : undefined;
      if (!res || revision !== this.importRevision) return;
      this.reportInfo = undefined;
      this.selection = null;
      this.renderedEditorKey = "";
      this.historyResetPending = true;
      this.loadBundle(res.bundle, false, res.solveMs);
      if (isStation) {
        this.applyCatalog(parseCatalog(JSON.stringify(stationCatalog), res.bundle.network));
        this.showStructure(proposed ? stationSeatOption(stationFrame, stationSeats) + (braced ? stationBraces : "") : stationFrame,
          braced ? "HX-201 · braced platform · review only" : proposed ? "HX-201 · proposed seats · review only" : "HX-201 · reference steel", "file");
        if (proposed && !braced) {
          this.studySource=snapshotNetwork(this.bundle.network);
          byId("station-studies").hidden=false;
        }
        this.viewer.setViewPreset("fit");
      }
      this.updateExampleSelection(name);
      if (example) {
        this.switchTab("issues");
        this.structuralReview.startWallExample(this.bundle.network, example);
      }
    } catch (err) {
      this.toast("fail", "Example Failed", err instanceof Error ? err.message : String(err));
    }
  }

  private async newModel(): Promise<void> {
    try {
      const created = await openNewModelDialog(this.bundle.network.version);
      if (!created) return;
      const res = await engine.evaluate(created.network);
      this.reportInfo = undefined;
      this.selection = null;
      this.renderedEditorKey = "";
      this.updateExampleSelection();
      this.historyResetPending = true;
      this.loadBundle(res.bundle, false, res.solveMs);
      if (created.placeSupports) {
        const placed = await engine.placeSupports(this.bundle.network);
        // The supports belong to the line as created: one history step, not an undoable edit.
        this.historyResetPending = true;
        this.loadBundle(placed.bundle, true, placed.solveMs);
      }
      // Appending continues from the end of the new line.
      const end = created.network.nodes[created.network.nodes.length - 1];
      this.setAppendFrom(end.id);
      const { edges, nodes } = this.bundle.network;
      const supports = nodes.filter((n) => n.support.kind !== "free").length;
      this.toast("ok", "Line created", `${edges.length} run${edges.length === 1 ? "" : "s"} · ${supports} support${supports === 1 ? "" : "s"}. Continue with Pipe (append), or edit any run in Properties.`);
      this.setPanel("properties", window.innerWidth >= 1140);
    } catch (err) {
      this.toast("fail", "New line", err instanceof Error ? err.message : String(err));
    }
  }

  private updateExampleSelection(name?: string): void {
    let label = "Examples";
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-example]")) {
      const active = button.dataset.example === name;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      if (active) label = button.querySelector("b")?.textContent || button.textContent?.trim() || label;
    }
    byId("example-summary").title = name ? `Built-in examples · ${label}` : "Built-in examples";
  }

  private importRevision = 0;

  private importController?: AbortController;

  private nextImport(): number {
    this.importController?.abort();
    document.querySelector<HTMLDialogElement>("#reducer-review[open]")?.close("cancel");
    return ++this.importRevision;
  }

  private async importFile(file: File): Promise<void> {
    const revision = this.nextImport();
    const controller = this.importController = new AbortController();
    try {
      await this.importContent(file, controller.signal);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof Error && err.message === recordMismatch && engine.mode !== "wasm") {
        const dialog = byId<HTMLDialogElement>("calculation-mismatch");
        byId("mismatch-file").textContent = file.name;
        dialog.showModal();
      } else this.toast("fail", "Import Error", err instanceof Error ? err.message : String(err));
    } finally {
      if (revision === this.importRevision) this.importController = undefined;
    }
  }

  private async importContent(file: File, signal: AbortSignal): Promise<void> {
    const name = file.name;
    const preview = engine.mode !== "wasm";
    let res = await importProject(file, preview, signal);
    if (!res || signal.aborted) return;
    if (res.reducerCandidates?.length) {
      const reducerElements = await reviewReducers(res.reducerCandidates);
      if (!reducerElements || signal.aborted) return;
      if (reducerElements.length) res = await importProject(file, preview, signal, reducerElements);
      if (!res || signal.aborted) return;
    }
    this.reportInfo = res.reportInfo;
    this.selection = null;
    this.renderedEditorKey = "";
    this.updateExampleSelection();
    this.historyResetPending = true;
    this.loadBundle(res.bundle, false, res.solveError ? 0 : res.solveMs, false, res.solveError);
    if (preview && res.bundle.solvedBy) this.previewSource = file;
    if (this.stressDraft || res.bundle.teeConditionId) {
      this.switchTab("issues");
      return;
    }
    if (res.solveError) {
      if (res.format === "pcf") this.switchTab("issues");
      this.toast("warn", "Geometry only · no coupled results", "Open Issues to review the solve error and import assumptions.");
      return;
    }
    const detail = `${name} (${res.bundle.network.edges.length} segs · ${Math.round(res.solveMs)} ms)`;
    const xml = /\.xml$/i.test(name) || res.xml;
    const title = `Imported ${res.format === "cii" && xml ? "CAESAR II XML" : res.format.toUpperCase()}`;
    const n = res.bundle.importWarnings?.length ?? res.warnings.length;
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
        if (edit.pressureBarGauge !== condition.pressurePa / 1e5) condition.pressurePa = edit.pressureBarGauge * 1e5;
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

  private pendingDesign?: { field:HTMLInputElement; solved:boolean };

  private designText(field: HTMLInputElement): string {
    const net = this.bundle.network;
    const first = net.conditions[0];
    switch (field.id) {
      case "op-temp": return first ? String(first.temperatureC) : "";
      case "op-press": return first ? String(first.pressurePa / 1e5) : "";
      case "op-install": return String(net.installTemperatureC);
      default: return String((net.stressData?.corrosionAllowanceM ?? 0) * 1000);
    }
  }

  private clearDesignWarning(): void {
    this.pendingDesign?.field.removeAttribute("aria-invalid");
    this.pendingDesign?.field.removeAttribute("aria-describedby");
    this.pendingDesign = undefined;
    byId("design-error").hidden = true;
  }

  private suspendDesign(field: HTMLInputElement): void {
    const solved = this.pendingDesign?.solved ?? this.solveState === "solved";
    this.cancelPendingSolve();
    this.pendingDesign = {field, solved};
    this.setSolveState("ready");
  }

  private restoreDesignValue(field: HTMLInputElement): void {
    const previous = this.pendingDesign;
    if (previous?.field !== field) return;
    field.value = field.matches("#cases-table input, #points-table input, #line-table input, #supports-table input") ? field.defaultValue : this.designText(field);
    this.clearDesignWarning();
    // No model edit took place. Avoid an expensive solve if the previous
    // results still describe this exact revision.
    if (previous.solved && this.history.current?.snapshot === snapshotNetwork(this.bundle.network)) {
      this.setSolveState("solved");
      this.renderReport();
      this.renderCases();
      this.renderReports();
    } else {
      this.scheduleLiveResolve();
    }
  }

  private editDesignValue(field: HTMLInputElement): void {
    if (field.readOnly) return;
    const net = this.bundle.network;
    const value = field.valueAsNumber;
    const pressure = field.id === "op-press";
    const allowance = field.id === "op-corrosion";
    const valid = pressure ? validGaugePressure(value)
      : allowance ? Number.isFinite(value) && (value === 0 || value / 1000 > 0)
      : validTemperature(value);
    if (!valid) {
      this.suspendDesign(field);
      field.setAttribute("aria-invalid","true");
      field.setAttribute("aria-describedby","design-error");
      const message = byId("design-error");
      const expected = pressure ? pressurePrompt : allowance ? "Enter 0 mm or more." : temperaturePrompt;
      const previous = this.designText(field);
      const unit = pressure ? " bar g" : allowance ? " mm" : " °C";
      message.textContent = expected + " Press Esc or leave the field to restore " + (previous ? previous + unit : "the previous value") + ".";
      message.hidden = false;
      this.renderCases();
      return;
    }
    this.clearDesignWarning();
    // Preserve every other field at its original precision and unit.
    if (allowance) {
      if (value > 0) (net.stressData ??= {}).corrosionAllowanceM = value / 1000;
      else if (net.stressData) delete net.stressData.corrosionAllowanceM;
    } else if (field.id === "op-install") {
      net.installTemperatureC = value;
    } else {
      if (!net.conditions.length) net.conditions.push({
        id:"OPE1", name:"Operating", temperatureC:150, pressurePa:1_500_000, cycles:7000,
      });
      if (pressure) net.conditions[0].pressurePa = value * 1e5;
      else net.conditions[0].temperatureC = value;
    }
    this.scheduleLiveResolve();
    this.renderCases();
  }

  private openWorksheet(kind: "nodes" | "pipes", entry?: ElementEntry): void {
    if (engine.mode !== "wasm") return this.toast("warn","Worksheet","Open with the live engine to edit this model.");
    const network = this.bundle.network;
    const snapshot = snapshotNetwork(network);
    const revision = this.history.current;
    const state = this.solveState;
    const format = revision?.notes.importFormat;
    // Only inputs already accepted by the importer have a reproducible
    // geometry revision. A failed inline edit must never become that baseline.
    const geometry = state === "failed" && revision?.state === "geometry" && revision.snapshot === snapshot &&
      format === this.bundle.importFormat && (format === "cii" || format === "pcf" || format === "stress") ? format : undefined;
    if (state !== "solved" && !geometry) {
      const reason = state === "failed" ? "Correct the rejected edit or undo it before opening a worksheet."
        : "Finish the current edit and calculation before opening a worksheet.";
      return this.toast("warn", "Worksheet", reason);
    }
    const current = () => network === this.bundle.network && this.history.current === revision &&
      this.solveState === state && snapshotNetwork(network) === snapshot;
    let returnNetwork = network;
    const apply = async (next: PipingNetwork) => {
      const result = await solveWorksheet(next, geometry);
      if (!result) return false;
      if (!current()) throw Error("Model changed. Reopen the worksheet.");
      const { bundle, solveMs, solveError } = result;
      if (solveError !== undefined) {
        if (typeof solveError !== "string" || !solveError.trim() || bundle.solvedBy)
          throw Error("Inconsistent worksheet result. The current inputs are unchanged.");
        if (!geometry || bundle.importFormat !== geometry) throw Error(solveError);
      } else if (!bundle.solvedBy) throw Error("Missing calculation record. The current inputs are unchanged.");
      this.renderedEditorKey = "";
      this.loadBundle(bundle, true, solveError ? 0 : solveMs, true, solveError);
      returnNetwork = bundle.network;
      if (solveError) this.toast("warn", "Geometry updated · no results", solveError);
      return true;
    };
    try {
      if (kind === "nodes") {
        const store = revision?.snapshot === snapshot && !this.autosavePaused &&
          (this.historyStorage === "saved" || this.historyStorage === "limited")
          ? draftStore(draftKey(this.history.journal), snapshot) : undefined;
        // Keep the element selected. Selecting the node would also change
        // the starting node, diameter and schedule of the next drawn pipe.
        if (entry) this.handleSelect({kind:"edge", id:entry.edge.id});
        const dialog = nodeSheet(network, current, apply, store, !!geometry, entry);
        if (entry) dialog.addEventListener("close", () => {
          if (this.bundle.network !== returnNetwork || this.dockTab !== "line" ||
              this.selection?.kind !== "edge" || this.selection.id !== entry.edge.id) return;
          const row = byId("line-table").querySelector('tr[data-select-edge="' + entry.edge.id + '"]');
          if (!row || row.closest("[hidden]") ||
              (document.activeElement !== document.body && !row.contains(document.activeElement))) return;
          this.runEditors?.prepare(entry.edge.id);
          row.querySelector<HTMLButtonElement>('[data-end="' + entry.end + '"][data-node="' +
            entry.edge[entry.end] + '"]')?.focus();
        }, {once:true});
      } else {
        pipeSheet(network, current, apply, {
          geometryOnly: !!geometry, revision: this.reportInfo?.revision, warnings: this.bundle.importWarnings,
          selected: this.runs.selectedIds,
          isolate: (ids, name) => {
            this.goToWorkspace("model");
            this.handleSelect(null);
            this.setLayout("drawing");
            this.viewer.resize();
            this.toggleIsolation(ids, "Line " + name);
          },
          historyLabel: revision?.snapshot === snapshot
            ? (geometry ? "Geometry only · " : "") + revision.label : "Unrecorded state",
        });
      }
    } catch (error) { this.toast("warn", "Worksheet", String(error)); }
  }

  private calculation?: AbortController;
  private cancelPendingSolve(): void {
    if (this.consoleGeneration && !byId("mcp-modal").hidden) this.clearConsoleResult();
    this.calculation?.abort();
    this.calculation = undefined;
    this.solveGeneration++;
    if (this.solveTimer !== null) window.clearTimeout(this.solveTimer);
    this.solveTimer = null;
  }

  private scheduleLiveResolve(): void {
    this.cancelPendingSolve();
    this.clearPreviousChecks();
    this.setSolveState("ready");
    this.syncHistoryButtons();
    const recalculate = () => {
      if (this.importController) {
        // A successful replacement cancels this timer. A cancelled import
        // must still leave the original edit eligible for calculation.
        this.solveTimer = window.setTimeout(recalculate, 220);
        return;
      }
      this.solveTimer = null;
      void this.resolveCurrentNetwork(true);
    };
    this.solveTimer = window.setTimeout(recalculate, 220);
  }

  private async resolveCurrentNetwork(preserveCamera: boolean, showResults = false): Promise<void> {
    if (this.pendingDesign) return;
    this.cancelPendingSolve();
    const generation = this.solveGeneration;
    const stale = () => generation !== this.solveGeneration;
    // A user can open the journal during the live edit debounce. It still
    // describes the current unsolved input, including a rejected edit.
    this.clearPreviousChecks(!showResults);
    this.setSolveState("solving");
    let applying = false;
    try {
      const net = this.bundle.network;
      const format = this.stressDraft ? "stress" : undefined;
      const controller = this.calculation = new AbortController();
      const res = largeModel(net) && engine.mode === "wasm"
        ? await solveStoredInputs("edit",net,format,controller.signal)
        : await engine.evaluateStored(net,format,true);
      if (stale()) return;
      if (!res) {
        this.setSolveState("ready");
        this.syncHistoryButtons();
        return;
      }
      // Read the active panel at completion. A user who moved to another
      // tab during the solve should stay there.
      const refreshHistory = !showResults && this.reviewingHistory();
      applying = true;
      const restore = this.restoreGridFocus();
      const appended = this.appendedLegs.get(net);
      const previous = this.history.current;
      this.loadBundle(res.bundle, preserveCamera, res.solveError ? 0 : res.solveMs, undefined, res.solveError);
      if (appended && this.history.current && previous !== this.history.current)
        this.appendedLegs.set(this.history.current, appended);
      if (!showResults) restore();
      if (refreshHistory) byId("btn-history").click();
      if (showResults && !res.solveError) this.showResults("stress");
    } catch (err) {
      if (!applying && stale()) return;
      const message = err instanceof Error ? err.message : String(err);
      this.validateCatalog(this.bundle.network);
      this.viewer.setBundle(this.bundle, true, false);
      this.syncIsolation();
      this.clearance.reset(this.bundle.network);
      const restore = this.restoreGridFocus();
      this.renderInputGrids();
      restore();
      this.renderStatusCounts();
      this.renderQuickSelectAndAddForm();
      this.renderSelectedEditor(true);
      this.syncTableSelection();
      if (this.stressDraft) this.stressDraft = "invalid";
      this.setSolveState("failed", message);
      this.syncHistoryButtons();
      this.toast("fail", "Solve Failed", message, this.history.current ? { label: "Undo the edit", run: () => this.stepHistory(-1) } : undefined);
    }
  }

  private sizingCurrent(network: PipingNetwork, snapshot: string, generation: number): boolean {
    if (this.bundle.network === network && generation === this.solveGeneration &&
        snapshotNetwork(network) === snapshot && !this.pendingDesign && !this.importController) return true;
    this.toast("warn", "Sizing proposal discarded", "Review the current inputs before sizing the line.");
    return false;
  }

  private async runOptimizeDn(): Promise<void> {
    try {
      const network = this.bundle.network;
      const before = snapshotNetwork(network);
      const generation = this.solveGeneration;
      const res = await engine.optimizeDiameters(network);
      if (!this.sizingCurrent(network, before, generation)) return;
      const summary = `${res.summary} (${res.trials} trials · ${Math.round(res.solveMs)} ms)`;
      const geometry = ignoredBendReview(res.bundle.evaluation.stress.ignoredBendNodes);
      if (!res.improved || geometry) {
        this.toast("warn", "Diameters unchanged", geometry || summary);
        return;
      }
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      this.toast(res.bundle.evaluation.designVerdict === "pass" ? "ok" : "warn", "Optimize DN", summary);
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
          ? `Added ${res.addedSupports} intermediate support${res.addedSupports === 1 ? "" : "s"} at the suggested spans of ASME B31.1 Table 121.5-1 (rests beside elbows go on the straight pipe).`
          : "Every span is already within the suggested spacing of ASME B31.1 Table 121.5-1.",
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
        res.bundle.evaluation.overallPass ? "ok" : "warn",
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
    // One run at a time: two would share the same preview dialog.
    const button = byId<HTMLButtonElement>("btn-exact-supports");
    if (button.disabled) return;
    button.disabled = true;
    this.toast("ok", "Exact Supports", "Branch and bound on the sustained model…");
    try {
      const network = structuredClone(this.bundle.network);
      // Solved again: an edit may still be waiting for its live solve.
      const current = (await engine.evaluate(network)).bundle;
      const passedBefore = current.evaluation.overallPass;
      const res = await engine.optimizeSupportsExact(network);
      if (!(await this.confirmSupportLayout(previewSupports(current, res.bundle)))) {
        this.toast("ok", "Exact Supports", "The current supports were kept.");
        return;
      }
      // By content: the pending live solve replaces the network object without changing the line.
      const now = JSON.stringify(this.bundle.network);
      if (now !== JSON.stringify(network) && now !== JSON.stringify(current.network)) {
        this.toast("warn", "Exact Supports", "The line changed while the layout was reviewed; run it again.");
        return;
      }
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      const proof = res.optimal ? "proven optimal" : "best found (gap open)";
      const { feasible, stress, overallPass } = res.bundle.evaluation;
      const pending = stress.unverifiedSifNodes;
      // The optimizer minimizes cost against the sustained stress only; spans, deflection and the
      // other load cases are checked afterwards. When that check fails, say so and offer the way back.
      const verdict = this.rangeReviewOnly ? "requires independent operating range verification"
        : !feasible && res.bundle.evaluation.designVerdict === "incomplete" ? designSummary(res.bundle.evaluation).text : feasible
        ? pending.length ? `review required: ${sifReview(pending).slice(0, -1)}` : "passes the full evaluation"
        : `fails the full evaluation (see Issues): the optimizer weighs sustained stress only, not spans or the other cases${passedBefore ? "; the line passed before, Undo restores it" : ""}`;
      this.toast(
        overallPass ? "ok" : "warn",
        "Exact Supports",
        `${res.supported.length} of ${res.candidates.length} candidate rests · $${Math.round(res.supportCostUsd)} · ${proof} in ${res.nodesExplored} nodes · ` +
          `sustained SL ${(res.predictedMaxSlRatio * 100).toFixed(0)} % of the limit · ${verdict}.`,
        overallPass ? undefined : { label: "Undo", run: () => this.stepHistory(-1) },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The optimizer chooses among points already on the line; say how to give it some.
      if (/no candidate node/i.test(message)) {
        this.toast("warn", "Exact Supports", "It chooses rests among the free points on straight runs, and this line has none. Run Place supports first, or split runs (At … → Split here) to add candidate points.");
      } else {
        this.toast("fail", "Exact Supports", message);
      }
    } finally {
      button.disabled = false;
    }
  }

  /** Shows what a proposed support layout changes; resolves to whether to apply it. */
  private confirmSupportLayout(p: SupportPreview): Promise<boolean> {
    const points = (ids: number[]) => ids.map((id) => {
      const name = this.bundle.network.nodes.find((n) => n.id === id)?.name;
      return escapeHtml(name ? `${id} (${name})` : String(id));
    }).join(", ");
    const moves = ([["Added at", p.added], ["Removed from", p.removed], ["Changed at", p.changed]] as const)
      .filter(([, ids]) => ids.length)
      .map(([label, ids]) => `<li>${label} ${points(ids)}</li>`)
      .join("");
    const failures = p.newFailures.map((i) => `<li>${escapeHtml(i.message)}</li>`).join("");
    byId<HTMLElement>("support-preview-body").innerHTML = `
      ${moves ? `<ul class="preview-moves">${moves}</ul>` : "<p>The proposed layout is the current one.</p>"}
      <table class="data-table" id="support-preview-table">
        <thead><tr><th>Check</th><th class="num">Current</th><th class="num">Proposed</th></tr></thead>
        <tbody>${p.rows.map((r) => `<tr${r.worse ? ' class="row-fail"' : ""}><td>${escapeHtml(r.label)}</td>
          <td class="num">${escapeHtml(r.before)}</td><td class="num">${escapeHtml(r.after)}${r.worse ? ' <span class="text-fail">worse</span>' : ""}</td></tr>`).join("")}</tbody>
      </table>
      ${failures ? `<p><strong>New failures</strong></p><ul class="preview-failures">${failures}</ul>` : "<p>No new failures.</p>"}
      ${p.resolvedFailures ? `<p>${p.resolvedFailures} current failure${p.resolvedFailures === 1 ? "" : "s"} resolved.</p>` : ""}
      <p class="empty-hint">The optimizer minimizes support cost within the linear sustained stress limit. The other checks are only evaluated afterwards.</p>`;
    const dialog = byId<HTMLDialogElement>("support-preview-dialog");
    return new Promise((resolve) => {
      let apply = false;
      dialog.addEventListener("close", () => resolve(apply), { once: true });
      byId<HTMLButtonElement>("support-preview-cancel").onclick = () => dialog.close();
      byId<HTMLFormElement>("support-preview-form").onsubmit = (e) => {
        e.preventDefault();
        apply = true;
        dialog.close();
      };
      dialog.showModal();
    });
  }

  private async runAddExpansionLoop(edgeId: number, side: Vec3): Promise<void> {
    try {
      const network = this.bundle.network;
      const before = snapshotNetwork(network);
      const generation = this.solveGeneration;
      const res = await engine.sizeExpansionLoop(network, edgeId, side);
      if (!this.sizingCurrent(network, before, generation)) return;
      if (!res.improved) {
        this.toast("warn", "Line unchanged", res.summary);
        return;
      }
      const next = res.bundle.network;
      if (next.nodes.length !== network.nodes.length + 4 || next.edges.length !== network.edges.length + 4) {
        throw Error("The returned model does not contain the expected five-leg loop.");
      }
      if (res.bundle.evaluation.stress.ignoredBendNodes?.length) {
        this.toast("warn", "Line unchanged", ignoredBendReview(res.bundle.evaluation.stress.ignoredBendNodes));
        return;
      }
      this.selection = null;
      this.renderedEditorKey = "";
      this.loadBundle(res.bundle, true, res.solveMs);
      const pass = res.bundle.evaluation.designVerdict === "pass";
      this.toast(pass ? "ok" : "warn", "U-Loop Added" + (pass ? "" : " · Review required"),
        `${res.summary} (${Math.round(res.solveMs)} ms)`);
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
      this.loadBundle(res.bundle, false, res.solveMs, false);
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

    const pending = outEl.firstChild;
    const network = this.bundle.network;
    const snapshot = snapshotNetwork(network);
    const current = () => this.bundle.network === network && snapshotNetwork(network) === snapshot;
    if ([...document.querySelectorAll<HTMLInputElement>("#checks-tool input")].some(el => el.validity.badInput)) {
      outEl.textContent = "Check the acceleration and test pressure inputs.";
      return;
    }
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
      if (outEl.firstChild !== pending || !current()) return;
      const traces = [
        traceOccasional(occ.result, { accelerationG:[gx,gy,gz], conditionIndex:0 }),
        traceHydrotest(hydro.result, { testPressurePa:hydroPa }),
      ];
      outEl.innerHTML = `<div class="load-evidence">
        <button type="button" class="btn" id="export-load-trace">Trace JSON</button>
        ${traces.map(t=>renderLoadTrace(t)).join("")}</div>
        ${this.renderOccasionalCard(occ.result, occ.solveMs)}${this.renderHydrotestCard(hydro.result, hydro.solveMs)}`;
      const save = byId<HTMLButtonElement>("export-load-trace");
      save.onclick = async () => {
        const hash = await fingerprint(snapshot);
        if (outEl.contains(save) && current())
          downloadText("load-trace.json",loadTraceJson(traces,engine.version,hash,this.bundle.evaluation.stress.unverifiedSifNodes,
            this.bundle.evaluation.stress.ignoredBendNodes),"application/json");
      };
      this.upsertOccasional({ source: "checks-seismic", kind: "U", title: occ.result.caseName, result: occ.result });
      this.hydroResult = hydro.result;
      this.rebuildCases();
    } catch (err) {
      if (outEl.firstChild !== pending || !current()) return;
      outEl.innerHTML = `<div class="issue-row fail">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    }
  }

  private occasionalBadge(r: OccasionalStressResult): string {
    return r.verified === false && r.governingRatio <= 1
      ? `<span class="verdict-badge incomplete" title="Unverified load case. See the solver warnings.">INCOMPLETE</span>`
      : this.stressBadge(r.passed);
  }

  private get hasPressureChanges(): boolean {
    return this.bundle.evaluation.stress.conditionRanges?.some(r => r.edges.some(e => e.pressureChange)) ?? false;
  }

  private get rangeReviewOnly(): boolean {
    const evaluation = this.bundle.evaluation;
    return !evaluation.evidenceIncomplete && !evaluation.feasible && evaluation.designVerdict === "incomplete"
      && !!evaluation.issues?.some(i => i.source === "range" && i.severity === "fail");
  }

  private stressBadge(passed: boolean): string {
    const pending = this.bundle.evaluation.stress.unverifiedSifNodes;
    const verdict = stressVerdict(passed, pending);
    return `<span class="verdict-badge ${verdict.toLowerCase()}" title="${sifReview(pending)}">${verdict}</span>`;
  }

  private stressDot(edgeId: number, passed: boolean): string {
    const edge = this.bundle.network.edges.find(e => e.id === edgeId);
    const pending = this.bundle.evaluation.stress.unverifiedSifNodes;
    const review = edge && sifReview([edge.from, edge.to].filter(id => pending.includes(id)));
    return `<span class="status-dot-sm ${!passed ? "fail" : review ? "warn" : "ok"}" title="${review ?? ""}"></span>`;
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
            <td class="center">${r.verified === false && e.ratio <= 1
              ? '<span class="status-dot-sm warn" title="Unverified load case"></span>'
              : this.stressDot(e.edgeId, e.passed)}</td>
          </tr>`,
      )
      .join("");

    return `
      <div class="check-card">
        <div class="check-card-head">
          <h3>Occasional — ${escapeHtml(r.caseName)}</h3>
          ${this.occasionalBadge(r)}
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
    const review = hydrotestReview(r);
    const label = (passed: boolean | null) => passed === null ? "Review" : passed ? "Pass" : "Fail";
    const origin = r.recommendedPressureUsed === true ? "solver recommendation"
      : r.recommendedPressureUsed === false ? "entered pressure" : "pressure source unreported";
    const rows = r.edges
      .slice().sort((a,b) => b.governingRatio - a.governingRatio).slice(0, 8)
      .map(
        (e) => {
          const row = review.byEdge.get(e.edgeId)!;
          return `
          <tr>
            <td>E${e.edgeId}</td>
            <td class="num">${(e.slRatio * 100).toFixed(1)}% · ${label(row.sl)}</td>
            <td class="num">${(e.hoopRatio * 100).toFixed(1)}% · ${label(row.hoop)}</td>
            <td class="num">${(e.governingRatio * 100).toFixed(1)}%</td>
            <td class="center">${row.verdict}</td>
          </tr>`;
        },
      )
      .join("");

    return `
      <div class="check-card" data-check="hydrotest">
        <div class="check-card-head">
          <h3>Hydrostatic Leak Test</h3>
          <span class="verdict-badge ${review.verdict.toLowerCase()}">${review.verdict}</span>
        </div>
        ${review.reason ? `<p class="issue-row warn">${escapeHtml(review.reason)}</p>` : ""}
        <div class="kv-grid">
          <div class="kv-item"><span>Test Pressure</span><strong>${(r.testPressurePa / 1e5).toFixed(2)} bar g</strong></div>
          <div class="kv-item"><span>Governing Ratio</span><strong>${(r.governingRatio * 100).toFixed(1)}% · ${ms.toFixed(1)} ms</strong></div>
          <div class="kv-item"><span>Max S<sub>L</sub> / Hoop</span><strong>${(r.maxSlRatio * 100).toFixed(1)}% / ${(r.maxHoopRatio * 100).toFixed(1)}%</strong></div>
          <div class="kv-item"><span>Max Disp.</span><strong>${(r.maxDisplacementM * 1000).toFixed(2)} mm</strong></div>
        </div>
        ${r.edges.length > 8 ? `<p class="empty-hint">Highest 8 of ${r.edges.length} runs. See the load trace for all checks.</p>` : ""}
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Edge</th><th class="num">S<sub>L</sub>%</th><th class="num">Hoop%</th><th class="num">Gov%</th><th class="center">Check</th></tr></thead>
            <tbody>${rows || `<tr><td colspan="5" class="empty-hint">No edge data</td></tr>`}</tbody>
          </table>
        </div>
        <div class="provenance-note">Water-filled test · ${origin}. Confirm the required pressure separately.</div>
      </div>
    `;
  }

  // ── Docked commands ───────────────────────────────────────────────

  private openReviewPanel(title: string, panel: HTMLElement): void {
    byId("command-result").replaceChildren(panel);
    byId("command-actions").hidden = true;
    byId("command-title").textContent = title;
    this.openDockTool("command", title);
  }

  private openCommandTool(command: NetworkCommand, cut?: FlangeCut): void {
    const network = this.bundle.network;
    const commandSnapshot = snapshotNetwork(network);
    const out = byId<HTMLElement>("command-result");
    const actions = byId<HTMLElement>("command-actions");
    const downloadButton = byId<HTMLButtonElement>("command-download");
    const applyButton = byId<HTMLButtonElement>("command-apply");
    const form = document.createElement("form");
    form.className = "command-inputs";
    const readInputs = commandInputs(command, network, form, this.selection?.kind === "edge" ? this.selection.id : undefined,
      this.selection?.kind === "node" ? this.selection.id : undefined);
    if (cut && command==="checkFlangeDesign") {
      const location = form.querySelector<HTMLSelectElement>("select")!;
      location.value = cut.edgeId + ":" + cut.nodeId;
      if (!location.value) throw new Error("The selected flange cut is no longer available.");
      // Example dimensions in the standalone calculator are unrelated to a selected pipe.
      form.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach(input => { input.value = ""; });
      const note = document.createElement("p");
      note.className = "review-caution";
      note.textContent = "Only the load source is linked. Enter the actual flange, bolting, gasket and allowable data. The register does not supply Appendix 2 dimensions.";
      form.prepend(note);
    }
    // The isometric's title block carries the report's (Export ▸ Title block…).
    const readRequest: typeof readInputs = command === "renderIsometricSvg"
      ? () => ({ ...readInputs(), options: isometricSheetOptions(this.reportInfo, this.bundle.network.name) }) as ReturnType<typeof readInputs>
      : readInputs;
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
    runButton.textContent = command === "evaluateExpansionJoints" ? "Calculate thrust" : "Run";
    let revision = 0;
    const usesModes = command === "solveModal" || command === "solveResponseSpectrum" || command === "solveCirsocResponseSpectrum";
    if (usesModes || command === "evaluateExpansionJoints") form.addEventListener("input", () => {
      if (usesModes) this.viewer.clearMode();
      revision++;
      clearActions();
      results.replaceChildren();
    });
    const run = async () => {
      const start = revision;
      this.viewer.clearMode();
      clearActions();
      runButton.disabled = true;
      results.textContent = "Running solver…";
      try {
        const request = readRequest();
        // Declared vessel nozzles have no place in the model; the viewer draws them while this model is open.
        if (request.command === "checkVesselNozzles") this.viewer.setVesselNozzles(request.nozzles);
        const omittedBoxes = command === "exportPcf" || command === "exportCii" ? network.obstacles.map(b=>b.id) : [];
        const data = await engine.runNetworkCommand(network, request);
        if (results.parentElement !== out || start !== revision) return;
        this.recordOccasional(command, data);
        const { download, updatedNetwork } = renderCommandResult(command, data, results, omittedBoxes, network.edges.some(e => !!e.lineSpec) || !!network.plantEquipment?.length || !!network.pipingClasses?.length || !!network.linePlans?.length);
        if (request.command === "evaluateExpansionJoints") {
          const note = document.createElement("p");
          note.className = "result-summary";
          note.textContent = "E" + request.specs[0].id + " · " + request.caseId + " · Nominal pressure × effective area";
          results.prepend(note);
        }
        if (command === "solveModal") modalControls(results, data, this.viewer);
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
              if (this.bundle.network !== network || snapshotNetwork(network) !== commandSnapshot)
                throw Error("Model changed. Reopen the tool.");
              if (request.command === "sizeExpansionLoop") {
                restoreLineSpecs(network, result.bundle.network);
                restoreLoopLine(network, result.bundle.network, request.edgeId);
              } else restoreSupportLines(network, result.bundle.network);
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
        if (start === revision) showError(err);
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
    const condition = network.conditions[0];
    const liquidModel = network.fluid.propertyModel;
    const temperature = condition?.temperatureC ?? network.installTemperatureC;
    const pressure = ((condition?.pressurePa ?? 0) + 101325) / 1e5;
    const form = document.createElement("form");
    form.className = "surge-form";
    form.innerHTML = `
      <label class="field"><span>Event</span><select id="surge-event">${events
        .map((e) => `<option value="${e.value}">${escapeHtml(e.label)}</option>`)
        .join("")}</select></label>
      <label class="field"><span>Closure time (s)</span><input type="number" id="surge-tc" min="0" step="any" value="2" required /></label>
      <label class="field"><span>Closure start (s)</span><input type="number" id="surge-start" min="0" step="any" value="0" required /></label>
      <label class="field"><span>Opening exponent</span><input type="number" id="surge-exponent" min="0" step="any" value="1" required title="Positive exponent of remaining closure time. 1 gives linear opening area. Flow also depends on head." /></label>
      <label class="field"><span>Pump WR² (kg·m²)</span><input type="number" id="surge-wr2" min="0" step="any" placeholder="zero inertia" title="Rotating inertia of pump, coupling and motor. Empty: the head drops to zero at once (worst downsurge)." /></label>
      <label class="field"><span>Pump speed (rpm)</span><input type="number" id="surge-rpm" min="1" step="any" value="1480" title="Rated speed, used with the inertia." /></label>
      <label class="field"><span>Protection</span><select id="surge-protect"><option value="">None</option>${protections
        .map((p) => `<option value="${p.value}">${escapeHtml(p.label)}</option>`)
        .join("")}</select></label>
      <label class="field"><span>Tank area (m²)</span><input type="number" id="surge-tank-area" min="0.001" step="any" value="1" title="Free-surface area of the open surge tank." /></label>
      <label class="field"><span>Gas volume (m³)</span><input type="number" id="surge-gas" min="0.001" step="any" value="1" title="Air vessel gas volume at the steady state (p·V^1.2 = constant)." /></label>
      <label class="field"><span>Air in / out (mm)</span><span class="field-pair"><input type="number" id="surge-air-in" min="0.1" step="any" value="50" title="Inflow orifice diameter of the air valve." /><input type="number" id="surge-air-out" min="0.1" step="any" value="5" title="Outflow orifice diameter: small cushions the column's return (anti-slam)." /></span></label>
      <label class="field"><span>Orifice area (m²)</span><input type="number" id="surge-orifice" min="0" step="any" placeholder="none" title="Throttling orifice between the line and the tank or vessel (loss K = 2.6 on the orifice velocity head). Empty: no throttling." /></label>
      <fieldset id="surge-sampling">
        <legend>Hydraulic model and sampling</legend>
        ${liquidModel ? `<div class="surge-liquid">
          <strong>${escapeHtml(network.fluid.name)} · ${escapeHtml(condition?.id ?? "Ambient")} · ${temperature} °C · ${Number(pressure.toPrecision(7))} bar abs</strong>
          <label class="field field-check"><input type="checkbox" id="surge-freeze" required /><span>Keep the initial liquid properties constant during this event</span></label>
          All runs must share this state. Enter the bulk modulus for these conditions or specify wave speed below.
        </div>` : ""}
        <label class="field"><span>Bulk modulus (GPa)</span><input type="number" id="surge-bulk" min="0" step="any" ${liquidModel ? 'placeholder="Required or use speed"' : 'value="2.19"'} required /></label>
        <label class="field"><span>Wave speed (m/s)</span><input id="surge-speed" type="number" min="0.000001" step="any" placeholder="Calculated per pipe" title="Override wave speed for all pipes. Leave empty to calculate it for each pipe." /></label>
        <label class="field"><span>Withdrawal</span><select id="surge-demand"><option value="orifice">Pressure dependent</option><option value="constant">Constant flow</option></select></label>
        <label class="field"><span>Minimum pipe reaches</span><input type="number" id="surge-reaches" min="1" placeholder="4" title="Subdivisions in the pipe with the shortest travel time. Double to check the peaks." /></label>
        <label class="field"><span>Duration (s)</span><input type="number" id="surge-duration" min="0.000001" step="any" placeholder="Automatic" /></label>
        <label class="field"><span>Head probes · node IDs</span><input id="surge-probes" type="text" placeholder="Event endpoints" title="Enter up to three node numbers separated by commas or spaces." /></label>
        <label class="field"><span>Target samples</span><input id="surge-points" type="number" min="1" placeholder="800" title="Approximate sample count for hydraulic heads. Motion and recorded support loads retain every solver interval." /></label>
      </fieldset>
      <label class="field"><span>Pipe stress DLF</span><input type="number" id="surge-dlf" min="0" step="any" value="2" title="Dynamic load factor on the peak leg forces for the B31.3 occasional check; 0 skips the check." /></label>
      <label class="field field-check"><input type="checkbox" id="surge-wave" checked /><span>Record 3D wave</span></label>
      <label class="field field-check"><input type="checkbox" id="surge-history" /><span>Structural time history</span></label>
      <fieldset id="surge-dynamics" hidden disabled>
        <legend>Modal response · linear supports</legend>
        <label class="field"><span>Modes</span><input type="number" id="surge-modes" min="1" value="20" required /></label>
        <label class="field"><span>Damping (%)</span><input type="number" id="surge-damping" min="0" max="99.99" step="any" value="3" required /></label>
        <label class="field"><span>Support probe</span>
          <select id="surge-support-pick"><option value="">Add to probes…</option></select></label>
        <label class="field field-check"><input type="checkbox" id="surge-record-reactions" /><span>Record support loads</span></label>
        <button type="button" class="btn" id="surge-add-device">Add viscous damper</button>
      </fieldset>
      <label class="field field-check"><input type="checkbox" id="surge-dlf-modal" /><span>DLF per leg from the piping modes</span></label>
      <button type="submit" class="btn btn-primary">Run</button>`;
    const results = document.createElement("div");
    results.className = "surge-results";
    out.append(form, results);
    const select = form.querySelector<HTMLSelectElement>("#surge-event")!;
    const tcInput = form.querySelector<HTMLInputElement>("#surge-tc")!;
    const speed = form.querySelector<HTMLInputElement>("#surge-speed")!;
    const bulk = form.querySelector<HTMLInputElement>("#surge-bulk")!;
    const syncWave = () => {
      bulk.disabled = speed.value !== "";
      bulk.setCustomValidity(bulk.disabled || (bulk.valueAsNumber > 0 && Number.isFinite(bulk.valueAsNumber * 1e9))
        ? "" : "Enter a positive liquid bulk modulus or specify a wave speed.");
    };
    speed.oninput = bulk.oninput = syncWave;
    syncWave();
    const startInput = form.querySelector<HTMLInputElement>("#surge-start")!;
    const exponentInput = form.querySelector<HTMLInputElement>("#surge-exponent")!;
    exponentInput.oninput = () => exponentInput.setCustomValidity(exponentInput.valueAsNumber > 0 ? "" : "Enter a positive closure exponent.");
    const dlfInput = form.querySelector<HTMLInputElement>("#surge-dlf")!;
    const wr2Input = form.querySelector<HTMLInputElement>("#surge-wr2")!;
    const rpmInput = form.querySelector<HTMLInputElement>("#surge-rpm")!;
    const history = form.querySelector<HTMLInputElement>("#surge-history")!;
    const dynamics = form.querySelector<HTMLFieldSetElement>("#surge-dynamics")!;
    const reaches = form.querySelector<HTMLInputElement>("#surge-reaches")!;
    const probes = form.querySelector<HTMLInputElement>("#surge-probes")!;
    const probeIds = () => probes.value.split(/[,\s]+/).filter(Boolean)
      .map(token => /^\d+$/.test(token) ? Number(token) : NaN);
    const supportPick = form.querySelector<HTMLSelectElement>("#surge-support-pick")!;
    const recordLoads = form.querySelector<HTMLInputElement>("#surge-record-reactions")!;
    const supports = new Set<number>();
    for (const node of network.nodes) {
      const snubber = network.stressData?.snubbers?.[node.id]?.length;
      if (node.support.kind === "free" && !snubber) continue;
      supports.add(node.id);
      const kind = node.support.kind === "free" ? "Snubber" : supportTypeLabel(node.support);
      supportPick.add(new Option("N"+node.id+" · "+nodeName(node.id)+" · "+kind, String(node.id)));
    }
    recordLoads.disabled = !supports.size;
    const validateProbes = () => {
      const ids = probeIds();
      const valid = ids.length <= 3 && new Set(ids).size === ids.length
        && ids.every(id => Number.isSafeInteger(id) && network.nodes.some(node => node.id === id));
      const needSupport = history.checked && recordLoads.checked && !ids.some(id => supports.has(id));
      probes.setCustomValidity(!valid ? "Enter up to three different node IDs from this model." :
        needSupport ? "Choose a support probe or enter a support node ID." : "");
      supportPick.disabled = !supports.size || !valid || ids.length >= 3;
      supportPick.options[0].text = !supports.size ? "No supports" : !valid ? "Check probe IDs" :
        ids.length >= 3 ? "3 probes selected" : "Add to probes…";
      for (const opt of supportPick.options) if (opt.value) opt.disabled=ids.includes(Number(opt.value));
    };
    supportPick.onchange = () => {
      if (!supportPick.value) return;
      probes.value = [...probeIds(),Number(supportPick.value)].join(", ");
      recordLoads.checked = true;
      supportPick.value = "";
      validateProbes();
    };
    probes.oninput = recordLoads.onchange = validateProbes;
    validateProbes();
    history.onchange = () => {
      dynamics.hidden = dynamics.disabled = !history.checked;
      validateProbes();
      reaches.placeholder = history.checked ? "16" : "4";
    };
    const addDevice = dynamics.querySelector<HTMLButtonElement>("#surge-add-device")!;
    addDevice.onclick = () => {
      invalidateSurge();
      const row = document.createElement("div");
      row.className = "surge-device";
      row.innerHTML = `
        <label class="field"><span>Node</span><select>${network.nodes.map(n =>
          `<option value="${n.id}">${n.id} · ${escapeHtml(nodeName(n.id))}</option>`).join("")}</select></label>
        ${["X","Y","Z"].map((axis,i) => `<label class="field"><span>Axis ${axis}</span><input type="number" step="any" value="${i === 0 ? 1 : 0}" required /></label>`).join("")}
        <label class="field"><span>Damping (N·s/m)</span><input type="number" min="0.000001" step="any" required /></label>
        <label class="field"><span>Deadband (mm/s)</span><input type="number" min="0" step="any" value="0" required /></label>
        <button type="button" class="btn">Remove</button>`;
      row.querySelector("button")!.onclick = () => { row.remove(); invalidateSurge(); };
      dynamics.insertBefore(row, addDevice);
    };
    const modalInput = form.querySelector<HTMLInputElement>("#surge-dlf-modal")!;
    modalInput.title =
      "Compute each leg's load factor from its force history: peak oscillator response at the extracted frequencies, never below 1. Uses 20 modes and 3 % damping unless time history settings are active.";
    const protectSelect = form.querySelector<HTMLSelectElement>("#surge-protect")!;
    const areaInput = form.querySelector<HTMLInputElement>("#surge-tank-area")!;
    const gasInput = form.querySelector<HTMLInputElement>("#surge-gas")!;
    const orificeInput = form.querySelector<HTMLInputElement>("#surge-orifice")!;
    const airInInput = form.querySelector<HTMLInputElement>("#surge-air-in")!;
    const airOutInput = form.querySelector<HTMLInputElement>("#surge-air-out")!;
    const syncTc = () => {
      tcInput.disabled = startInput.disabled = exponentInput.disabled = select.value.startsWith("pump:");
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
    let surgeGeneration = 0;
    const invalidateSurge = () => {
      surgeGeneration++;
      this.viewer.clearWave();
      results.replaceChildren();
    };
    form.addEventListener("input", invalidateSurge);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      this.viewer.clearWave();
      const generation = ++surgeGeneration;
      const [kind, id] = select.value.split(":");
      const edgeId = Number(id);
      const closureTimeS = Math.max(0, Number(tcInput.value) || 0);
      const event: SurgeEventInput =
        kind === "valve"
          ? { kind: "valveClosure", edgeId, closureTimeS, startTimeS: startInput.valueAsNumber, exponent: exponentInput.valueAsNumber }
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
      const value = (id: string) => form.querySelector<HTMLInputElement>("#surge-" + id)!.valueAsNumber;
      const stress = modalInput.checked ? { computeDlf: true } : { dynamicLoadFactor: dlf };
      if (reaches.value !== "") options.minReaches = reaches.valueAsNumber;
      else if (history.checked) options.minReaches = 16;
      if (value("duration") > 0) options.durationS = value("duration");
      if (liquidModel) options.freezeLiquid = true;
      if (value("speed") > 0) options.waveSpeedMS = value("speed");
      else options.fluidBulkModulusPa = bulk.valueAsNumber * 1e9;
      if (value("points") > 0) options.maxHistoryPoints = value("points");
      options.demandModel = form.querySelector<HTMLSelectElement>("#surge-demand")!.value;
      options.historyNodes = probeIds();
      options.recordWaveProfile = form.querySelector<HTMLInputElement>("#surge-wave")!.checked;
      const dampers = Array.from(dynamics.querySelectorAll(".surge-device"), row => {
        const [x,y,z,dampingNsM,deadband] = Array.from(row.querySelectorAll("input"), input => input.valueAsNumber);
        return { nodeId: Number(row.querySelector("select")!.value), axis: [x,y,z], dampingNsM, deadbandMS: deadband / 1000 };
      });
      results.innerHTML = `<p class="empty-hint">Running transient…</p>`;
      // The workbench uses the first operating condition (ambient when absent).
      // Capture the network before dispatch so later edits cannot relabel results.
      const captured = history.checked ? snapshotNetwork(network) : undefined;
      const trace = captured
        ? surgeTrace(captured, network.conditions[0]?.id ?? "DEFAULT", event)
        : undefined;
      const supportIds = history.checked && recordLoads.checked ? probeIds().filter(id => supports.has(id)) : [];
      const dynamic = history.checked ? { ...stress, timeHistory: true, recordProbeMotion: true,
        ...(supportIds.length ? { recordSupportHistory:true } : {}),
        modes: value("modes"), damping: value("damping") / 100, dampers } : undefined;
      const submission = dynamic ? captureSurgeSettings(event, options, dynamic, supportIds) : undefined;
      const request = engine.analyzeSurge(network, event, options,
        dynamic ?? (modalInput.checked || dlf > 0 ? stress : undefined));
      Promise.all([trace, request])
        .then(([trace, data]) => {
          if (generation !== surgeGeneration || !results.isConnected) return;
          const run = submission && resolveSurgeRun(submission, data);
          renderSurge(results, data, nodeName, trace, downloadText, run);
          if (captured && trace && run) offerRefinement(results, data, run, trace,
            async settings => {
              const [secondTrace, second] = await Promise.all([
                surgeTrace(captured, trace.condition, settings.event),
                engine.analyzeSurge(JSON.parse(captured), settings.event, settings.options, settings.stress),
              ]);
              return { secondTrace, second };
            },
            report => downloadText("mode-refinement.json", JSON.stringify(report, null, 2), "application/json"));
          if (captured && dynamic && trace && run) offerTimeGrid(results, data, Number(options.minReaches),
            minReaches => engine.analyzeSurge(JSON.parse(captured), event, { ...options, minReaches }, dynamic),
            report => downloadText("time-grid.json", JSON.stringify({
              ...report, original: trace, settings: run.settings, requested_supports:run.requested_supports
            }, null, 2), "application/json"), run);
          if (trace && captured && supportIds.length) offerSupportHistory(results,data,trace,supportIds,nodeName,downloadText,captured);
          waveControls(results, data, this.viewer, network, downloadText, () => {
            if (this.layout === "table") this.setLayout("split");
            this.viewer.move.close();
            this.sideReview.close();
            if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
            this.setMode("model");
          });
        })
        .catch((err: unknown) => {
          if (generation !== surgeGeneration) return;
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
    if (this.mcpCatalog !== "idle") return;
    this.mcpCatalog = "loading";
    const countEl = byId<HTMLElement>("mcp-tool-count");
    const listEl = byId<HTMLElement>("mcp-tools-list");
    countEl.textContent = "Discovering tools…";
    listEl.replaceChildren();
    try {
      const manifest = await discoverCatalog();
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
          this.clearConsoleResult();
          byId<HTMLTextAreaElement>("mcp-input").value = JSON.stringify(this.buildMcpTemplate(tool), null, 2);
          const schema = byId<HTMLDetailsElement>("mcp-schema");
          schema.hidden = !tool.inputSchema;
          byId<HTMLElement>("mcp-schema-output").textContent = JSON.stringify(tool.inputSchema, null, 2) ?? "";
        });
      });
      this.mcpCatalog = "ready";
    } catch {
      this.mcpCatalog = "idle";
      if (engine.mode === "wasm") {
        countEl.textContent = "Tool discovery failed. Reopen Automation to retry.";
        return;
      }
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
        const read = commandInputs(command as NetworkCommand, network, document.createElement("form"), undefined, undefined, true);
        const payload = networkCommandPayload(network, read());
        if (command === "evaluateExpansionJoints") return { ...payload, displacements: [], forces: [] };
        return payload;
      } catch {
        // A model with no suitable pipe can still use the catalog and inspect the schema.
        return base;
      }
    }
    switch (command) {
      case "reviewVerticalPump": return { command, input: verticalExample };
      case "reviewFlangeContact":
        return { command, input: {
          studCount: 12, boltCircleMm: 269.9, gasketIdMm: 168, gasketDiameterMm: 186, gasketOdMm: 205,
          preloadKn: 35, studStiffnessKnMm: 300, gasketStiffnessMpaMm: 150,
          axialKn: 0, pressureKpa: 1500, localBendingKnm: [0, 0],
        } };
      case "reviewFlanges":
        this.flangeBook.bind(flangeSites(network, this.catalog));
        return { ...base, flanges: [...this.flangeBook.specs.values()] };
      case "reviewPressureCycle": {
        const from = network.conditions.find(c => c.id === this.structuralReview.selectedConditionId) ?? network.conditions[0];
        const to = network.conditions.find(c => c.temperatureC === from?.temperatureC && c.pressurePa !== from.pressurePa);
        return { ...base, fromCondition: from?.id ?? "", toCondition: to?.id ?? "", stepsPerLeg: 8, cycles: 2 };
      }
      case "reviewTeeDirection":
        return { ...base, conditionId: this.structuralReview.selectedConditionId || network.conditions[0]?.id || "DEFAULT", options: {corrosionAllowanceM: 0} };
      case "compareWeldingTees":
        return { ...base, conditionId: this.structuralReview.selectedConditionId || network.conditions[0]?.id || "" };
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
    this.clearConsoleResult();
    const area = byId<HTMLTextAreaElement>("mcp-input");
    try {
      const parsed = JSON.parse(area.value) as Record<string, unknown>;
      parsed.network = toWasmNetwork(this.bundle.network);
      area.value = JSON.stringify(parsed, null, 2);
    } catch {
      area.value = JSON.stringify({ command: "solveCoupled", network: toWasmNetwork(this.bundle.network) }, null, 2);
    }
  }

  private clearConsoleResult(): void {
    this.consoleGeneration++;
    for (const id of ["btn-mcp-check", "btn-mcp-apply"]) {
      const button = byId<HTMLButtonElement>(id);
      button.hidden = true;
      button.disabled = false;
      button.onclick = null;
    }
    byId("mcp-output").textContent = "";
    byId("mcp-run-meta").textContent = "";
    byId("mcp-review").hidden = true;
  }

  private async runMcpCommand(): Promise<void> {
    this.clearConsoleResult();
    const input = byId<HTMLTextAreaElement>("mcp-input");
    const raw = input.value;
    const source = this.bundle;
    const snapshot = snapshotNetwork(source.network);
    const generation = this.consoleGeneration;
    const solvedAt = this.solveGeneration;
    const active = () => generation === this.consoleGeneration && raw === input.value &&
      !byId("mcp-modal").hidden && source === this.bundle && solvedAt === this.solveGeneration &&
      snapshotNetwork(source.network) === snapshot;
    const check = byId<HTMLButtonElement>("btn-mcp-check");
    const apply = byId<HTMLButtonElement>("btn-mcp-apply");
    const review = byId("mcp-review");
    const meta = byId("mcp-run-meta");
    const output = byId("mcp-output");
    const show = (title: string, detail: string, hold = false) => {
      const heading = document.createElement("strong");
      heading.textContent = title;
      review.querySelector('[role="status"]')!.replaceChildren(heading, detail);
      review.dataset.state = hold ? "hold" : "checked";
      review.hidden = false;
    };
    const ready = () => {
      if (!active()) return false;
      if (this.pendingDesign || this.importController || this.solveState === "solving" ||
          this.solveState === "ready" || this.history.current?.snapshot !== snapshot) {
        show("Finish the current edit first", "Resolve the draft or undo it, then run the command again.", true);
        return false;
      }
      return true;
    };
    const reject = (error: unknown) => show("Cannot apply · current model unchanged",
      error instanceof Error ? error.message : String(error), true);

    try {
      const res = await engine.executeRawCommand(raw);
      if (!active()) return;
      meta.textContent = res.status.toUpperCase() + " · " + res.solveMs.toFixed(1) + " ms";
      output.textContent = JSON.stringify(res.raw, null, 2);
      if (res.status !== "ok") return;
      const wire = returnedNetwork(res.data);
      if (!wire) return;
      check.hidden = false;
      show("Network returned", "Check it with the live engine before applying it to this project.");
      check.onclick = async () => {
        if (!ready()) return;
        check.disabled = true;
        try {
          const result = await checkReturnedNetwork(wire);
          if (!ready()) return;
          if (!result) {
            show("Check stopped", "The current model and history are unchanged.");
            return;
          }
          const { note, replacement } = describeReturn(raw, res.data, source, result.bundle);
          const { network, evaluation } = result.bundle;
          const verdict = evaluation.designVerdict.toUpperCase();
          const title = network.name + " · " + network.nodes.length + " nodes · " +
            network.edges.length + " runs · Design " + verdict;
          check.hidden = true;
          if (snapshotNetwork(network) === snapshot) {
            show(title, "The returned network matches the current inputs. No revision needed.");
            return;
          }
          show(title, note + " Undo restores the previous network.",
            evaluation.designVerdict !== "pass");
          apply.hidden = false;
          apply.onclick = () => {
            if (!ready()) return;
            this.clearConsoleResult();
            this.closeModal("mcp-modal");
            this.selection = null;
            this.renderedEditorKey = "";
            this.updateExampleSelection();
            this.loadBundle(result.bundle, false, result.solveMs, false, undefined, false, undefined, replacement);
            this.toast(evaluation.designVerdict === "pass" ? "ok" : "warn",
              "Network applied · design " + verdict, "Use Undo to restore the previous model.");
          };
          apply.focus();
        } catch (error) {
          if (active()) reject(error);
        } finally {
          if (generation === this.consoleGeneration) check.disabled = false;
        }
      };
    } catch (error) {
      if (!active()) return;
      if (output.textContent) reject(error);
      else {
        meta.textContent = "ERROR";
        output.textContent = error instanceof Error ? error.message : String(error);
      }
    }
  }

  // ── Bundle State & Rendering ──────────────────────────────────────

  private loadBundle(bundle: PipingBundle, preserveCamera: boolean, solveMs: number, inheritNotes = !this.historyResetPending, solveError?: string, restoringHistory = false, saved?: AutosavedModel, replacement = false): void {
    document.querySelector<HTMLDialogElement>("#shoe-sheets[open]")?.close();
    this.viewReview.report.invalidate();
    this.reportWindow.clear("Loading the model…");
    this.resetSupportSheets();
    this.cancelPendingSolve();
    this.clearPreviousChecks();
    // Undo/redo has already moved the history cursor. A new route starts its own provenance.
    if (inheritNotes) Object.assign(bundle, this.history.current?.notes);
    this.stressDraft = solveError && bundle.importFormat === "stress" ? "validated" : undefined;
    if (this.historyResetPending || replacement) {
      this.appendCursor = undefined;
      byId<HTMLFormElement>("add-pipe-form").reset();
      byId<HTMLSelectElement>("add-from-node").value = "";
      this.selection = null;
      this.setDrawingFocus(false);
      this.pinOverview=false;
      this.flangeBook.reset();
      this.clearStructure();
      this.catalogRead++;
      if (this.historyResetPending) this.catalogHistory = new WeakMap();
      if (this.catalog) this.applyCatalog(undefined, true);
      byId<HTMLSelectElement>("deform-compare").value = "";
      this.band = undefined;
      this.nozzleMode = "off";
      this.viewer.setStressBand();
      this.printTemplate = fullPrint;
      byId("print-selection").hidden = true;
      this.viewReview.reset(bundle.network);
      this.explorer.resetFilters();
      this.reportFind.reset();
      document.querySelector<HTMLButtonElement>('[data-inspect="all"]')!.click();
      this.loadModelRead++;
      this.readingLoadModel = false;
      window.clearTimeout(this.stabileoTimer);
      this.stabileoModel = null;
      this.savedLinks = undefined;
      this.linkRead++;
      this.linkProblem = "";
      this.renderStabileoModelName();
      for (const id of ["stabileo-dx", "stabileo-dy", "stabileo-dz", "stabileo-rot", "stabileo-tol"]) {
        const input = byId<HTMLInputElement>(id);
        input.value = input.defaultValue;
      }
    }
    byId("structure-demo").hidden = !bundle.network.nodes.some(n => n.name === "RACK_MID");
    this.strokeReview.reset(bundle, this.historyResetPending || replacement);
    this.scheduledVessels.clear();
    byId<HTMLFormElement>("nozzle-assign").reset();
    this.previewSource = undefined;
    this.resultRows.clear();
    this.bundle = bundle;
    this.runs.setNetwork(bundle.network);
    this.setGroupPicking(false);
    // Occasional and hydrotest runs belong to the previous model.
    this.occasionalRuns = [];
    this.hydroResult = undefined;
    // A new model (not a re-solve of this one) opens on its governing operating case.
    if (!preserveCamera) {
      this.selectedCaseKey = undefined;
      this.scope = "case";
      this.returnRun = undefined;
      delete byId("pump-result-grid").dataset.pump;
    }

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
    this.validateCatalog(bundle.network);
    this.viewer.setBundle(bundle, preserveCamera, !solveError);
    if (restoringHistory && !this.catalog && this.history.current?.snapshot === snapshotNetwork(bundle.network)) {
      const previous = this.catalogHistory.get(this.history.current);
      if (previous) this.applyCatalog(previous, true);
    }
    this.clearance.reset(bundle.network);
    this.syncIsolation();
    byId<HTMLButtonElement>("btn-zoom-selection").disabled = !this.selection;

    if (solveError) {
      this.caseSet = {basic: [], cases: []};
      this.selectedCaseKey = undefined;
      byId("case-select").replaceChildren();
      byId("report-case-select").replaceChildren();
      this.setSolveState("failed", solveError);
      this.renderInputGrids();
      this.renderQuickSelectAndAddForm();
      this.renderSelectedEditor(false);
      this.renderStatusCounts();
      byId("case-count").textContent = "0";
      this.syncTableSelection();
      this.recordHistory(restoringHistory, saved, replacement);
      return;
    }
    // Never apply the previous bundle's cases to a new solve. rebuildCases()
    // below will paint the current reactions and checks once.
    this.caseSet = { basic: [], cases: [] };
    this.setSolveState(engine.mode === "wasm" ? "solved" : "preview");
    this.renderCertificates();
    this.renderInputGrids();
    this.renderPumps();
    this.renderHydraulicsTables();
    this.renderReviewContext();
    this.renderQuickSelectAndAddForm();
    this.renderSelectedEditor(preserveCamera);
    this.renderReport();
    this.renderStatusCounts();
    this.rebuildCases();
    this.syncTableSelection();
    this.recordHistory(restoringHistory, saved, replacement);
  }

  private showStorageWarning(): void {
    byId("autosave-warning").hidden = false;
    byId("autosave-reason").textContent = "Browser storage is full or unavailable. Use Save to download your work.";
  }

  private protectAutosave(raw: string, stopped: boolean): void {
    this.autosavePaused = true;
    byId("autosave-warning").hidden = false;
    byId("autosave-reason").textContent = stopped
      ? "Recovery stopped. Your original is intact. Reload to retry or download it now."
      : "Could not restore the previous model. The original is intact. Use Save for new work.";
    const download = byId("download-recovery");
    const resume = byId("resume-autosave");
    download.hidden = resume.hidden = false;
    download.onclick = () => downloadText("autosave-recovery.json", raw, "application/json;charset=utf-8");
    resume.onclick = () => {
      const solved = this.history.current;
      if (!solved || !window.confirm("Replace the original autosave with the last solved model? Download the original first if you need it.")) return;
      this.historyStorage = writeAutosave(this.history, this.reportInfo);
      if (this.historyStorage === "unavailable") {
        this.toast("warn", "Storage unavailable", "The original is still protected. Use Save instead.");
        return;
      }
      download.hidden = resume.hidden = byId("autosave-warning").hidden = true;
      download.onclick = resume.onclick = null;
      this.autosavePaused = false;
    };
  }

  private autosave(): void {
    if (engine.mode !== "wasm" || this.autosavePaused) return;
    this.historyStorage = writeAutosave(this.history, this.reportInfo);
    if (this.historyStorage === "unavailable") this.showStorageWarning();
    else {
      byId("autosave-warning").hidden = true;
      if (this.historyStorage !== "saved") this.toast("warn", "Model saved",
        this.historyStorage === "limited" ? "Storage is low. Undo and redo are available only in this tab."
          : "Storage is low. Edit history is available only in this tab.");
    }
  }

  /** Record inputs only after the engine accepts them, including validated geometry. */
  private recordHistory(restoringHistory: boolean, saved?: AutosavedModel, replacement = false): void {
    const network = this.bundle.network;
    const snapshot = snapshotNetwork(network);
    const state = this.solveState === "preview" ? "preview" : this.solveState === "solved" ? "solved" : "geometry";
    if (this.historyResetPending) {
      this.history.reset(snapshot, importNotes(this.bundle), state);
      if (saved?.history && !this.history.restore(saved)) {
        this.toast("warn", "History reset", "The saved log was damaged or did not match the restored model.");
      }
      this.historyResetPending = false;
    } else if (!restoringHistory) {
      const before = this.history.current;
      const label = replacement ? "Replace network from console" :
        before ? describeChange(JSON.parse(before.snapshot), network) : "Edit model";
      this.history.record(snapshot, label, importNotes(this.bundle), state, replacement);
    }
    this.rememberCatalog();
    this.autosave();
    this.syncHistoryButtons();
  }

  private syncHistoryButtons(): void {
    const undo = byId<HTMLButtonElement>("btn-undo");
    const redo = byId<HTMLButtonElement>("btn-redo");
    const undoLabel = this.history.undoLabel;
    const redoLabel = this.history.redoLabel;
    const dirty = this.history.current !== undefined && this.history.current.snapshot !== snapshotNetwork(this.bundle.network);
    undo.disabled = !undoLabel && !dirty;
    // Redo over an edit that failed to solve would throw that edit away unseen: undo it first.
    redo.disabled = !redoLabel || dirty;
    undo.title = dirty ? "Undo the unsolved edit (Ctrl+Z)" : undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : "Nothing to undo";
    redo.title = !redoLabel ? "Nothing to redo" : dirty ? "Undo the unsolved edit first (Ctrl+Z)" : `Redo: ${redoLabel} (Ctrl+Shift+Z)`;
  }

  private async stepHistory(direction: -1 | 1): Promise<void> {
    const current = this.history.current;
    if (!current || engine.mode !== "wasm") return;
    const original = snapshotNetwork(this.bundle.network);
    const dirty = current.snapshot !== original;
    if (dirty && direction > 0) {
      this.toast("warn", "Redo", "Undo the unsolved edit first (Ctrl+Z), or solve it.");
      return;
    }
    const target = dirty ? current : this.history.adjacent(direction);
    if (!target) return;
    // An edit worker can otherwise commit the very change we are undoing
    // while we wait for the previous revision to be evaluated.
    if (this.solveTimer !== null || this.solveState === "solving") {
      this.cancelPendingSolve();
      this.setSolveState("ready");
      this.syncHistoryButtons();
    }
    // Leave the cursor, model, results and autosave untouched until recalculation
    // confirms the stored inputs. Never use results supplied by browser storage.
    const generation = this.solveGeneration;
    const stale = () => generation !== this.solveGeneration || this.history.current !== current ||
      snapshotNetwork(this.bundle.network) !== original;
    try {
      const network = JSON.parse(target.snapshot);
      const format = target.state === "geometry" ? target.notes.importFormat : undefined;
      const res = largeModel(network)
        ? await solveStoredInputs("revision",network,format)
        : await engine.evaluateStored(network,format);
      if (!res || stale()) return;
      const problem = res.solveError;
      if (snapshotNetwork(res.bundle.network) !== target.snapshot || Boolean(problem) !== (target.state === "geometry")) {
        throw new Error("The engine could not reproduce the saved inputs and solve state.");
      }
      if (!dirty) {
        if (direction < 0) this.history.undo();
        else this.history.redo();
      }
      const message = dirty ? "Unsolved edit" : direction < 0 ? current.label : target.label;
      const reviewing = this.reviewingHistory();
      this.renderedEditorKey = "";
      const replacement = !dirty && (direction < 0 ? current : target).replacesNetwork === true;
      const from = byId<HTMLSelectElement>("add-from-node");
      const at = from.value;
      const leg = this.appendedLegs.get(dirty ? this.bundle.network : direction < 0 ? current : target);
      this.loadBundle(res.bundle, !replacement, problem ? 0 : res.solveMs, true, problem, true, undefined, replacement);
      if (leg && !replacement) {
        // Never rebase an edited draft onto another node. A deleted
        // origin stays blank until the user picks a replacement.
        const follow = direction < 0 ? at === String(leg.to) && !from.value : at === String(leg.from);
        if (follow && this.appendCursor) {
          from.value = String(direction < 0 ? leg.from : leg.to);
          if (from.value) this.prepareContinuation(leg, direction < 0);
        }
        this.refreshAppendPreview();
      }
      if (reviewing) byId("btn-history").click();
      this.toast("ok", direction < 0 ? "Undo" : "Redo", message);
    } catch (error) {
      if (!stale()) this.toast("fail", "Cannot restore revision", error instanceof Error ? error.message : String(error));
    }
  }

  private syncOperatingInputs(): void {
    const net = this.bundle.network;
    byId<HTMLElement>("network-title").textContent = net.name;
    document.title = net.name + " · Stabileo Piping";
    this.clearDesignWarning();
    for (const id of ["op-temp","op-press","op-install","op-corrosion"]) {
      const field = byId<HTMLInputElement>(id);
      field.readOnly = engine.mode !== "wasm";
      const text = this.designText(field);
      if (document.activeElement !== field || field.valueAsNumber !== Number(text)) field.value = text;
    }
  }

  private setSolveState(state: SolveState, problem?: string): void {
    document.querySelector<HTMLDialogElement>(".case-comparison[open]")?.close();
    document.querySelector<HTMLDialogElement>("#stress-guide[open]")?.close();
    this.sideReview.close();
    this.viewer.move.close();
    byId<HTMLButtonElement>("btn-move-node").disabled = ["loading","solving","ready","preview"].includes(state);
    if(state!=="solved") document.querySelector<HTMLDialogElement>("#shoe-sheets[open]")?.close();
    document.querySelector<HTMLDialogElement>("#print-template[open]")?.close();
    this.solveState = state;
    byId<HTMLButtonElement>("append-submit").disabled = state === "solving";
    if (state !== "solved") {
      this.viewReview.report.invalidate();
      byId("command-result").querySelector(".revision-comparison")?.dispatchEvent(new Event("revisioninvalidated"));
      this.resetSupportSheets();
      this.exportRevision++;
      window.clearTimeout(this.stabileoTimer);
      document.querySelector<HTMLDialogElement>("#structure-exchange[open]")?.close();
      for (const id of ["btn-report-stabileo","btn-report-sheet-json","save-support-links","load-support-links"])
        byId<HTMLButtonElement>(id).disabled = true;
    }
    this.refreshStopReaction();
    const updating=state==="ready" || state==="solving" || state==="loading";
    if(updating) this.clearance.clear();
    byId<HTMLButtonElement>("rack-check").disabled=updating;
    byId<HTMLButtonElement>("piping-check").disabled=updating;
    if (state !== "solved") this.setGroupPicking(false);
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-invoke="btn-export-html"], [data-invoke="btn-report-csv-all"]')) {
      b.disabled = state !== "solved" && state !== "preview";
    }
    this.solveError = problem;
    const hasResults = state === "solved" || state === "preview";
    byId("btn-compare-stress").hidden = !hasResults || !!this.bundle.evaluation.unlinkedPreview;
    const issues = hasResults ? collectIssues(this.bundle) : problem ? [
      { severity: "fail", source: "Solve", message: problem } satisfies Issue,
      ...missingHeadIssues(this.bundle.network), ...importIssues(this.bundle),
    ] : [];
    const hasIssues = [...issues, ...this.inputIssues].some((issue) => issue.severity !== "info");
    let label = {
      loading: "Loading…", ready: "Ready to solve", solving: "Solving…",
      solved: hasIssues ? "Issues" : "Solved", failed: "Issues", preview: "Static preview",
    }[state];
    const chip = byId<HTMLButtonElement>("solve-status");
    chip.dataset.state = state === "solved" && hasIssues ? "failed" : state;
    chip.disabled = state === "loading" || state === "solving" || state === "preview" || (state === "solved" && !hasIssues);
    chip.title = state === "failed" ? "Open solve error" : state === "ready" ? "Solve current line"
      : state === "solved" && hasIssues ? "Open issues" : "";
    if (state === "ready" && this.pendingDesign) {
      chip.disabled = true;
      label = this.pendingDesign.field.dataset.cond ? "Editing condition"
        : this.pendingDesign.field.closest("#tab-line") ? "Editing line" : "Check design input";
      chip.title = label;
    }
    const geometryOnly = state === "failed" && (this.bundle.importFormat === "pcf" || this.bundle.importFormat === "cii" || this.bundle.importFormat === "stress");
    const canReview = geometryOnly && engine.mode === "wasm" && (this.bundle.importFormat === "stress"
      ? this.stressDraft === "validated"
      : issues.some(i => i.source === "Hydraulics"));
    const optionalReview = state === "solved" && engine.mode === "wasm";
    const requested = this.bundle.teeConditionId;
    this.structuralReview.reset(canReview || optionalReview ? this.bundle.network : undefined,
      optionalReview && !requested, this.bundle.importFormat === "stress" || !!requested, requested);
    byId("solve-status-text").textContent = geometryOnly ? "Geometry only · Issues" : label;
    if (geometryOnly) {
      chip.title = problem ?? "Open solve error";
      byId("engine-status-text").textContent = "Geometry only · no coupled results";
    }
    for (const id of ["btn-report-window", "btn-report-csv", "btn-report-csv-all", "btn-report-print", "btn-report-template"]) byId<HTMLButtonElement>(id).disabled = !hasResults;
    byId<HTMLButtonElement>("btn-solve").disabled = !!this.pendingDesign || state === "solving" || state === "loading";
    for (const id of ["btn-export-md", "btn-export-html", "btn-dl-md-2", "btn-dl-html-2", "btn-copy-md"]) {
      byId<HTMLButtonElement>(id).disabled = !hasResults || !this.bundle.report;
    }
    if (state === "preview") {
      for (const id of ["btn-export-html", "btn-dl-html-2"]) byId<HTMLButtonElement>(id).disabled = true;
      const html = document.querySelector<HTMLButtonElement>('[data-invoke="btn-export-html"]');
      if (html) html.disabled = true;
    }
    byId<HTMLButtonElement>("btn-export-offline").disabled = state !== "solved";
    byId<HTMLButtonElement>("btn-review-comments").disabled = state !== "solved";
    if (state !== "solved" && byId("command-result").querySelector(".review-comments")) this.closeDockTool(false);
    if (!hasResults) {
      byId("report-preview").textContent = "Solve the current model to view its report.";
      byId("hanger-stroke").hidden = true;
      byId("hanger-stroke").replaceChildren();
      this.reportWindow.clear(problem || (this.pendingDesign ? "Finish or cancel the design edit in the workbench." :
        state === "solving" ? "Calculating the current model…" : "Results unavailable. Solve the current model in the workbench."));
      this.reportFind.reset();
      byId("btn-compare-support").hidden = true;
      byId("btn-compare-element").hidden = true;
      byId("btn-compare-station").hidden = true;
      byId("report-body").replaceChildren();
      byId("print-root").replaceChildren();
      byId("nozzle-assign").hidden = true;
    }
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
      this.splitCases = false;
      this.viewer.setSplitCases();
      this.viewer.setDeformedShape(null);
      this.viewer.setCaseResults(null);
      this.viewer.setCaseDisplacements(null);
    } else if (this.caseSet.cases.length) {
      this.applyCase();
    }
    const imported = this.bundle.importFormat === "pcf" || this.bundle.importFormat === "cii";
    byId("btn-import-boundaries").hidden = !imported;
    const boundaryNote = byId("boundary-note");
    const assumed = this.bundle.importWarnings?.some(w=>/assigned default anchor\b/i.test(w));
    const advice = assumed ? "The importer supplied an anchor. Confirm the current restraints against the source drawing."
      : "No anchor in the current model. Check the support directions and free ends.";
    boundaryNote.hidden = !imported || (!assumed && this.bundle.network.nodes.some(n => n.support.kind === "anchor"));
    boundaryNote.textContent = boundaryNote.hidden ? "" : advice + " Use Review restraints to check the support load sheet.";
    this.renderIssues(issues);
    if (!hasResults) this.refreshProject();
    this.setMode(this.mode, false);
    if (this.showSupportLegend) this.renderSupportLegend();
    this.renderReviewContext();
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
    this.renderLineGrid();
  }

  /** Only the cell still active when this local solve finishes may regain focus. */
  private restoreGridFocus(): () => void {
    const input = document.activeElement;
    if (!(input instanceof HTMLInputElement) || !input.matches("#points-table input, #line-table input, #supports-table input")) return () => {};
    const { edge, edit, point, axis, pointName, supNode, sup } = input.dataset;
    const selector = supNode ? '#supports-table [data-sup-node="' + supNode + '"][data-sup="' + sup + '"]'
      : edge ? '#line-table [data-edge="' + edge + '"][data-edit="' + edit + '"]'
      : point ? '#points-table [data-point="' + point + '"][data-axis="' + axis + '"]'
      : '#points-table [data-point-name="' + pointName + '"]';
    const start = input.selectionStart, end = input.selectionEnd;
    return () => {
      if (input.isConnected || document.activeElement !== document.body) return;
      (supNode ? this.supportEditors : edge ? this.runEditors : this.pointEditors)?.prepare(Number(supNode ?? edge ?? point ?? pointName));
      const cell = document.querySelector<HTMLInputElement>(selector);
      if (!cell || cell.closest("[hidden]")) return;
      cell.focus({preventScroll:true});
      if (start === 0 && end === input.value.length) cell.select();
      else cell.setSelectionRange(start, end);
    };
  }

  private renderedLine?: string;
  private runEditors?: GridEditors;
  private pointEditors?: GridEditors;
  private supportEditors?: GridEditors;

  private renderLineGrid(): void {
    // A repeated solve changes results but often leaves every input unchanged.
    // The two large editable tables depend only on the stored network.
    const key = largeModel(this.bundle.network) ? snapshotNetwork(this.bundle.network) : undefined;
    if (!key || this.renderedLine !== key) {
      this.renderedLine = undefined;
      this.renderGeometryTables();
      this.renderedLine = key;
    }
    this.renderSupportGrid();
    this.renderCases();
  }

  private renderGeometryTables(): void {
    const { network } = this.bundle;
    const nodes = new Map(network.nodes.map((node) => [node.id, node]));
    const num = (value: number | undefined, digits = 2) => value?.toFixed(digits) ?? "—";
    const numCell = (value: number | undefined) => `<td class="num">${num(value)}</td>`;
    // Spreadsheet-style input: offsets, DN and schedule are edited in place.
    this.runEditors ??= new GridEditors(byId<HTMLTableElement>("line-table"), 3, "runs");
    this.runEditors.render(network.edges.map((edge) => {
      const start = nodes.get(edge.from);
      const end = nodes.get(edge.to);
      // Snapshot only the editable values. The model may change while a solve is pending.
      const from = start?.position.slice(), to = end?.position.slice();
      const id = edge.id;
      const { dn, schedule } = edge.kind;
      const support = end && { ...end.support };
      const bend = edge.kind.kind === "pipe" ? edge.kind.bendRadiusM : undefined;
      const lock = network.stressData?.inlineComponents?.[edge.id]
        ? 'disabled title="Size locked by a recorded inline component."' : "";
      const dnLock = edge.strainer ? 'disabled title="Remove the strainer before resizing this run."' : lock;
      return {
        left: `<tr class="clickable" data-select-edge="${edge.id}">
        <td title="Use ← for From or → for To to edit a node and its support.">${this.rowButton(`E${edge.id}`, edge.name ?? edge.kind.kind)}</td>
        ${endpointCell(edge, "from")}${endpointCell(edge, "to")}`,
        cells: () => {
          const offsets = from && to ? to.map((v, i) => {
            const offset = runOffset(from[i], v);
            return `<td class="num"><input class="cell-input" type="text" inputmode="decimal" spellcheck="false" data-edit="${"xyz"[i]}" data-edge="${id}"
              value="${offset.value}" title="${offset.title}" aria-label="Δ${"XYZ"[i]} of E${id} (m)" /></td>`;
          }).join("") : numCell(undefined).repeat(3);
          const dnSelect = `<select class="cell-input" ${dnLock} data-edit="dn" data-edge="${id}" aria-label="DN of E${id}">${
            [...new Set<number>([...STANDARD_DNS, dn])].sort((a, b) => a - b)
              .map((d) => `<option value="${d}"${d === dn ? " selected" : ""}>${d}</option>`).join("")}</select>`;
          const schSelect = `<select class="cell-input" ${lock} data-edit="sch" data-edge="${id}" aria-label="Schedule of E${id}">${
            [...new Set<string>([...STANDARD_SCHEDULES, schedule])]
              .map((s) => `<option value="${escapeHtml(s)}"${s === schedule ? " selected" : ""}>${escapeHtml(s)}</option>`).join("")}</select>`;
          return `${offsets}<td class="num">${dnSelect}</td>
        <td>${schSelect}</td><td class="num">${bend ? num(bend * 1000, 0) : "—"}</td>
        <td>${support ? supportCell(id, support) : "—"}</td>`;
        },
      };
    }), largeModel(network));
    this.pointEditors ??= new GridEditors(byId<HTMLTableElement>("points-table"), 1, "points");
    this.pointEditors.render(network.nodes.map(node => {
      const {id, name} = node;
      const position = [...node.position];
      const support = supportLabel(node.support);
      const loads = [...formatLoadComponents(node.externalLoadKn),
        ...(node.imposedDisplacementM ?? []).map((v, k) => (v ? `D${"XYZ"[k]} ${v * 1000} mm` : "")).filter(Boolean)]
        .join(" · ") || "—";
      return {
        left: `<tr class="clickable" data-select-node="${id}">
      <td>${this.rowButton(`N${id}`)}</td>`,
        cells: () => `<td><input class="cell-input" type="text" spellcheck="false" data-point-name="${id}"
        value="${escapeHtml(name ?? "")}" aria-label="Tag of N${id}" /></td>
      ${position.map((v, i) => `<td class="num"><input class="cell-input" type="text" inputmode="decimal" spellcheck="false"
        data-point="${id}" data-axis="${i}" value="${inputNumber(v, 3)}" aria-label="${"XYZ"[i]} of N${id} (m)" /></td>`).join("")}
      <td>${escapeHtml(support)}</td>
      <td>${escapeHtml(loads)}</td>`,
      };
    }), largeModel(network));
  }

  private renderSupportGrid(): void {
    const { network } = this.bundle;
    const restraints = network.nodes.filter((node) => node.support.kind !== "free");
    // Tag, type, gap, friction and rate are edited in place, like the Line tables.
    const supInput = (id: number, field: string, value: number | string, label: string, numeric = true) =>
      `<input class="cell-input${numeric ? " num" : ""}" type="text" ${numeric ? 'inputmode="decimal"' : ""} spellcheck="false"
        data-sup-node="${id}" data-sup="${field}" ${field === "axial" ? 'placeholder="Auto"' : ""} value="${escapeHtml(String(value))}" aria-label="${escapeHtml(label)} of N${id}" />`;
    const kinds: [string, string][] = [["free", "Free"], ["anchor", "Anchor"], ["rest", "Rest"], ["guide", "Guide"], ["lineStop", "Line Stop"], ["spring", "Spring"]];
    this.supportEditors ??= new GridEditors(byId<HTMLTableElement>("supports-table"), 1, "supports");
    this.supportEditors.render(restraints.map(node => {
      const {id, name} = node;
      const s = {...node.support};
      const stiffness = network.stressData?.lineStopStiffnessKnM?.[id];
      const left = `<tr class="clickable" data-select-node="${id}"><td>${this.rowButton(`N${id}`)}</td>`;
      const cells = () => {
        const kindCell = kinds.some(([k]) => k === s.kind)
          ? `<select class="cell-input" data-sup-node="${id}" data-sup="kind" aria-label="Support type of N${id}">${
            kinds.map(([k, label]) => `<option value="${k}"${k === s.kind ? " selected" : ""}>${label}</option>`).join("")}</select>`
          : escapeHtml(supportLabel(s));
        const gap = s.kind === "guide" || s.kind === "lineStop" ? supInput(id, "gap", inputNumber((s.clearanceM ?? 0) * 1000, 1), "Gap (mm)") : "—";
        const friction = s.kind === "rest" || s.kind === "guide" || s.kind === "lineStop" ? supInput(id, "friction", inputNumber(s.friction ?? 0, 2), "Friction") : "—";
        const rate = s.kind === "spring" ? supInput(id, "rate", s.rateKnM, "Rate (kN/m)")
          : s.kind === "lineStop" ? supInput(id, "axial", stiffness ?? "", "Axial stiffness (kN/m)")
          : "—";
        return `
        <td>${supInput(id, "name", name ?? "", "Tag", false)}</td><td>${kindCell}</td>
        <td class="num">${gap}</td><td class="num">${friction}</td><td class="num">${rate}</td>`;
      };
      return {left, cells};
    }), restraints.length >= 200);
  }

  private changeSupport(node: PipingNode, value: string): boolean {
    const net = this.bundle.network;
    try {
      const next = inlineSupport(net, node, value);
      if (node.support.kind === "lineStop" && next.kind !== "lineStop") {
        const rate = net.stressData?.lineStopStiffnessKnM?.[node.id];
        setStopRate(net, node.id, "");
        if (rate !== undefined) this.toast("warn", `N${node.id} · Line stop replaced`,
          `Removed its axial stiffness of ${rate} kN/m. Undo to restore the stop and its rate.`);
      }
      node.support = next;
      return true;
    } catch (error) {
      this.toast("warn", `N${node.id}`, error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  private editSupportCell(el: HTMLInputElement | HTMLSelectElement): void {
    const node = this.bundle.network.nodes.find((n) => n.id === Number(el.dataset.supNode));
    const field = el.dataset.sup;
    if (!node || !field) return;
    const s = node.support;
    if (field === "name") {
      node.name = el.value.trim() || undefined;
    } else if (field === "kind") {
      if (!this.changeSupport(node, el.value)) { el.value = s.kind; return; }
      if (el.value === "free") this.toast("ok", "Support removed", `N${node.id} is now a free point.`);
    } else if (field === "axial") {
      try { setStopRate(this.bundle.network,node.id,el.value); }
      catch (error) { this.toast("warn","Line stop",String(error)); if (el instanceof HTMLInputElement) el.value = el.defaultValue; return; }
    } else {
      const value = editNumber(el.value);
      if (value === undefined || value < 0 || (field === "rate" && value <= 0) ||
          (field === "gap" && value > 0 && value / 1000 === 0)) {
        this.toast("warn", "Supports", field === "gap" ? "Enter the gap in mm (0 or more)." : field === "rate" ? "Enter a spring rate above 0 kN/m." : "Enter a friction coefficient of 0 or more.");
        if (el instanceof HTMLInputElement) el.value = el.defaultValue;
        return;
      }
      if (field === "gap" && (s.kind === "guide" || s.kind === "lineStop")) s.clearanceM = value / 1000;
      else if (field === "friction" && (s.kind === "rest" || s.kind === "guide" || s.kind === "lineStop")) s.friction = value;
      else if (field === "rate" && s.kind === "spring") s.rateKnM = value;
    }
    if (el instanceof HTMLInputElement) {
      if (this.pendingDesign?.field === el) this.clearDesignWarning();
      el.defaultValue = el.value;
    }
    if (this.selection?.kind === "node" && this.selection.id === node.id) this.renderSelectedEditor(false);
    this.scheduleLiveResolve();
  }

  private renderCases(): void {
    const { network, evaluation } = this.bundle;
    const condition = network.conditions.find((item) => item.id === evaluation.stress.conditionId);
    byId("governing-condition").textContent = condition && ["solved", "preview"].includes(this.solveState)
      ? `Stress result · ${condition.name || condition.id}` : "";
    // A solve can finish while the user reads the next cell after pressing Tab.
    // Restore only the same field of the same condition in the current model.
    const active = document.activeElement;
    const keep = !this.historyResetPending && active instanceof HTMLInputElement &&
      active.matches("#cases-table [data-cond]") ? active : undefined;
    const readOnly = engine.mode !== "wasm";
    byId<HTMLButtonElement>("btn-add-condition").disabled = readOnly;
    const cell = (index: number, field: string, value: string, label: string, numeric = true) =>
      `<input class="cell-input${numeric ? " num" : ""}" type="text" ${numeric ? 'inputmode="decimal"' : ""} data-cond="${index}" data-field="${field}" ${readOnly ? "readonly" : ""}
        value="${escapeHtml(value)}" aria-label="${escapeHtml(label)}" />`;
    this.setGridRows("cases-table", network.conditions.map((item, index) => `<tr data-condition-id="${escapeHtml(item.id)}">
      <td>${cell(index, "name", item.name || item.id, `Condition ${index + 1} name`, false)}${index === 0 ? '<span class="row-detail">Primary</span>' : ""}</td>
      <td class="num">${cell(index, "t", item.temperatureC.toFixed(1), `${item.name} temperature`)}</td>
      <td class="num">${cell(index, "p", (item.pressurePa / 1e5).toFixed(2), `${item.name} pressure`)}</td>
      <td class="num">${cell(index, "n", item.cycles ? String(item.cycles) : "", `${item.name} cycles`)}</td>
      <td>${index === 0 || readOnly ? "" : `<button type="button" class="icon-close" data-remove-cond="${index}" aria-label="Remove ${escapeHtml(item.name)}" title="Remove this condition">×</button>`}</td>
    </tr>`), 5, "No operating conditions.");
    if (this.pendingConditionFocus !== undefined) {
      const input = document.querySelector<HTMLInputElement>(`#cases-table [data-cond="${this.pendingConditionFocus}"][data-field="t"]`);
      this.pendingConditionFocus = undefined;
      input?.focus();
      input?.select();
    } else if (keep) {
      const next = document.querySelector<HTMLInputElement>(
        `#cases-table [data-cond="${keep.dataset.cond}"][data-field="${keep.dataset.field}"]`);
      if (next && next.closest("tr")?.dataset.conditionId === keep.closest("tr")?.dataset.conditionId) {
        next.focus({preventScroll:true});
        next.setSelectionRange(keep.selectionStart,keep.selectionEnd);
      }
    }
  }

  /** Edits one cell of the operating conditions table; bad values put the old one back. */
  private editCondition(input: HTMLInputElement): void {
    const condition = this.bundle.network.conditions[Number(input.dataset.cond)];
    if (!condition || input.readOnly) return;
    const raw = input.value.trim().replace(",", ".");
    const value = Number(raw);
    const field = input.dataset.field;
    if (field === "name") {
      if (!raw || input.value.trim() === condition.name) {
        input.value = input.defaultValue;
        return this.restoreDesignValue(input);
      }
      condition.name = input.value.trim();
    } else if (field === "t" && raw && validTemperature(value)) {
      condition.temperatureC = value;
    } else if (field === "p" && raw && validGaugePressure(value)) {
      condition.pressurePa = value * 1e5;
    } else if (field === "n" && (!raw || (Number.isSafeInteger(value) && value > 0))) {
      if (raw) condition.cycles = value;
      else delete condition.cycles;
    } else {
      this.toast("warn", "Operating conditions", field === "n" ? "Cycles must be a whole number above zero, or empty for the code default."
        : field === "p" ? pressurePrompt : temperaturePrompt);
      input.value = input.defaultValue;
      return this.restoreDesignValue(input);
    }
    this.clearDesignWarning();
    // The name is part of the calculation record, reports and revision history.
    this.scheduleLiveResolve();
  }

  private addCondition(): void {
    const net = this.bundle.network;
    const base = net.conditions[0];
    let k = net.conditions.length + 1;
    while (net.conditions.some((c) => c.id === `OPE${k}`)) k++;
    net.conditions.push({
      id: `OPE${k}`, name: `Operating ${k}`,
      temperatureC: base?.temperatureC ?? net.installTemperatureC, pressurePa: base?.pressurePa ?? 0,
    });
    this.pendingConditionFocus = net.conditions.length - 1;
    this.scheduleLiveResolve();
  }

  private rowButton(identifier: string, detail?: string): string {
    return `<button type="button" class="row-select" aria-pressed="false"><strong>${escapeHtml(identifier)}</strong>${detail
      ? `<span class="row-detail">${escapeHtml(detail)}</span>` : ""}</button>`;
  }

  private setGridRows(id: string, rows: string[], columns: number, empty: string): void {
    byId<HTMLTableElement>(id).tBodies[0].innerHTML = rows.length ? rows.join("")
      : `<tr><td colspan="${columns}" class="empty-hint">${escapeHtml(empty)}</td></tr>`;
  }

  private setStressScope(scope: "case" | "envelope"): void {
    this.scope = scope;
    if (scope === "envelope") this.showDeformed = false;
    this.showResults("stress");
    this.applyCase();
  }

  /** One data source for the legend, tree, viewport, ranking and status bar. */
  private stressRatios(): Map<number, number> {
    if (this.scope === "envelope") return new Map(this.bundle.evaluation.stress.elements.map(e => [e.edgeId, e.governingRatio]));
    return new Map((this.selectedCase()?.stresses ?? []).map(s => [s.edgeId, s.ratio]));
  }

  private stressBasis(): string {
    const lc = this.selectedCase();
    return this.scope === "envelope" || !lc ? "SUS / EXP envelope" : `${lc.name} ${lc.type}`;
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
        (max, el) => el[key] !== undefined && el[key] > (max?.[key] ?? -Infinity) ? el : max, undefined);
      return row?.[key] !== undefined ? [{ name, id: row.edgeId, ratio: row[key] }] : [];
    });
    const ratio = (value: number) => `${(value * 100).toFixed(1)}%`;
    const envelope = this.scope === "envelope";
    const active = this.selectedCase();
    byId("envelope-summary").hidden = !envelope;
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-stress-scope]")) {
      const on = btn.dataset.stressScope === this.scope;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    const peak = byId("scope-peak");
    const failFilter = document.querySelector<HTMLButtonElement>('[data-stress-filter="fail"]')!;
    failFilter.textContent = envelope ? "Failing" : "Ratio > 100%";
    failFilter.title = envelope ? "Stress, wall or material temperature failures" : "Excess stress ratios in the selected case only";
    const current = [...this.stressRatios()].sort(([a,x],[b,y]) => y - x || a - b);
    const best = current[0];
    const tied = best ? current.filter(([,r]) => Math.abs(r - best[1]) < 1e-9) : [];
    const ids = (rows: [number, number][]) => rows.slice(0, 4).map(([id]) => `E${id}`).join(", ") + (rows.length > 4 ? ` +${rows.length - 4}` : "");
    peak.textContent = `${this.stressBasis()} · ${best ? `Max ${ratio(best[1])} at ${ids(tied)}` : active?.stressStatus ?? "No stress check"}`;
    peak.classList.toggle("over", !!best && best[1] > 1);
    const jump = byId<HTMLButtonElement>("governing-case");
    const worst = this.caseSet.cases.find(c => (c.type === "EXP" || c.type === "SUS") &&
      c.stresses?.some(e => Math.abs(e.ratio - stress.maxRatio) < 1e-9));
    const design = designSummary(this.bundle.evaluation);
    jump.hidden = (stress.maxRatio <= 1 && design.check?.basis !== "estimate") || (!envelope && !!worst && worst.key === active?.key) || (envelope && !worst);
    jump.textContent = `${worst ? `${worst.name} ${worst.type}` : "Envelope"} · ${ratio(stress.maxRatio)} →`;
    jump.onclick = () => {
      document.querySelector<HTMLButtonElement>('[data-stress-filter="all"]')?.click();
      if (worst) this.selectCase(worst.key);
      else this.setStressScope("envelope");
      if (this.rankedRuns.length) this.reviewRun(0);
    };
    const verdict = byId("stress-verdict");
    const pumps = (stress.pumpChecks ?? []).filter(p => p.passed !== true);
    const approval = (stress.pumpChecks ?? []).filter(p => p.requiresPurchaserApproval);
    const pending = stress.unverifiedSifNodes;
    const warning = baseResultWarning(this.bundle.evaluation);
    const notes = [this.solveState === "preview" ? "Static preview" : "",
      design.reason.includes(warning) ? "" : warning, design.reason,
      pumps.length ? `API 610: ${pumps.map(p => p.label).join(", ")} — see Pump loads` : "",
      approval.length ? "API 610 purchaser approval required for " + approval.map(p=>p.label).join(", ") : "",
      pending.length ? `${this.rangeReviewOnly || warning ? "INCOMPLETE" : stressVerdict(stress.pass, pending)}: ${sifReview(pending)}` : "",
      stress.elements.some(e => !e.pressureThicknessOk) ? "Wall thickness flagged" : "",
      stress.elements.some(e => e.temperatureWithinLimits === false) ? "Temperature outside material limits" : "",
    ].filter(Boolean);
    const { designVerdict } = this.bundle.evaluation;
    verdict.hidden = this.resultGrid !== "stress" || (designVerdict === "pass" && !notes.length);
    verdict.replaceChildren();
    if (designVerdict !== "pass" || notes.length) {
      const note = document.createElement("span");
      const label = document.createElement("strong");
      label.textContent = design.label;
      note.append(label, notes.length ? " · " + notes.join(" · ") : "");
      verdict.append(note);
      if (designVerdict !== "pass" && collectIssues(this.bundle).length) {
        const review = document.createElement("button");
        review.type = "button";
        review.textContent = "Review issues →";
        review.onclick = () => this.openFindings();
        verdict.append(review);
      }
    }
    verdict.dataset.tone = designVerdict === "fail" ? "fail" : designVerdict === "incomplete" || approval.length ? "warn" : "neutral";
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
    byId("btn-flanges").onclick = () => {
      if (this.solveState !== "solved" && this.stressDraft !== "validated") {
        this.toast("warn", "Flange Engineering", "Open a solved model or validated structural draft first.");
        return;
      }
      const sites = flangeSites(this.bundle.network, this.catalog);
      if (!sites.length) { this.toast("warn","Flange Engineering","Add a pipe first."); return; }
      this.viewer.move.close();
      this.setDrawingFocus(false);
      this.viewer.clearMode();
      this.viewer.clearPressure();
      this.showDeformed = false;
      this.applyCase();
      this.sideReview.flanges({
        sites, network: toWasmNetwork(this.bundle.network), selection: this.selection,
        book: this.flangeBook, download: downloadText, project: this.bundle.network.name,
        inspect: (site, cls) => this.viewer.inspectJoint(site, cls),
        focus: site => {
          if (this.viewer.isIsolated) { this.viewer.setIsolation(null); this.syncIsolation(); }
          if (site) this.viewer.focusJoint(site.nodeId,site.equipment);
          else this.viewer.setViewPreset("fit");
        },
        design: cut => {
          this.sideReview.close();
          this.openCommandTool("checkFlangeDesign", cut);
        },
      });
      this.viewer.resize();
      this.viewer.setViewPreset("fit");
    };
    byId("btn-vectors").onclick = () => {
      this.viewer.move.close();
      if (this.sideReview.reactionCase) { this.sideReview.close(); return; }
      const cases = this.caseSet.cases;
      const lc = this.selectedCase();
      const primary = lc?.reactions?.length ? lc :
        cases.find(c => c.reactions?.length && c.conditionId === lc?.conditionId) ?? cases.find(c=>c.reactions?.length);
      if (!primary) return;
      this.setDrawingFocus(false);
      this.viewer.clearMode();
      this.showDeformed = false;
      this.selectCase(primary.key);
      this.sideReview.reactions(cases,primary,this.units,key=>this.selectCase(key),()=>{
        this.sideReview.close();
        byId("btn-reactions").click();
      });
      this.viewer.resize();
      this.viewer.setViewPreset("fit");
    };
    byId<HTMLButtonElement>("btn-deformed").addEventListener("click", () => {
      this.viewer.move.close();
      this.sideReview.close();
      this.showDeformed = !this.showDeformed;
      if (this.showDeformed) this.scope = "case";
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
      if (this.showSupportLegend) {
        this.supportFilter = "all";
        this.supportDetail = false;
        if (!this.drawingFocus && !document.fullscreenElement && innerWidth >= 1140) this.setPanel("properties", true);
        byId("properties").querySelector(".property-scroll")!.scrollTop = 0;
        this.viewer.setDisplayOptions({ supports: true });
        this.syncDisplayControls();
      }
      this.renderSupportLegend();
    });
    byId<HTMLButtonElement>("btn-units").addEventListener("click", () => {
      this.sideReview.close();
      this.viewReview.report.invalidate();
      document.querySelector<HTMLDialogElement>(".case-comparison[open]")?.close();
      this.units = new Units(this.units.system === "SI" ? "English" : "SI");
      try {
        window.localStorage.setItem(UNITS_KEY, this.units.system);
      } catch {
        // Display preference only.
      }
      this.renderUnitsStatus();
      this.renderSupportLegend();
      this.applyViewerUnits();
      if (this.splitCases) this.syncSplitLabels();
      if (this.mode === "temperature") this.renderLegend();
      this.renderReviewContext();
      this.renderHydraulicsTables();
      this.syncTableSelection();
      this.renderPumps();
      if (["solved", "preview"].includes(this.solveState)) this.renderStressTables();
      this.renderProjectOverview();
      this.renderCaseTables();
      this.renderReports();
    });
    byId("btn-report-window").addEventListener("click", () => {
      if (this.solveState !== "solved" && this.solveState !== "preview") return;
      if (!this.reportWindow.open()) {
        this.toast("warn", "Window blocked", "Allow pop-ups for this site or continue in Reports.");
        return;
      }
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
      if (this.reportId === "supportLoads") return void this.outputReports("sheet");
      const tables = buildReport(this.reportId, this.bundle, this.caseSet, this.units, this.reportCaseKeys(), this.currentSupportSheets(), this.scheduledVessels, this.strokeReview.limits);
      downloadText(`${slugify(this.bundle.network.name)}-${this.reportId}.csv`, tablesToCsv(tables), "text/csv;charset=utf-8");
    });
    byId<HTMLButtonElement>("btn-report-csv-all").addEventListener("click", () => void this.outputReports("csv"));
    byId("nozzle-assign").addEventListener("submit", event => {
      event.preventDefault();
      const id = Number(byId<HTMLSelectElement>("nozzle-point").value);
      const input = byId<HTMLInputElement>("nozzle-tag");
      if (!input.value.trim() || !vesselPoints(this.bundle.network).some(n => n.id === id)) return;
      this.scheduledVessels.set(id, input.value.trim());
      input.value = "";
      this.renderReports();
    });
    byId("btn-compare-station").onclick = () => this.compareCases("displacements");
    byId("btn-compare-support").onclick = () => this.compareCases("restraints");
    byId("btn-compare-element").onclick = byId("btn-compare-stress").onclick = () => this.compareCases("elements");
    byId("report-body").addEventListener("click", event => {
      const row = (event.target as Element).closest<HTMLButtonElement>("button[data-locate-id]");
      if (row) return this.locateCaseResult(row);
      const target = (event.target as Element).closest<HTMLButtonElement>("button[data-nozzle-node],button[data-pressure-edge]");
      if (target) {
        if (this.solveState !== "solved" && this.solveState !== "preview") return;
        const isEdge = target.dataset.pressureEdge !== undefined;
        const id = Number(target.dataset.pressureEdge ?? target.dataset.nozzleNode);
        if (isEdge && !this.bundle.network.edges.some(e => e.id === id)) return;
        if (this.layout === "table") this.setLayout("split");
        if (this.viewer.isIsolated) {
          this.viewer.setIsolation(null);
          this.syncIsolation();
        }
        if (isEdge && target.dataset.pressureCase) this.selectCase(target.dataset.pressureCase);
        this.handleSelect({kind: isEdge ? "edge" : "node", id}, true);
        if (isEdge) this.viewer.focusEdge(id);
        else this.viewer.focusNode(id);
        return;
      }
      const button = (event.target as Element).closest<HTMLButtonElement>("button[data-support-node]");
      if (!button) return;
      const id = Number(button.dataset.supportNode);
      const sheet = this.currentSupportSheets()?.sheets.find(s => s.conditionId === button.dataset.supportCondition);
      if (!sheet?.supports.some(s => s.nodeId === id) || !this.bundle.network.nodes.some(n => n.id === id)) return;
      const showSeat = window.innerWidth >= 1000 && sheet.supports.some(s => s.nodeId === id && s.verticalSeat);
      if (showSeat && this.viewer.isIsolated) {
        this.viewer.setIsolation(null);
        this.syncIsolation();
      }
      this.handleSelect({kind:"node", id}, true);
      this.focusSupport(id);
      if (showSeat) {
        this.viewer.clearMode();
        this.viewer.move.close();
        if (this.showDeformed) { this.showDeformed = false; this.applyCase(); }
        this.setMode("model", false);
        this.sideReview.showSeats(sheet, id, () => this.showResults("reports"), button.dataset.supportReference === "SUS");
        this.viewer.resize();
      }
    });
    byId("save-support-links").onclick = async () => {
      const state = this.currentSupportSheets();
      if (!state?.links || !this.stabileoReady(state)) return;
      const links = state.links;
      const record = await writeLinks(links);
      if (this.currentSupportSheets()?.links !== links || !this.stabileoReady(state)) return;
      downloadText(slugify(this.bundle.network.name)+"-support-links.json",record,"application/json");
      this.savedLinks = links;
      this.updateLinkReview(state);
      this.renderReports();
    };
    const linkFile = byId<HTMLInputElement>("support-links-file");
    byId("load-support-links").onclick = () => linkFile.click();
    linkFile.onchange = async () => {
      const file = linkFile.files?.[0];
      linkFile.value = "";
      if (!file || this.solveState !== "solved") return;
      const read = ++this.linkRead;
      this.linkProblem = "Reading support links…";
      this.refreshLinkReview();
      try {
        const links = await readLinks(await file.text());
        if (this.linkRead !== read) return;
        this.savedLinks = links;
        this.linkProblem = "";
      } catch {
        if (this.linkRead !== read) return;
        this.linkProblem = "Invalid support links file. Load the original file or clear the comparison.";
      }
      this.refreshLinkReview();
    };
    byId("clear-support-links").onclick = () => {
      this.linkRead++;
      this.savedLinks = undefined;
      this.linkProblem = "";
      this.refreshLinkReview();
    };
    bindStructureExchange(() => {
      const state = this.currentSupportSheets();
      return this.solveState === "solved" && this.bundle.evaluation.stress.converged && this.stabileoModel &&
        state?.exports && this.stabileoReady(state) ? {
          network: this.bundle.network, model: this.stabileoModel, sheets: state.sheets, exports: state.exports, cases: this.caseSet.cases,
        } : undefined;
    }, downloadText);
    byId<HTMLButtonElement>("btn-report-stabileo").addEventListener("click", () => {
      const slug = slugify(this.bundle.network.name);
      const state = this.currentSupportSheets();
      if (!state || !this.stabileoReady(state)) return;
      state.sheets.forEach((sheet, i) => {
        // Distinct condition IDs can normalize to the same file name.
        const prefix = state.sheets.length > 1 ? String(i + 1).padStart(2, "0") + "-" : "";
        const name = `${slug}-support-loads-${prefix}${slugify(sheet.conditionId)}`;
        const e = state?.exports?.[i];
        const fragment = e?.fragment ?? sheet.stabileoFragment;
        if (fragment) downloadText(`${name}.stabileo.txt`, fragment, "text/plain;charset=utf-8");
        if (e?.mergedModel) downloadText(`${name}-merged.stabileo.txt`, e.mergedModel, "text/plain;charset=utf-8");
      });
    });
    for (const id of ["stabileo-dx", "stabileo-dy", "stabileo-dz", "stabileo-rot", "stabileo-tol"]) {
      byId<HTMLInputElement>(id).addEventListener("input", () => {
        if (this.reference?.source === "loads") this.syncStructurePlacement();
        else this.clearance.clear();
        this.invalidateStabileoExports();
        this.stabileoTimer = window.setTimeout(() => this.refreshStabileoExports(), 250);
      });
    }
    const modelFile = byId<HTMLInputElement>("stabileo-model-file");
    byId<HTMLButtonElement>("btn-stabileo-model").addEventListener("click", () => modelFile.click());
    modelFile.addEventListener("change", async () => {
      const file = modelFile.files?.[0];
      modelFile.value = "";
      if (!file) return;
      const read = ++this.loadModelRead;
      this.readingLoadModel = true;
      this.invalidateStabileoExports();
      let text: string;
      try {
        text = await file.text();
      } catch {
        if (read === this.loadModelRead) {
          this.readingLoadModel = false;
          this.toast("fail", "Support loads", "Could not read the structural model. Previous destination retained.");
          this.refreshStabileoExports();
        }
        return;
      }
      if (read !== this.loadModelRead) return;
      this.readingLoadModel = false;
      this.stabileoModel = { name: file.name, text };
      if (this.reference?.source === "loads") this.clearStructure();
      if (!this.reference) this.showStructure(this.stabileoModel.text, file.name, "loads");
      this.renderStabileoModelName();
      this.refreshStabileoExports();
    });
    byId<HTMLButtonElement>("btn-stabileo-model-clear").addEventListener("click", () => {
      this.loadModelRead++;
      this.readingLoadModel = false;
      this.stabileoModel = null;
      if (this.reference?.source === "loads") this.clearStructure();
      this.renderStabileoModelName();
      this.refreshStabileoExports();
    });
    byId<HTMLButtonElement>("btn-report-sheet-json").addEventListener("click", () => {
      const sheets = this.currentSupportSheets()?.sheets ?? [];
      if (!sheets.length) return;
      // A plant sheet never carries the unplaced code cached by the solver.
      const plant = sheets.map(({ stabileoFragment: _fragment, ...sheet }) => sheet);
      const body = plant.length === 1 ? plant[0] : plant;
      downloadText(`${slugify(this.bundle.network.name)}-support-loads.json`, JSON.stringify(body, null, 2), "application/json");
    });
    byId("btn-report-template").onclick = () => {
      openPrintTemplate(this.printTemplate, this.caseSet, next => {
        this.printTemplate = next;
        this.reportRequest++;
        byId("print-root").replaceChildren();
        this.showPrintSelection();
      });
    };
    byId<HTMLButtonElement>("btn-report-print").addEventListener("click", () => void this.outputReports("print"));
    window.addEventListener("afterprint", () => document.body.classList.remove("printing-report"));
    this.renderUnitsStatus();
    this.renderSupportLegend();
  }

  private renderUnitsStatus(): void {
    byId("units-name").textContent = this.units.system;
    byId("units-detail").textContent = ` · ${this.units.describe()}`;
  }

  private focusSupport(id: number): void {
    this.setLayout("drawing");
    this.viewer.resize();
    if (this.supportDetail) this.viewer.focusSupportDetail(id);
    else this.viewer.focusNode(id);
  }

  private renderSupportLegend(): void {
    const el = byId<HTMLElement>("support-legend");
    const button = byId<HTMLButtonElement>("btn-support-legend");
    button.classList.toggle("active", this.showSupportLegend);
    button.setAttribute("aria-pressed", String(this.showSupportLegend));
    el.hidden = !this.showSupportLegend;
    if (el.hidden) {
      this.viewer.setSupportTagFilter("all");
      return;
    }
    const floating = this.drawingFocus || !!document.fullscreenElement || innerWidth < 1140 || byId("properties").classList.contains("compact-overview");
    const host = document.querySelector(floating ? ".model-frame" : "#properties .property-scroll")!;
    if (el.parentElement !== host) host.prepend(el);
    const nodes = this.bundle.network.nodes.filter(n => n.support.kind !== "free");
    const selected = this.selection;
    const node = nodes.find(n => selected?.kind === "node" && n.id === selected.id);
    if (this.supportFilter !== "all" && (!nodes.some(n => n.support.kind === this.supportFilter)
      || (node && node.support.kind !== this.supportFilter))) this.supportFilter = "all";
    this.viewer.setSupportTagFilter(this.supportFilter);
    const group = nodes.filter(n => this.supportFilter === "all" || n.support.kind === this.supportFilter);
    const index = node ? group.indexOf(node) : -1;
    const symbol = SUPPORT_SYMBOLS.find(s => s.kind === node?.support.kind);
    const lc = ["solved", "preview"].includes(this.solveState) ? this.selectedCase() : undefined;
    const reaction = lc?.reactions?.find(r => r.nodeId === node?.id);
    let contact = "";
    if (node && lc && ["guide","lineStop","rest"].includes(node.support.kind)) {
      const gap = "clearanceM" in node.support ? node.support.clearanceM : undefined;
      if (gap !== undefined) contact += `<p>Gap · ${this.units.fmt("displacement",gap) + " " + this.units.label("displacement")}</p>`;
      if (this.solveState === "solved" && lc.conditionId && (lc.key === "ope:"+lc.conditionId || lc.key === "sus:"+lc.conditionId)) {
        this.ensureSupportSheets();
        const state = this.currentSupportSheets();
        const sheet = state?.sheets.find(s => s.conditionId === lc.conditionId);
        const contacts = sheet?.supports.find(s => s.nodeId === node.id)?.gaps;
        if (!contacts?.length) contact += `<p class="contact-state">${escapeHtml(state?.status ?? "No contact results")}</p>`;
        for (const item of contacts ?? []) {
          const f = lc.type === "OPE" ? item.operating : item.sustained;
          const warning = !sheet?.converged || f.unsettled;
          const label = warning ? "Unsettled" : f.status;
          const force = (v:number) => this.units.fmt("force",v) + " " + this.units.label("force");
          contact += `<p class="contact-state" data-state="${escapeHtml(label)}">G${item.gapId} · ${escapeHtml(label)} · ${item.normal.map(n=>+n.toFixed(2)).join(", ")}
            ${warning || label === "n/a" ? "" : "<br>Normal " + force(f.normalKn) + " · Friction " + force(Math.hypot(...f.frictionKn))}</p>`;
        }
      }
    }
    const available = node && lc && !reaction ? this.caseSet.cases.filter(c => c.reactions?.some(r => r.nodeId === node.id)) : [];
    const display = this.viewer.getDisplayOptions();
    const u = this.units;
    const components = (values: number[], quantity: "force" | "moment") =>
      `<tr><th>${u.label(quantity)}</th>${values.map(v => `<td>${u.fmt(quantity, v)}</td>`).join("")}</tr>`;
    let transfer="";
    let motion: ((el: HTMLElement)=>void) | undefined;
    if (node && this.stabileoModel && this.solveState==="solved" && lc?.conditionId &&
      (lc.key==="ope:"+lc.conditionId || lc.key==="sus:"+lc.conditionId)) {
      this.ensureSupportSheets();
      const sheets=this.currentSupportSheets();
      const i=sheets?.sheets.findIndex(s=>s.conditionId===lc.conditionId) ?? -1;
      const sheet=sheets?.sheets[i], out=sheets?.exports?.[i];
      const target=out?.supports.find(s=>s.nodeId===node.id)?.target;
      const load=sheet?.supports.find(s=>s.nodeId===node.id)?.loads[sheet.cases.findIndex(c=>c.id===lc.type)];
      if(target && out) {
        const length=(v:number)=>u.fmt("displacement",v)+" "+u.label("displacement");
        const name=target.kind==="member" ? "M"+target.memberId+" @ "+length(target.aM) : target.kind==="node" ? "N"+target.modelNodeId : target.kind;
        const angle=out.placement.rotationZDeg ?? 0;
        const rot=(x:number,y:number,z:number)=> {
          const a=angle*Math.PI/180;
          return [x*Math.cos(a)-y*Math.sin(a),x*Math.sin(a)+y*Math.cos(a),z];
        };
        transfer='<p class="transfer">Export · '+escapeHtml(this.stabileoModel.name)+" · "+name+
          ("distanceM" in target ? " · offset "+length(target.distanceM):"")+" · tolerance "+length(out.toleranceM)+"</p>";
        if(load && sheet?.converged && (target.kind==="member" || target.kind==="node"))
          transfer+='<p>Pipe on support · rack XYZ · Rz '+angle+'° · '+lc.type+' raw sheet</p><table aria-label="Rack loads"><tbody>'+
            components(rot(load[0],load[1],load[2]),"force")+components(rot(load[3],load[4],load[5]),"moment")+'</tbody></table>';
        if (load && sheet?.converged && "distanceM" in target && target.distanceM > 1e-9)
          transfer += "<p>Moments above are at the pipe node. The structural file adds the offset moment at the target.</p>";
        const pipe=lc.displacements?.find(d=>d.nodeId===node.id && !d.bendPoint)?.disp.translationM;
        if(pipe && target.kind==="node" && sheet?.converged) {
          const model=this.stabileoModel;
          transfer+='<details class="rack-motion"><summary>Relative motion · '+escapeHtml(lc.key)+'</summary>'+
            '<p>Rack N'+target.modelNodeId+' · XYZ (mm) · comparison only</p>'+
            '<div><button data-template>Template</button><button data-load>Load JSON</button><button data-clear>Clear</button></div>'+
            '<input type="file" accept=".json" aria-label="Rack displacement file" hidden><small></small><span role="alert"></span>'+
            '<div>'+[..."XYZ"].map(axis=>'<input type="number" step="any" aria-label="Rack '+axis+' mm" placeholder="'+axis+'">').join("")+'</div><output></output></details>';
          motion=panel=>bindMotion(panel,model,out,lc.key,target.modelNodeId,
            text=>downloadText("rack-motion-"+slugify(lc.key)+".json",text,"application/json"),
            mm=>"Pipe − rack · pipe XYZ ("+u.label("displacement")+") · "+
              relativeMotion(pipe,mm,angle).map(v=>u.fmt("displacement",v)).join(" / "));

        }
      }
    }
    const filters = SUPPORT_SYMBOLS.map(s => {
      const count = nodes.filter(n => n.support.kind === s.kind).length;
      return `<button data-kind="${s.kind}" title="${escapeHtml(s.detail)}" aria-pressed="${this.supportFilter === s.kind}" ${count ? "" : "disabled"}>
        ${supportGlyph(s.kind, s.color)}${escapeHtml(s.label)}<b>${count}</b></button>`;
    });
    el.innerHTML = `<header>Supports · ${nodes.length}
      <button data-tags aria-pressed="${display.supports && display.supportTags}">Tags</button>
      <button aria-label="Close support review">×</button></header>
      <div class="support-types">${filters.join("")}</div>
      ${nodes.length ? `<div class="support-step">
        <button data-step="-1" aria-label="Previous support">‹</button>
        <button data-kind="all" aria-pressed="${this.supportFilter === "all"}">All</button>
        <button data-step="0" title="Focus support">${node ? "N" + node.id + " · " + (index + 1) + " / " + group.length : "Find first"}</button>
        <button data-step="1" aria-label="Next support">›</button></div>` : ""}
      ${symbol ? `<div class="support-step">
        <button data-view="detail">Detail</button><button data-view="post">Support</button><button data-view="line">Full line</button>
      </div><p><b>${symbol.label}</b> · ${symbol.detail}</p>
        <p>Reactions · ${lc ? escapeHtml(lc.name + " " + lc.type + (lc.type==="OPE" ? " · adjusted" : "")) : "Solve to update"}</p>
        ${reaction ? `<table aria-label="Support reaction components"><thead><tr><th>Global</th><th>X</th><th>Y</th><th>Z</th></tr></thead>
          <tbody>${components(reaction.forceKn, "force")}${components(reaction.momentKnm, "moment")}</tbody></table>`
          : lc ? `<p>${escapeHtml(lc.reactionsNA ?? "No reaction for this support.")}</p>` : ""}` : ""}
      ${contact}${transfer}
      ${available.length ? `<label class="support-case">Show reactions
        <select aria-label="Switch to case with reactions"><option value="">Choose case</option>
        ${available.map(c => `<option value="${escapeHtml(c.key)}">${escapeHtml(c.name + " " + c.type)}</option>`).join("")}</select></label>` : ""}
      ${this.viewer.hasDeformedShape ? `<p><span class="legend-deformed"></span> Deformed ×${this.deformScale} · <span class="legend-ghost"></span> Undeformed</p>` : ""}
      ${this.catalog?.accessories.some(row => row.family==="pipeShoe")
        ? '<button data-shoe-drawings>Pipe shoe drawings…</button>' : ""}
      <small>Support geometry is schematic.</small>`;
    const drawings = el.querySelector<HTMLButtonElement>("[data-shoe-drawings]");
    if (drawings) drawings.onclick = () => {
      const net=this.bundle.network, catalog=this.catalog;
      if(!catalog) return;
      try {
        openShoeSheets(net,catalog,node?.id,()=>this.bundle.network===net && this.catalog===catalog,
          (id,tag,rev,svg)=>downloadText(`shoe-N${id}-${slugify(tag).slice(0,48)}-rev-${slugify(rev).slice(0,32)}.svg`,
            svg,"image/svg+xml;charset=utf-8"));
      } catch (error) { this.toast("warn","Pipe shoe drawings",String(error)); }
    };
    motion?.(el.querySelector<HTMLElement>(".rack-motion")!);
    el.querySelector<HTMLButtonElement>("header button:last-child")!.onclick = () => button.click();
    el.querySelector<HTMLButtonElement>("[data-tags]")!.onclick = () => {
      const d = this.viewer.getDisplayOptions();
      this.viewer.setDisplayOptions({ supports: true, supportTags: !(d.supports && d.supportTags) });
      this.syncDisplayControls();
    };
    const chooser = el.querySelector("select");
    if (chooser) chooser.onchange = () => { if (chooser.value) this.selectCase(chooser.value); };
    for (const button of el.querySelectorAll<HTMLButtonElement>("[data-view]")) {
      button.onclick = () => {
        if (!node) return;
        if (button.dataset.view === "line") return this.fitPiping();
        this.supportDetail = button.dataset.view === "detail";
        this.focusSupport(node.id);
      };
    }
    for (const control of el.querySelectorAll<HTMLButtonElement>("[data-kind], [data-step]")) {
      control.onclick = () => {
        if (control.dataset.kind) this.supportFilter = control.dataset.kind as typeof this.supportFilter;
        const candidates = nodes.filter(n => this.supportFilter === "all" || n.support.kind === this.supportFilter);
        const step = Number(control.dataset.step ?? 0);
        const current = node ? candidates.indexOf(node) : -1;
        const next = current < 0 ? (step < 0 ? candidates.length - 1 : 0) : (current + step + candidates.length) % candidates.length;
        const target = candidates[next];
        if (!target) return;
        this.handleSelect({kind: "node", id: target.id}, true);
        this.focusSupport(target.id);
        const selector = control.dataset.kind ? `[data-kind="${control.dataset.kind}"]` : `[data-step="${step}"]`;
        el.querySelector<HTMLButtonElement>(selector)?.focus({preventScroll: true});
      };
    }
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
    this.resetSupportSheets();
  }

  private selectedCase(): LoadCase | undefined {
    return this.caseSet.cases.find((c) => c.key === this.selectedCaseKey);
  }

  private rebuildCases(): void {
    document.querySelector<HTMLDialogElement>(".case-comparison[open]")?.close();
    document.querySelector<HTMLDialogElement>("#stress-guide[open]")?.close();
    document.querySelector<HTMLDialogElement>("#print-template[open]")?.close();
    this.caseSet = buildLoadCases(this.bundle, this.occasionalRuns, this.hydroResult);
    if (!this.caseSet.cases.some((c) => c.key === this.selectedCaseKey)) {
      this.selectedCaseKey = defaultCaseKey(this.bundle, this.caseSet);
    }
    const options = this.caseSet.cases.map((c) =>
      `<option value="${escapeHtml(c.key)}">${escapeHtml(`${c.name} ${c.type} · ${caseCombination(c)}`)}</option>`).join("");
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
    const ratios = ready && this.mode === "stress" ? this.stressRatios() : new Map<number, number>();
    this.explorer.setRatios(ratios);
    this.rankedRuns = Array.from(ratios).filter(([,ratio]) => Number.isFinite(ratio))
      .sort(([a,x],[b,y]) => y - x || a - b);
    if (this.band != null) this.rankedRuns = this.rankedRuns.filter(([,r]) => stressRatioColor(r) === B313_STRESS_BANDS[this.band!].color);
    this.viewer.setStressTags(this.rankedRuns.slice(0, 3));
    this.reviewIndex = 0;
    this.syncReview();
    this.renderStatusMax(ready);
  }

  /** Governing B31.3 ratio of the case on screen, in the status bar (red above 100 %). */
  private renderStatusMax(ready: boolean): void {
    const el = byId("status-max");
    const rows = ready ? [...this.stressRatios()] : [];
    const top = rows.filter(([, r]) => Number.isFinite(r)).sort((a, b) => b[1] - a[1])[0];
    el.hidden = !top;
    if (!top) return;
    const basis = this.stressBasis();
    el.textContent = `Max ${(top[1] * 100).toFixed(1)}% at E${top[0]} · ${basis}`;
    el.classList.toggle("over", top[1] > 1);
    el.title = `Highest B31.3 stress ratio · ${basis}`;
  }

  private syncReview(): void {
    const runs = this.rankedRuns;
    byId("stress-review").hidden = !runs.length;
    if (!runs.length) return;
    const [id,ratio] = runs[this.reviewIndex];
    const button = byId("review-focus");
    button.textContent = `${this.reviewIndex+1}/${runs.length} · E${id} · ${(ratio*100).toFixed(1)}%`;
    button.classList.toggle("over",ratio > 1);
    button.title = `Focus E${id} · ranked by ${this.stressBasis()}`;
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
    this.explorer.update(this.bundle.network, ready ? this.caseSet.cases : [], supportLabel, this.catalog?.lines);
    this.renderProjectOverview();
  }

  private renderLoadInspector() {
    const panel=byId("load-inspector");
    panel.hidden=byId("properties").dataset.section!=="loads";
    if(panel.hidden) return;
    const u=this.units, selection=this.selection,net=this.bundle.network;
    const lc=["solved","preview"].includes(this.solveState) ? this.selectedCase() : undefined;
    const edge=selection?.kind==="edge" ? net.edges.find(e=>e.id===selection.id) : undefined;
    const ids=edge ? [edge.from,edge.to] : selection?.kind==="node" ? [selection.id] : [];
    const row=(q:"force"|"moment"|"displacement",v:number[])=>'<tr><th>'+u.label(q)+'</th>'+
      v.map(n=>'<td>'+u.fmt(q,n)+'</td>').join("")+'</tr>';
    const section=(title:string,rows:string)=>'<div>'+title+'</div><table><thead><tr><th>Global</th><th>X</th><th>Y</th><th>Z</th></tr></thead><tbody>'+rows+'</tbody></table>';
    panel.innerHTML='<h3>'+escapeHtml(lc ? lc.name+" · "+lc.type : "Solve to update")+'</h3>'+
      (ids.length ? ids.map(id=>{
        const node=net.nodes.find(n=>n.id===id);
        if(!node) return "";
        const f=node.externalLoadKn, imposed=node.imposedDisplacementM;
        const caseLoad=lc?.type==="OPE" && lc.conditionId ? net.stressData?.cases?.[lc.conditionId]?.loads?.[id] : undefined;
        const reaction=lc?.reactions?.find(r=>r.nodeId===id);
        const motion=lc?.displacements?.find(d=>d.nodeId===id && !d.bendPoint);
        return '<h4>N'+id+' · '+escapeHtml(node.name||supportLabel(node.support))+'</h4>'+
          (f ? section("Applied · base input",row("force",f.slice(0,3))+row("moment",f.slice(3))) : "")+
          (caseLoad ? section("Applied · operating case",row("force",caseLoad.slice(0,3))+row("moment",caseLoad.slice(3))) : "")+
          (!f && !caseLoad ? '<p>No direct nodal load</p>' : "")+
          (imposed?section("Imposed · input",row("displacement",imposed)):"")+
          (reaction?section(lc?.type==="OPE" ? "Support on pipe · adjusted" : "Support on pipe",row("force",reaction.forceKn)+row("moment",reaction.momentKnm)):
            '<p>'+escapeHtml(lc?.reactionsNA ?? "No reaction reported")+'</p>')+
          (motion?section("Translation",row("displacement",motion.disp.translationM)):"");
      }).join("") : '<p>Select a node or a run to inspect its ends.</p>');
  }

  private renderProjectOverview(): void {
    const net = this.bundle.network;
    const ready = this.solveState === "solved" || this.solveState === "preview";
    const lc = ready ? this.selectedCase() : undefined;
    this.explorer.sync(this.selection, lc?.key);
    const overview = byId("project-overview");
    const cond = net.conditions.find(c => c.id === lc?.conditionId) ?? (net.conditions.length === 1 ? net.conditions[0] : undefined);
    const pipes = net.edges.filter(e => e.kind.kind === "pipe");
    const sizes = new Set(pipes.map(e => `DN${e.kind.dn} Sch ${e.kind.schedule}`));
    const spec = sizes.size === 1 ? [...sizes][0] : `${sizes.size} pipe specs`;
    byId("drawing-spec").textContent = `${spec}  ·  ${net.nodes.length} nodes  ·  ${net.edges.length} elements`;

    this.syncOverview();
    this.renderLoadInspector();
    overview.hidden = !!this.selection;
    if (this.selection) return;
    const row = (k: string, v: string) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`;
    const sections = new Map<string, number>();
    for (const {kind} of net.edges) if (kind.kind === "pipe") {
      const spec = `DN${kind.dn} · Sch ${kind.schedule}`;
      sections.set(spec, (sections.get(spec) ?? 0) + 1);
    }
    const design = ready && this.bundle.evaluation.designVerdict !== "pass" ? designSummary(this.bundle.evaluation) : undefined;
    const critical = this.scope === "case" && lc ? caseGoverning(lc) : undefined;
    const elements = this.bundle.evaluation.stress.elements;
    const envelope = ready ? elements.reduce<(typeof elements)[number] | undefined>(
      (best,e) => !best || e.governingRatio > best.governingRatio ? e : best, undefined) : undefined;
    const peak = this.scope === "case" ? critical : envelope && {edgeId: envelope.edgeId, ratio: envelope.governingRatio};
    // Wall allowance per run as the solver takes it: the run's imported value, else the line's.
    const sectionData = net.stressData?.sections;
    const allowances = [...new Set(net.edges.map((e) =>
      +(((sectionData?.[String(e.id)]?.corrosionAllowanceM ?? net.stressData?.corrosionAllowanceM ?? 0) * 1000).toFixed(2))))]
      .sort((a, b) => a - b);
    const corrosionText = allowances.length > 1 ? `${allowances[0]}–${allowances.at(-1)} mm (per run)` : `${allowances[0] ?? 0} mm`;
    const operating = cond ? `${this.units.fmt("temperature",cond.temperatureC)} ${this.units.label("temperature")}` : "—";
    const pressure = cond ? `${this.units.fmt("pressure",cond.pressurePa)} ${this.units.label("pressure")}` : "—";
    const material = [...new Set(pipes.map(e => net.materials[e.material]?.name ?? e.material))].join(", ");
    const failed = ready ? elements.filter(e => !e.pass).sort((a,b) => b.governingRatio-a.governingRatio) : [];
    const checks = ready ? (this.bundle.evaluation.stress.pumpChecks ?? []) : [];
    const pumps = checks.filter(p => p.passed === false);
    const approval = checks.filter(p => p.requiresPurchaserApproval);
    overview.innerHTML = `<h3>Line data</h3><dl>${row("Design code", "ASME B31.3")}
      ${row("Material", material || "—")}${row("Pipe spec", spec)}${row("Corrosion allow.", corrosionText)}</dl>
      <h3>Conditions · ${escapeHtml(cond?.id ?? "—")}</h3><dl>
      ${row("Operating", operating)}${row("Pressure", pressure)}${row("Installation", `${this.units.fmt("temperature",net.installTemperatureC)} ${this.units.label("temperature")}`)}</dl>
      ${lc ? `<h3>Active case</h3><dl>${row(lc.name + " · " + lc.type, caseCombination(lc))}${row("Check", lc.codeCheck || lc.stressStatus || "—")}</dl>` : ""}
      ${peak ? `<h3>${critical ? "Case utilization" : "Code envelope"}</h3>
        <button id="focus-critical" title="Locate governing run" class="critical-run ${peak.ratio>1?"over":""}">
        <span>E${peak.edgeId} · Focus run</span><strong>${(peak.ratio*100).toFixed(1)}%</strong>
        <i style="width:${Math.min(100,Math.max(0,peak.ratio*100))}%"></i></button>` : ""}
      ${design ? `<button type="button" class="all-findings" title="${escapeHtml(design.reason)}">${design.label} · Review issues →</button>` : ""}
      ${approval.length ? `<h3>Purchaser approval required</h3>${approval.map(p => `<button class="finding" data-pump data-focus-edge="${p.edgeId ?? ""}"><b>API 610</b><span>${escapeHtml(p.label)}</span><strong>Annex F</strong></button>`).join("")}` : ""}
      ${failed.length || pumps.length ? `<h3>Failed checks · envelope</h3>
      ${failed.slice(0,4).map(e => `<button class="finding" data-focus-edge="${e.edgeId}"><b>E${e.edgeId}</b><span>${e.temperatureWithinLimits === false ? "Temperature" : !e.pressureThicknessOk ? "Wall thickness" : (e.expansionRatio ?? 0) > (e.sustainedRatio ?? 0) ? "Expansion" : "Sustained"}</span><strong>${e.governingRatio > 1 ? `${(e.governingRatio*100).toFixed(1)}%` : "FAIL"}</strong></button>`).join("")}
      ${pumps.slice(0,4).map(p => `<button class="finding" data-pump data-focus-edge="${p.edgeId ?? ""}"><b>API 610</b><span>${escapeHtml(p.label)}</span><strong>FAIL</strong></button>`).join("")}
      ${design ? "" : '<button class="all-findings">Review all issues →</button>'}` : ""}
      ${sections.size > 1 ? `<h3>Pipe specifications</h3><dl>${Array.from(sections, ([spec,n]) => row(spec, String(n))).join("")}</dl>` : ""}`;
    overview.querySelector(".all-findings")?.addEventListener("click", () => this.openFindings());
    for (const btn of overview.querySelectorAll<HTMLButtonElement>("[data-focus-edge]")) {
      btn.onclick = () => {
        if (!btn.dataset.focusEdge) return this.switchTab("issues");
        const id = Number(btn.dataset.focusEdge);
        if (btn.hasAttribute("data-pump")) {
          byId("pump-result-grid").dataset.pump = String(id);
          this.showResults("pumps");
        } else {
          const result = elements.find(e => e.edgeId === id);
          const match = this.caseSet.cases.find(c => (c.type === "EXP" || c.type === "SUS") &&
            c.stresses?.some(e => e.edgeId === id && Math.abs(e.ratio - (result?.governingRatio ?? -1)) < 1e-9));
          if (match && result?.pressureThicknessOk && result.temperatureWithinLimits !== false) {
            this.selectCase(match.key);
            this.showResults("stress");
          } else this.setStressScope("envelope");
          document.querySelector<HTMLButtonElement>('[data-stress-filter="all"]')?.click();
        }
        this.handleSelect({kind: "edge",id},true);
        this.viewer.focusEdge(id);
      };
    }
    if (peak) overview.querySelector<HTMLButtonElement>("#focus-critical")!.onclick = () => {
      this.showResults("stress");
      this.handleSelect({kind:"edge",id:peak.edgeId},true);
      this.viewer.focusEdge(peak.edgeId);
    };
  }

  private selectCase(key: string, retainReport = false): void {
    if (!this.caseSet.cases.some((c) => c.key === key)) return;
    this.selectedCaseKey = key;
    this.scope = "case";
    this.applyCase(retainReport);
    this.renderProjectOverview();
  }

  /** Pushes the selected case to the viewport, the case tables, the legend and the reports. */
  private applyCase(retainReport = false): void {
    this.viewer.clearPressure();
    const lc = this.selectedCase();
    const hasResults = this.solveState === "solved" || this.solveState === "preview";
    byId<HTMLSelectElement>("case-select").value = this.selectedCaseKey ?? "";
    this.syncExplorerRatios();
    this.viewer.setCaseResults(hasResults && this.scope === "case" ? this.stressRatios() : null, hasResults ? lc : undefined);
    if (hasResults) {
      this.renderStressSummary();
      this.renderStressTables();
    }
    this.renderLoadInspector();
    this.viewer.setCaseDisplacements(hasResults ? lc?.displacements ?? null : null);
    const points = hasResults && this.showDeformed ? lc?.displacements ?? null : null;
    const compare = byId<HTMLSelectElement>("deform-compare");
    const alternatives = this.caseSet.cases.filter(c => c.displacements?.length && c.key !== lc?.key);
    const other = alternatives.find(c => c.key === compare.value);
    compare.replaceChildren(new Option("Compare…", ""), ...alternatives.map(c =>
      new Option("◆ " + c.name + " " + c.type + " · " + caseCombination(c), c.key)));
    compare.value = other?.key ?? "";
    compare.classList.toggle("comparing", !!other);
    const comparison = points ? other?.displacements : undefined;
    if (this.deformAuto) this.deformScale = this.viewer.autoDeformScale(lc?.displacements, comparison);
    this.viewer.setDeformedShape(points, comparison, this.deformScale);
    const split = byId<HTMLButtonElement>("btn-compare-split");
    split.disabled = !points || !other;
    if (split.disabled) this.splitCases = false;
    split.setAttribute("aria-pressed",String(this.splitCases));
    this.syncSplitLabels();
    const vectors = byId<HTMLButtonElement>("btn-vectors");
    vectors.disabled = !hasResults || !this.bundle.evaluation.stress.converged || !this.caseSet.cases.some(c=>c.reactions?.length);
    this.sideReview.followCase(vectors.disabled ? undefined : lc ?? undefined);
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
    if (!retainReport && (this.resultGrid === "reports" || this.reportWindow.active)) this.renderReports();
  }

  private syncSplitLabels(): void {
    if (!this.splitCases) {
      this.viewer.setSplitCases();
      return;
    }
    const lc = this.selectedCase();
    const key = byId<HTMLSelectElement>("deform-compare").value;
    const other = this.caseSet.cases.find(c => c.key === key);
    const label = (c:LoadCase) => {
      const peak = c.displacements!.reduce((v,p)=>Math.max(v,Math.hypot(...p.disp.translationM)),0);
      const value = this.units.fmt("displacement",peak,3)+" "+this.units.label("displacement");
      return [c.name+" "+c.type,c.conditionId,c.variantOf?"held":null,"Max |u| "+value,
        c.verified===false?"Unverified":null].filter(Boolean).join(" · ");
    };
    this.viewer.setSplitCases(lc?.displacements && other?.displacements ? [label(lc),label(other)] : undefined);
  }

  private syncDeformControls(): void {
    const lc = this.selectedCase();
    byId("deform-controls").hidden = !(this.showDeformed && lc?.displacements);
    byId<HTMLInputElement>("deform-scale").value = String(Math.log10(Math.max(1, this.deformScale)));
    byId("btn-deform-animate").setAttribute("aria-pressed", String(this.deformAnimated));
    byId("deform-scale-value").textContent = `×${this.deformScale.toLocaleString("en-US")}${this.deformAuto ? " auto" : ""}`;
    if (this.showSupportLegend) this.renderSupportLegend();
  }

  private openCaseResult(key: string, result: string | undefined, restore: boolean): void {
    if (this.solveState !== "solved" && this.solveState !== "preview") return;
    const lc = this.caseSet.cases.find(c => c.key === key);
    if (!lc) return;
    this.selectCase(key);
    // Selecting a case rebuilds this table. Use the case key and the
    // standard report commands, never a row index or a previous report.
    if (result === "stress" && lc.stresses?.length) {
      this.showResults("stress");
      if (this.stressFilter !== "all" || this.band !== undefined) document.querySelector<HTMLButtonElement>('[data-stress-filter="all"]')!.click();
    } else if (result === "displacements" && lc.displacements?.length) {
      byId("btn-motion").click();
    } else if (result === "restraints" && lc.reactions?.length) {
      byId("btn-reactions").click();
    } else {
      if (restore) byId("load-cases-table").querySelector<HTMLButtonElement>('.case-selected button')?.focus();
      return;
    }
    byId("tab-button-results").focus({preventScroll:true});
  }

  private renderLoadCaseTable(): void {
    const set = this.caseSet;
    const governing = this.bundle.evaluation.stress.governingConditionId;
    const governingName = this.bundle.network.conditions.find((c) => c.id === governing)?.name || governing;
    byId("load-cases-meta").textContent = `${set.cases.length} cases · L numbers are local to this model${governing ? ` · governing condition ${governingName}` : ""}`;
    const results = (lc: LoadCase) => {
      const button = (kind: "stress" | "displacements" | "restraints", label: string) =>
        `<button type="button" class="btn btn-xs" data-case-result="${kind}" aria-label="${escapeHtml(`${lc.name} ${lc.type} · ${label}`)}">${label}</button>`;
      const note = (summary: string, reason?: string) =>
        `<span class="case-na" title="${escapeHtml(reason ?? summary)}">${escapeHtml(summary)}</span>`;
      return [
        lc.stresses?.length ? button("stress", "Stress")
          : note(lc.stressStatus ? `Stress · ${lc.stressStatus}` : "No stresses", lc.stressNA),
        lc.displacements?.length ? button("displacements", "Displacements")
          : note("No nodal motion data", lc.displacementsNA),
        lc.reactions?.length ? button("restraints", "Reactions")
          : note(lc.type === "EXP" ? "No EXP reactions" : "No reaction data", lc.reactionsNA),
      ].join("");
    };
    this.setGridRows("load-cases-table", set.cases.map((lc) => {
      const g = caseGoverning(lc);
      const edge = g ? this.bundle.network.edges.find((e) => e.id === g.edgeId) : undefined;
      const gov = g ? `<span class="ratio-value"><span class="swatch" style="background:${stressRatioColor(g.ratio)}"></span>${(g.ratio * 100).toFixed(1)}%</span>
        <span class="row-detail">${edge ? `${edge.from}–${edge.to}` : `E${g.edgeId}`}</span>`
        : `<span class="na-hint" title="${escapeHtml(lc.stressNA ?? "")}">${escapeHtml(lc.stressStatus ?? "n/a")}</span>`;
      return `<tr class="case-row${lc.key === this.selectedCaseKey ? " case-selected" : ""}${lc.variantOf ? " case-variant" : ""}"
          data-case-key="${escapeHtml(lc.key)}" title="${escapeHtml(lc.description)}" aria-selected="${lc.key === this.selectedCaseKey}">
        <td><button class="row-select" type="button" aria-label="Select ${escapeHtml(lc.name)} ${lc.type}" aria-pressed="${lc.key === this.selectedCaseKey}">${escapeHtml(lc.name)}</button></td>
        <td>${escapeHtml(caseCombination(lc))}<span class="row-detail">${escapeHtml(lc.description)}</span></td>
        <td><span class="case-type" data-type="${lc.type}">${lc.type}</span></td>
        <td class="case-code">${escapeHtml(lc.codeCheck)}</td>
        <td class="num">${gov}</td>
        <td><div class="case-avail">${results(lc)}</div></td>
      </tr>`;
    }), 6, "No load cases.");
    byId("basic-loads").innerHTML = set.basic.length
      ? `Basic loads: ${set.basic.map((b) => `<code title="${escapeHtml(b.description)}">${escapeHtml(b.name)}</code> ${escapeHtml(b.description)}`).join(" · ")}` +
        (set.actionNote ? `<br>${escapeHtml(set.actionNote)}` : "")
      : "";
  }

  /** Restraint loads and displacements of the selected case (Supports tab). */
  private renderCaseTables(): void {
    const lc = this.selectedCase();
    const u = this.units;
    const nodeMap = new Map(this.bundle.network.nodes.map((n) => [n.id, n]));
    const head = (cells: string[]) => cells.map((c, i) => `<th${i > 1 ? ' class="num"' : ""}>${escapeHtml(c)}</th>`).join("");
    const caseLabel = lc ? `${lc.name} ${lc.type} · ${caseCombination(lc)}` : "No case";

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
      : `<tr><td colspan="8" class="empty-hint">${escapeHtml(lc?.reactionsNA ?? "No support reactions reported.")}${
        // Offer the cases that do carry restraint loads, so the table is one click away.
        this.caseSet.cases.filter((c) => c.reactions?.length).map((c) =>
          ` <button type="button" class="btn btn-xs" data-goto-case="${escapeHtml(c.key)}">Show ${escapeHtml(`${c.name} ${c.type}`)}</button>`).join("")}</td></tr>`;

    byId<HTMLTableElement>("displacements-table").tHead!.rows[0].innerHTML = head(["Node", "Point",
      u.head("DX", "displacement"), u.head("DY", "displacement"), u.head("DZ", "displacement"),
      u.head("RX", "rotation"), u.head("RY", "rotation"), u.head("RZ", "rotation")]);
    const points = lc?.displacements ?? [];
    const motion = lc?.displacementCombo ? `${lc.name} ${lc.type} · ${lc.displacementCombo}` : caseLabel;
    byId("displacements-meta").textContent = points.length ? `${motion} · ${points.length} points` : motion;
    this.resultRows.render(byId("displacements-table"), largeModel(this.bundle.network), () => points.length
      ? points.map((d) => {
        const node = nodeMap.get(d.nodeId);
        return `<tr class="clickable" data-select-node="${d.nodeId}">
          <td>${this.rowButton(`N${d.nodeId}`, node?.name)}</td><td>${d.bendPoint ? `bend ${d.bendPoint}` : "node"}</td>
          ${d.disp.translationM.map((v) => `<td class="num">${u.fmt("displacement", v)}</td>`).join("")}
          ${d.disp.rotationRad.map((v) => `<td class="num">${u.fmt("rotation", v)}</td>`).join("")}</tr>`;
      }).join("")
      : `<tr><td colspan="8" class="empty-hint">${escapeHtml(lc?.displacementsNA ?? "No displacements reported.")}</td></tr>`);
    this.syncTableSelection();
  }

  private compareCases(report: "restraints" | "elements" | "displacements"): void {
    const { bundle, caseSet, units, solveState, resultGrid } = this;
    const element = report === "elements";
    const current = () => this.bundle === bundle && this.caseSet === caseSet && this.units === units
      && this.solveState === solveState && (solveState === "solved" || solveState === "preview")
      && !bundle.evaluation.unlinkedPreview && this.resultGrid === resultGrid && this.dockTab === "results"
      && (resultGrid === "reports" ? this.reportId === report : element && resultGrid === "stress");
    if (!current()) return;
    const motion = report === "displacements";
    const compare = motion ? compareStationCases : element ? compareElementCases : compareSupportCases;
    compare({
      bundle, set: caseSet, units, current, preview: solveState === "preview",
      selectedId: this.selection?.kind === (element ? "edge" : "node") ? this.selection.id : undefined,
      selectedPoint: motion && this.viewer.locatedPoint?.nodeId === this.selection?.id
        ? this.viewer.locatedPoint?.bendPoint : undefined,
      active: this.selectedCaseKey,
      download: (id, csv, point) => {
        const file = motion ? `N${id}${point ? "-" + point : ""}-displacements`
          : element ? `E${id}-stresses` : `N${id}-reactions`;
        downloadText(`${slugify(bundle.network.name)}-${file}.csv`, csv, "text/csv;charset=utf-8");
      },
      locate: (id, key, point) => {
        if (!current()) return;
        if (resultGrid === "stress") {
          this.reportId = report;
          this.switchResultGrid("reports");
        }
        // Preserve All cases. Otherwise show the requested case in the dock.
        if (!this.reportCaseKeys().includes(key)) {
          if (this.reportCase === SELECTED_CASE) this.selectCase(key);
          else {
            this.reportCase = key;
            byId<HTMLSelectElement>("report-case-select").value = key;
            this.renderReports();
          }
        }
        const buttons = byId("report-body").querySelectorAll<HTMLButtonElement>(`[data-locate-id="${id}"]`);
        const button = [...buttons].find(b => b.dataset.locateCase === key && b.dataset.locatePoint === point);
        if (button) this.locateCaseResult(button);
      },
    });
  }

  private locateCaseResult(button: HTMLButtonElement): void {
    if (this.reportId !== button.dataset.locateReport || this.resultGrid !== "reports" || this.dockTab !== "results"
      || (this.solveState !== "solved" && this.solveState !== "preview") || this.bundle.evaluation.unlinkedPreview) return;
    const id = Number(button.dataset.locateId);
    const key = button.dataset.locateCase;
    if (!key || !this.reportCaseKeys().includes(key)) return;
    const cases = this.caseSet.cases.filter(c => c.key === key);
    if (cases.length !== 1) return;
    const lc = cases[0];
    const kind = this.reportId === "elements" ? "edge" : "node";
    let point: CasePoint | undefined;
    if (kind === "edge") {
      if (!this.bundle.network.edges.some(e => e.id === id) || lc.stresses?.filter(s => s.edgeId === id).length !== 1) return;
    } else {
      const node = this.bundle.network.nodes.find(n => n.id === id);
      if (!node) return;
      if (this.reportId === "displacements") {
        const matches = lc.displacements?.filter(d => d.nodeId === id && d.bendPoint === button.dataset.locatePoint);
        if (matches?.length !== 1) return;
        point = matches[0];
        if (!point.bendPoint && !point.positionM.every((v, i) => v === node.position[i])) return;
      } else if (this.reportId !== "restraints" || lc.reactions?.filter(r => r.nodeId === id).length !== 1) return;
    }

    const dock = byId("inspector-body");
    const wrap = button.closest<HTMLElement>(".table-wrap")!;
    const { scrollTop, scrollLeft } = wrap;
    const dockTop = dock.scrollTop;
    if (this.layout === "table") this.setLayout("split");
    if (this.sideReview.open && (this.reportId !== "restraints" || !this.sideReview.reactionCase)) this.sideReview.close();
    this.viewer.clearMode();
    this.viewer.move.close();
    if (this.viewer.isIsolated) {
      this.viewer.setIsolation(null);
      this.syncIsolation();
    }
    this.viewReview.revealTarget(kind, id, point);
    if (this.reportId === "restraints" && !this.viewer.getDisplayOptions().supports) {
      this.viewer.setDisplayOptions({ supports: true });
      this.syncDisplayControls();
    }
    if (this.selectedCaseKey !== key || this.scope !== "case" || this.showDeformed) {
      this.showDeformed = false;
      // Locating a row changes only the active case. Pinned and all-case tables
      // already contain this exact result, even in a detached report window.
      this.selectCase(key, this.reportCase !== SELECTED_CASE);
    }
    if (kind === "edge") {
      if (this.band !== undefined || this.stressFilter !== "all")
        document.querySelector<HTMLButtonElement>('[data-stress-filter="all"]')!.click();
      this.setMode("stress", false);
    } else if (point) this.setMode("displacement", false);
    this.handleSelect({ kind, id }, false, false, { point });
    this.viewer.resize();
    if (kind === "edge") this.viewer.focusEdge(id);
    else this.viewer.focusNode(id);

    // A selected-case report can be rebuilt. Match the case and physical station.
    const current = byId("report-body").querySelector<HTMLButtonElement>("[data-locate-id][aria-current]");
    if (!current) return;
    current.focus({ preventScroll: true });
    current.closest(".table-wrap")!.scrollTo(scrollLeft, scrollTop);
    dock.scrollTop = dockTop;
    current.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private markCurrentCaseRow(): void {
    if (this.resultGrid !== "reports" || !["restraints", "elements", "displacements"].includes(this.reportId)) return;
    const body = byId("report-body");
    body.querySelector("[data-locate-id][aria-current]")?.removeAttribute("aria-current");
    const point = this.reportId === "displacements" ? this.viewer.locatedPoint?.bendPoint : undefined;
    let current: HTMLButtonElement | undefined;
    if (this.selection?.kind === (this.reportId === "elements" ? "edge" : "node")) {
      for (const button of body.querySelectorAll<HTMLButtonElement>(`[data-locate-id="${this.selection.id}"]`)) {
        if (button.dataset.locateCase === this.selectedCaseKey && button.dataset.locatePoint === point) {
          current = button;
          current.setAttribute("aria-current", "true");
          break;
        }
      }
    }
    this.reportFind.current(current);
  }

  private reportCaseKeys(): string[] {
    if (this.reportCase === ALL_CASES) return this.caseSet.cases.map((c) => c.key);
    if (this.reportCase === SELECTED_CASE) return this.selectedCaseKey ? [this.selectedCaseKey] : [];
    return [this.reportCase];
  }

  private catalog?:VisualCatalog;
  private catalogRead=0;
  // Only the exact history entry can recover a removed catalog. Reused IDs are insufficient.
  private catalogHistory = new WeakMap<HistoryEntry,VisualCatalog>();
  private rememberCatalog() {
    if (this.catalog && this.history.current) this.catalogHistory.set(this.history.current,this.catalog);
  }
  private applyCatalog(data?:VisualCatalog, automatic=false) {
    if (!automatic) this.catalogHistory = new WeakMap();
    this.catalogRead++;
    this.sideReview.closeFlanges();
    document.querySelector<HTMLDialogElement>("#shoe-sheets[open]")?.close();
    this.catalog=data;
    if (data && this.history.current?.snapshot === snapshotNetwork(this.bundle.network)) this.rememberCatalog();
    this.clearance.clear();
    this.viewer.setCatalog(data);
    this.viewReview.report.invalidate();
    if(this.showSupportLegend) this.renderSupportLegend();
    if (this.mode === "property") this.renderLegend();
    byId("catalog-status").textContent=data ? [data.spec,data.source,data.revision,data.valves.length+" valves",
      data.accessories.length+" accessories",data.reducers.length+" reducers",data.lines.length+" line assignments",data.envelopes.length+" envelopes",...(data.equipmentMeshes?.length ? [data.equipmentMeshes.length+" GLB · export catalog to retain"] : []),
      data.equipmentMeshes?.length || data.accessories.some(a=>a.template)?"Declared · visual only":"Declared · schematic"].join(" · ") : "Schematic · no catalog loaded";
    this.refreshProject();
    this.renderReviewContext();
  }

  private async resolveCatalog(text:string,rev:number) {
    const data=JSON.parse(text);
    if(Array.isArray(data?.valves)) {
      for(const v of data.valves) {
        if(v && typeof v==="object") delete v.native;
        if(v?.faceM!=="native") continue;
        if(!["gate","globe","check","ball","control"].includes(v.family) ||
          !["150","300","600"].includes(v.pressureClass) || !Number.isInteger(v.dn))
          throw Error("Invalid native catalog lookup.");
        const entry=await engine.lookupValve(v.family,Number(v.pressureClass),v.dn);
        if(rev!==this.catalogRead) throw Error("Catalog changed.");
        v.faceM=entry.lengthM;
        v.native=true;
      }
    }
    return parseCatalog(JSON.stringify(data),this.bundle.network);
  }

  private bindCatalog() {
    byId("project-catalog").onclick=byId("catalog-edit").onclick=()=>{
      const net=this.bundle.network, rev=this.catalogRead;
      editCatalog(net,this.selection,this.catalog,async(data,target)=>{
        const catalog=data ? await this.resolveCatalog(JSON.stringify(data),rev) : undefined;
        if(this.catalogRead!==rev || this.bundle.network!==net) throw Error("Model changed. Reopen the editor.");
        this.explorer.resetFilters();
        this.applyCatalog(catalog);
        this.handleSelect(target,true);
      },()=>{
        if(this.catalog) downloadText("visual-catalog.json",JSON.stringify(catalogFile(this.catalog),null,2),"application/json");
      });
    };
    const input=byId<HTMLInputElement>("catalog-file");
    byId("catalog-open").onclick=()=>input.click();
    byId("catalog-clear").onclick=()=>this.applyCatalog();
    byId("catalog-template").onclick=()=>{
      const template={spec:"",source:"",revision:"",
        lines:this.bundle.network.edges.map(e=>({edge:e.id,dn:e.kind.dn,system:"",line:""})),
        valves:this.bundle.network.edges.filter(e=>e.kind.kind==="valve").map(e=>({edge:e.id,dn:e.kind.dn,
          pressureClass:"",family:"",actuator:"",connection:"",faceM:null})), accessories:[],reducers:[],envelopes:[]};
      downloadText("visual-catalog.json",JSON.stringify(template,null,2),"application/json");
    };
    input.onchange=async()=>{
      const file=input.files?.[0];
      input.value="";
      if(!file) return;
      this.clearance.clear();
      const rev=++this.catalogRead;
      try {
        const text=await file.text();
        if(rev!==this.catalogRead) return;
        const catalog=await this.resolveCatalog(text,rev);
        if(rev===this.catalogRead) this.applyCatalog(catalog);
      } catch(error) {
        if(rev===this.catalogRead) byId("catalog-status").textContent="Rejected · "+String(error)+(this.catalog?" · retained "+this.catalog.spec:"");
      }
    };
  }

  private validateCatalog(net:PipingNetwork) {
    if(!this.catalog) return;
    try { parseCatalog(JSON.stringify(this.catalog),net); }
    catch (err) {
      if (this.catalog.equipmentMeshes?.length) this.toast("warn", "Visual catalog removed", String(err) + " Undo the edit or reload a compatible catalog.");
      this.applyCatalog(undefined, true);
      byId("catalog-status").textContent="Catalog removed after incompatible network change.";
    }
  }

  private visibleRack() {
    if (this.pendingReference===this.referenceRead) throw Error("Reading rack reference…");
    const ref=this.reference;
    return ref && ref.source!=="demo" && ref.layer.visible ? routeRack(ref.layer,ref.name) : undefined;
  }

  // Never measure against the previous position or a zero substituted for an empty field.
  private syncStructurePlacement(): void {
    if (!this.reference) return;
    const { layer, name, source } = this.reference;
    const ids = source === "loads" ? ["stabileo-dx", "stabileo-dy", "stabileo-dz", "stabileo-rot"]
      : source === "file" ? ["ref-x", "ref-y", "ref-z", "ref-rot"] : [];
    const fields = ids.map(id => byId<HTMLInputElement>(id).valueAsNumber);
    const valid = fields.every(Number.isFinite);
    this.clearance.clear();
    if (valid && fields.length) {
      const [x, y, z, rotationZDeg] = fields;
      layer.place({translationM: [x, y, z], rotationZDeg});
    }
    const toggle = byId<HTMLInputElement>("structure-visible");
    toggle.disabled = !valid;
    layer.visible = valid && toggle.checked;
    this.viewer.move.rackChanged();
    this.viewer.syncRackSeats();
    byId<HTMLButtonElement>("structure-fit").disabled = !layer.visible;
    const caption = byId("structure-caption");
    caption.hidden = valid && !layer.visible;
    caption.textContent = !valid ? "RACK HIDDEN · Complete placement"
      : source === "demo" ? "DEMO RACK · VISUAL ONLY" : "REFERENCE · " + name;
    caption.classList.toggle("invalid-placement", !valid);
  }

  private bindStructure(): void {
    const input = byId<HTMLInputElement>("structure-file");
    byId("structure-offsets").oninput = () => {
      if (this.reference?.source === "file") this.syncStructurePlacement();
    };
    byId("structure-open").onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      this.clearance.clear();
      const read = ++this.referenceRead;
      this.pendingReference = read;
      this.viewer.move.rackChanged();
      try {
        const text = await file.text();
        if (read === this.referenceRead) this.showStructure(text, file.name, "file");
      } catch {
        this.toast("fail", "Structural reference", "Could not read the model file.");
      } finally {
        if (read===this.referenceRead) {
          this.pendingReference=undefined;
          this.viewer.move.rackChanged();
        }
      }
    };
    byId<HTMLInputElement>("structure-fade").onchange = () => {
      this.reference?.layer.setFaded(byId<HTMLInputElement>("structure-fade").checked);
    };
    byId("station-studies").onclick = () => {
      const ref=this.reference, net=this.bundle.network;
      const valid=()=>!!ref && this.reference===ref && ref.layer.visible && this.pendingReference!==this.referenceRead &&
        ref.layer.matrixWorld.equals(ref.layer.matrixWorld.clone().identity()) && this.solveState==="solved" &&
        engine.mode==="wasm" && net===this.bundle.network && this.studySource===snapshotNetwork(net) &&
        ref.text===stationSeatOption(stationFrame,stationSeats);
      if (!valid()) return this.toast("warn","Station studies","Reload HX-201 · proposed seats and keep the original model and steel placement.");
      openStationStudies(valid,downloadText);
    };
    byId("btn-commercial-benchmark").onclick = () => openCommercialBenchmark(downloadText);
    byId("btn-project-studies").onclick = () => {
      const net=this.bundle.network, ref=this.reference, matrix=ref?.layer.matrixWorld.clone();
      const snapshot=snapshotNetwork(net), visible=ref?.layer.visible;
      const valid=()=>net===this.bundle.network && this.solveState==="solved" && engine.mode==="wasm" &&
        this.reference===ref && this.pendingReference!==this.referenceRead && snapshotNetwork(net)===snapshot &&
        (!ref || (ref.layer.visible===visible && ref.layer.matrixWorld.equals(matrix!)));
      if (!valid()) return this.toast("warn","Project studies","Resolve the current model and finish loading any steel reference first.");
      const steel=ref?.source==="file" && visible && matrix?.equals(matrix.clone().identity()) ? {text:ref.text,name:ref.name} : undefined;
      openProjectStudies(net,{format:this.bundle.importFormat??"project",warnings:this.bundle.importWarnings??[],
        records:this.bundle.importWarningRecords??[],steel},valid,downloadText);
    };
    byId("structure-moving").onclick = () => {
      const ref=this.reference, net=this.bundle.network;
      try {
        if (!ref || !this.visibleRack() || engine.mode!=="wasm" || this.solveState!=="solved")
          throw Error("Solve the network and show a geometry-only steel file first.");
        const matrix=ref.layer.matrixWorld.clone(), snapshot=snapshotNetwork(net);
        if (!matrix.equals(matrix.clone().identity())) throw Error("Use steel in plant coordinates. Clear placement offsets first.");
        openSeatResponse(net,ref.text,ref.name,()=>this.reference===ref && ref.layer.visible &&
          this.pendingReference!==this.referenceRead && ref.layer.matrixWorld.equals(matrix) &&
          this.solveState==="solved" && net===this.bundle.network && snapshotNetwork(net)===snapshot,downloadText);
      } catch(error) { this.toast("warn","Moving supports",String(error)); }
    };
    byId("structure-demo").onclick = () => this.showStructure(EXAMPLE_RACK, "Demo rack", "demo");
    byId("structure-clear").onclick = () => this.clearStructure();
    byId("structure-fit").onclick = () => this.viewer.setViewPreset("fit");
    byId<HTMLInputElement>("structure-visible").onchange = () => this.syncStructurePlacement();
  }

  private showStructure(text: string, name: string, source: "demo" | "file" | "loads"): void {
    try {
      const data = engine.structuralPreview(text);
      if (!data.members.length) throw new Error(`No straight members to display. Skipped ${data.skipped}.`);
      const layer = new StructuralLayer(data);
      layer.place();
      const offsets = byId<HTMLDetailsElement>("structure-offsets");
      offsets.hidden = source !== "file";
      offsets.open = false;
      offsets.querySelectorAll("input").forEach(input => { input.value = "0"; });
      this.referenceRead++;
      this.studySource=undefined;
      byId("station-studies").hidden=true;
      this.reference = {layer, source, name, text};
      this.viewer.setStructure(layer);
      this.clearance.reference(layer);
      byId("project-fit-label").textContent = "Fit pipes";
      byId("structure-count").textContent = String(data.members.length);
      const counts = [
        layer.profiles && `${layer.profiles} ${layer.profiles === 1 ? "profile" : "profiles"}`,
        layer.axes && `${layer.axes} ${layer.axes === 1 ? "axis" : "axes"}`,
        layer.skipped && `${layer.skipped} skipped`,
      ].filter(Boolean);
      byId("structure-status").textContent = [name, ...counts].join(" · ");
      byId("structure-actions").hidden = false;
      byId("structure-placement").hidden = source === "demo";
      byId("structure-placement").textContent = source === "loads"
        ? "Linked to Support loads placement. Clear removes only the drawing."
        : "Visible profiles guide rerouting. Reference excluded from project saves and load export.";
      byId<HTMLInputElement>("structure-visible").checked = true;
      byId<HTMLInputElement>("structure-fade").checked = false;
      this.syncStructurePlacement();
    } catch (err) {
      this.toast("warn", "Structural reference", err instanceof Error ? err.message : String(err));
    }
  }

  private clearStructure(): void {
    this.referenceRead++;
    this.reference = undefined;
    this.viewer.move.rackChanged();
    this.viewer.setStructure();
    this.clearance.reference();
    byId("structure-offsets").hidden = true;
    byId("structure-actions").hidden = byId("structure-placement").hidden = byId("structure-caption").hidden = true;
    byId("project-fit-label").textContent = "Fit model";
    byId("structure-count").textContent = "";
    byId("structure-status").textContent = "Reference only · not saved with piping.";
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

  private validStabileoPlacement(): boolean {
    return ["stabileo-dx", "stabileo-dy", "stabileo-dz", "stabileo-rot", "stabileo-tol"].every(id => {
      const v = byId<HTMLInputElement>(id).valueAsNumber;
      return Number.isFinite(v) && (id !== "stabileo-tol" || v >= 0);
    });
  }

  private updateLinkReview(state:SupportSheets): void {
    const waiting = this.linkProblem || (this.savedLinks && !state.links ? "Load the structural model to compare saved links." : "");
    state.linkReview = waiting ? {held:true, message:waiting, rows:[]} :
      this.savedLinks && state.links ? compareLinks(this.savedLinks, state.links) : undefined;
  }

  private refreshLinkReview(): void {
    document.querySelector<HTMLDialogElement>("#structure-exchange[open]")?.close();
    const state = this.currentSupportSheets();
    if (state) this.updateLinkReview(state);
    this.renderReports();
  }

  private stabileoReady(state?: SupportSheets): boolean {
    if (this.solveState !== "solved" || this.linkProblem || state?.linkReview?.held || (this.savedLinks && !state?.links)) return false;
    if (!state?.sheets.length || this.readingLoadModel || !this.validStabileoPlacement() || state.exportStatus) return false;
    const plain = this.stabileoOptions() === null;
    return state.sheets.every((sheet, i) => sheet.converged && sheet.initialStiffnessOnly === false && !sheet.transferIssue &&
      (plain ? !!sheet.stabileoFragment : !!state.exports?.[i]?.fragment &&
        (!this.stabileoModel || !!state.exports[i].mergedModel?.trim())));
  }

  private invalidateStabileoExports(): void {
    document.querySelector<HTMLDialogElement>("#structure-exchange[open]")?.close();
    window.clearTimeout(this.stabileoTimer);
    this.exportRevision++;
    const state = this.currentSupportSheets();
    if (state) {
      state.exports = undefined;
      state.links = undefined;
      this.updateLinkReview(state);
      state.exportStatus = this.validStabileoPlacement() ? "Updating Stabileo export…" : "Check the placement and tolerance.";
    }
    this.renderReports();
    if (this.showSupportLegend) this.renderSupportLegend();
  }

  /** Re-exports the computed sheets with the current placement and structural model (no solve). */
  private refreshStabileoExports(): Promise<void> | undefined {
    this.invalidateStabileoExports();
    const state = this.currentSupportSheets();
    if (!state?.sheets.length || this.readingLoadModel || !this.validStabileoPlacement()) return;
    const revision = this.exportRevision;
    const options = this.stabileoOptions();
    const sheets = state.sheets;
    const blocked = sheets.find(s => s.transferIssue || !s.converged || s.initialStiffnessOnly !== false);
    return (async () => {
      if (blocked) {
        state.exportStatus = "Stabileo export unavailable. " + (blocked.transferIssue ?? "Review support loads.");
      } else if (options?.structuralModel !== undefined && !options.structuralModel.trim()) {
        state.exportStatus = "The structural model is empty. Load another file or clear the destination.";
      } else if (!options) {
        state.exports = undefined;
        state.exportStatus = undefined;
      } else {
        try {
          const exports = [];
          for (const sheet of sheets) exports.push(await engine.exportStabileoLoads(sheet, options));
          if (revision !== this.exportRevision) return;
          if (options.structuralModel !== undefined && exports.some(e => !e.mergedModel?.trim()))
            throw new Error("No merged model was returned. Check the destination.");
          const links = options.structuralModel === undefined ? undefined : await captureLinks(options.structuralModel,sheets,exports);
          if (revision !== this.exportRevision || this.currentSupportSheets() !== state) return;
          state.links = links;
          this.updateLinkReview(state);
          state.exports = exports;
          state.exportStatus = undefined;
        } catch (err) {
          if(revision!==this.exportRevision) return;
          state.exports = undefined;
          state.exportStatus = `Stabileo export not available: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (this.currentSupportSheets() === state) {
        this.renderReports();
        if(this.showSupportLegend) this.renderSupportLegend();
      }
    })();
  }

  private currentSupportSheets(): SupportSheets | undefined {
    return this.solveState === "solved" && this.supportSheets?.bundle === this.bundle ? this.supportSheets.state : undefined;
  }

  private resetSupportSheets(): void {
    this.supportSheets?.controller.abort();
    this.supportSheets = null;
  }

  private ensureSupportSheets(exporting = false): Promise<void> | undefined {
    if (this.solveState !== "solved") return;
    if (this.currentSupportSheets()) {
      if (!exporting || this.supportSheets?.pending || !this.supportSheets?.state.status)
        return this.supportSheets?.pending;
      // A failed worker can be retried by an explicit request. Rendering
      // its diagnostic must not start another calculation by itself.
      this.resetSupportSheets();
    }
    const bundle = this.bundle;
    const state: SupportSheets = { sheets: [], status: "Computing the support load sheet…" };
    const controller = new AbortController();
    this.supportSheets = { bundle, state, controller };
    const inputs = {
      network: bundle.network,
      omitted: this.occasionalRuns.filter(run => run.result.verified !== true).map(run => run.title),
      occasional: this.occasionalRuns.filter(run => run.result.verified === true).map(run => ({
        kind: run.kind === "WIN" ? ("wind" as const) : ("seismic" as const),
        result: run.result,
      })),
    };
    return this.supportSheets.pending = (async () => {
      try {
        const result = exporting && largeModel(bundle.network)
          ? await prepareSheets(inputs, controller.signal) : await computeSheets(inputs);
        if (this.currentSupportSheets() !== state) return;
        if (!result) {
          this.reportRequest++;
          state.status = "Support load preparation stopped. Retry the export to calculate the sheets.";
          this.renderReports();
          this.toast("warn", "Report cancelled", "Preparation stopped. No report was produced.");
          return;
        }
        Object.assign(state, result);
        state.status = undefined;
        await this.refreshStabileoExports();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (state.sheets.length) {
          state.exports = undefined;
          state.exportStatus = `Stabileo export not available: ${message}`;
        } else state.status = `Support load sheet not available: ${message}`;
      }
      if (this.currentSupportSheets() === state) {
        this.renderReports();
        if (this.showSupportLegend) this.renderSupportLegend();
      }
    })().finally(() => {
      if (this.supportSheets?.state === state) this.supportSheets.pending = undefined;
    });
  }

  private renderNozzlePicker(): void {
    const form = byId<HTMLFormElement>("nozzle-assign");
    form.hidden = this.reportId !== "nozzles";
    if (form.hidden) return;
    const select = byId<HTMLSelectElement>("nozzle-point");
    const previous = select.value;
    const choices = vesselPoints(this.bundle.network).filter(n => !this.scheduledVessels.has(n.id));
    select.replaceChildren(...choices.map(n => new Option("N" + n.id + (n.name ? " · " + n.name : ""), String(n.id))));
    if (choices.some(n => String(n.id) === previous)) select.value = previous;
    if (!choices.length) select.add(new Option("No more eligible nodes", ""));
    for (const input of form.querySelectorAll("select, input, button[type=submit]")) input.toggleAttribute("disabled", !choices.length);
    const tags = byId("nozzle-tags");
    tags.replaceChildren();
    for (const [id, tag] of this.scheduledVessels) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = tag + " · N" + id + "  ×";
      button.title = "Remove vessel assignment";
      button.onclick = () => { this.scheduledVessels.delete(id); this.renderReports(); };
      tags.append(button);
    }
  }

  private renderTransferSummary(state?: SupportSheets): void {
    const summary = byId("transfer-summary");
    summary.dataset.tone = "";
    const pending = this.readingLoadModel ? "Reading the structural model…" : state?.status ?? state?.exportStatus;
    if (pending || !state?.sheets.length) {
      summary.textContent = pending || "Computing the support load sheet…";
      if (state?.sheets.length && !this.readingLoadModel && pending !== "Updating Stabileo export…")
        summary.dataset.tone = "warn";
      return;
    }
    if (state.linkReview?.held) {
      summary.dataset.tone = "warn";
      summary.textContent = state.linkReview.message;
      return;
    }
    if (!this.stabileoReady(state)) {
      summary.dataset.tone = "warn";
      summary.textContent = "Structural download unavailable. Review the support sheet and destination.";
      return;
    }
    const n = state.sheets.length;
    const count = n === 1 ? "1 condition" : n + " conditions";
    if (!this.stabileoModel) {
      summary.textContent = count + " · Stabileo fragment only. Each load needs a structural destination. JSON stays in plant axes.";
      return;
    }
    const positions = state.exports!.flatMap(e => e.supports);
    const total = (kind: string) => positions.filter(s => s.target.kind === kind).length;
    const members = total("member"), loose = total("unmatched");
    summary.dataset.tone = loose ? "warn" : "";
    summary.textContent = (state.linkReview ? state.linkReview.message + " " : "") +
      `${count} · ${total("node")} on nodes · ${members} on members · ${loose} unmatched. ` +
      (loose ? "Unmatched loads remain on disconnected nodes. " : "") +
      (members ? "Use the merged model for member loads. " : "") +
      "JSON stays in plant axes.";
  }

  private showPrintSelection(): void {
    const selection = byId("print-selection");
    const plan = printPlan(this.printTemplate, this.caseSet);
    selection.hidden = plan.complete && !this.printTemplate.name;
    selection.textContent = ["Print / PDF", plan.label, plan.detail, plan.warning].filter(Boolean).join(" · ");
  }

  private renderReports(): void {
    // An unsuccessful edit can leave the previous evaluation on the mutated network.
    if (this.solveState !== "solved" && this.solveState !== "preview") return;
    this.showPrintSelection();
    const pressureOption = byId("report-select").querySelector<HTMLOptionElement>('option[value="pressureRanges"]');
    if (pressureOption) {
      pressureOption.hidden = !this.hasPressureChanges;
      if (pressureOption.hidden && this.reportId === "pressureRanges") this.reportId = "summary";
    }
    const perCase = REPORTS.find((r) => r.id === this.reportId)?.perCase ?? false;
    byId("report-case-field").hidden = !perCase;
    const unlinked = !!this.bundle.evaluation.unlinkedPreview;
    byId("btn-compare-support").hidden = this.reportId !== "restraints" || unlinked;
    byId("btn-compare-element").hidden = this.reportId !== "elements" || unlinked;
    byId("btn-compare-station").hidden = this.reportId !== "displacements" || unlinked;
    byId<HTMLSelectElement>("report-select").value = this.reportId;
    const sheetReport = this.reportId === "supportLoads";
    const sheetReady = sheetReport && (this.currentSupportSheets()?.sheets.length ?? 0) > 0;
    byId<HTMLButtonElement>("btn-report-stabileo").hidden = !sheetReport;
    byId<HTMLButtonElement>("btn-report-sheet-json").hidden = !sheetReport;
    byId("stabileo-placement").hidden = !sheetReport;
    byId("transfer-summary").hidden = !sheetReport;
    if (sheetReport) this.renderTransferSummary(this.currentSupportSheets());
    byId<HTMLButtonElement>("btn-report-stabileo").disabled = !sheetReady || !this.stabileoReady(this.currentSupportSheets());
    byId<HTMLButtonElement>("btn-report-sheet-json").disabled = !sheetReady;
    const sheets = this.currentSupportSheets();
    byId<HTMLButtonElement>("save-support-links").disabled = !sheetReady || !sheets?.links || !this.stabileoReady(sheets);
    byId<HTMLButtonElement>("load-support-links").disabled = !sheetReady;
    byId("clear-support-links").hidden = !this.savedLinks && !this.linkProblem;
    const docked = this.resultGrid === "reports";
    const detached = this.reportWindow.active;
    if (!docked && !detached) return;
    if (docked) {
      this.renderNozzlePicker();
      this.strokeReview.render(byId("hanger-stroke"), this.reportId === "hangers", this.bundle, this.caseSet,
        this.units, () => this.renderReports(), downloadText);
    }
    if (sheetReport) this.ensureSupportSheets();
    const tables = buildReport(this.reportId, this.bundle, this.caseSet, this.units, this.reportCaseKeys(), this.currentSupportSheets(), this.scheduledVessels, this.strokeReview.limits);
    if (docked) {
      byId("report-body").innerHTML = tables.map((t) => tableToHtml(t, stressRatioColor)).join("");
      this.reportFind.render(this.reportId);
      this.markCurrentCaseRow();
      if (this.viewer.locatedPoint && (this.reportId !== "displacements" ||
        !byId("report-body").querySelector("[data-locate-id][aria-current]"))) this.viewer.clearReportPoint();
    }
    if (detached) {
      const selected = (id: string) => byId<HTMLSelectElement>(id).selectedOptions[0]?.textContent ?? "";
      const design = designSummary(this.bundle.evaluation);
      this.reportWindow.render({
        project: this.bundle.network.name,
        summary: this.reportId === "summary",
        report: selected("report-select"),
        basis: perCase ? selected(this.reportCase === SELECTED_CASE ? "case-select" : "report-case-select") : "",
        units: this.units.system + " · " + this.units.describe(),
        verdict: design.label,
        reason: design.reason,
        preview: this.solveState === "preview",
        tables,
      }, stressRatioColor);
    }
  }

  /** Keep the ready path synchronous. Never finish an earlier request on a new revision. */
  private async outputReports(kind:"csv" | "sheet" | "print"): Promise<void> {
    if (this.solveState !== "solved" && this.solveState !== "preview") return;
    const request = ++this.reportRequest;
    const {bundle, caseSet, units, reportInfo, loadModelRead, linkRead} = this;
    const plan = kind === "print" ? printPlan(this.printTemplate, caseSet) : undefined;
    const needsSheets = !plan || plan.reports.some(report => report.id === "supportLoads");
    const pending = needsSheets ? this.ensureSupportSheets(true) : undefined;
    const sheets = needsSheets ? this.currentSupportSheets() : undefined;
    if (pending) {
      await pending;
      if (request !== this.reportRequest) return;
      if (this.currentSupportSheets() !== sheets || this.bundle !== bundle ||
          this.caseSet !== caseSet || this.units !== units || this.reportInfo !== reportInfo ||
          this.loadModelRead !== loadModelRead || this.linkRead !== linkRead) {
        this.toast("warn", "Report cancelled", "Report inputs changed during preparation. Check the current revision and try again.");
        return;
      }
    }
    if (sheets && (this.readingLoadModel || sheets.exportStatus === "Updating Stabileo export…")) {
      this.toast("warn", "Support loads", "Wait for the structural destination to finish updating and try again.");
      return;
    }
    const source = sheets ?? {sheets: [], status: "Static preview. Solve the model to calculate support load sheets."};
    const keys = caseSet.cases.map(c => c.key);
    const reports = plan?.reports ?? REPORTS.filter(r => kind !== "sheet" || r.id === "supportLoads");
    const tables = reports.flatMap(r => buildReport(r.id, bundle, caseSet, units,
      plan && r.perCase ? plan.keys : keys, source, this.scheduledVessels, this.strokeReview.limits));
    if (!plan) {
      const name = kind === "sheet" ? "supportLoads" : "stress-report";
      downloadText(`${slugify(bundle.network.name)}-${name}.csv`, tablesToCsv(tables), "text/csv;charset=utf-8");
      return;
    }
    const root = byId("print-root");
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
    const info = this.reportInfo;
    const reference = [info?.project, info?.documentNo, info?.revision && "Rev " + info.revision]
      .filter(Boolean).join(" · ");
    let figures: HTMLElement[];
    try {
      const identity = [this.bundle.network.name, reference, this.units.system, stamp].filter(Boolean).join(" · ");
      figures = this.viewReview.report.figures(identity);
    } catch (error) {
      this.toast("warn", "Check attached views", error instanceof Error ? error.message : "Review views in Reports.");
      return;
    }
    const { stress } = this.bundle.evaluation;
    root.innerHTML = `<h1>${escapeHtml(this.bundle.network.name)} — ASME B31.3 stress report</h1>
      <p class="print-meta">${reference ? escapeHtml(reference) + " · " : ""}Stabileo Piping (engine ${escapeHtml(engine.version)}) · ${stamp} · units ${this.units.system} (${escapeHtml(this.units.describe())})
        · ${designSummary(this.bundle.evaluation).label} ${sifReview(stress.unverifiedSifNodes)} ${ignoredBendReview(stress.ignoredBendNodes)}</p>
      ${tables.map((t) => tableToHtml(t, stressRatioColor, "h2")).join("")}`;
    if (this.solveState === "preview") {
      root.querySelector(".print-meta")!.prepend("Static preview · Saved results without a new calculation · ");
    }
    const issues = [...collectIssues(bundle), ...this.inputIssues];
    for (const { title, result } of this.occasionalRuns) {
      for (const message of result.warnings) issues.push({severity:"warn", source:"OCC · " + title, message});
    }
    for (const message of this.hydroResult?.warnings ?? []) issues.push({severity:"warn", source:"HYD", message});
    const findings = omittedFindings(plan, bundle, caseSet, units, this.scheduledVessels, this.strokeReview.limits);
    root.querySelector(".print-meta")!.after(printScope(plan, issues, findings, this.printTemplate.titleFields ? info : undefined));
    root.append(...figures);
    document.body.classList.add("printing-report");
    window.print();
  }

  private surfaceTemperature = false;
  private renderLegend(): void {
    const thermalKey = this.mode === "temperature" && ["solved","preview"].includes(this.solveState)
      ? JSON.stringify([this.selectedCaseKey, this.surfaceTemperature, this.units.system]) : undefined;
    if (this.viewer.isIsolated && this.viewer.thermalIsolationKey && this.viewer.thermalIsolationKey !== thermalKey) {
      this.viewer.setIsolation(null);
      this.syncIsolation();
    }
    const legendEl = byId<HTMLElement>("color-legend");
    legendEl.hidden = this.mode === "model" || (this.mode !== "property" && !["solved", "preview"].includes(this.solveState));
    if (legendEl.hidden) return;
    if (this.mode === "temperature") {
      const condition = this.selectedCase()?.conditionId;
      const profiles = this.bundle.evaluation.temperatureMaps?.filter(m => m.conditionId === condition);
      const colors = showTemperatures(legendEl, profiles?.length===1 ? profiles[0] : undefined,
        this.bundle.network.edges.map(e=>e.id), this.surfaceTemperature, this.units,
        (ids,label)=>this.toggleIsolation(ids,label,thermalKey),
        ()=>{ this.surfaceTemperature = !this.surfaceTemperature; this.renderLegend(); },
        this.selection?.kind === "edge" ? this.selection.id : undefined);
      this.viewer.setThermalColors(colors);
      return;
    }
    if (this.mode === "property") {
      const select = byId<HTMLSelectElement>("color-property");
      const title = select.options[select.selectedIndex]?.text ?? "Property";
      const groups = this.viewer.propertyLegend();
      legendEl.innerHTML = `
        <span class="legend-title">${escapeHtml(title)} · input</span>
        <span class="legend-items">
          ${groups.map((c,i) => `<button data-property-group="${i}" title="Isolate ${escapeHtml(c.label)}" class="legend-item"><span class="swatch" style="background:${c.color}"></span>${escapeHtml(c.label)}<span class="legend-count">${c.ids.length}</span></button>`).join("")}
        </span>`;
      for (const button of legendEl.querySelectorAll<HTMLButtonElement>("[data-property-group]")) {
        button.onclick = () => {
          const group = groups[Number(button.dataset.propertyGroup)];
          this.toggleIsolation(group.ids, group.label);
        };
      }
      return;
    }
    if (this.mode === "stress") {
      const basis = this.stressBasis() + (this.scope === "case" && !this.selectedCase()?.stresses ? " · no stress check" : "");
      // Runs per band (same cuts as stressRatioColor), as the legends of CAESAR II and
      // AutoPIPE count them, and the governing run.
      const counts = B313_STRESS_BANDS.map(() => 0);
      const cuts = [0.2, 0.4, 0.6, 0.8, 1.0];
      const allRuns = [...this.stressRatios()].filter(([,r])=>Number.isFinite(r)).sort((a,b)=>b[1]-a[1]);
      for (const [, ratio] of allRuns) {
        const band = cuts.findIndex((cut) => ratio <= cut);
        counts[band < 0 ? counts.length - 1 : band] += 1;
      }
      const unchecked = this.bundle.network.edges.length - allRuns.length;
      const top = allRuns[0];
      legendEl.innerHTML = `
        <span class="legend-title">B31.3 utilization · ${escapeHtml(basis)}${top ? ` <span class="legend-max${top[1] > 1 ? " over" : ""}">max ${(top[1] * 100).toFixed(1)}% at E${top[0]}</span>` : ""}</span>
        <span class="legend-items">
          ${B313_STRESS_BANDS.map(
            (b, i) => `<button data-band="${i}" aria-pressed="${this.band === i}" title="Filter by utilization · click again to clear" class="legend-item${counts[i] ? "" : " empty"}"><span class="swatch" style="background:${b.color}"></span>${b.label}<span class="legend-count">${counts[i]}</span></button>`,
          ).join("")}
          ${unchecked > 0 ? `<span class="legend-item"><span class="swatch" style="background:#8c949c"></span>No ratio<span class="legend-count">${unchecked}</span></span>` : ""}
        </span>
      `;
      for (const btn of legendEl.querySelectorAll<HTMLButtonElement>("[data-band]")) {
        btn.onclick = () => {
          const index = Number(btn.dataset.band);
          this.band = this.band === index ? undefined : index;
          this.stressFilter = "all";
          for (const b of document.querySelectorAll<HTMLElement>("[data-stress-filter]")) {
            b.classList.toggle("active",this.band == null && b.dataset.stressFilter === "all");
          }
          this.viewer.setStressBand(this.band == null ? undefined : B313_STRESS_BANDS[index].color);
          this.syncExplorerRatios();
          this.renderStressTables();
          this.renderLegend();
        };
      }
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

    const balance = evaluation.hydraulics.converged && hc.certified;
    const hydUnknown = evaluation.hydraulics.convergenceReported === false || hc.reported === false;
    const hydDot = hydUnknown ? "warn" : balance ? "ok" : "fail";
    const pending = evaluation.stress.unverifiedSifNodes;
    const failedStress = evaluation.issues?.some(i => i.severity === "fail" && i.source === "stress");
    const bendReview = ignoredBendReview(evaluation.stress.ignoredBendNodes);
    const stressDot = failedStress ? "fail"
      : this.rangeReviewOnly || evaluation.evidenceIncomplete || (bendReview && evaluation.designVerdict === "incomplete") ? "warn"
      : !evaluation.stress.pass ? "fail" : sc.certified && !pending.length ? "ok" : "warn";
    const clrDot =
      clr.collisionCount > 0 ? "fail" : evaluation.longSpanEdges.length > 0 ? "warn" : "ok";

    const clrMain =
      clr.collisionCount > 0
        ? `${clr.collisionCount} Clash`
        : clr.minClearanceM >= 999
          ? "Clear"
          : `${clr.minClearanceM.toFixed(2)} m`;

    const certText = evaluation.stress.convergenceReported === false ? "Convergence not reported"
      : !evaluation.stress.converged ? "Solver did not converge"
      : sc.reported === false ? "Bound not reported"
      : sc.certified
      ? sc.maxRatioUpperBound !== undefined
        ? `Cert ratio ≤ ${(Math.ceil(sc.maxRatioUpperBound * 1e6) / 1e4).toFixed(4)}%`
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
        <div class="cert-tile-main">${hydUnknown ? "Not reported" : balance ? "Balance verified" : "Unverified"}</div>
        <div class="cert-tile-sub">${hydUnknown ? "Recalculate before use" : `Mass ${fmtSci(hc.maxMassResidual)} · E ${fmtSci(hc.maxEnergyResidual)}`}</div>
      </div>

      <div class="cert-tile">
        <div class="cert-tile-head">
          <span class="cert-tile-title">B31.3 Stress</span>
          <span class="cert-dot ${stressDot}"></span>
        </div>
        <div class="cert-tile-main">${(evaluation.stress.maxRatio * 100).toFixed(1)}%</div>
        <div class="cert-tile-sub">S<sub>L</sub> ${(evaluation.stress.maxSlRatio * 100).toFixed(0)}% · S<sub>E</sub> ${(evaluation.stress.maxSeRatio * 100).toFixed(0)}% · ${certText} ${sifReview(pending)} ${bendReview}</div>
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

  private openFindings(): void {
    this.switchTab("issues");
    const first = document.querySelector<HTMLDetailsElement>("#issues-list .issue-group");
    if (first) {
      first.open = true;
      first.querySelector("summary")?.focus();
    } else byId("tab-button-issues").focus();
  }

  private renderIssues(issues: Issue[]): void {
    const list = byId<HTMLElement>("issues-list");
    const openSections = new Map([...list.querySelectorAll<HTMLDetailsElement>("details.issue-group")].map((section) => [section.dataset.severity, section.open]));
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

    const runs = new Set(this.bundle.network.edges.map(e => e.id));
    for (const [severity, label] of [["fail", "Fail"], ["range", "Incomplete"], ["warn", "Warning"], ["info", "Info"]] as const) {
      const group = issues.filter(issue => (isReviewSource(issue.source) ? "range" : issue.severity) === severity);
      if (!group.length) continue;
      const section = document.createElement("details");
      section.className = `issue-group ${severity === "range" ? "warn" : severity}`;
      section.dataset.severity = severity;
      section.open = openSections.get(severity) ?? severity !== "info";
      const summary = document.createElement("summary");
      summary.innerHTML = `<span>${label}</span><span class="issue-count">${group.length}</span>`;
      section.append(summary);
      if (severity === "range" && group.some(i => i.source === "range") && this.hasPressureChanges) {
        const review = document.createElement("button");
        review.className = "btn btn-xs";
        review.type = "button";
        review.textContent = "Review pressure changes";
        review.onclick = () => {
          if (this.solveState !== "solved" && this.solveState !== "preview") return;
          this.reportId = "pressureRanges";
          this.showResults("reports");
        };
        section.append(review);
      }
      for (const issue of group) {
        section.append(issueRuns(issue, issueSourceLabel(issue.source), runs, id => {
          this.handleSelect({ kind: "edge", id });
          this.viewer.focusEdge(id);
        }) ?? this.createIssueRow(issue));
      }
      list.append(section);
    }
  }

  private createIssueRow(issue: Issue): HTMLElement {
    const network = this.bundle.network;
    const target = issueTarget(issue, network);
    const row = target ? document.createElement("button") : document.createElement("div");
    row.className = `issue-item ${isReviewSource(issue.source) ? "warn" : issue.severity}`;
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
      element = item?.name && item.name !== id ? `${id} · ${item.name}` : id;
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
      cell("issue-sev", isReviewSource(issue.source) ? "Review" : severityLabel),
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
    const pending = new Set(evaluation.stress.unverifiedSifNodes);
    const ignored = new Set(evaluation.stress.ignoredBendNodes);
    const bendNote = (edge?: PipingEdge) => {
      if (!edge || !ignored.size) return "";
      const nodes = [edge.from, edge.to].filter(id => ignored.has(id));
      return nodes.length ? `<span class="row-detail" title="${ignoredBendReview(nodes)}">Ignored bend · ${nodes.map(n => "N"+n).join(", ")}</span>` : "";
    };
    const review = (id: number) => {
      const edge = edgeMap.get(id);
      return edge ? sifReview([edge.from, edge.to].filter(node => pending.has(node))) : "";
    };
    const sifFilter = document.querySelector<HTMLButtonElement>('[data-stress-filter="sif"]')!;
    sifFilter.hidden = pending.size === 0;
    if (sifFilter.hidden && this.stressFilter === "sif") {
      this.stressFilter = "all";
      sifFilter.classList.remove("active");
      document.querySelector('[data-stress-filter="all"]')?.classList.add("active");
    }
    const filter = this.stressFilter;
    const head = byId<HTMLTableElement>("stress-table").tHead!;

    if (this.scope === "case") {
      const lc = this.selectedCase();
      const all = lc?.stresses ?? [];
      const rows = all.filter(e => this.band != null ? stressRatioColor(e.ratio) === B313_STRESS_BANDS[this.band].color : filter === "sif" ? !!review(e.edgeId) : filter === "fail" ? e.ratio > 1
        : filter === "near" ? e.ratio >= 0.8 : true);
      if (this.stressSortByRatio) rows.sort((a,b) => b.ratio - a.ratio || a.edgeId - b.edgeId);
      const u = this.units;
      head.innerHTML = `<tr><th>Run</th><th>From → To</th><th class="num">${u.head("Stress", "stress")}</th>
        <th class="num">${u.head("Allowable", "stress")}</th><th class="num">Ratio</th><th>SIF in / out</th><th>Basis</th></tr>`;
      const byEdge = new Map(evaluation.stress.elements.map(e => [e.edgeId, e]));
      this.setGridRows("stress-table", rows.map(e => {
        const edge = edgeMap.get(e.edgeId);
        const result = byEdge.get(e.edgeId);
        const note = review(e.edgeId);
        const over = e.ratio > 1;
        const basis = e.note || lc?.combo || "—";
        return `<tr class="clickable${over || result?.temperatureWithinLimits === false || result?.pressureThicknessOk === false ? " row-fail" : ""}" data-select-edge="${e.edgeId}">
          <td>${this.rowButton(`E${e.edgeId}`,edge?.name)}${lc?.type === "OCC" || lc?.type === "HYD" ? "" : bendNote(edge)}${result?.temperatureWithinLimits === false ? '<span class="row-detail">Temperature outside material limits (line)</span>' : ""}${result?.pressureThicknessOk === false ? '<span class="row-detail">Wall thickness flagged (line)</span>' : ""}</td>
          <td>${edge ? `N${edge.from} → N${edge.to}` : "—"}</td>
          <td class="num">${u.fmt("stress",e.stressMpa)}</td><td class="num">${u.fmt("stress",e.allowableMpa)}</td>
          <td class="num ratio-cell governs${over ? " over" : ""}" title="${escapeHtml(lc?.codeCheck ?? "")}"><span class="swatch" style="background:${stressRatioColor(e.ratio)}"></span> ${(e.ratio * 100).toFixed(1)}%</td>
          <td title="${note}">${e.sifIn?.toFixed(2) ?? "—"} / ${e.sifOut?.toFixed(2) ?? "—"}${note ? ' <span class="verdict-badge incomplete">Review</span>' : ""}</td>
          <td>${escapeHtml(basis)}</td></tr>`;
      }), 7, all.length ? "No runs match this filter for the active case." : lc?.stressNA ?? "No stress results for this case.");
      byId("stress-meta").textContent = `${rows.length} of ${all.length} runs · ${lc?.codeCheck || "No check"}`;
      return;
    }
    head.innerHTML = this.envelopeHead;
    let elements = evaluation.stress.elements.filter((el) =>
      this.band != null ? stressRatioColor(el.governingRatio) === B313_STRESS_BANDS[this.band].color : filter === "sif" ? !!review(el.edgeId) : filter === "fail" ? el.governingRatio > 1 || !el.pass
        : filter === "near" ? el.governingRatio >= 0.8 : true);
    if (this.stressSortByRatio) elements = [...elements].sort((a, b) => b.governingRatio - a.governingRatio);
    const pct = (r?: number) => r === undefined ? "—" : `${(r * 100).toFixed(1)}%`;
    const ratioCell = (r: number | undefined, governs: boolean, equation: string) =>
      r === undefined ? '<td class="num">—</td>' :
      `<td class="num ratio-cell${governs ? " governs" : ""}${r > 1 ? " over" : ""}" title="${escapeHtml(equation)}">${pct(r)}</td>`;
    stressBody.innerHTML = elements
      .map((el) => {
        const edge = edgeMap.get(el.edgeId);
        const label = edge?.name ?? el.label ?? `E${el.edgeId}`;
        const col = stressRatioColor(el.governingRatio);
        const sustainedGoverns = (el.sustainedRatio ?? -Infinity) >= (el.expansionRatio ?? -Infinity);
        const sl = `S_L = ${el.slMpa?.toFixed(1) ?? "—"} MPa, S_h = ${el.shMpa?.toFixed(1) ?? "—"} MPa: S_L / S_h = ${pct(el.sustainedRatio)} (B31.3 §302.3.5(c), S_L ≤ S_h)`;
        const se = `S_E = ${el.seMpa?.toFixed(1) ?? "—"} MPa, S_A = ${el.saMpa?.toFixed(1) ?? "—"} MPa: S_E / S_A = ${pct(el.expansionRatio)} (B31.3 §302.3.5(d), S_E ≤ S_A)`
          + (el.seEquivalentCycles ? `; S_A at N = ${Math.round(el.seEquivalentCycles)} equivalent cycles` : "")
          + (el.saSustained ? `; ${allowableSustainedNote(el.saSustained)}, eq. (1b)` : "");
        const width = Math.min(100, el.governingRatio * 100);
        const note = review(el.edgeId);
        const failing = el.governingRatio > 1 || !el.pass;
        return `
          <tr class="clickable${failing ? " row-fail" : ""}" data-select-edge="${el.edgeId}">
            <td>${this.rowButton(`E${el.edgeId}`, label)}${bendNote(edge)}${el.temperatureWithinLimits === false
              ? '<span class="row-detail">Temperature outside material limits</span>' : ""}</td>
            <td class="num">${el.slMpa?.toFixed(1) ?? "—"}</td>
            <td class="num">${el.shMpa?.toFixed(1) ?? "—"}</td>
            ${ratioCell(el.sustainedRatio, sustainedGoverns, sl)}
            <td class="num">${el.seMpa?.toFixed(1) ?? "—"}</td>
            <td class="num">${el.saMpa?.toFixed(1) ?? "—"}</td>
            ${ratioCell(el.expansionRatio, !sustainedGoverns, se)}
            <td class="num" title="${note}">${el.sifInPlane.toFixed(2)} / ${el.sifOutPlane.toFixed(2)}${note ? ' <span class="verdict-badge incomplete">Review</span>' : ""}</td>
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
    const defer = largeModel(network);

    byId<HTMLElement>("hydraulics-meta").textContent =
      `${hyd.iterations ?? "—"} iter · v_max ${evaluation.maxVelocityMS.toFixed(2)} m/s`;

    const ref = hyd.referenceFluid;
    const differs = (state: typeof ref) => state && ref &&
      (state.temperatureC !== ref.temperatureC || state.pressureAbsPa !== ref.pressureAbsPa);
    const overrides = hyd.edges.filter(e => differs(e.fluidState)).length;
    const constant = !ref && !hyd.edges.some(e => e.fluidState) && !network.fluid.propertyModel;
    const props = ref?.properties ?? (constant ? network.fluid : undefined);
    const basis = ref ? `Reference · ${ref.temperatureC.toFixed(2)} °C · ${(ref.pressureAbsPa/1000).toFixed(2)} kPa abs` : "Constant properties";
    byId("hydraulic-basis").textContent = props
      ? `${basis} · ρ ${props.densityKgM3.toFixed(3)} kg/m³ · Pv ${(props.vaporPressurePa/1000).toFixed(3)} kPa abs` +
        (overrides ? ` · ${overrides} local ${overrides === 1 ? "state" : "states"} in Pipes` : "")
      : "Hydraulic reference unavailable. Recalculate to see the liquid properties.";

    byId("hydraulic-pressure-heading").textContent = `P (${this.units.label("pressure")})`;
    this.resultRows.render(byId("hydraulics-nodes-table"), defer, () => {
      const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
      return hyd.nodes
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
            <td class="num">${this.units.fmt("pressure", nh.pressurePa)}</td>
            <td class="num">${z.toFixed(2)}</td>
          </tr>`;
        })
        .join("");
    });

    this.resultRows.render(byId("hydraulics-edges-table"), defer, () => {
      const edgeMap = new Map(network.edges.map((e) => [e.id, e]));
      const pipeLoss = displayedPipeLosses(this.bundle);
      return hyd.edges
        .map((eh) => {
          const edge = edgeMap.get(eh.edgeId);
          const name = edge?.name ?? `E${eh.edgeId}`;
          const dn = edge ? edge.kind.dn : 0;
          const local = eh.fluidState;
          const stateTitle = local ? `Properties at ${local.temperatureC.toFixed(2)} °C and ${(local.pressureAbsPa / 1000).toFixed(2)} kPa abs` : "";
          const plainValve = edge?.kind.kind === "valve" && !edge.kind.control ? edge.kind : undefined;
          const dpPa = plainValve ? eh.isolationDpPa : eh.valve?.dpPa;
          return `
          <tr class="clickable" data-select-edge="${eh.edgeId}">
            <td>${this.rowButton(`E${eh.edgeId}`, name)}</td>
            <td class="num">${dn || "—"}</td>
            <td class="num">${(eh.flowM3S * 3600).toFixed(1)}</td>
            <td class="num">${eh.velocityMS.toFixed(2)}</td>
            <td class="num">${eh.reynolds === undefined ? "—" : eh.reynolds.toExponential(2)}</td>
            <td class="num">${number(eh.frictionFactor, 4)}</td>
            <td class="num" data-minor-loss>${number(eh.minorLossHeadM, 3)}</td>
            <td class="num" data-pipe-loss>${number(pipeLoss(eh.edgeId), 3)}</td>
            <td class="num" data-reference-drop>${number(eh.headLossM, 3)}</td>
            <td class="num${differs(local) ? " liquid-override" : ""}" title="${stateTitle}">${number(local?.properties.densityKgM3 ?? (constant ? network.fluid.densityKgM3 : undefined), 3)}</td>
            <td>${plainValve ? (plainValve.open ? "Isolation · open" : "Isolation · closed") : valveStatusCell(eh.valve)}</td>
            <td class="num">${number(dpPa === undefined ? undefined : dpPa / 1000, 1)}</td>
          </tr>`;
        })
        .join("");
    });

    const unverified = new Set(this.bundle.evaluation.issues?.filter(i => i.source === "npsh" && i.severity === "fail").map(i => i.edgeId));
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
                  <td class="num">${p.closed ? "—" : number(p.npshRequiredM, 2)}</td>
                  <td class="num ${p.cavitating ? "text-fail" : ""}">${p.closed ? "—" : unverified.has(p.edgeId) ? "Incomplete" : number(p.marginM, 2, " m")}</td>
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
    // A removed origin must never silently select the first point of a plant.
    const keep = net.nodes.some(n => String(n.id) === prevFrom);
    fromSel.innerHTML = '<option value="" disabled>Choose a node</option>' + net.nodes
      .map(n => `<option value="${n.id}">N${n.id}${n.name && n.name !== `N${n.id}` ? " · " + escapeHtml(n.name) : ""}</option>`).join("");
    fromSel.value = keep ? prevFrom : "";
    this.refreshAppendPreview();
  }

  private renderSelectedEditor(preserveIfSame: boolean): void {
    const sel = this.selection;
    const key = sel ? `${sel.kind}:${sel.id}` : "none";
    if (preserveIfSame && key === this.renderedEditorKey) {
      if (sel?.kind === "edge") {
        const body = byId<HTMLElement>("editor-body");
        body.querySelector(".ps-section")?.remove();
        showSection(body, this.bundle.network, sel.id, engine.mode === "wasm");
      }
      return;
    }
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
    const ends = [edge.from, edge.to].map((id) => net.nodes.find((n) => n.id === id)?.position);
    const runLength = ends[0] && ends[1] ? Math.hypot(...ends[1].map((v, k) => v - ends[0]![k])) : 0;
    const dnOpts = [...new Set<number>([...STANDARD_DNS, edge.kind.dn])].sort((a, b) => a - b).map(
      (d) => `<option value="${d}" ${edge.kind.dn === d ? "selected" : ""}>DN${d}</option>`,
    ).join("");
    const schedOpts = [...new Set([...STANDARD_SCHEDULES, edge.kind.schedule])].map(
      (s) => `<option value="${escapeHtml(s)}" ${edge.kind.schedule === s ? "selected" : ""}>Sch ${escapeHtml(s)}</option>`,
    ).join("");

    let specificHtml = "";
    if (edge.kind.kind === "pipe") {
      const insMm = (edge.kind.insulationThicknessM ?? 0) * 1000;
      specificHtml = `
        <div class="form-grid-3">
          <label class="field"><span>Insulation (mm)</span><input type="number" id="ed-e-ins" step="any" min="0" value="${insMm}" /></label>
          <label class="field"><span>Minor Loss K</span><input type="number" id="ed-e-k" step="any" min="0" value="${edge.kind.minorLossK ?? 0}" /></label>
          <label class="field"><span>Bend R (m)</span><input type="number" id="ed-e-bend" step="any" min="0" value="${edge.kind.bendRadiusM ?? 0}" /></label>
        </div>
        <div class="form-grid-2">
          <label class="field" title="Miter joints of the bend at the end of this run (ASME B31.3 §304.2.3); 0 is a smooth bend. Bend R is then the effective radius R1."><span>Miter joints</span><input type="number" id="ed-e-miter" step="1" min="0" value="${this.bundle.network.stressData?.miterBends?.[String(edge.id)]?.joints ?? 0}" ${(edge.kind.bendRadiusM ?? 0) > 0 ? "" : "disabled"} /></label>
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
          <label class="field"><span>Minor Loss K</span><input type="number" id="ed-e-vk" step="any" min="0" value="${edge.kind.minorLossK}" /></label>
        </div>
        ${valveControlHtml(edge.kind.control)}
      `;
    } else {
      specificHtml = `
        <div class="form-grid-2">
          <label class="field"><span>Shutoff Head (m)</span><input type="number" id="ed-e-shutoff" step="any" value="${edge.kind.curve.shutoffHeadM}" /></label>
          <label class="field"><span>Design Head (m)</span><input type="number" id="ed-e-dhead" step="any" value="${edge.kind.curve.designHeadM}" /></label>
        </div>
      `;
    }

    const componentLocked = !edge.strainer && (net.stressData?.sections?.[edge.id] ||
      net.stressData?.inlineComponents?.[edge.id] || this.catalog?.reducers.some(v=>v.edge===edge.id));
    // The model's own materials first, then catalog grades it does not have yet (by name).
    const ownNames = new Set(Object.values(net.materials).map((m) => m.name));
    const materialOpts = [
      Object.hasOwn(net.materials, edge.material) ? "" :
        `<option selected disabled>Unknown material · ${escapeHtml(edge.material)}</option>`,
      ...Object.entries(net.materials).map(([key, spec]) =>
        `<option value="${escapeHtml(key)}" ${edge.material === key ? "selected" : ""}>${escapeHtml(spec.name)}</option>`),
      ...this.materialCatalog.filter((m) => !ownNames.has(m.spec.name)
        && !Object.hasOwn(net.materials, m.key) && !Object.hasOwn(net.materials, `catalog:${m.key}`)).map((m) =>
        `<option value="catalog:${escapeHtml(m.key)}">${escapeHtml(m.spec.name)}</option>`),
    ].join("");
    bodyEl.innerHTML = `
      <label class="field"><span>Name</span><input type="text" id="ed-e-name" value="${escapeHtml(edge.name ?? "")}" /></label>
      <div class="form-grid-2">
        <label class="field"><span>Diameter</span><select id="ed-e-dn">${dnOpts}</select></label>
        <label class="field"><span>Schedule</span><select id="ed-e-sched">${schedOpts}</select></label>
      </div>
      <label class="field"><span>Material</span><select id="ed-e-mat">${materialOpts}</select></label>
      ${specificHtml}
      <div class="row-actions">
        ${edge.kind.kind === "pipe" && !net.stressData?.sections?.[edge.id] && !net.stressData?.inlineComponents?.[edge.id] ? '<button type="button" class="btn btn-xs" id="btn-ed-sizes">Compare sizes…</button><button type="button" class="btn btn-xs" id="btn-ed-bypass">Reroute…</button>' : ""}
        ${edge.kind.kind === "pipe" && !componentLocked ? `<button type="button" class="btn btn-xs" id="btn-ed-strainer">${edge.strainer ? (edge.strainer.kind==="y" ? "Y" : "Basket")+" strainer…" : "Add strainer…"}</button>` : ""}
        ${edge.kind.kind==="pump" ? '<button type="button" class="btn btn-xs" id="btn-ed-installation">Shaft and nozzles…</button>' : ""}
        ${edge.pumpDrawing ? '<button type="button" class="btn btn-xs" id="btn-inspect-casing">Inspect casing</button>' : ""}
        ${edge.kind.kind==="pump" && net.stressData?.sections?.[edge.id]?.rigidMassKg==null ? '<button type="button" class="btn btn-xs" id="btn-pump-routes">Suggest routes…</button>' : ""}
        ${edge.kind.kind!=="pipe" && net.stressData?.sections?.[edge.id]?.rigidMassKg==null ? '<button type="button" class="btn btn-xs" id="btn-ed-relocate">Move equipment…</button><button type="button" class="btn btn-xs" id="btn-ed-access">Reserve access…</button>' : ""}
        <button type="button" class="btn btn-xs" id="btn-ed-apply-line" title="Give every pipe and valve run this run's diameter, schedule and material">Apply to all runs</button>
      </div>
      ${edge.kind.kind === "pipe" ? `<div class="split-bar">
        <label class="field"><span>At (m from N${edge.from})</span><input type="text" inputmode="decimal" id="ed-e-at" value="${+(runLength / 2).toFixed(3)}" /></label>
        <button type="button" class="btn btn-xs" id="btn-ed-split" title="Insert a free point at this distance along the run (for a branch, a support or a change of size)">Split here</button>
        <button type="button" class="btn btn-xs" id="btn-ed-pump" title="Centre a pump on a horizontal straight run">Insert pump…</button>
        <button type="button" class="btn btn-xs" id="btn-ed-valve" title="Insert a flanged valve centred at this distance (ASME B16.10 length, catalog mass)">Insert valve…</button>
      </div>` : ""}
      <div class="row-actions">
        <button type="button" class="btn btn-xs" id="btn-ed-hydraulics">Hydraulic properties</button>
        <button type="button" class="btn btn-xs btn-danger" id="btn-ed-del-edge" ${net.edges.length <= 1 ? "disabled" : ""}>Delete run</button>
      </div>
    `;

    const edgeId = edge.id;
    showSection(bodyEl, net, edgeId, engine.mode === "wasm");
    const component = net.stressData?.inlineComponents?.[edgeId];
    if (component) {
      const note = document.createElement("p");
      note.textContent = (component.kind === "flange" ? "Flange" : "Inline component") +
        " · " + component.massKg.toFixed(3) + " kg dry mass replaces pipe steel. Size and split controls locked.";
      bodyEl.prepend(note);
      for (const id of ["ed-e-dn","ed-e-sched","ed-e-mat","btn-ed-split","btn-ed-pump","btn-ed-valve","ed-e-at"])
        byId<HTMLInputElement>(id).disabled = true;
    }
    if (edge.strainer) {
      for (const id of ["ed-e-dn", "btn-ed-split", "btn-ed-pump", "btn-ed-valve", "ed-e-at",
        "btn-ed-add-loop", "btn-ed-bypass", "btn-ed-sizes"]) {
        const control = document.getElementById(id) as HTMLInputElement | null;
        if (control) {
          control.disabled = true;
          control.title = "Remove the strainer before changing run size or topology.";
        }
      }
    }
    if (net.edges.some(e => e.kind.kind !== "pump" && (e.strainer || net.stressData?.sections?.[e.id] || net.stressData?.inlineComponents?.[e.id]))) {
      const applyLine = byId<HTMLButtonElement>("btn-ed-apply-line");
      applyLine.disabled = true;
      applyLine.title = "This action affects every pipe and valve in the model. Recorded sections, strainers or weighted components prevent a model-wide size change.";
    }
    if (edge.kind.kind === "pump" && edge.hydraulicData?.pumpCurve) {
      const note = document.createElement("p");
      note.textContent = "Tabulated pump curve active. Edit it in Hydraulic properties. The two parabolic heads below are inactive.";
      byId<HTMLInputElement>("ed-e-shutoff").closest(".form-grid-2")!.before(note);
      byId<HTMLInputElement>("ed-e-shutoff").disabled = byId<HTMLInputElement>("ed-e-dhead").disabled = true;
    }

    // The editor survives a solve. Read the current edge and only the field that changed.
    const commitEdge = (event: Event) => {
      const el = event.currentTarget as HTMLInputElement | HTMLSelectElement;
      const net = this.bundle.network;
      const edge = net.edges.find((item) => item.id === edgeId);
      if (!edge || !bodyEl.contains(el) || el.disabled) return;
      const { id, value } = el;
      const kind = edge.kind;
      const number = editNumber(value);
      const reject = (reason: string) => {
        this.renderSelectedEditor(false);
        this.toast("warn", `E${edgeId} · Value kept`, reason);
      };
      if (net.stressData?.inlineComponents?.[edgeId] && ["ed-e-dn", "ed-e-sched", "ed-e-mat"].includes(id)) {
        return reject("Size and material are locked by a recorded inline component.");
      }
      if (id === "ed-e-name") {
        edge.name = value.trim() || undefined;
        el.value = edge.name ?? "";
      } else if (id === "ed-e-dn") {
        if (!number) return reject("Select a diameter.");
        kind.dn = number;
        this.warnReducerAtElbow(edge);
      } else if (id === "ed-e-sched") {
        kind.schedule = value;
      } else if (id === "ed-e-mat") {
        if (Object.hasOwn(net.materials, value)) {
          edge.material = value;
        } else {
          const entry = this.materialCatalog.find((m) => `catalog:${m.key}` === value);
          if (!entry || Object.hasOwn(net.materials, entry.key)) return reject("Select an available material.");
          net.materials[entry.key] = entry.spec;
          edge.material = entry.key;
          this.renderSelectedEditor(false);
        }
      } else if ((id === "ed-e-k" || id === "ed-e-vk") && kind.kind !== "pump") {
        if (number === undefined || number < 0) return reject("Enter a loss coefficient of 0 or more.");
        kind.minorLossK = number;
      } else if (kind.kind === "pipe") {
        if (number === undefined || number < 0) return reject("Enter a number of 0 or more.");
        if (id === "ed-e-ins") {
          if (number > 0 && number / 1000 === 0) return reject("Insulation is too small to represent in metres.");
          kind.insulationThicknessM = number / 1000;
          if (number > 0 && kind.insulationDensityKgM3 == null) kind.insulationDensityKgM3 = 128;
        } else if (id === "ed-e-bend") {
          if (number > 0) {
            const owner = net.edges.find(other => other.id !== edge.id && other.to === edge.to &&
              other.kind.kind === "pipe" && (other.kind.bendRadiusM ?? 0) > 0);
            if (owner) return reject(`N${edge.to} already has a bend on E${owner.id}. Edit the radius and bend properties there.`);
          }
          kind.bendRadiusM = number || undefined;
          if (!number && net.stressData?.miterBends) delete net.stressData.miterBends[edgeId];
          this.renderSelectedEditor(false);
        } else if (id === "ed-e-miter") {
          if (!Number.isInteger(number) || number > 0xffffffff) return reject("Enter a whole number of joints.");
          if (number) {
            const bends = ((net.stressData ??= {}).miterBends ??= {});
            bends[edgeId] = { ...bends[edgeId], joints: number };
          } else if (net.stressData?.miterBends) delete net.stressData.miterBends[edgeId];
        } else return;
      } else if (kind.kind === "valve") {
        if (id === "ed-e-open") {
          kind.open = value === "1";
        } else if (id === "ed-e-vtype") {
          const type = value as ValveType | "none";
          const previous = kind.control;
          if (type === "none") delete kind.control;
          else {
            const control: ValveControl = { type, flowCoeff: previous?.flowCoeff, fl: previous?.fl, ff: previous?.ff };
            if (type === "prv" || type === "psv") control.setpointPa = previous?.setpointPa ?? 3e5;
            if (type === "fcv") control.setpointM3S = previous?.setpointM3S ?? 0.01;
            kind.control = control;
          }
          this.renderSelectedEditor(false);
        } else if (kind.control) {
          const error = editValveField(kind.control, el, number);
          if (error) return reject(error);
          if (id === "ed-e-vcoeff-unit" && value !== "none" && !kind.control.flowCoeff) return;
        } else return;
      } else {
        if (edge.hydraulicData?.pumpCurve) return reject("Edit the tabulated curve in Hydraulic properties.");
        const curve = kind.curve;
        const shutoff = id === "ed-e-shutoff" ? number : curve.shutoffHeadM;
        const design = id === "ed-e-dhead" ? number : curve.designHeadM;
        if (shutoff === undefined || design === undefined || !(shutoff > design && design > 0)) {
          return reject("Shutoff head must exceed design head. Both must be positive, in metres.");
        }
        if (id === "ed-e-shutoff") curve.shutoffHeadM = shutoff;
        else if (id === "ed-e-dhead") curve.designHeadM = design;
        else return;
      }
      this.scheduleLiveResolve();
    };

    bodyEl.querySelectorAll("input, select").forEach((ctrl) => {
      // The loop side and the split distance are arguments of their buttons, not run properties.
      if (ctrl.id === "ed-loop-side" || ctrl.id === "ed-e-at") return;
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
        const network = this.bundle.network;
        const current = network.edges.find((item) => item.id === edgeId);
        if (!current) return;
        const data = await editEdgeHydraulics(current);
        if (!data) return;
        if (this.bundle.network !== network) {
          return this.toast("warn", "Hydraulic properties", "The model changed. Reopen the dialog to apply your edit.");
        }
        current.hydraulicData = data;
        this.renderSelectedEditor(false);
        this.scheduleLiveResolve();
      } catch (err) {
        this.toast("fail", "Edge hydraulics", err instanceof Error ? err.message : String(err));
      }
    });

    document.getElementById("btn-ed-strainer")?.addEventListener("click", () => {
      if (engine.mode !== "wasm" || this.solveState !== "solved")
        return this.toast("warn", "Strainer layout", "Solve the network first.");
      const network = this.bundle.network;
      const snapshot = snapshotNetwork(network);
      const current = () => this.solveState === "solved" && network === this.bundle.network && snapshotNetwork(network) === snapshot;
      if (this.layout === "table") this.setLayout("split");
      try {
        editStrainer(this.bundle, edgeId, this.viewer, current, next => {
          if (!current()) return this.toast("warn", "Model changed", "Reopen the strainer editor.");
          this.bundle.network = next;
          this.renderedEditorKey = "";
          void this.resolveCurrentNetwork(true);
        });
      } catch (error) { this.toast("warn", "Strainer layout", String(error)); }
    });

    document.getElementById("btn-inspect-casing")?.addEventListener("click", () => {
      if (!this.viewer.hasSplitCase(edgeId)) {
        this.toast("warn", "Generic casing shown", "Check the horizontal shaft, centre and two side connections. Solve the model again.");
      }
      this.viewer.focusPumpBody(edgeId);
    });
    document.getElementById("btn-ed-installation")?.addEventListener("click", () => {
      if (engine.mode !== "wasm" || this.solveState !== "solved")
        return this.toast("warn", "Pump installation", "Solve the network first.");
      const network = this.bundle.network;
      const snapshot = snapshotNetwork(network);
      const current = () => this.solveState === "solved" && network === this.bundle.network && snapshotNetwork(network) === snapshot;
      try {
        editPumpInstallation(network, edgeId, current, next => {
          if (!current()) return this.toast("warn", "Model changed", "Reopen the pump editor.");
          this.bundle.network = next;
          this.renderedEditorKey = "";
          void this.resolveCurrentNetwork(true);
        });
      } catch (error) { this.toast("warn", "Pump installation", String(error)); }
    });

    for(const [button,open] of [["btn-ed-relocate",moveEquipment],["btn-pump-routes",suggestRoutes(downloadText)]] as const)
      document.getElementById(button)?.addEventListener("click",()=>{
      if (this.solveState!=="solved") return this.toast("warn","Move equipment","Solve the network first.");
      try {
        if(this.layout==="table") this.setLayout("split");
        this.viewer.move.close();
        this.viewer.clearMode();
        this.viewer.measure.setActive(false);
        if (this.showDeformed) { this.showDeformed=false; this.applyCase(); }
        const network=this.bundle.network, catalog=this.catalog;
        open(network,edgeId,this.viewer,catalog,()=>this.visibleRack(),
          ()=>this.solveState==="solved" && network===this.bundle.network && catalog===this.catalog, next=>{
            this.bundle.network=next;
            this.renderedEditorKey="";
            void this.resolveCurrentNetwork(true);
          });
      } catch(e) { this.toast("warn","Move equipment",String(e)); }
    });
    document.getElementById("btn-ed-access")?.addEventListener("click",()=>{
      if (this.solveState!=="solved") return this.toast("warn","Maintenance access","Solve the network first.");
      try {
        if (this.layout==="table") this.setLayout("split");
        this.viewer.move.close();
        this.viewer.clearMode();
        this.viewer.measure.setActive(false);
        if (this.showDeformed) { this.showDeformed=false; this.applyCase(); }
        const network=this.bundle.network;
        openAccess(network,edgeId,this.viewer,()=>this.visibleRack(),
          ()=>this.solveState==="solved" && network===this.bundle.network, box=>{
            network.obstacles.push(box);
            this.selection={kind:"obstacle",id:box.id};
            this.renderedEditorKey="";
            void this.resolveCurrentNetwork(true);
          });
      } catch(e) { this.toast("warn","Maintenance access",String(e)); }
    });
    for (const button of ["btn-ed-sizes", "btn-ed-bypass"]) document.getElementById(button)?.addEventListener("click", () => {
      if (this.solveState !== "solved") return this.toast("warn", "Compare sizes", "Solve the network first.");
      this.handleSelect(null, false, true);
      this.runs.select([edgeId]);
      this.runs.compareSizes(button === "btn-ed-bypass");
    });
    byId<HTMLButtonElement>("btn-ed-apply-line").addEventListener("click", () => {
      const current = this.bundle.network.edges.find((item) => item.id === edgeId);
      if (!current) return;
      const like = this.bundle.network.edges.filter((e) => e.id !== edgeId && e.kind.kind !== "pump");
      for (const e of like) {
        e.kind.dn = current.kind.dn;
        e.kind.schedule = current.kind.schedule;
        e.material = current.material;
      }
      this.toast("ok", "Applied", like.length ? `DN${current.kind.dn} Sch ${current.kind.schedule}, ${this.bundle.network.materials[current.material]?.name ?? current.material} on ${like.length + 1} runs.` : "There are no other pipe or valve runs.");
      if (like.length) void this.resolveCurrentNetwork(true);
    });

    const splitAt = () => Number(byId<HTMLInputElement>("ed-e-at").value.trim().replace(",", "."));
    document.getElementById("btn-ed-split")?.addEventListener("click", () => this.splitEdge(edgeId, splitAt()));
    document.getElementById("ed-e-at")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.splitEdge(edgeId, splitAt());
    });
    document.getElementById("btn-ed-pump")?.addEventListener("click", () => {
      if(this.solveState!=="solved") return this.toast("warn","Insert pump","Solve the network first.");
      const original=this.bundle.network,catalog=this.catalog;
      pumpInsertion(this.bundle,edgeId,splitAt(),catalog,
        ()=>this.solveState==="solved" && original===this.bundle.network && catalog===this.catalog,
        (network,pumpId)=>{
          this.bundle.network=network;
          this.selection={kind:"edge",id:pumpId};
          this.renderedEditorKey="";
          void this.resolveCurrentNetwork(true);
        });
    });
    document.getElementById("btn-ed-valve")?.addEventListener("click", () => void this.insertValve(edgeId, splitAt()));

    byId<HTMLButtonElement>("btn-ed-del-edge").addEventListener("click", () => {
      const current = this.bundle.network;
      if (current.edges.length <= 1) return;
      const remaining = current.edges.filter((item) => item.id !== edgeId);
      // Points left without runs go with the run; a run whose removal splits the line is kept.
      const used = new Set(remaining.flatMap((e) => [e.from, e.to]));
      const nodes = current.nodes.filter((n) => used.has(n.id));
      if (!isConnected(nodes.map((n) => n.id), remaining)) {
        this.toast("warn", "Run kept", `Deleting E${edgeId} would split the line in two. Delete runs from an end of the branch instead.`);
        return;
      }
      for (const n of current.nodes) {
        if (used.has(n.id)) continue;
        const ref = pointReference(current, n.id);
        if (ref) {
          this.toast("warn", "Run kept", `N${n.id} ${ref} Review it before deleting E${edgeId}.`);
          return;
        }
      }
      current.edges = remaining;
      current.nodes = nodes;
      // A declared branch connection only means something where three or more runs still meet.
      const branches = current.stressData?.branches;
      if (branches) {
        for (const key of Object.keys(branches)) {
          const meeting = remaining.filter((e) => e.from === Number(key) || e.to === Number(key)).length;
          if (meeting < 3) delete branches[key];
        }
      }
      pruneStressData(current);
      this.selection = null;
      this.renderedEditorKey = "";
      void this.resolveCurrentNetwork(true);
    });
  }

  /** Asks for a valve type and class, then centres that flanged valve on a pipe run. */
  private async insertValve(edgeId: number, atM?: number): Promise<void> {
    const dialog = byId<HTMLDialogElement>("valve-dialog");
    const choice = await new Promise<{ type: string; cls: number } | undefined>((resolve) => {
      let result: { type: string; cls: number } | undefined;
      dialog.addEventListener("close", () => resolve(result), { once: true });
      byId<HTMLButtonElement>("valve-cancel").onclick = () => dialog.close();
      byId<HTMLFormElement>("valve-form").onsubmit = (e) => {
        e.preventDefault();
        result = { type: byId<HTMLSelectElement>("valve-type").value, cls: Number(byId<HTMLSelectElement>("valve-class").value) };
        dialog.close();
      };
      dialog.showModal();
    });
    if (!choice) return;
    const before = this.bundle.network.edges.find((e) => e.id === edgeId);
    if (!before || before.kind.kind !== "pipe") return;
    let entry: { lengthM: number; massKg?: number | null };
    try {
      entry = await engine.lookupValve(choice.type, choice.cls, before.kind.dn);
    } catch (err) {
      this.toast("fail", "Insert valve", err instanceof Error ? err.message : String(err));
      return;
    }
    // A live solve may have replaced the model while the catalogue was read: edit the current one.
    const net = this.bundle.network;
    const index = net.edges.findIndex((e) => e.id === edgeId);
    const edge = net.edges[index];
    const a = net.nodes.find((n) => n.id === edge?.from);
    const b = net.nodes.find((n) => n.id === edge?.to);
    if (!edge || edge.kind.kind !== "pipe" || !a || !b || edge.kind.dn !== before.kind.dn) {
      this.toast("warn", "Insert valve", `E${edgeId} changed while the valve was looked up; try again.`);
      return;
    }
    const d = b.position.map((v, k) => v - a.position[k]);
    const length = Math.hypot(...d);
    const centre = atM ?? length / 2;
    const problem = this.splitProblem(edge, centre, entry.lengthM / 2);
    if (problem) {
      this.toast("warn", "Insert valve", problem);
      return;
    }
    const at = (s: number) => a.position.map((v, k) => v + d[k] * s) as Vec3;
    const half = entry.lengthM / 2 / length;
    const mid = centre / length;
    const n1 = net.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
    const n2 = n1 + 1;
    const e2 = net.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    const e3 = e2 + 1;
    for (const [id, s] of [[n1, mid - half], [n2, mid + half]] as const) {
      net.nodes.push({ id, name: `N${id}`, position: at(s), hydraulic: { kind: "junction", demandM3S: 0 }, support: { kind: "free" } });
    }
    const fitting = { gate: "gateValve", globe: "globeValve", ball: "ballValve", check: "checkValveSwing" }[choice.type];
    const label = { gate: "GATE", globe: "GLOBE", ball: "BALL", check: "CHECK" }[choice.type] ?? "VALVE";
    const valve: PipingEdge = {
      id: e2, name: `${label}_VALVE_${e2}`, from: n1, to: n2, material: edge.material,
      kind: { kind: "valve", dn: edge.kind.dn, schedule: edge.kind.schedule, minorLossK: 0, open: true,
        ...(entry.massKg ? { massKg: entry.massKg } : {}) },
      hydraulicData: fitting ? { ...localLiquid(edge), fittings: [{ kind: fitting } as Fitting] } : localLiquid(edge),
    };
    const after: PipingEdge = structuredClone(edge);
    after.id = e3;
    after.from = n2;
    after.name = edge.name ? nextPieceName(net, edge.name) : undefined;
    splitLosses(edge, after);
    if (after.kind.kind === "pipe") after.kind.minorLossK = (edge.kind.minorLossK ?? 0) * (1 - mid);
    edge.kind.minorLossK = (edge.kind.minorLossK ?? 0) * mid;
    edge.kind.bendRadiusM = undefined;
    edge.to = n1;
    const pipe = 1 - 2 * half;
    splitStressData(net, edgeId, [[edgeId, (mid - half) / pipe], [e3, (1 - mid - half) / pipe]], e2);
    net.edges.splice(index + 1, 0, valve, after);
    this.selection = { kind: "edge", id: e2 };
    this.renderedEditorKey = "";
    void this.resolveCurrentNetwork(true);
    this.toast("ok", "Valve inserted", `${label.toLowerCase()} valve class ${choice.cls}, ${(entry.lengthM * 1000).toFixed(0)} mm face to face${entry.massKg ? `, ${entry.massKg.toFixed(0)} kg` : ""} (E${e2}).`);
  }

  /**
   * Applies a Line-table edit. A new offset moves the run's end point and, as in a piping
   * input spreadsheet, everything downstream of it; in a closed loop only the end point moves.
   */
  /** A size change that lands on the corner of an elbow: a reducer there has no room. */
  private warnReducerAtElbow(edge: PipingEdge): void {
    const net = this.bundle.network;
    for (const nodeId of [edge.from, edge.to]) {
      const at = net.edges.filter((e) => e !== edge && (e.from === nodeId || e.to === nodeId));
      const corner = [edge, ...at].some((e) => e.to === nodeId && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0);
      if (corner && at.some((e) => e.kind.kind === "pipe" && e.kind.dn !== edge.kind.dn)) {
        this.toast("warn", "Reducer at an elbow", `The size changes at N${nodeId}, the corner of an elbow, where a reducer has no room. Split a straight run (At … → Split here) and change the size of one piece instead.`);
        return;
      }
    }
  }

  private editLineCell(edgeId: number, field: string, cell: HTMLInputElement | HTMLSelectElement): void {
    const value = cell.value;
    const net = this.bundle.network;
    const edge = net.edges.find((e) => e.id === edgeId);
    if (!edge) return;
    if (field === "dn" && edge.strainer) {
      this.toast("warn", `E${edgeId}`, "Remove the strainer before resizing this run.");
      this.renderInputGrids();
      return;
    }
    if ((field === "dn" || field === "sch") && net.stressData?.inlineComponents?.[edgeId]) {
      this.toast("warn", `E${edgeId}`, "Size locked by a recorded inline component.");
      this.renderInputGrids();
      return;
    }
    if (field === "sup") {
      const node = net.nodes.find((n) => n.id === edge.to);
      if (!node) return;
      if (!this.changeSupport(node, value)) { cell.value = node.support.kind; return; }
    } else if (field === "dn") {
      edge.kind.dn = Number(value);
      this.warnReducerAtElbow(edge);
    } else if (field === "sch") {
      edge.kind.schedule = value;
    } else {
      const axis = "xyz".indexOf(field);
      // Accept a decimal comma as typed in Spanish or German locales.
      const v = editNumber(value);
      const a = net.nodes.find((n) => n.id === edge.from);
      const b = net.nodes.find((n) => n.id === edge.to);
      if (axis < 0 || !a || !b || !(cell instanceof HTMLInputElement)) return;
      const previous = b.position[axis] - a.position[axis];
      const showOffset = () => {
        const shown = runOffset(a.position[axis], b.position[axis]);
        cell.defaultValue = cell.value = shown.value;
        cell.title = shown.title;
      };
      if (v === undefined) {
        this.toast("warn", `E${edgeId}`, "Enter an offset in metres. The previous value was kept.");
        return showOffset();
      }
      const shift = v - previous;
      if (sameOffset(shift)) return showOffset();
      const moved = downstreamNodes(net, edge);
      try {
        const values = new Map<number, number>();
        for (const n of net.nodes) if (moved.has(n.id)) values.set(n.id, n.position[axis] + shift);
        moveAlongAxis(net, axis, values, shift);
      } catch (error) {
        this.toast("warn", "Run kept", error instanceof Error ? error.message : String(error));
        return showOffset();
      }
      if (this.pendingDesign?.field === cell) this.clearDesignWarning();
      showOffset();
    }
    this.renderedEditorKey = "";
    if (cell instanceof HTMLInputElement && largeModel(net)) this.scheduleLiveResolve();
    else void this.resolveCurrentNetwork(true);
  }

  /**
   * Joins the two collinear pipe runs that meet at a free point into one. The bend radius sits on
   * the `to` end of a run, so the merged run is oriented to keep whichever end bend exists.
   */
  private removePoint(nodeId: number): void {
    const net = this.bundle.network;
    const node = net.nodes.find((n) => n.id === nodeId);
    const incident = net.edges.filter((e) => e.from === nodeId || e.to === nodeId);
    const refuse = (why: string) => this.toast("warn", "Point kept", `N${nodeId} ${why}`);
    if (!node) return;
    if (incident.length !== 2) return refuse(`joins ${incident.length} runs; only a point between two runs can be removed.`);
    if (node.support.kind !== "free" || node.externalLoadKn || node.imposedDisplacementM
        || net.stressData?.snubbers?.[String(nodeId)]?.length) return refuse("carries a support, snubber or load.");
    const ref = pointReference(net, nodeId);
    if (ref) return refuse(ref);
    const reducerEnd = importedReducers(net).ends.get(nodeId);
    if (reducerEnd) return refuse(reducerEnd);
    const [e1, e2] = incident;
    if (e1.strainer || e2.strainer) return refuse("would move a strainer. Remove it before joining the runs.");
    if (e1.kind.kind !== "pipe" || e2.kind.kind !== "pipe") return refuse("joins a pump or valve.");
    const k1 = e1.kind;
    const k2 = e2.kind;
    if (k1.dn !== k2.dn || k1.schedule !== k2.schedule || e1.material !== e2.material
        || (k1.insulationThicknessM ?? 0) !== (k2.insulationThicknessM ?? 0)) {
      return refuse("joins runs of different size, material or insulation.");
    }
    const far = (e: PipingEdge) => (e.from === nodeId ? e.to : e.from);
    const pos = (id: number) => net.nodes.find((n) => n.id === id)!.position;
    const [a, b] = [far(e1), far(e2)];
    const u = pos(a).map((v, k) => v - node.position[k]);
    const w = pos(b).map((v, k) => v - node.position[k]);
    const cos = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w));
    if (cos > -0.9999) return refuse("is a change of direction, so its two runs cannot become one straight run.");
    // A run carries the bend at its own `to` end: keep the one at a far end, if any.
    const bendAtFar = (e: PipingEdge) => (e.to !== nodeId && e.kind.kind === "pipe" ? e.kind.bendRadiusM : undefined);
    if (bendAtFar(e1) && bendAtFar(e2)) return refuse("lies between two bends that cannot both be kept on one run.");
    if (isArcPiece(net, e1.id) || isArcPiece(net, e2.id)) return refuse("is a station of an elbow arc.");
    const { joinIssue } = importedBendEdits(net, new Map(net.nodes.map(n => [n.id, n])));
    const problem = joinIssue(nodeId, a, b) ?? liquidJoinProblem(e1, e2);
    if (problem) return refuse(problem);
    if (!sameStressData(net, e1.id, e2.id)) return refuse("joins runs of different wall, allowance, contents or design conditions.");
    const [from, to, bend] = bendAtFar(e1) ? [b, a, bendAtFar(e1)] : [a, b, bendAtFar(e2)];
    if ((e1.hydraulicData?.fittings?.length && e1.from !== from && e1.to !== to) ||
        (e2.hydraulicData?.fittings?.length && e2.from !== from && e2.to !== to))
      return refuse("would reverse a run with hydraulic fittings. Review the fitting directions first.");
    joinStressData(net, e1.id, e2.id, bend ? (bendAtFar(e1) ? e1.id : e2.id) : undefined);
    e1.from = from;
    e1.to = to;
    k1.bendRadiusM = bend;
    k1.minorLossK = (k1.minorLossK ?? 0) + (k2.minorLossK ?? 0);
    const fittings = [...(e1.hydraulicData?.fittings ?? []), ...(e2.hydraulicData?.fittings ?? [])];
    if (fittings.length) e1.hydraulicData = { ...e1.hydraulicData, fittings };
    net.edges = net.edges.filter((e) => e.id !== e2.id);
    net.nodes = net.nodes.filter((n) => n.id !== nodeId);
    pruneStressData(net);
    this.selection = { kind: "edge", id: e1.id };
    this.renderedEditorKey = "";
    void this.resolveCurrentNetwork(true);
    this.toast("ok", "Point removed", `E${e2.id} joined into E${e1.id} (N${from} → N${to}).`);
  }

  /**
   * Straight length an elbow takes from each end of a run (R·tan(θ/2), from the bend radius on
   * the run entering the corner), so points are not put inside a bend.
   */
  private elbowSetback(nodeId: number, along: PipingEdge): number {
    // Length of `along` taken by the elbow at `nodeId`: R·tan(θ/2) between the run carrying the
    // bend and the run it turns into. Where more than two runs meet, the turn may go into any of
    // them, so the largest of those tangents is kept (a point must stay off every one).
    const net = this.bundle.network;
    const at = net.edges.filter((e) => e.from === nodeId || e.to === nodeId);
    const entering = at.find((e) => e.to === nodeId && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0);
    if (!entering || entering.kind.kind !== "pipe") return 0;
    const radius = entering.kind.bendRadiusM ?? 0;
    const pos = (id: number) => net.nodes.find((n) => n.id === id)!.position;
    const corner = pos(nodeId);
    const u = pos(entering.from).map((v, k) => corner[k] - v);
    const tangent = (other: PipingEdge) => {
      const w = pos(other.from === nodeId ? other.to : other.from).map((v, k) => v - corner[k]);
      const cos = Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w))));
      const theta = Math.acos(cos);
      // A run straight on (no turn) or folding back is not a place the bend turns into.
      return theta < 1e-3 || theta > Math.PI - 1e-3 ? 0 : radius * Math.tan(theta / 2);
    };
    const others = at.filter((e) => e !== entering);
    if (along === entering) return Math.max(0, ...others.map(tangent));
    return tangent(along);
  }

  /** Checks a distance along a run for a new point; returns a reason when it does not fit. */
  private splitProblem(edge: PipingEdge, atM: number, halfWidthM = 0): string | null {
    const net = this.bundle.network;
    const a = net.nodes.find((n) => n.id === edge.from)!;
    const b = net.nodes.find((n) => n.id === edge.to)!;
    const length = Math.hypot(...b.position.map((v, k) => v - a.position[k]));
    if (net.stressData?.inlineComponents?.[edge.id]) return `E${edge.id} is a weighted component and cannot be split.`;
    if (edge.strainer) return "Remove the strainer before splitting this run.";
    const liquidProblem = splitLiquidProblem(edge);
    if (liquidProblem) return liquidProblem;
    if (isArcPiece(net, edge.id)) return `E${edge.id} is part of an elbow arc and cannot be split.`;
    const reducerHalf = importedReducers(net).halves.get(edge.id);
    if (reducerHalf) return reducerHalf;
    if (!Number.isFinite(atM)) return "Enter the distance from the start of the run, in metres.";
    const [startElbow, endElbow] = [this.elbowSetback(a.id, edge), this.elbowSetback(b.id, edge)];
    const lo = startElbow + halfWidthM + 0.05;
    const hi = length - endElbow - halfWidthM - 0.05;
    const elbows = [startElbow ? `the elbow at N${a.id} takes ${startElbow.toFixed(3)} m` : "", endElbow ? `the elbow at N${b.id} takes ${endElbow.toFixed(3)} m` : ""]
      .filter(Boolean).join(" and ");
    const why = `${halfWidthM ? `the valve is ${(2 * halfWidthM).toFixed(3)} m long` : ""}${halfWidthM && elbows ? "; " : ""}${elbows}`;
    if (lo > hi) return `E${edge.id} (${length.toFixed(2)} m) has no room left for it${why ? `: ${why}` : ""}.`;
    if (atM < lo || atM > hi) return `Use a distance between ${lo.toFixed(2)} and ${hi.toFixed(2)} m from N${a.id}${why ? ` (${why})` : ""}.`;
    return null;
  }

  /** Inserts a free point on a pipe run (at its middle by default), keeping its bend at the far end. */
  private splitEdge(edgeId: number, atM?: number): void {
    const net = this.bundle.network;
    const index = net.edges.findIndex((e) => e.id === edgeId);
    const edge = net.edges[index];
    const a = net.nodes.find((n) => n.id === edge?.from);
    const b = net.nodes.find((n) => n.id === edge?.to);
    if (!edge || edge.kind.kind !== "pipe" || !a || !b) return;
    const length = Math.hypot(...b.position.map((v, k) => v - a.position[k]));
    const at = atM ?? length / 2;
    const problem = this.splitProblem(edge, at);
    if (problem) {
      this.toast("warn", "Split run", problem);
      return;
    }
    const frac = at / length;
    const nodeId = net.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
    const newEdgeId = net.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    net.nodes.push({
      id: nodeId,
      name: `N${nodeId}`,
      position: [0, 1, 2].map((k) => a.position[k] + (b.position[k] - a.position[k]) * frac) as Vec3,
      hydraulic: { kind: "junction", demandM3S: 0 },
      support: { kind: "free" },
    });
    const second: PipingEdge = structuredClone(edge);
    second.id = newEdgeId;
    // The bend at the run's far end moves to the second piece.
    splitStressData(net, edgeId, [[edgeId, frac], [newEdgeId, 1 - frac]]);
    second.from = nodeId;
    second.name = edge.name ? nextPieceName(net, edge.name) : undefined;
    splitLosses(edge, second);
    if (second.kind.kind === "pipe" && edge.kind.kind === "pipe") {
      second.kind.minorLossK = (edge.kind.minorLossK ?? 0) * (1 - frac);
      edge.kind.minorLossK = (edge.kind.minorLossK ?? 0) * frac;
      edge.kind.bendRadiusM = undefined;
    }
    edge.to = nodeId;
    net.edges.splice(index + 1, 0, second);
    this.selection = { kind: "node", id: nodeId };
    this.renderedEditorKey = "";
    void this.resolveCurrentNetwork(true);
    this.toast("ok", "Run split", `E${edgeId} now ends at the new point N${nodeId}; E${newEdgeId} continues to N${b.id}.`);
  }

  private refreshStopReaction(): void {
    const output = document.getElementById("ed-n-stop-force");
    if (!output) return;
    output.textContent = "";
    const stress = this.bundle.evaluation.stress;
    const sel = this.selection;
    if (sel?.kind !== "node" || this.solveState !== "solved" || !stress.converged) return;
    const row = stress.reactions.find(r => r.nodeId === sel.id);
    if (!row || !row.opeForceKn.every(Number.isFinite)) return;
    output.textContent = "Support on pipe · " + (stress.governingConditionId || stress.conditionId || "DEFAULT") +
      " · Adjusted OPE XYZ (kN)  " + row.opeForceKn.map(v=>v.toFixed(3)).join(" / ");
  }

  private renderNodeEditor(titleEl: HTMLElement, bodyEl: HTMLElement, node: PipingNode): void {
    titleEl.textContent = `Edit N${node.id}`;
    // Where three or more pipes meet, the B31J branch connection type sets the tee's SIFs.
    const pipesHere = this.bundle.network.edges.filter((e) => e.kind.kind === "pipe" && (e.from === node.id || e.to === node.id)).length;
    const declared = this.bundle.network.stressData?.branches?.[String(node.id)];
    // Concentrated loads act in the sustained and operating cases; an imposed movement (a nozzle's
    // thermal growth, say) acts in operation on the directions a support holds, so not on a free point.
    const load = node.externalLoadKn ?? [0, 0, 0, 0, 0, 0];
    const move = (node.imposedDisplacementM ?? [0, 0, 0]).map(v => v * 1000);
    const held = node.support.kind !== "free";
    const loadField = (id: string, label: string, value: number, disabled = false) =>
      `<label class="field"><span>${label}</span><input type="text" inputmode="decimal" id="${id}" value="${value}" ${disabled ? "disabled" : ""} /></label>`;
    const hasLoads = load.some((v) => v !== 0) || move.some((v) => v !== 0);
    const loadsHtml = `
      <details class="node-loads" ${hasLoads ? "open" : ""}>
        <summary>Loads &amp; imposed movement${hasLoads ? " ·  set" : ""}</summary>
        <div class="form-grid-3">
          ${["FX", "FY", "FZ"].map((c, k) => loadField(`ed-n-f${k}`, `${c} (kN)`, load[k])).join("")}
          ${["MX", "MY", "MZ"].map((c, k) => loadField(`ed-n-f${k + 3}`, `${c} (kN·m)`, load[k + 3])).join("")}
          ${["DX", "DY", "DZ"].map((c, k) => loadField(`ed-n-d${k}`, `${c} (mm)`, move[k], !held)).join("")}
        </div>
        <p class="field-hint">Loads act in the sustained and operating cases. The movement is imposed in operation on the
          directions the support holds${held ? "" : " — give this point a support first"}.</p>
      </details>`;
    // Snubbers along the global axes (rigid) are edited here; any other snubber is kept as it is.
    const snubbers = this.bundle.network.stressData?.snubbers?.[String(node.id)] ?? [];
    const axes = snubbers.map(rigidSnubberAxis);
    const snubbedAxes = new Set(axes.filter(k => k >= 0));
    const retained = snubbers.filter((_, i) => axes[i] < 0);
    const grouped = ["X", "Y", "Z"].flatMap((axis, k) => {
      const count = axes.filter(a => a === k).length;
      return count > 1 ? [axis + " controls all " + count + " rigid devices on this axis."] : [];
    });
    const snubberHtml = `
      <div class="field">
        <span title="A snubber holds the pipe under seismic, wind, slug and other occasional loads and in the modal analysis, and lets it move under weight, pressure and thermal expansion">Snubbers (rigid)</span>
        <div class="row-actions">
          ${["X", "Y", "Z"].map((c, k) => `<label><input type="checkbox" id="ed-n-snb-${k}" ${snubbedAxes.has(k) ? "checked" : ""} /> ${c}</label>`).join("")}
        </div>
        ${grouped.map(text => `<p class="field-hint">${text}</p>`).join("")}
        ${retained.map(s => `<p class="field-hint">Retained · direction XYZ [${escapeHtml(s.direction.join(", "))}] · ${s.stiffnessKnM === undefined ? "rigid" : escapeHtml(String(s.stiffnessKnM)) + " kN/m"}</p>`).join("")}
      </div>`;
    const branchHtml = pipesHere >= 3 ? `
      <label class="field">
        <span>Branch connection (ASME B31J Table 1-1)</span>
        <select id="ed-n-branch">
          ${BRANCH_TYPES.map(([value, label]) => `<option value="${value}" ${(declared ?? "") === value ? "selected" : ""}>${label}</option>`).join("")}
        </select>
      </label>` : "";
    const supKind = node.support.kind;
    let supParam = 0.3;
    if (
      node.support.kind === "rest" ||
      node.support.kind === "guide" ||
      node.support.kind === "lineStop"
    ) {
      supParam = node.support.friction ?? 0;
    } else if (node.support.kind === "spring") {
      supParam = node.support.rateKnM;
    }
    const hasGap = (kind: string) => kind === "guide" || kind === "lineStop";
    const gapMm = node.support.kind === "guide" || node.support.kind === "lineStop" ? (node.support.clearanceM ?? 0) * 1000 : 0;

    const hydraulicKind = node.hydraulic.kind;
    const hydVal = hydraulicValue(node.hydraulic);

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
      <div class="form-grid-2">
        <label class="field"><span>${supKind === "spring" ? "Rate (kN/m)" : "Friction μ"}</span><input type="number" id="ed-n-sup-param" step="any" min="0" value="${supParam}" ${supKind === "free" || supKind === "anchor" || supKind === "flexible" ? "disabled" : ""} /></label>
        <label class="field" title="Clearance on each side of the guide (lateral) or line stop (axial)"><span>Gap (mm)</span><input type="number" id="ed-n-sup-gap" step="any" min="0" value="${gapMm}" ${hasGap(supKind) ? "" : "disabled"} /></label>
      </div>
      <div id="ed-n-stop-panel" ${supKind === "lineStop" ? "" : "hidden"}>
        <label class="field"><span>Axial stiffness (kN/m)</span>
          <input id="ed-n-stop-k" type="text" inputmode="decimal" placeholder="Auto · support spacing" value="${this.bundle.network.stressData?.lineStopStiffnessKnM?.[node.id] ?? ""}" />
        </label>
        <output id="ed-n-stop-force"></output>
        <small>Both axial faces. Leave blank for the spacing-based estimate. Verify the stop and anchor loads independently.</small>
      </div>
      <div class="form-grid-2">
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
          <input type="number" id="ed-n-hyd-val" step="any" value="${hydVal}" />
        </label>
      </div>
      ${snubberHtml}
      ${branchHtml}
      ${loadsHtml}
      <div class="row-actions">
        <button type="button" class="btn btn-xs" id="btn-ed-continue" title="Open Pipe with this point as the start of the next leg">Continue pipe from here</button>
        <button type="button" class="btn btn-xs" id="btn-ed-merge" title="Join the two straight runs that meet at this free point into one run">Remove point</button>
      </div>
    `;

    this.refreshStopReaction();
    const nodeId = node.id;
    byId<HTMLButtonElement>("btn-ed-continue").addEventListener("click", () => {
      this.setAppendFrom(nodeId);
      this.openDockTool("add-pipe", "Append pipe");
    });
    byId<HTMLButtonElement>("btn-ed-merge").addEventListener("click", () => this.removePoint(nodeId));
    // A tank can be reselected within this editor. Undo restores it after leaving the point.
    const tankDiameterM = node.hydraulic.kind === "tank" ? node.hydraulic.diameterM : undefined;
    // The inspector survives live solves. Only write the field that fired
    // change, using the latest model for all other axes and properties.
    const commitNode = (event: Event) => {
      const el = event.currentTarget as HTMLInputElement | HTMLSelectElement;
      const net = this.bundle.network;
      const node = net.nodes.find(item => item.id === nodeId);
      if (!node || !bodyEl.contains(el)) return;
      const id = el.id;
      const support = node.support;
      const axis = ["ed-n-x", "ed-n-y", "ed-n-z"].indexOf(id);
      const number = (fallback: number, blankZero = false) => {
        if (!el.value.trim() && blankZero) return 0;
        const value = editNumber(el.value);
        if (value !== undefined) return value;
        el.value = String(fallback);
        this.toast("warn", `N${nodeId}`, "Enter a finite number. The previous value was kept.");
        return undefined;
      };
      if (id === "ed-n-name") {
        node.name = el.value.trim() || undefined;
        el.value = node.name ?? "";
      } else if (axis >= 0) {
        const value = number(node.position[axis]);
        if (value === undefined) return;
        try {
          moveAlongAxis(this.bundle.network, axis, new Map([[node.id, value]]));
        } catch (error) {
          el.value = String(node.position[axis]);
          this.toast("warn", "Point kept", error instanceof Error ? error.message : String(error));
          return;
        }
      } else if (id === "ed-n-sup") {
        if (!this.changeSupport(node, el.value)) {
          el.value = support.kind;
          return;
        }
        this.renderSelectedEditor(false);
        byId("ed-n-sup").focus({ preventScroll: true });
      } else if (id === "ed-n-sup-param" || id === "ed-n-sup-gap") {
        const gap = id === "ed-n-sup-gap";
        const spring = support.kind === "spring";
        const previous = gap && "clearanceM" in support ? (support.clearanceM ?? 0) * 1000
          : spring ? support.rateKnM : "friction" in support ? support.friction ?? 0 : 0;
        const value = number(previous);
        if (value === undefined) return;
        if (value < 0 || (spring && value === 0) || (gap && value > 0 && value / 1000 === 0)) {
          el.value = String(previous);
          this.toast("warn", `N${nodeId}`, spring ? "Enter a spring rate above 0 kN/m." :
            gap ? "Enter the gap in mm (0 or more)." : "Enter a friction coefficient of 0 or more.");
          return;
        }
        if (gap && (support.kind === "guide" || support.kind === "lineStop")) {
          support.clearanceM = value / 1000;
        } else if (!gap && spring) {
          support.rateKnM = value;
        } else if (!gap && (support.kind === "guide" || support.kind === "lineStop" || support.kind === "rest")) {
          support.friction = value;
        } else return;
      } else if (id === "ed-n-hyd") {
        const kind = el.value;
        el.value = node.hydraulic.kind;
        if (kind === node.hydraulic.kind || (kind !== "reservoir" && kind !== "junction" && kind !== "tank")) return;
        const previous = JSON.stringify(node.hydraulic);
        requestBoundary(nodeId, node.hydraulic, kind, tankDiameterM,
          raw => boundaryValue(kind, editNumber(raw), tankDiameterM), next => {
            const current = this.bundle.network.nodes.find(n => n.id === nodeId);
            if (!current || !bodyEl.contains(el) || this.selection?.kind !== "node" || this.selection.id !== nodeId
              || JSON.stringify(current.hydraulic) !== previous) {
              this.toast("warn", "Condition kept", "The point changed. Reopen the hydraulic editor.");
              return;
            }
            current.hydraulic = next;
            el.value = next.kind;
            byId("ed-n-hyd-lbl").textContent = hydraulicLabel[next.kind];
            byId<HTMLInputElement>("ed-n-hyd-val").value = String(hydraulicValue(next));
            this.scheduleLiveResolve();
          });
        return;
      } else if (id === "ed-n-hyd-val") {
        const h = node.hydraulic;
        const previous = hydraulicValue(h);
        const value = editNumber(el.value);
        if (value === previous) return;
        const next = boundaryValue(h.kind, value, h.kind === "tank" ? h.diameterM : undefined);
        if (typeof next === "string") {
          el.value = String(previous);
          this.toast("warn", `N${nodeId}`, next + " The previous value was kept.");
          return;
        }
        node.hydraulic = next;
      } else if (/^ed-n-f[0-5]$/.test(id)) {
        const k = Number(id.at(-1));
        const forces = node.externalLoadKn ?? [0, 0, 0, 0, 0, 0];
        const value = number(forces[k], true);
        if (value === undefined) return;
        const midpoint = value !== 0 && importedReducers(net).midpoints.get(nodeId);
        if (midpoint) {
          el.value = String(forces[k]);
          this.toast("warn", "Load kept", midpoint + ".");
          return;
        }
        forces[k] = value;
        if (forces.some(v => v !== 0)) node.externalLoadKn = forces;
        else delete node.externalLoadKn;
      } else if (/^ed-n-d[0-2]$/.test(id) && support.kind !== "free") {
        const k = Number(id.at(-1));
        const moves = node.imposedDisplacementM ?? [0, 0, 0];
        const value = number(moves[k] * 1000, true);
        if (value === undefined) return;
        if (value !== 0 && value / 1000 === 0) {
          el.value = String(moves[k] * 1000);
          this.toast("warn", `N${nodeId}`, "Movement is too small to represent in metres.");
          return;
        }
        moves[k] = value / 1000;
        if (moves.some(v => v !== 0)) node.imposedDisplacementM = moves;
        else delete node.imposedDisplacementM;
      } else if (id.startsWith("ed-n-snb-")) {
        const k = Number(id.at(-1));
        const midpoint = (el as HTMLInputElement).checked && importedReducers(net).midpoints.get(nodeId);
        if (midpoint) {
          (el as HTMLInputElement).checked = false;
          this.toast("warn", "Snubber", midpoint + ".");
          return;
        }
        const all = { ...(net.stressData?.snubbers ?? {}) };
        const list = editRigidSnubbers(all[String(nodeId)] ?? [], k, (el as HTMLInputElement).checked);
        if (list.length) all[String(nodeId)] = list;
        else delete all[String(nodeId)];
        net.stressData = { ...(net.stressData ?? {}), snubbers: all };
      } else if (id === "ed-n-branch") {
        const branches = { ...(net.stressData?.branches ?? {}) };
        if (el.value) branches[String(nodeId)] = el.value as BranchType;
        else delete branches[String(nodeId)];
        net.stressData = { ...(net.stressData ?? {}), branches };
      } else return;
      this.scheduleLiveResolve();
    };

    bodyEl.querySelectorAll("input, select").forEach((ctrl) => {
      if (ctrl.id === "ed-n-stop-k") {
        ctrl.addEventListener("change", () => {
          const field=ctrl as HTMLInputElement;
          try {
            setStopRate(this.bundle.network,nodeId,field.value);
            this.scheduleLiveResolve();
          } catch (e) {
            this.toast("warn","Line stop",String(e));
          }
          field.value=String(this.bundle.network.stressData?.lineStopStiffnessKnM?.[nodeId] ?? "");
        });
      } else ctrl.addEventListener("change", commitNode);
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

  /** Starts the next appended leg at `nodeId`, sized like the pipe already there. */
  private setAppendFrom(nodeId: number): void {
    this.appendCursor = undefined;
    byId<HTMLSelectElement>("add-from-node").value = String(nodeId);
    const edges = this.bundle.network.edges.filter(e => e.kind.kind === "pipe" && (e.from === nodeId || e.to === nodeId));
    const pipe = (edges.find(e => e.to === nodeId) ?? edges[0])?.kind;
    if (pipe?.kind === "pipe") {
      const dn = byId<HTMLSelectElement>("add-dn");
      const schedule = byId<HTMLSelectElement>("add-schedule");
      if ([...dn.options].some(o => o.value === String(pipe.dn))) dn.value = String(pipe.dn);
      if ([...schedule.options].some(o => o.value === pipe.schedule)) schedule.value = pipe.schedule;
    }
    this.refreshAppendPreview();
  }

  private prepareContinuation(leg: AppendedLeg, retry: boolean): void {
    this.appendCursor = { leg, retry };
    byId<HTMLInputElement>("add-node-name").value = retry ? leg.name : "";
    byId<HTMLSelectElement>("add-dn").value = String(leg.dn);
    byId<HTMLSelectElement>("add-schedule").value = leg.schedule;
    byId<HTMLSelectElement>("add-support").value = leg.support;
    byId<HTMLInputElement>("add-elbow").checked = leg.elbow;
    offsetIds.forEach((id, i) => byId<HTMLInputElement>(id).value = retry ? leg.offsets[i] : "0");
    if (document.activeElement === byId("add-dx")) byId<HTMLInputElement>("add-dx").select();
  }

  private appendPlan() {
    return planLeg(this.bundle.network, byId<HTMLSelectElement>("add-from-node").value,
      offsetIds.map(id => byId<HTMLInputElement>(id).value), byId<HTMLInputElement>("add-elbow").checked);
  }

  private refreshAppendPreview(): void {
    if (this.dockTool !== "add-pipe") return;
    const leg = this.appendPlan();
    const preview = byId("append-preview");
    const heading = byId("append-destination");
    const details = byId("append-properties");
    const note = byId("append-note");
    details.textContent = note.textContent = "";
    const reuse = byId<HTMLButtonElement>("append-reuse");
    const cursor = this.appendCursor;
    reuse.hidden = true;
    if (cursor && !cursor.retry && byId<HTMLSelectElement>("add-from-node").value === String(cursor.leg.to)) {
      preview.dataset.tone = "neutral";
      heading.textContent = `Next from N${cursor.leg.to} · Enter new offsets in metres`;
      reuse.textContent = `Reuse Δ (${cursor.leg.offsets.join(" / ")}) m`;
      reuse.hidden = false;
      return;
    }
    if ("error" in leg) {
      preview.dataset.tone = byId<HTMLSelectElement>("add-from-node").value ? "fail" : "neutral";
      heading.textContent = leg.error;
      return;
    }
    const { nextEdgeId, nextNodeId, fromNode, properties, material, source, fromPipe, outlet, bend, warning } = leg;
    const format = (v: number) => String(+v.toPrecision(14));
    const xyz = leg.position.join(", ");
    heading.textContent = `E${nextEdgeId} · N${fromNode.id} → N${nextNodeId}   ·   Length ${format(leg.length)} m   ·   To XYZ (${xyz}) m`;
    const name = this.bundle.network.materials[material]?.name || material;
    const origin = source == null ? "Default material" : (fromPipe ? "From E" : "Material from E") + source;
    const insulation = properties.insulationThicknessM
      ? `Insulation ${format(properties.insulationThicknessM * 1000)} mm` : "Uninsulated";
    details.textContent = `${origin} · ${name} · ${fromPipe ? "" : "Default "}Roughness ${format(properties.roughnessM * 1000)} mm · ${insulation}`;
    note.textContent = [
      outlet && `Demand ${format(outlet.demandM3S * 3600)} m³/h moves to N${nextNodeId}`,
      bend && `Add R ${format(bend.radius * 1000)} mm at N${fromNode.id} on E${bend.edge.id}`,
      warning,
    ].filter(Boolean).join(" · ");
    preview.dataset.tone = warning ? "warn" : "ready";
  }

  private handleAddPipeLeg(): void {
    const net = this.bundle.network;
    if (this.importController || this.solveState === "solving" || this.pendingDesign) return;
    if (this.appendedLegs.has(net) && this.solveState !== "solved") {
      this.toast("warn", "Unsolved extension", "Solve the previous element or undo it before adding another.");
      return;
    }
    const leg = this.appendPlan();
    if ("error" in leg) {
      this.refreshAppendPreview();
      byId(leg.field).focus();
      return;
    }
    const { nextNodeId, nextEdgeId, fromNode, position, material, properties, bend, outlet, warning } = leg;
    const fromId = fromNode.id;
    const dn = Number(byId<HTMLSelectElement>("add-dn").value);
    const schedule = byId<HTMLSelectElement>("add-schedule").value;
    const supKind = byId<HTMLSelectElement>("add-support").value;
    const nodeName = byId<HTMLInputElement>("add-node-name").value.trim() || `N${nextNodeId}`;

    if (bend?.edge.kind.kind === "pipe") bend.edge.kind.bendRadiusM = bend.radius;
    if (warning) this.toast("warn", "Check the corner", warning);
    net.nodes.push({
      id: nextNodeId, name: nodeName, position,
      hydraulic: outlet ?? { kind: "junction", demandM3S: 0 },
      support: buildSupport(supKind, supKind === "rest" || supKind === "guide" ? 0.3 : 0),
    });
    net.edges.push({
      id: nextEdgeId, name: `L-${nextEdgeId}`, from: fromId, to: nextNodeId, material,
      kind: { kind: "pipe", dn, schedule, ...properties },
    });
    if (outlet) fromNode.hydraulic = { kind: "junction", demandM3S: 0 };

    const added = { from: fromId, to: nextNodeId, offsets: offsetIds.map(id => byId<HTMLInputElement>(id).value),
      name: byId<HTMLInputElement>("add-node-name").value, dn, schedule, support: supKind,
      elbow: byId<HTMLInputElement>("add-elbow").checked };
    // Keep drawing from the new end, as a polyline: the next leg starts where this one ended.
    byId<HTMLSelectElement>("add-from-node").add(new Option(nodeName === `N${nextNodeId}` ? nodeName : `N${nextNodeId} · ${nodeName}`, String(nextNodeId), true, true));
    this.selection = { kind: "edge", id: nextEdgeId };
    this.renderedEditorKey = "";
    this.appendedLegs.set(net, added);
    this.prepareContinuation(added, false);
    this.refreshAppendPreview();
    byId<HTMLInputElement>("add-dx").select();
    void this.resolveCurrentNetwork(true);
    this.toast("ok", "Pipe Added", `Appended E${nextEdgeId} (DN${dn} Sch ${schedule}).${outlet ? " The outlet moved to its end." : ""}`);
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
    if (this.solveState !== "solved" && this.solveState !== "preview") return;
    const preview = byId("report-preview");
    // Export and copy read reportMarkdown() directly. A large report can
    // otherwise leave tens of thousands of table cells in the hidden panel.
    if (preview.closest("details")?.open === false) {
      preview.replaceChildren();
      return;
    }
    preview.innerHTML = renderMarkdownLite(this.reportMarkdown() ?? "# No report available");
  }

  /** Lengths and diameters in the 3D callouts and selection card follow the unit system. */
  private applyViewerUnits(): void {
    this.viewReview.setUnits(this.units);
    this.clearance.setUnits(this.units);
    this.viewer.setUnits(this.units);
  }

  /** Sliders, readouts and reset follow the viewer, including after a saved view opens. */
  private syncLightControls(): void {
    const d = this.viewer.getDisplayOptions();
    const active = this.viewer.lightingAdjustable();
    const group = byId<HTMLFieldSetElement>("light-controls");
    group.disabled = !active;
    const occlusion = group.querySelector<HTMLInputElement>("[data-display=ambientOcclusion]")!;
    occlusion.disabled = !this.viewer.occlusionAdjustable();
    byId("ambient-note").textContent = occlusion.disabled
      ? "Use one solid or edged Studio view with model colours and no deformation."
      : "Shades visible surfaces at rest. Pauses during navigation.";
    byId("light-note").textContent = active
      ? "Display only. Arrows step by 5. Home and End jump to the limits."
      : d.finish === "studio" ? "Result colours use the built-in lighting. Your values return with Model colours."
      : "Available in the Studio appearance. Your values are kept.";
    document.querySelectorAll<HTMLInputElement>("[data-light]").forEach((input) => {
      const key = input.dataset.light as LightingKey;
      const text = formatLighting(key, d[key]);
      input.value = String(d[key]);
      input.setAttribute("aria-valuetext", text);
      byId(input.id + "-value").textContent = text;
    });
    byId<HTMLButtonElement>("light-reset").disabled = !active || isDefaultLighting(d);
  }

  private syncDisplayControls(): void {
    const d = this.viewer.getDisplayOptions();
    byId("btn-projection").textContent = d.orthographic ? "Ortho" : "Persp.";
    byId("btn-projection").setAttribute("aria-pressed", String(d.orthographic));
    document.querySelectorAll<HTMLButtonElement>("[data-render-style]").forEach((btn) => {
      const on = btn.dataset.renderStyle === d.style;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll<HTMLInputElement>("[data-display]").forEach((input) => {
      const key = input.dataset.display as keyof ViewerDisplayOptions | undefined;
      if (key && typeof d[key] === "boolean") input.checked = Boolean(d[key]);
      if (key==="inspection") input.disabled = d.finish!=="studio";
    });
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-finish]")) {
      button.setAttribute("aria-pressed", String(button.dataset.finish === d.finish));
    }
    this.syncLightControls();
    this.showLabels = d.nodeNumbers;
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-layers]")) {
      const preset = layerPreset(button.dataset.layers!);
      const matches = Object.entries(preset).every(([key, value]) => d[key as keyof ViewerDisplayOptions] === value);
      button.setAttribute("aria-pressed", String(matches));
    }
    const tags = document.querySelector<HTMLButtonElement>("#support-legend [data-tags]");
    tags?.setAttribute("aria-pressed", String(d.supportTags && d.supports));
    const labels = byId<HTMLButtonElement>("btn-toggle-labels");
    labels.classList.toggle("active", d.nodeNumbers);
    labels.setAttribute("aria-pressed", String(d.nodeNumbers));
  }

  private handleSelect(target: SelectionTarget, reveal = false, keepGroup = false, report?: { point?: CasePoint }): void {
    if (!keepGroup) this.setGroupPicking(false);
    this.viewer.move.close();
    this.selection = target;
    byId("command-result").querySelector(".review-comments")?.dispatchEvent(new Event("selectionchange"));
    if (target?.kind === "node") this.viewer.pressurePlayback?.selectNode(target.id);
    if (this.mode === "temperature") this.renderLegend();
    if (this.showSupportLegend) {
      if (target && target.kind !== "node") this.showSupportLegend = false;
      this.renderSupportLegend();
    }
    if (this.dockTab === "results" && this.resultGrid === "pumps" && target?.kind === "edge"
        && byId("pump-result-grid").dataset.pump !== String(target.id)
        && this.bundle.evaluation.stress.pumpChecks?.some(p => p.edgeId === target.id)) {
      byId("pump-result-grid").dataset.pump = String(target.id);
      this.renderPumps();
    }
    this.renderReviewContext();
    // Picking a point while drawing makes it the start of the next leg.
    if (!report && target?.kind === "node") this.setAppendFrom(target.id);
    if (target && target.kind !== "obstacle") this.sideReview.follow(target);
    if (target && !this.viewer.pressurePlayback && !this.sideReview.open && !this.keepDrawingWide && !this.drawingFocus && window.innerWidth >= 1140) this.setPanel("properties", true);
    if (target?.kind === "edge" && this.rankedRuns.length) {
      const rank = this.rankedRuns.findIndex(([id]) => id === target.id);
      if (rank >= 0) this.reviewIndex = rank;
      this.syncReview();
    }
    this.viewer.setSelection(target, report?.point);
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
    if (this.layout === "drawing" || this.dockTab !== "line" || !selection || selection.kind === "obstacle") return;
    this.switchLineGrid(selection.kind === "node" ? "points" : "runs");
    byId("tab-line").querySelector(`tr[data-select-${selection.kind}="${selection.id}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private selectTableRow(row: HTMLTableRowElement): void {
    if (row.dataset.selectEdge !== undefined) this.handleSelect({ kind: "edge", id: Number(row.dataset.selectEdge) });
    else if (row.dataset.selectNode !== undefined) this.handleSelect({ kind: "node", id: Number(row.dataset.selectNode) });
  }

  private syncRowSelection(root: ParentNode): void {
    const sel = this.selection;
    // New buttons start unpressed. Visit every occurrence of the picked
    // item and any previous highlights, including rows in reused grids.
    let rows = "tr.clickable.selected";
    if (sel?.kind === "edge" || sel?.kind === "node")
      rows += `,tr.clickable[data-select-${sel.kind}="${sel.id}"]`;
    for (const row of root.querySelectorAll<HTMLTableRowElement>(rows)) {
      const selected = (sel?.kind === "edge" && Number(row.dataset.selectEdge) === sel.id) ||
        (sel?.kind === "node" && Number(row.dataset.selectNode) === sel.id);
      if (row.classList.contains("selected") !== selected) {
        row.classList.toggle("selected", selected);
        row.querySelector(".row-select")?.setAttribute("aria-pressed", String(selected));
      }
      // Bring the row into view in the visible table, without moving the page or stealing focus.
      // [hidden] ancestors already exclude a row. Reading offsetParent on
      // those result grids would flush layout before the Line grid switches.
      if (selected && !row.closest("[hidden]") && row.offsetParent !== null && !row.contains(document.activeElement)) {
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }

  private syncTableSelection(): void {
    this.syncRowSelection(document);
    this.markCurrentCaseRow();
    const sel = this.selection;
    this.renderProjectOverview();
    const status = byId("status-selection");
    const item = sel?.kind === "edge" ? this.bundle.network.edges.find((edge) => edge.id === sel.id)
      : sel?.kind === "node" ? this.bundle.network.nodes.find((node) => node.id === sel.id)
      : this.bundle.network.obstacles.find((obs) => obs.id === sel?.id);
    const id = sel?.kind === "edge" ? `Run E${sel.id}` : sel?.kind === "node" ? `Point N${sel.id}` : sel?.id;
    const edge = sel?.kind === "edge" ? this.bundle.network.edges.find((e) => e.id === sel.id) : undefined;
    const spec = edge ? ` · DN${edge.kind.dn} Sch ${edge.kind.schedule}${edge.kind.kind === "pump" ? ""
      : ` · ${this.bundle.network.materials[edge.material]?.name ?? edge.material}`}` : "";
    status.textContent = id ? `${id}${item?.name ? ` · ${item.name}` : ""}${spec}` : "No selection";
    status.title = status.textContent;
  }

  /** The engine's report with the title block under its heading. */
  private reportMarkdown(): string | undefined {
    if (this.solveState !== "solved" && this.solveState !== "preview") return undefined;
    return this.bundle.report === undefined ? undefined : withTitleBlock(this.bundle.report, this.reportInfo);
  }

  private async editTitleBlock(): Promise<void> {
    const info = await editReportInfo(this.reportInfo);
    if (!info) return;
    if (JSON.stringify(this.reportInfo) !== JSON.stringify(info)) this.viewReview.report.invalidate();
    this.reportInfo = info;
    // Autosave the last model that solved, not an edit still waiting (or failing) to solve:
    // the title block must not make a working recovery copy unusable.
    const solved = this.history.current;
    if (solved) this.autosave();
    this.renderReport();
    this.toast("ok", "Title block", "Reports now open with the project, document and sign-off block; it is saved with the model.");
  }

  private exportMarkdown(): void {
    const md = this.reportMarkdown();
    if (!md) return;
    downloadText(`${slugify(this.bundle.network.name)}-report.md`, md, "text/markdown;charset=utf-8");
    this.toast("ok", "Exported Report", "Downloaded Markdown engineering report.");
  }

  private openComments(file?: File): void {
    const network = this.bundle.network;
    const text = snapshotNetwork(network);
    const current = this.history.current;
    const actions: CommentActions = {
      model: async () => ({
        fingerprint: await fingerprint(text), nodes: network.nodes, edges: network.edges, conditions: network.conditions,
        project: network.name, label: current?.snapshot === text ? current.label : "Open model",
      }),
      selection: () => this.selection?.kind === "obstacle" ? null : this.selection,
      condition: () => this.selectedCase()?.conditionId,
      camera: () => this.viewer.capturePose(),
      valid: () => this.solveState === "solved" && network === this.bundle.network && snapshotNetwork(network) === text,
      open: () => byId("review-comments-file").click(),
      local: () => this.openComments(),
      download: (name, data) => downloadText(name, data, "application/json"),
      restore: (item, camera) => {
        if (this.layout === "table") this.setLayout("split");
        if (this.viewer.isIsolated) { this.viewer.setIsolation(null); this.syncIsolation(); }
        this.handleSelect(item, true);
        this.viewer.resize();
        this.viewer.applyPose(camera.eye, camera.target, camera.orthographic, camera.zoom);
        return this.viewer.capturePose();
      },
    };
    this.openReviewPanel("Review comments", reviewCommentsPanel(file, actions));
  }

  /** One self-contained, read-only HTML: frozen results and a bundled 3D viewer, no engine. */
  private async exportOfflineReview(): Promise<void> {
    if (this.solveState !== "solved") {
      this.toast("warn", "Offline review", "Solve the current model before exporting a review snapshot.");
      return;
    }
    try {
      const network = this.bundle.network;
      const text = snapshotNetwork(network);
      const current = this.history.current;
      const hash = await fingerprint(text);
      if (network !== this.bundle.network || snapshotNetwork(network) !== text || this.solveState !== "solved")
        throw new Error("The model changed. Export the solved revision again.");
      const snapshot = buildSnapshot(this.bundle, {
        revisionLabel: current && current.snapshot === text ? current.label : "Unrecorded state",
        fingerprint: hash,
        titleBlock: this.reportInfo,
        outsideDiameter: exactPipeOdM,
      });
      const response = await fetch(import.meta.env.DEV ? "/__offline-viewer.js" : offlineViewerUrl);
      if (!response.ok) throw new Error("The offline viewer script is unavailable (" + response.status + ").");
      const html = offlinePackageHtml(snapshot, await response.text());
      downloadText(`${slugify(network.name)}-offline-review.html`, html, "text/html;charset=utf-8");
      this.toast("ok", "Offline review", "Exported a read-only snapshot that opens without network or installation. It contains project data, coordinates and results: share it only with people allowed to see this project.");
    } catch (error) {
      this.toast("fail", "Offline review", error instanceof Error ? error.message : String(error));
    }
  }

  private async exportHtml(): Promise<void> {
    const md = this.reportMarkdown();
    if (!md) {
      this.toast("warn", "No report", "Solve the network first: there is no calculation report to export.");
      return;
    }
    try {
      let html = engine.reportHtml(`Calculation report — ${this.bundle.network.name}`, md);
      // The report includes a geometry drawing with the same title block.
      try {
        const sheet = await engine.runNetworkCommand(this.bundle.network, {
          command: "renderIsometricSvg", includeStressRatios: false, options: isometricSheetOptions(this.reportInfo, this.bundle.network.name),
        } as unknown as CommandRequest);
        const svg = typeof sheet === "string" ? sheet : (sheet as { svg?: unknown } | null)?.svg;
        if (typeof svg === "string" && svg.includes("<svg") && html.includes("</body>")) {
          html = html.replace("</body>", `<section class="isometric-sheet" style="page-break-before: always; break-before: page">
<h2>Model isometric</h2>
<style>.isometric-sheet svg { width: 100%; height: auto; }</style>
${svg.slice(svg.indexOf("<svg"))}
</section>
</body>`);
        }
      } catch {
        /* The report stands without the drawing. */
      }
      downloadText(`${slugify(this.bundle.network.name)}-report.html`, html, "text/html;charset=utf-8");
      this.toast("ok", "Exported Report", "Downloaded the printable HTML report: open it and use the browser's Save as PDF.");
    } catch (err) {
      this.toast("fail", "HTML report not available", err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Isolates the runs matching the explorer filter, or else the selection with its neighbours
   * (a run with its two ends, a point with the runs that meet there); a second call shows all.
   */
  private contextActions(event: MouseEvent, target: SelectionTarget) {
    if (target) this.handleSelect(target,true,true);
    const actions: Action[] = [];
    const edge = target?.kind === "edge" ? this.bundle.network.edges.find(e=>e.id === target.id) : undefined;
    const inspect = (tab: string) => {
      this.setDrawingFocus(false);
      this.setPanel("properties",true);
      document.querySelector<HTMLButtonElement>('[data-inspect="'+tab+'"]')!.click();
    };
    if (target) {
      actions.push(["Zoom to selection",()=>this.viewer.zoomToSelection("single")],["Orbit around selection",()=>this.viewer.pivotSelection("single")]);
      if (edge) {
        if (edge.kind.kind === "pump") actions.push(["Pump loads · API 610",()=>{ this.setDrawingFocus(false); this.showResults("pumps"); }]);
        if (edge.kind.kind === "pipe") actions.push([this.runs.has(edge.id) ? "Remove from pipe group" : "Add to pipe group",()=>this.pickRun(edge.id)]);
        if (edge.kind.kind === "valve") actions.push(["Edit valve catalog",()=>byId("project-catalog").click()]);
        actions.push(["Isolate "+(edge.name || "E"+edge.id),()=>this.toggleIsolation([edge.id],edge.name || "E"+edge.id)]);
        for (const [mode,label] of [["hide","Hide"],["fade","Fade"],["only","Show only"]] as const) {
          actions.push([label,()=>this.viewReview.setVisibility(mode,edge.id)]);
        }
      }
      if (target.kind === "node") actions.push(["Inspect loads",()=>inspect("loads")]);
      actions.push(["Properties",()=>inspect("all")]);
    }
    actions.push(["Show all and fit",()=>{
      document.querySelector<HTMLButtonElement>('[data-vis=all]')!.click();
      this.viewer.setViewPreset("pipes");
    }],["Views and sections",()=>{ byId<HTMLDetailsElement>("view-tools").open = true; }]);
    openContextMenu(event, edge?.name || (target ? target.kind+" "+target.id : "Drawing"), actions);
  }

  private syncIsolation() {
    const button = byId("btn-isolate");
    const active = this.viewer.isIsolated;
    button.setAttribute("aria-pressed", String(active));
    button.classList.toggle("active",active);
    byId("app").classList.toggle("isolating",active);
    const note = byId("isolation-note");
    note.hidden = !active;
    note.textContent = "Isolated · " + this.viewer.isolationName + "   ×";
  }

  private toggleIsolation(group?: number[], label?: string, thermalKey?: string): void {
    if (!group && this.viewer.isIsolated) {
      this.viewer.setIsolation(null);
      this.syncIsolation();
      return;
    }
    const net = this.bundle.network;
    const keys = new Set<string>();
    const edges = new Map(net.edges.map(e => [e.id, e]));
    const addEdge = (id: number) => {
      const e = edges.get(id);
      if (!e) return;
      keys.add(`edge:${e.id}`).add(`node:${e.from}`).add(`node:${e.to}`);
    };
    const filtered = group ?? this.explorer.filteredEdgeIds();
    const sel = this.selection;
    if (filtered) filtered.forEach(addEdge);
    else if (sel?.kind === "edge") addEdge(sel.id);
    else if (sel?.kind === "node") {
      keys.add(`node:${sel.id}`);
      net.edges.filter((e) => e.from === sel.id || e.to === sel.id).forEach((e) => addEdge(e.id));
    }
    if (!keys.size) {
      this.toast("warn", "Isolate", "Select a run or a point, or type a filter in the explorer (a tag, ID or DN), then press I.");
      return;
    }
    const filterName = [byId<HTMLSelectElement>("project-line").value, byId<HTMLInputElement>("project-filter").value.trim()].filter(Boolean).join(" · ");
    this.viewer.setIsolation(keys,label ?? (filterName || (sel?.kind === "edge" ? edges.get(sel.id)?.name || "E"+sel.id : "N"+sel?.id)), thermalKey);
    this.syncIsolation();
  }

  private async exportViewImage(): Promise<void> {
    try {
      const lc = this.selectedCase();
      const context = this.mode === "stress" && this.scope === "envelope" ? this.stressBasis()
        : lc ? `${lc.name} ${lc.type} · ${caseCombination(lc)}` : "";
      const parts = [this.bundle.network.name, ...(this.viewer.pressurePlayback ? ["Pressure cycle · Diagnostic only"] : this.viewer.waveLegend ? ["Water hammer"] : [context, this.colorModeCaption()]),
        this.viewer.isIsolated ? "Isolated · "+this.viewer.isolationName : "", localToday()];
      // The colour legend under the view, read from the one on screen.
      const legendEl = byId<HTMLElement>("color-legend");
      const legend = legendEl.hidden ? undefined : {
        title: legendEl.querySelector(".legend-title")?.firstChild?.textContent?.trim() ?? "",
        items: [...legendEl.querySelectorAll<HTMLElement>(".legend-item")].map((item) => {
          const count = item.querySelector(".legend-count")?.textContent?.trim();
          const label = [...item.childNodes].filter((n) => !(n instanceof HTMLElement && n.matches(".swatch, .legend-count")))
            .map((n) => n.textContent ?? "").join("").trim();
          const swatch = item.querySelector<HTMLElement>(".swatch");
          return { color: swatch ? getComputedStyle(swatch).backgroundColor : "transparent", label: count ? `${label} (${count})` : label };
        }),
      };
      const blob = await this.viewer.captureImage(parts.filter(Boolean).join("   ·   "), legend);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${slugify(this.bundle.network.name)}-view.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.toast("ok", "View image", `Downloaded ${a.download}.`);
    } catch (err) {
      this.toast("fail", "View image", err instanceof Error ? err.message : String(err));
    }
  }

  /** What the colours of the view mean, for the image caption. */
  private colorModeCaption(): string {
    const active = document.querySelector<HTMLElement>("[data-color-mode].active, [data-mode].active");
    return active?.textContent?.trim() ? `Color: ${active.textContent.trim()}` : "";
  }

  private async exportJson(): Promise<void> {
    const bundle = this.bundle;
    const filename = slugify(bundle.network.name) + ".json";
    const current = this.history.current?.snapshot === snapshotNetwork(bundle.network);
    const solved = current && this.solveState === "solved" && bundle.solvedBy;
    const copy = current && this.solveState === "preview" && this.previewSource;
    try {
      if (solved || copy) {
        const job = copy ? { copy, reportInfo:this.reportInfo }
          : { project: { ...bundle, network:toProjectNetwork(bundle.network), reportInfo:this.reportInfo } };
        const worker = new Worker(new URL("./project-save.worker.ts", import.meta.url), { type:"module" });
        try {
          const blob = await new Promise<Blob>((resolve,reject) => {
            worker.onmessage = ({data}) => data.file instanceof Blob ? resolve(data.file) : reject(Error(data.error));
            worker.onmessageerror = worker.onerror = () => reject(Error("Could not prepare the project file."));
            worker.postMessage(job);
          });
          downloadBlob(filename, blob);
        } finally {
          worker.terminate();
        }
      } else {
        // Includes edits waiting for a solve, failed calculations and legacy previews.
        downloadText(filename, JSON.stringify({ ...importNotes(bundle), network:toProjectNetwork(bundle.network),
          reportInfo:this.reportInfo }, null, 2), "application/json;charset=utf-8");
      }
      const detail = copy ? "Copied the original saved calculation." : solved
        ? "Inputs and results saved together." : "Inputs only. Recalculate with the live engine.";
      this.toast("ok", "Model saved", filename + " · " + detail);
    } catch (err) {
      this.toast("fail", "Project not saved", err instanceof Error ? err.message : String(err));
    }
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
      <label class="field"><span>Opening (%)</span><input type="number" id="ed-e-vopening" step="any" min="0" max="100" value="${(control.opening ?? 1) * 100}" title="Relative travel; below 100 % needs a flow coefficient." /></label>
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
    rows.push(`<label class="field"><span>Setpoint (bar g)</span><input type="number" id="ed-e-vsetpa" step="any" value="${bar}" title="Gauge pressure the valve holds at its ${side} node." /></label>`);
  } else if (control.type === "fcv") {
    const m3h = control.setpointM3S === undefined ? "" : String(control.setpointM3S * 3600);
    rows.push(`<label class="field"><span>Setpoint (m³/h)</span><input type="number" id="ed-e-vsetq" step="any" min="0" value="${m3h}" title="Flow the valve holds in the run direction (from → to)." /></label>`);
  }
  rows.push(`<label class="field"><span>F<sub>L</sub> (optional)</span><input type="number" id="ed-e-vfl" step="any" min="0" max="1" value="${num(control.fl)}" title="Liquid pressure recovery factor: flags choked flow when Δp > F_L²(P1 − F_F·Pv). Leave empty to skip the check." /></label>`);
  return typeRow + rows.join("");
}

/** A coefficient needs both a unit and a value. All other edits are independent. */
function editValveField(control: ValveControl, el: HTMLInputElement | HTMLSelectElement, number: number | undefined): string | undefined {
  switch (el.id) {
    case "ed-e-vcoeff-unit":
    case "ed-e-vcoeff": {
      const unit = byId<HTMLSelectElement>("ed-e-vcoeff-unit").value;
      const input = byId<HTMLInputElement>("ed-e-vcoeff");
      if (unit === "none") {
        if (el === input) return "Choose Cv or Kv first.";
        if ((control.opening ?? 1) < 1) return "A partially open throttle needs a flow coefficient.";
        delete control.flowCoeff;
        input.value = "";
      } else if (el !== input && !input.value && !control.flowCoeff) {
        input.focus();
        input.placeholder = "K only until entered";
      } else {
        const coeff = editNumber(input.value);
        if (coeff === undefined || coeff <= 0) return "Enter a positive flow coefficient or select K only.";
        control.flowCoeff = unit === "cv" ? { cv: coeff } : { kv: coeff };
      }
      return;
    }
    case "ed-e-vopening":
      if (number === undefined || number < 0 || number > 100 || (number > 0 && number / 100 === 0)) {
        return "Enter an opening from 0 to 100 %.";
      }
      if (number < 100 && !control.flowCoeff) return "Enter Cv or Kv before reducing the opening.";
      control.opening = number / 100;
      return;
    case "ed-e-vchar":
      if (el.value !== "linear" && el.value !== "equalPercentage" && el.value !== "quickOpening") return "Choose a characteristic.";
      control.characteristic = el.value;
      return;
    case "ed-e-vsetpa":
      if (number === undefined || !Number.isFinite(number * 1e5)) return "Enter a pressure in bar gauge.";
      control.setpointPa = number * 1e5;
      return;
    case "ed-e-vsetq":
      if (number === undefined || number < 0 || (number > 0 && number / 3600 === 0)) return "Enter a flow of 0 m³/h or more.";
      control.setpointM3S = number / 3600;
      return;
    case "ed-e-vfl":
      if (!el.value && !el.validity.badInput) delete control.fl;
      else if (number === undefined || number <= 0 || number > 1) return "Enter FL above 0 and at most 1, or leave it empty.";
      else control.fl = number;
      return;
    default:
      return "Reopen the valve editor and try again.";
  }
}

/** Valve status in the hydraulics table: type, status and, on hover, Δp and residual. */
function valveStatusCell(valve: ValveEdgeResult | undefined): string {
  if (!valve) return "";
  const label = valve.valveType === "throttle" ? "Throttle" : valve.valveType === "check" ? "Check" : valve.valveType.toUpperCase();
  const details = [valve.dpPa === undefined ? "Δp unavailable" : `Δp ${(valve.dpPa / 1e5).toFixed(3)} bar`];
  if (valve.controlResidualPa !== undefined) details.push(`p − setpoint ${(valve.controlResidualPa / 1e5).toFixed(3)} bar`);
  if (valve.controlResidualM3S !== undefined) details.push(`Q − setpoint ${(valve.controlResidualM3S * 3600).toFixed(3)} m³/h`);
  if (valve.equivalentCv !== undefined) details.push(`Cv eq. ${valve.equivalentCv.toFixed(1)}`);
  if (valve.choked !== undefined) details.push(valve.choked ? "choked (flagged)" : "not choked");
  const color = valve.choked ? "var(--fail)" : valve.status === "closed" ? "var(--warn)" : "var(--ok)";
  return `<span title="${escapeHtml(details.join(" · "))}" style="color:${color};font-weight:600">${label} · ${valve.status}${valve.choked ? " · choked" : ""}</span>`;
}
