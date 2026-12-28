import { readFileSync } from "node:fs";
import { readStiffnessEvidence } from "../../web/src/station-stiffness.ts";
// HX-201 OPE diagnostic with assumed elastic equipment supports and steel bases.
// Usage: node experimental/station-structure/flexible-bases.mjs [--json] [--factor <n> | --evidence <file>]
// Default stiffnesses are invented. The result compares idealizations of the
// synthetic station. It is not equipment data, a foundation design or an approval.
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { readFrame, stationNetwork } from "./assess.mjs"; // also starts the engine
import { compact, feedbackStation, optionFrame, seatOption } from "./scenario.mjs";
import { SCHEMA, GROUPS, flexibleBases as compute, runCase } from "./flexible-core.mjs";
export { SCHEMA, ASSUMED_STIFFNESS, checkStiffness } from "./flexible-core.mjs";
export const flexibleBases = ({ evidence, ...options } = {}) =>
  compute(feedbackStation, startCase, {
    ...options,
    evidence: evidence === undefined ? undefined : readStiffnessEvidence(evidence),
  });
/** Cases share nothing, so each runs in its own thread with its own engine. */
function startCase(study, springs, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { schema: SCHEMA, study, springs },
      execArgv: [],
    });
    worker.on("message", (m) => (m.result ? resolve(m.result) : progress(m.progress)));
    worker.on("error", reject);
    worker.on("exit", (code) =>
      reject(Error("Case " + study.id + " ended without a result (" + code + ").")),
    );
  });
}

function print(r) {
  const f = (v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);
  const row = (c) => "| " + c.join(" | ") + " |";
  const nodes = [...GROUPS.pump, ...GROUPS.exchanger, 1];
  return [
    "# HX-201 assumed base flexibility · " + r.status.toUpperCase() + " · no approval",
    "",
    row([
      "Case",
      ...nodes.map((n) => "N" + n + " Fz kN"),
      "Steel Fz kN",
      "Open",
      "Largest force change kN",
      "Iterations",
    ]),
    row(Array(nodes.length + 5).fill("---")),
    ...r.cases.map((c) => {
      const d = r.comparison.find((x) => x.id === c.id)?.largestForceChange;
      return row([
        c.id,
        ...nodes.map((n) => f(c.supports.find((s) => s.node === n).actionKn[2])),
        f(r.groupTotalsKn[c.id].steel[2]),
        c.openNodes.map((n) => "N" + n).join(" ") || "none",
        d ? f(d.value) + " at N" + d.node : "reference",
        c.convergence.iterations,
      ]);
    }),
    "",
    "Stiffness (" + r.stiffness.basis + ") " + JSON.stringify(r.stiffness.applied),
    "",
    ...r.warnings.map((w) => "- " + w),
    "",
    "Holds, all still open:",
    ...r.holds.map((h) => "- " + h.id + ": " + h.detail),
  ].join("\n");
}

if (!isMainThread && workerData?.schema === SCHEMA) {
  const { study, springs } = workerData;
  parentPort.postMessage({
    result: await runCase(
      {
        station: await feedbackStation(),
        frame: readFrame(optionFrame(seatOption())),
        source: stationNetwork(),
      },
      study,
      springs,
      (progress) => parentPort.postMessage({ progress }),
    ),
  });
} else if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2),
    at = args.indexOf("--factor");
  const factor = at < 0 ? 1 : Number(args.splice(at, 2)[1]);
  const input = args.indexOf("--evidence");
  const evidence = input < 0 ? undefined : JSON.parse(readFileSync(args.splice(input, 2)[1], "utf8"));
  if (args.some((a) => a !== "--json") || args.length > 1)
    throw Error("Usage: flexible-bases.mjs [--json] [--factor <n> | --evidence <file>]");
  const r = await flexibleBases({
    factor,
    evidence,
    progress: (p) => console.error(p.case, p.iteration, p.motionResidualM),
  });
  console.log(args.length ? compact(r) : print(r));
}
