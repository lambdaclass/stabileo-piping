// A paired sensitivity. Both calls share the input XML, reference XML,
// stop law and guide selection. Never choose a fitting from an output error.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function rows(report, quantity) {
  const result = new Map();
  for (const c of report.cases) {
    const checks = new Map((c.fittingChecks ?? []).map(([a, b, reason]) => [a + "/" + b, reason]));
    for (const r of c.rows) {
      if (r.quantity !== quantity) continue;
      const pair = r.node + "/" + r.to;
      const key = JSON.stringify([c.name, r.node, r.to]);
      if (result.has(key) || ![r.node, r.to].every(Number.isSafeInteger) || r.node === r.to ||
          r.reference.length !== 1 || r.calculated.length !== 1 ||
          ![r.reference[0], r.calculated[0]].every(Number.isFinite))
        throw Error("Incomplete or ambiguous end comparison.");
      result.set(key, { reference: r.reference[0], error: Math.abs(r.calculated[0] - r.reference[0]),
        pair, node: r.node, reason: checks.get(pair) });
    }
  }
  return result;
}

function metrics(errors) {
  if (!errors.length) return null;
  let peak = 0, sum = 0, above = 0;
  for (const e of errors) {
    peak = Math.max(peak, e);
    sum += e * e;
    if (e > 10) above++;
  }
  return { peakMpa: peak, rmsMpa: Math.sqrt(sum / errors.length), above10Mpa: above };
}

// A geometry warning identifies an applicability issue, not a cause or
// a replacement stress. Keep the reference-only section signal separate.
export function sustainedReview(report) {
  const matched = rows(report, "End S_L");
  const flags = new Map();
  function flag(c, node, to, reason) {
    const key = JSON.stringify([c.name, node, to]);
    if (!flags.has(key)) flags.set(key, new Set());
    flags.get(key).add(reason);
  }
  const limits = new Set(["smallEndSlenderness", "coneAngle", "knuckleRadius", "wallRatio"]);
  for (const c of report.cases) {
    for (const [node, to, limit] of c.reducerLimits ?? [])
      flag(c, node, to, limits.has(limit) ? limit : "unknownLimit");
    for (const [node, to] of c.expansionSectionConflicts ?? [])
      flag(c, node, to, "expansionSectionConflict");
  }
  const groups = new Map();
  for (const [key, {error}] of matched) {
    if (error <= 10) continue;
    const label = flags.has(key) ? [...flags.get(key)].sort().join("+") : "other";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(error);
  }
  return { ends: matched.size, above10Mpa: Object.fromEntries([...groups].map(
    ([key, errors]) => [key, { ends: errors.length, peakMpa: Math.max(...errors) }])) };
}

export function summarize(base, trial) {
  if (!trial.splitTransitions?.length || base.splitTransitions?.length)
    throw Error("Expected an intact baseline and a split trial.");
  const selected = new Set();
  for (const [a, b] of trial.splitTransitions) {
    selected.add(a + "/" + b);
    selected.add(b + "/" + a);
  }
  const compare = (quantity) => {
    const a = rows(base, quantity), b = rows(trial, quantity);
    if (a.size !== b.size) throw Error("Coverage changed.");
    const all = [], marked = [], remaining = {};
    for (const [key, v] of a) {
      const other = b.get(key);
      if (other?.reference !== v.reference) throw Error("End or reference changed.");
      const pair = [v.error, other.error];
      all.push(pair);
      if (selected.has(v.pair)) marked.push(pair);
      if (other.error > 10) {
        const kind = other.reason ?? "other";
        remaining[kind] = (remaining[kind] ?? 0) + 1;
      }
    }
    const stats = list => ({
      ends: list.length,
      intact: metrics(list.map(p => p[0])),
      split: metrics(list.map(p => p[1])),
    });
    return { all: stats(all), selected: stats(marked), remaining };
  };
  return { status: "hold", signOff: false, verdict: null, splitBodies: trial.splitTransitions.length,
    expansion: compare("End S_E"), sustained: compare("End S_L") };
}

// Re-solve with each of the same short bodies split on both sides.
// The only changed assumption is the local junction. Do not report a
// reduction in outliers if the tested population or any reference changed.
export function singleJunction(base, trial) {
  const node = trial.plainSingleJunction;
  if (!Number.isSafeInteger(node) || node <= 0 || base.plainSingleJunction ||
      !base.splitTransitions?.length ||
      JSON.stringify(base.splitTransitions) !== JSON.stringify(trial.splitTransitions))
    throw Error("Expected identical splits with one junction change.");
  function compare(quantity) {
    const before = rows(base, quantity), after = rows(trial, quantity);
    if (before.size !== after.size) throw Error("Coverage changed.");
    const at = [], all = [];
    for (const [key, a] of before) {
      const b = after.get(key);
      if (b?.reference !== a.reference) throw Error("End or reference changed.");
      const pair = [a.error, b.error];
      if (b.node === node) at.push(pair);
      all.push(pair);
    }
    const stats = pairs => ({
      ends: pairs.length,
      original: metrics(pairs.map(x => x[0])),
      plain: metrics(pairs.map(x => x[1])),
      newlyAbove10: pairs.filter(([a,b]) => a <= 10 && b > 10).length,
    });
    return { all: stats(all), atJunction: stats(at) };
  }
  const expansion = compare("End S_E");
  if (!expansion.atJunction.ends) throw Error("No paired expansion stresses at the junction.");
  return { status: "hold", signOff: false, verdict: null, expansion, sustained: compare("End S_L") };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const [input, output, ...flags] = process.argv.slice(2);
    if (flags.some(x => !["--bilateral", "--single-junction"].includes(x))) throw Error();
    const guides = flags.includes("--bilateral"), single = flags.includes("--single-junction");
    const wasm = await import("../../web/src/wasm/piping_wasm.js");
    wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
    const files = [input, output].map(f => readFileSync(f, "utf8"));
    const settings = { bilinear: true, inferReducers: true, bilateralGuides: !!guides };
    const solve = (splitShortTransitions, plainSingleJunction = false) => {
      const r = JSON.parse(wasm.compare_caesar_trial(...files, JSON.stringify({ ...settings, splitShortTransitions, plainSingleJunction })));
      if (!r.data?.bilinear || (guides && !r.data.bilateralGuides?.length)) throw Error();
      return r.data;
    };
    const base = solve(single), trial = solve(true, single);
    const report = single ? singleJunction(base, trial) : summarize(base, trial);
    if (single) {
      const { expansionReview } = await import("../../web/src/commercial-expansion.ts");
      report.expansionReview = expansionReview(trial, base);
      settings.plainSingleJunction = true;
      settings.splitShortTransitions = true;
    }
    report.sustainedReview = sustainedReview(trial);
    console.log(JSON.stringify({ ...report, settings }, null, 2));
  } catch {
    console.error("Trial withheld. Check input, output, eligible transitions, stop and guide settings and matched coverage.");
    process.exitCode = 1;
  }
}
