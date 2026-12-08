import initWasm, * as wasmApi from "./wasm/piping_wasm.js";
import {
  DEFAULT_CONSTRAINTS,
  normalizeBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  type CoupledConstraints,
  type HydrotestResult,
  type McpToolManifest,
  type OccasionalStressResult,
  type PipingBundle,
  type PipingNetwork,
  type RouteBuildRequest,
  type RouteResult,
  type Vec3,
} from "./types.ts";

export type EngineMode = "wasm" | "static";

export interface TimedBundleResult {
  bundle: PipingBundle;
  solveMs: number;
}

export interface OptimizeResult extends TimedBundleResult {
  trials: number;
  improved: boolean;
  summary: string;
}

export interface PlaceSupportsResult extends TimedBundleResult {
  addedSupports: number;
}

export interface ImportSolveResult extends TimedBundleResult {
  format: string;
  warnings: string[];
  summary: Record<string, unknown>;
}

export interface RouteBuildResponse extends TimedBundleResult {
  route: RouteResult;
}

interface WasmEnvelope {
  status?: string;
  data?: unknown;
  message?: string;
  details?: unknown;
}

function unwrapEnvelope(rawJson: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from WASM solver: ${msg}`);
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const env = parsed as WasmEnvelope;
    if (env.status === "ok") {
      return env.data;
    }
    if (env.status === "error") {
      const details =
        env.details !== undefined ? ` (${JSON.stringify(env.details).slice(0, 240)})` : "";
      throw new Error(`${env.message ?? "Solver error"}${details}`);
    }
  }
  return parsed;
}

function mergeConstraints(partial?: Partial<CoupledConstraints>): CoupledConstraints {
  return { ...DEFAULT_CONSTRAINTS, ...(partial ?? {}) };
}

export class PipingEngine {
  public ready = false;
  public mode: EngineMode = "static";
  public version = "static";
  public lastSolveMs = 0;

  private initError: string | null = null;

  public get lastInitError(): string | null {
    return this.initError;
  }

  public async init(): Promise<{ mode: EngineMode; version: string }> {
    if (this.ready) {
      return { mode: this.mode, version: this.version };
    }
    try {
      await initWasm();
      this.version = typeof wasmApi.version === "function" ? wasmApi.version() : "0.1.0";
      this.mode = "wasm";
      this.ready = true;
      this.initError = null;
    } catch (err) {
      this.mode = "static";
      this.version = "preview";
      this.ready = true;
      this.initError = err instanceof Error ? err.message : String(err);
    }
    return { mode: this.mode, version: this.version };
  }

  private assertWasm(action: string): void {
    if (this.mode !== "wasm") {
      throw new Error(
        `${action} requires the live Rust WASM engine. Build it with "npm run build:wasm".`,
      );
    }
  }

  public async loadExample(
    name: "pump-to-vessel" | "loop-network",
  ): Promise<TimedBundleResult> {
    const t0 = performance.now();
    if (this.mode !== "wasm") {
      this.lastSolveMs = performance.now() - t0;
      return { bundle: structuredClone(SAMPLE_PUMP_TO_VESSEL_BUNDLE), solveMs: this.lastSolveMs };
    }
    const data = unwrapEnvelope(wasmApi.load_example_bundle_json(name));
    const bundle = normalizeBundle(data);
    this.lastSolveMs = performance.now() - t0;
    return { bundle, solveMs: this.lastSolveMs };
  }

  public async evaluate(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<TimedBundleResult> {
    this.assertWasm("Live network evaluation");
    const t0 = performance.now();
    const netJson = JSON.stringify(network);
    const consJson = JSON.stringify(mergeConstraints(constraints));
    const data = unwrapEnvelope(wasmApi.evaluate_network_json(netJson, consJson));
    const bundle = normalizeBundle(data);
    this.lastSolveMs = performance.now() - t0;
    return { bundle, solveMs: this.lastSolveMs };
  }

  public async importText(content: string): Promise<ImportSolveResult> {
    const t0 = performance.now();
    if (this.mode !== "wasm") {
      const parsed: unknown = JSON.parse(content);
      const bundle = normalizeBundle(parsed);
      this.lastSolveMs = performance.now() - t0;
      return {
        bundle,
        format: "json",
        warnings: ["Loaded in static preview mode (WASM unavailable)."],
        summary: { format: "json" },
        solveMs: this.lastSolveMs,
      };
    }
    const raw = unwrapEnvelope(wasmApi.import_text_and_solve_json(content));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const bundle = normalizeBundle(raw);
    const warnings = Array.isArray(rec.warnings)
      ? rec.warnings.filter((w): w is string => typeof w === "string")
      : [];
    const format = typeof rec.format === "string" ? rec.format : "unknown";
    const summary =
      rec.summary && typeof rec.summary === "object"
        ? (rec.summary as Record<string, unknown>)
        : {};
    bundle.importFormat = format;
    bundle.importWarnings = warnings;
    this.lastSolveMs = performance.now() - t0;
    return { bundle, format, warnings, summary, solveMs: this.lastSolveMs };
  }

  public async optimizeDiameters(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<OptimizeResult> {
    this.assertWasm("Diameter optimization");
    const t0 = performance.now();
    const cons = mergeConstraints(constraints);
    const cmd = JSON.stringify({
      command: "optimizeDiameters",
      network,
      constraints: cons,
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const optBundle = normalizeBundle(raw);
    // Refresh full bundle + Markdown report from the optimized network
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(optBundle.network), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    this.lastSolveMs = performance.now() - t0;
    return {
      bundle,
      trials: typeof rec.trials === "number" ? rec.trials : 0,
      improved: typeof rec.improved === "boolean" ? rec.improved : false,
      summary: typeof rec.summary === "string" ? rec.summary : "Diameter optimization complete.",
      solveMs: this.lastSolveMs,
    };
  }

  public async placeSupports(
    network: PipingNetwork,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<PlaceSupportsResult> {
    this.assertWasm("Automatic support placement");
    const t0 = performance.now();
    const cmd = JSON.stringify({
      command: "placeSupports",
      network,
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const addedSupports = typeof rec.addedSupports === "number" ? rec.addedSupports : 0;
    const updatedNetwork = rec.network as PipingNetwork;
    const cons = mergeConstraints(constraints);
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(updatedNetwork), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    this.lastSolveMs = performance.now() - t0;
    return { bundle, addedSupports, solveMs: this.lastSolveMs };
  }

  public async sizeExpansionLoop(
    network: PipingNetwork,
    edgeId: number,
    side: Vec3,
    constraints?: Partial<CoupledConstraints>,
  ): Promise<OptimizeResult> {
    this.assertWasm("Expansion loop sizing");
    const t0 = performance.now();
    const cons = mergeConstraints(constraints);
    const cmd = JSON.stringify({
      command: "sizeExpansionLoop",
      network,
      edgeId,
      side,
      constraints: cons,
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const loopBundle = normalizeBundle(raw);
    const evalRaw = unwrapEnvelope(
      wasmApi.evaluate_network_json(JSON.stringify(loopBundle.network), JSON.stringify(cons)),
    );
    const bundle = normalizeBundle(evalRaw);
    this.lastSolveMs = performance.now() - t0;
    return {
      bundle,
      trials: typeof rec.trials === "number" ? rec.trials : 0,
      improved: typeof rec.improved === "boolean" ? rec.improved : false,
      summary: typeof rec.summary === "string" ? rec.summary : "Expansion loop inserted.",
      solveMs: this.lastSolveMs,
    };
  }

  public async routeAndBuild(req: RouteBuildRequest): Promise<RouteBuildResponse> {
    this.assertWasm("3D orthogonal pipe auto-routing");
    const t0 = performance.now();
    const raw = unwrapEnvelope(wasmApi.route_and_build_network_json(JSON.stringify(req)));
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const bundle = normalizeBundle(raw);
    const rRaw = (rec.route && typeof rec.route === "object" ? rec.route : {}) as Record<
      string,
      unknown
    >;
    const route: RouteResult = {
      waypoints: Array.isArray(rRaw.waypoints) ? (rRaw.waypoints as Vec3[]) : [],
      totalLengthM: typeof rRaw.totalLengthM === "number" ? rRaw.totalLengthM : 0,
      bendCount: typeof rRaw.bendCount === "number" ? rRaw.bendCount : 0,
      minClearanceM: typeof rRaw.minClearanceM === "number" ? rRaw.minClearanceM : 0,
      nodesExpanded: typeof rRaw.nodesExpanded === "number" ? rRaw.nodesExpanded : 0,
    };
    this.lastSolveMs = performance.now() - t0;
    return { bundle, route, solveMs: this.lastSolveMs };
  }

  public async solveOccasional(
    network: PipingNetwork,
    accelG: Vec3,
    caseName = "Seismic 0.3g +X",
    kFactor = 1.33,
  ): Promise<{ result: OccasionalStressResult; solveMs: number }> {
    this.assertWasm("ASME B31.3 §302.3.6 occasional analysis");
    const t0 = performance.now();
    const cmd = JSON.stringify({
      command: "solveOccasional",
      network,
      conditionIndex: 0,
      loadCase: {
        name: caseName,
        accelerationG: accelG,
        kFactor,
      },
    });
    const raw = unwrapEnvelope(wasmApi.execute_command_json(cmd)) as Record<string, unknown>;
    const solveMs = performance.now() - t0;
    this.lastSolveMs = solveMs;
    return {
      result: {
        caseName: typeof raw.caseName === "string" ? raw.caseName : caseName,
        kFactor: typeof raw.kFactor === "number" ? raw.kFactor : kFactor,
        passed: Boolean(raw.passed),
        governingRatio: typeof raw.governingRatio === "number" ? raw.governingRatio : 0,
        maxDisplacementM: typeof raw.maxDisplacementM === "number" ? raw.maxDisplacementM : 0,
        maxOccDisplacementM:
          typeof raw.maxOccDisplacementM === "number" ? raw.maxOccDisplacementM : 0,
        edges: Array.isArray(raw.edges) ? (raw.edges as OccasionalStressResult["edges"]) : [],
        warnings: Array.isArray(raw.warnings)
          ? raw.warnings.filter((w): w is string => typeof w === "string")
          : [],
      },
      solveMs,
    };
  }

  public async solveHydrotest(
    network: PipingNetwork,
    testPressurePa?: number,
  ): Promise<{ result: HydrotestResult; solveMs: number }> {
    this.assertWasm("ASME B31.3 §345 hydrotest check");
    const t0 = performance.now();
    const payload: Record<string, unknown> = {
      command: "solveHydrotest",
      network,
    };
    if (typeof testPressurePa === "number" && Number.isFinite(testPressurePa)) {
      payload.testPressurePa = testPressurePa;
    }
    const raw = unwrapEnvelope(wasmApi.execute_command_json(JSON.stringify(payload))) as Record<
      string,
      unknown
    >;
    const solveMs = performance.now() - t0;
    this.lastSolveMs = solveMs;
    return {
      result: {
        testPressurePa: typeof raw.testPressurePa === "number" ? raw.testPressurePa : 0,
        recommendedPressureUsed:
          typeof raw.recommendedPressureUsed === "boolean"
            ? raw.recommendedPressureUsed
            : undefined,
        passed: Boolean(raw.passed),
        maxSlRatio: typeof raw.maxSlRatio === "number" ? raw.maxSlRatio : 0,
        maxHoopRatio: typeof raw.maxHoopRatio === "number" ? raw.maxHoopRatio : 0,
        governingRatio: typeof raw.governingRatio === "number" ? raw.governingRatio : 0,
        maxDisplacementM: typeof raw.maxDisplacementM === "number" ? raw.maxDisplacementM : 0,
        edges: Array.isArray(raw.edges) ? (raw.edges as HydrotestResult["edges"]) : [],
        warnings: Array.isArray(raw.warnings)
          ? raw.warnings.filter((w): w is string => typeof w === "string")
          : [],
      },
      solveMs,
    };
  }

  public async describeTools(): Promise<McpToolManifest> {
    this.assertWasm("MCP tool discovery");
    const raw = unwrapEnvelope(wasmApi.describe_tools_json()) as Record<string, unknown>;
    return {
      schemaVersion: typeof raw.schemaVersion === "string" ? raw.schemaVersion : "1.1",
      protocol: typeof raw.protocol === "string" ? raw.protocol : "mcp-compatible",
      server: typeof raw.server === "string" ? raw.server : "stabileo-piping-v2",
      tools: Array.isArray(raw.tools) ? (raw.tools as McpToolManifest["tools"]) : [],
    };
  }

  public async executeRawCommand(
    rawJson: string,
  ): Promise<{ raw: unknown; data: unknown; status: string; solveMs: number }> {
    this.assertWasm("MCP command execution");
    const t0 = performance.now();
    const outStr = wasmApi.execute_command_json(rawJson);
    const solveMs = performance.now() - t0;
    this.lastSolveMs = solveMs;
    const raw = JSON.parse(outStr) as WasmEnvelope;
    return {
      raw,
      data: raw.status === "ok" ? raw.data : raw,
      status: raw.status ?? "ok",
      solveMs,
    };
  }
}

export const engine = new PipingEngine();
