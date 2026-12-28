import init, { version } from "./wasm/piping_wasm.js";
import { sha256Hex } from "./offline/snapshot.ts";
import { projectThermal } from "./project-thermal.ts";
import { projectDynamic } from "./station-dynamic.ts";
import { projectLateral, type ProjectLateralOptions } from "./project-lateral.ts";
import {
  projectMoving,
  projectSpring,
  type MovingOptions,
  type SpringOptions,
  type CycleOptions,
} from "./project-restraints.ts";
import type { PipingNetwork } from "./types.ts";
import type { ImportWarning } from "./import-warnings.ts";

export type Inputs = {
  format: string;
  warnings: string[];
  records: ImportWarning[];
  steel?: { name: string; text: string };
};
export type Study =
  | { kind: "thermal"; options: CycleOptions }
  | { kind: "moving"; options: MovingOptions }
  | { kind: "lateral"; options: ProjectLateralOptions }
  | { kind: "spring"; options: SpringOptions }
  | { kind: "dynamic"; options: { conditionIndex: number } };
function solve(n: PipingNetwork, input: Inputs, study: Study) {
  switch (study.kind) {
    case "thermal":
      return projectThermal(n, study.options);
    case "moving":
      if (!input.steel) throw Error("No project steel.");
      return projectMoving(n, input.steel.text, study.options);
    case "lateral":
      return projectLateral(n, study.options);
    case "spring":
      return projectSpring(n, study.options);
    case "dynamic":
      return projectDynamic(n, study.options);
  }
}
const digest = (s: string) => sha256Hex(new TextEncoder().encode(s));
async function run({ net, input, study }: { net: PipingNetwork; input: Inputs; study: Study }) {
  await init();
  const condition = net.conditions[study.options.conditionIndex];
  if (!condition || net.conditions.filter((c) => c.id === condition.id).length !== 1)
    throw Error("Select a unique condition.");
  const networkSha256 = digest(JSON.stringify(net));
  const result = solve(net, input, study);
  if (result.status !== "hold" || result.verdict !== null || digest(JSON.stringify(net)) !== networkSha256)
    throw Error("Invalid study response or changed network.");
  const { steel, ...source } = input;
  return {
    schema: "piping-project-study/1",
    status: "hold",
    verdict: null,
    engine: version(),
    project: net.name,
    networkSha256,
    source,
    steel: study.kind === "moving" && steel ? { name: steel.name, sha256: digest(steel.text) } : undefined,
    condition,
    study,
    result,
  };
}
export type Report = Awaited<ReturnType<typeof run>>;
self.onmessage = async (e) => {
  try {
    self.postMessage({ report: await run(e.data) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
