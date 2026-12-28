// Read only complete end rows. Suppress private paths, IDs and solver errors.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { stressReview, bendingDifference } from "../../web/src/commercial-ends.ts";

export function factorCounts(rows) {
  const changed = rows.filter(r => bendingDifference(r.factor));
  const trials = changed.filter(r => Number.isFinite(r.factor.withReportedBendingMpa));
  const error = r => Math.abs(r.factor.withReportedBendingMpa - r.stress.reference[0]);
  return {
    ends: rows.length,
    unknown: rows.filter(r => bendingDifference(r.factor) == null).length,
    different: changed.length,
    trials: trials.length,
    smallerError: trials.filter(r => error(r) < Math.abs(r.delta)).length,
    within10Mpa: trials.filter(r => error(r) <= 10).length,
  };
}

function summarize(rows) {
  return {
    all: factorCounts(rows),
    above10Mpa: factorCounts(rows.filter(r => Math.abs(r.delta) > 10)),
    smallActionDifferences: factorCounts(rows.filter(r => r.focused)),
  };
}

export function expansionStats(report) {
  const errors = report.cases.flatMap(c => c.rows.filter(r => r.quantity === "End S_E")
    .map(r => Math.abs(r.calculated[0] - r.reference[0])));
  if (errors.some(x => !Number.isFinite(x))) throw Error("Invalid stress");
  return {
    ends: errors.length,
    above10Mpa: errors.filter(x => x > 10).length,
    maxMpa: errors.length ? errors.reduce((a,b) => Math.max(a,b)) : null,
    rmsMpa: errors.length ? Math.sqrt(errors.reduce((a,b) => a+b*b,0)/errors.length) : null,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  const mode = paths[0]?.startsWith("--") ? paths.shift().slice(2) : null;
  if ((mode && !["plainJunctions", "inferReducers"].includes(mode)) || mode === "" || !paths.length || paths.length % 2) {
    console.error("Usage: end-factors.mjs [--plainJunctions|--inferReducers] INPUT.xml OUTPUT.xml [INPUT.xml OUTPUT.xml ...]");
    process.exit(1);
  }
  const wasm = await import("../../web/src/wasm/piping_wasm.js");
  wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const pairs = [], all = [];
  for (let i = 0; i < paths.length; i += 2) {
    try {
      const [input, output] = paths.slice(i,i+2).map(p => readFileSync(p,"utf8"));
      const base = JSON.parse(wasm.compare_caesar_exports(input, output, true));
      if (base.status !== "ok") throw Error("Base unavailable");
      const rows = base.data.cases.flatMap(stressReview).filter(r => !r.reason);
      const pair = { ...summarize(rows), expansion: expansionStats(base.data) };
      if (mode) {
        const trial = JSON.parse(wasm.compare_caesar_trial(input, output, JSON.stringify({ bilinear: true, [mode]: true })));
        pair.trialExpansion = trial.status === "ok" ? expansionStats(trial.data) : null;
        if (!pair.trialExpansion) process.exitCode = 1;
      }
      pairs.push(pair);
      all.push(...rows);
    } catch {
      pairs.push({ withheld: true });
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ bilinear: true, mode, signOff: false, verdict: null, pairs, pooledBase: summarize(all) }, null, 2));
}
