// node show.mjs               prints the comparison tables
// node show.mjs request.json  replays one stress request and prints the stop reaction and verdict
import { readFileSync } from "node:fs";
import { documentedStop, lostShare, touchPressure } from "./reference.mjs";
import { CONDITIONS, IDS, INSTALL_C, LINE, engineLine, expectedLine, expectedRanges, network, run, stopNode, wasmSha256 } from "./model.mjs";

const file = process.argv[2];
const options = { enableBourdon: true };
const f = (v, n = 4) => (Math.abs(v) < 0.5 * 10 ** -n ? 0 : v).toFixed(n);
if (file) {
  const request = JSON.parse(readFileSync(file));
  const { stress, audit } = run(request);
  const reaction = stress.reactions.find((r) => r.nodeId === stopNode(request.network));
  console.log(JSON.stringify({
    condition: stress.governingConditionId, stopForceKn: reaction.opeForceKn, converged: stress.converged, maxRatio: stress.maxRatio,
    verdict: audit?.verdict, signable: audit?.signable, warnings: stress.warnings ?? [],
    diagnostics: (stress.solverDiagnostics ?? []).map((d) => d.message),
  }, null, 2));
} else {
  const net = network();
  const stress = run({ command: "solveStress", network: net, options });
  console.log(`WASM SHA-256 ${wasmSha256}\n`);
  console.log(`First contact at 20 °C ${f(touchPressure(LINE, 0, 1) / 1e6)} MPa. Release at 12 °C ${f(touchPressure(LINE, 12 - INSTALL_C, -1) / 1e6)} MPa.\n`);
  console.log("| Condition | MPa | °C | Contact | Stop force, reference (kN) | Stop force, engine (kN) | Stop motion, reference (mm) | Stop motion, engine (mm) | Tip motion (mm) | Rigid stop (kN) |");
  console.log("| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  let [force, motion] = [0, 0];
  for (const [id, p, t] of CONDITIONS) {
    const [got, want] = [engineLine(stress, net, id), expectedLine(id)];
    for (const load of ["ope", "sus"]) {
      for (const k of ["stopKn", "anchorKn"]) force = Math.max(force, Math.abs(got[load][k] - want[load][k]));
      for (const k of ["stopMotion", "tipMotion"]) motion = Math.max(motion, Math.abs(got[load][k] - want[load][k]));
    }
    console.log(`| ${id} | ${p / 1e6} | ${t} | ${want.ope.state} | ${f(want.ope.stopKn)} | ${f(got.ope.stopKn)} | ${f(want.ope.stopMotion * 1e3)} | ${f(got.ope.stopMotion * 1e3)} | ${f(got.ope.tipMotion * 1e3)} | ${f(expectedLine(id, { stiffness: Infinity }).ope.stopKn)} |`);
  }
  console.log(`\nLargest difference ${force.toExponential(1)} kN and ${motion.toExponential(1)} m.\n`);
  console.log("| Pair | Pressure hold | S_E engine (MPa) | S_E reference (MPa) | Operating to operating (MPa) |\n| --- | --- | ---: | ---: | ---: |");
  expectedRanges(net, options).forEach((want, k) => {
    const got = stress.conditionRanges[k];
    console.log(`| ${got.fromCondition} to ${got.toCondition} | ${got.verified ? "no" : "yes"} | ${f(got.edges[0].seMpa)} | ${f(want.reportedMpa)} | ${f(want.operatingMpa)} |`);
  });
  console.log("\nCOOL alone, gap 0.04 mm per metre of run, no overhang\n");
  console.log("| Run (m) | Rigid stop (kN) | Engine (kN) | Lost | Engine with a rest 1 m before the stop (kN) | Stop stiffness (kN/m) | Audit |\n| ---: | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const L1 of [2, 4, 6, 10, 15, 20]) {
    const line = { schedule: "40", L1, L2: 0, gap: 4e-5 * L1 };
    const solve = (extraRestAt) => {
      const n = network(["COOL"], { line, extraRestAt });
      const result = run({ command: "auditStress", network: n, options });
      return { kn: engineLine(result.stress, n, "COOL").ope.stopKn, audit: result.audit };
    };
    const [plain, rest] = [solve(), solve(L1 - 1)];
    const rigid = expectedLine("COOL", { line, stiffness: Infinity }).ope.stopKn;
    if (Math.abs(1 - plain.kn / rigid - lostShare("40", L1)) > 1e-9) throw new Error("lost share differs at " + L1);
    console.log(`| ${L1} | ${f(rigid, 3)} | ${f(plain.kn, 3)} | ${f(100 * (1 - plain.kn / rigid), 1)}% | ${f(rest.kn, 3)} | ${f(documentedStop("40", L1) / 1e3, 0)} | ${plain.audit.verdict}, signable ${plain.audit.signable} |`);
  }
}
