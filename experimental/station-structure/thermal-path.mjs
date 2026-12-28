// Installation, heating and cooling history of the synthetic HX-201 station.
// Usage: node experimental/station-structure/thermal-path.mjs [--json] [--steps <even n>] [--cycles <n>]
// The engine command reviewLoadPath carries contact and slip from step to step.
// It returns contact motion but no rest forces, so this study adds sensors that
// leave the pipe response unchanged and rebuilds the forces from the motion.
// Every step must then balance the pipe weight. Diagnostic only, always on hold.
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { stationNetwork } from "./assess.mjs"; // Also initializes the engine.
import { command, thermalPath as compute } from "./thermal-core.mjs";
export { THERMAL_PATH_SCHEMA, THERMAL_PATH_LIMITS, LIMITATIONS } from "./thermal-core.mjs";
export const thermalPath = (options) => compute(stationNetwork(), run, options);

/** One history in its own thread. The three histories of a study are independent. */
const run = (network, conditionId, stepsPerLeg, cycles) =>
  new Promise((resolve, reject) => {
    const request = { command: "reviewLoadPath", network, conditionId, stepsPerLeg, cycles };
    const worker = new Worker(new URL(import.meta.url), { workerData: { thermalPathRequest: request } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(Error("History worker stopped with code " + code + ".")));
  });

function summary(r) {
  const f = (v) => v.toFixed(3);
  const top = (rows) =>
    rows
      .slice(0, 4)
      .map((c) => "N" + c.node + " " + f(c.differenceKn))
      .join(", ");
  return [
    r.station + " | " + r.status.toUpperCase() + " | " + r.path.steps + " steps",
    "Closure: " +
      r.checks.closure.forceKn.toExponential(1) +
      " kN, " +
      r.checks.closure.momentKnm.toExponential(1) +
      " kN·m",
    "Cold return minus installed (kN): " + top(r.memory.firstReturn),
    "Half cooling minus half heating (kN): " + top(r.memory.halfHeating),
    "First hot state minus independent OPE (kN): " + top(r.comparison.firstHotToSheetOpe),
    "Repeat of the last cycle: " +
      r.memory.lastCycleKn.toExponential(1) +
      " kN. Step halving: " +
      f(r.refinement.maxDifferenceKn) +
      " kN",
    ...r.events.map(
      (e) =>
        "Cycle " +
        e.cycle +
        " " +
        e.leg +
        ": N" +
        e.node +
        " " +
        e.event +
        " between " +
        e.factorFrom +
        " and " +
        e.factorTo,
    ),
  ].join("\n");
}

if (!isMainThread && workerData?.thermalPathRequest) {
  parentPort.postMessage(command(workerData.thermalPathRequest));
} else if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const options = {};
  let json = false;
  while (args.length) {
    const a = args.shift();
    if (a === "--json") json = true;
    else if (a === "--steps") options.stepsPerLeg = Number(args.shift());
    else if (a === "--cycles") options.cycles = Number(args.shift());
    else throw Error("Usage: node thermal-path.mjs [--json] [--steps <even n>] [--cycles <n>]");
  }
  const r = await thermalPath(options);
  console.log(json ? JSON.stringify(r, null, 2) : summary(r));
}
