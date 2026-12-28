import { engine } from "./engine.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import { compare, readBaseline } from "./revision-input.ts";
import { compareBom } from "./revision-bom.ts";
import { compareQuantities } from "./revision-quantities.ts";
import type { RevisionRequest, RevisionReply } from "./revision-run.ts";
import type { PipingBundle } from "./types.ts";

async function solve({text, current, fromHistory, view}: RevisionRequest): Promise<RevisionReply> {
  const baseline = readBaseline(text);
  const changes = compare(baseline.network, current);
  await engine.init();
  if (engine.mode !== "wasm") throw Error("Unable to load the calculation engine.");
  // A saved baseline must reach Rust in wire format. Display normalization
  // must never fill a missing physical input for the comparison.
  const before = fromHistory ? await engine.evaluate(baseline.network)
    : await engine.evaluateWireNetwork(baseline.wire, {
      hydraulicOptions: { useFluidProperties: !!baseline.network.fluid.propertyModel, includeLossDetails: true },
    });
  const after = await engine.evaluate(current);
  if (view === "quantities") {
    return { view, rows: compareQuantities(before.bundle, after.bundle, pipe_metal_area_m2) };
  }
  if (view === "bom") {
    const left = before.bundle.network, right = after.bundle.network;
    const oldBom = await engine.runNetworkCommand(left, {command: "generateBom"});
    const newBom = await engine.runNetworkCommand(right, {command: "generateBom"});
    return { view, rows: compareBom(oldBom, newBom, left, right) };
  }
  // The comparison report uses the evaluations, never either full Markdown report.
  const readings = ({network, evaluation}: PipingBundle) => ({network, evaluation});
  return { view, before: readings(before.bundle), after: readings(after.bundle), changes };
}

self.onmessage = async ({data}: MessageEvent<RevisionRequest>) => {
  try { self.postMessage({result: await solve(data)}); }
  catch (error) { self.postMessage({error: error instanceof Error ? error.message : String(error)}); }
};
