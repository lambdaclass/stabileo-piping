// A structural check on a large imported line can take seconds. Keep the model
// interactive, and let a new edit terminate this solve without waiting for WASM.
import initWasm, { execute_command_json } from "./wasm/piping_wasm.js";

interface Motion {
  nodeId: number;
  ope: { translationM: number[]; rotationRad: number[] };
}
interface Edge { edgeId: number; governingRatio: number }
interface Screen {
  nodeId: number;
  conditionId: string;
  frictionlessRepeat: boolean;
  backbone?: {sustained: number; operating: number; secondStiffness: number};
  dof: number;
  yieldLoad: number | null;
  atOrAboveYield: boolean | null;
  sustained: number | null;
  operating: number | null;
}
interface Stress {
  converged: boolean;
  edges: Edge[];
  displacements: Motion[];
  conditionDisplacements?: {conditionId: string; displacements: Motion[]}[];
  conditionStresses?: {conditionId: string; edges: Edge[]}[];
  bilinearScreens?: Screen[];
  warnings: string[];
  solverDiagnostics?: {message: string}[];
}

function peak<T>(rows: T[], value: (row: T) => number) {
  let best: {row: T; value: number} | undefined;
  for (const row of rows) {
    const v = value(row);
    if (Number.isFinite(v) && (!best || v > best.value)) best = {row, value: v};
  }
  return best;
}

function summarize(stress: Stress, firstCondition: string) {
  if (!stress.converged) throw new Error("Structural solve did not converge. Peaks withheld.");
  const motions = stress.conditionDisplacements?.length ? stress.conditionDisplacements
    : [{conditionId: firstCondition, displacements: stress.displacements}];
  const cases = motions.map(({conditionId, displacements}) => {
    const edges = stress.conditionStresses?.find(c => c.conditionId === conditionId)?.edges
      ?? (motions.length === 1 ? stress.edges : []);
    return {
      conditionId,
      travel: peak(displacements, d => Math.hypot(...d.ope.translationM)),
      rotation: peak(displacements, d => Math.hypot(...d.ope.rotationRad)),
      ratio: peak(edges, e => e.governingRatio),
    };
  });
  return {
    cases, envelope: peak(stress.edges, e => e.governingRatio),
    screens: stress.bilinearScreens ?? [],
    warnings: [...new Set([...stress.warnings, ...(stress.solverDiagnostics ?? []).map(d => d.message)])],
  };
}
export type StructuralSummary = ReturnType<typeof summarize>;

self.onmessage = async ({data: request}) => {
  try {
    await initWasm();
    if (request.command === "reviewRackCoupling") {
      const input = JSON.parse(await request.file.text());
      // Only take the structural study. A saved request must never replace the active pipe model.
      request.study = input?.study ?? input;
      if (request.study && Object.hasOwn(request.study,"rackSecondOrder"))
        throw Error("Put rackSecondOrder on the command, outside study.");
      if (input?.rackSecondOrder!==undefined && typeof input.rackSecondOrder!=="boolean")
        throw Error("rackSecondOrder must be a boolean.");
      if (input?.rackSecondOrder && !request.rackSecondOrder)
        throw Error("This file requests second order. Enable Rack P-Δ before solving.");
      delete request.file;
      if (!request.study?.frame || !Array.isArray(request.study.attachments)) {
        throw new Error("Expected a rack study JSON with frame and attachments.");
      }
    }
    const result = JSON.parse(execute_command_json(JSON.stringify(request)));
    if (result.status !== "ok") throw new Error(result.message || "Structural solve failed");
    if (request.command === "reviewRackCoupling") self.postMessage({rack:result.data});
    else if (request.command === "compareWeldingTees") self.postMessage({tees:result.data});
    else if (request.command === "reviewPressureCycle") self.postMessage({pressure:result.data});
    else if (request.command === "reviewLoadPath") self.postMessage({path:result.data});
    else if (request.command === "reviewLargeRotation") self.postMessage({rotation:result.data});
    else self.postMessage({summary: summarize(result.data, request.network.conditions[0]?.id ?? "DEFAULT")});
  } catch (error) {
    self.postMessage({error: error instanceof Error ? error.message : String(error)});
  }
};
