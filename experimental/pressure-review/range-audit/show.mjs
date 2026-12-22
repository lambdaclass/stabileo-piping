// node show.mjs               prints the closed-form comparison
// node show.mjs request.json  replays one request and prints its verdict fields
import { readFileSync } from "node:fs";
import { expectedPairs, laminarMeans, line, pressures } from "./reference.mjs";
import { FLOW, INSTALL_C, OPTIONS, RUNS, coupled, network, run, wasmSha256 } from "./model.mjs";

const file = process.argv[2];
if (file) {
  const request = JSON.parse(readFileSync(file));
  let data;
  try {
    data = run(request);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const evaluation = data.evaluation ?? data;
  const stress = data.stress ?? evaluation.stress ?? data;
  console.log(JSON.stringify({
    feasible: evaluation.feasible,
    audit: data.audit && { verdict: data.audit.verdict, signable: data.audit.signable },
    stressPassed: stress.passed,
    maxRatio: stress.maxRatio,
    ranges: stress.conditionRanges.map((r) => ({
      from: r.fromCondition, to: r.toCondition, verified: r.verified, changes: r.edges.map((e) => e.pressureChange ?? null),
    })),
    rowLabels: data.markdown?.split("\n").filter((l) => /^\| (1|E1) \|.*(PASS|FAIL|INCOMPLETE)/.test(l)).map((l) => l.split("|").at(-2).trim()),
  }, null, 2));
} else {
  const net = network();
  const base = net.conditions[0];
  const modes = [
    ["solveStress, declared pressures", undefined, run({ command: "solveStress", network: net, options: OPTIONS })],
    ["solveCoupled, shared hydraulic pressure", laminarMeans(RUNS, FLOW),
      run({ command: "solveCoupled", network: net, constraints: coupled(OPTIONS) }).stress],
  ];
  console.log("WASM SHA-256 " + wasmSha256);
  for (const [title, shared, stress] of modes) {
    const effective = (c) => pressures(net, c, OPTIONS, shared).map((p) => p.applied);
    const solve = (c) => line(RUNS, effective(c), c.temperatureC - INSTALL_C);
    const engine = (c) => stress.conditionReactions.find((r) => r.conditionId === c.id).reactions.find((r) => r.nodeId === 1).opeForceKn[0];
    console.log(`\n${title}\n\n| Condition | E1, E2, E3 (MPa) | ΔR reference (kN) | ΔR engine (kN) |\n| --- | --- | ---: | ---: |`);
    let worst = 0;
    for (const c of net.conditions) {
      worst = Math.max(worst, Math.abs(engine(c) - solve(c).opeKn));
      const step = (v) => (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
      console.log(`| ${c.id} | ${effective(c).map((p) => (p / 1e6).toFixed(6)).join(", ")} | ${step(solve(c).opeKn - solve(base).opeKn)} | ${step(engine(c) - engine(base))} |`);
    }
    const pairs = expectedPairs(net, OPTIONS, shared);
    const count = (basis) => pairs.flatMap((p) => p.rows).filter((r) => r.basis === basis).length;
    console.log(`\nLargest OPE force difference ${worst.toExponential(1)} kN. ${count("Applied")} applied and ${count("Masked")} masked rows in ${pairs.length} pairs. ${stress.conditionRanges.filter((r) => r.verified).length} verified. Max ratio ${stress.maxRatio.toFixed(3)}.`);
  }
}
