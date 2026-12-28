// Installation, heating and cooling of the synthetic HX-201 station on moving steel.
// Usage: node experimental/station-structure/thermal-feedback.mjs [--json] [--steps <2-32>] [--cycles <1-4>]
// One incremental solve: pipe, 20 flexible steel seats and Coulomb friction are in
// equilibrium at every step, and slip carries from step to step (reviewRackCoupling).
// Every step is then rebuilt with separate pipe and steel solves and must agree.
// Diagnostic only, always on hold.
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { readFrame, stationNetwork } from "./assess.mjs"; // Also initializes the engine.
import { feedbackStation, optionFrame, seatOption } from "./scenario.mjs";

import { thermalFeedback as compute, solveTask } from "./thermal-feedback-core.mjs";
export { THERMAL_FEEDBACK_SCHEMA, THERMAL_FEEDBACK_LIMITS, LIMITATIONS } from "./thermal-feedback-core.mjs";

export async function thermalFeedback(options) {
  const station = await feedbackStation();
  return compute(
    { station, source: stationNetwork(), frame: readFrame(optionFrame(seatOption())) },
    runTask,
    options,
  );
}

const runTask = (task) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { thermalFeedbackTask: task } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(Error("Solver worker stopped with code " + code + ".")));
  });

function report(r) {
  const f = (v) => v.toFixed(3);
  const list = (rows) =>
    rows
      .slice(0, 4)
      .map((c) => "N" + c.node + " " + f(c.differenceKn))
      .join(", ");
  const s = r.summary;
  return [
    r.station + " | " + r.status.toUpperCase() + " | " + r.path.steps + " coupled steps",
    "Peak seat motion: " +
      f(1000 * s.peakSeatMotion.magnitudeM) +
      " mm at N" +
      s.peakSeatMotion.node +
      ", step " +
      s.peakSeatMotion.step,
    "Cold return minus installed (kN): " + list(r.memory.firstReturn),
    ...(r.memory.halfHeating ? ["Half cooling minus half heating (kN): " + list(r.memory.halfHeating)] : []),
    ...(r.memory.lastCycleKn === null
      ? []
      : ["Repeat of the last cycle: " + f(r.memory.lastCycleKn) + " kN"]),
    "Flexible minus fixed seats, first hot (kN): " +
      (r.seatEffect ? list(r.seatEffect[1].supports) : "withheld, " + r.seatEffectWithheld),
    "Step halving: " +
      f(r.sensitivity.stepHalving.maxForceChangeKn) +
      " kN. Shear stiffness / 10: " +
      (r.sensitivity.shearStiffnessTenth.withheld ??
        f(r.sensitivity.shearStiffnessTenth.differenceKn) +
          " kN, " +
          f(r.sensitivity.shearStiffnessTenth.cycleEnds.differenceKn) +
          " kN at cycle ends") +
      ". Omitted P-Delta: " +
      f(1000 * r.sensitivity.omittedPDelta.maxSeatMotionM) +
      " mm",
    ...r.checks.map(
      (c) =>
        "Check " + c.id + ": " + c.value.toExponential(1) + " of " + c.limit.toExponential(0) + " " + c.unit,
    ),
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

if (!isMainThread && workerData?.thermalFeedbackTask) {
  parentPort.postMessage(solveTask(workerData.thermalFeedbackTask));
} else if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const options = {};
  let json = false;
  while (args.length) {
    const a = args.shift();
    if (a === "--json") json = true;
    else if (a === "--steps") options.stepsPerLeg = Number(args.shift());
    else if (a === "--cycles") options.cycles = Number(args.shift());
    else throw Error("Usage: node thermal-feedback.mjs [--json] [--steps <2-32>] [--cycles <1-4>]");
  }
  const r = await thermalFeedback(options);
  console.log(json ? JSON.stringify(r, null, 2) : report(r));
}
