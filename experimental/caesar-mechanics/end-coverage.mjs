// Coverage and error of the end rows returned by compare_caesar_exports.
// Counts, maxima and RMS only. Never print names, node numbers, dimensions or paths.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

export const QUANTITIES = {
  "End force": { size: 3, unit: "kN" },
  "End moment": { size: 3, unit: "kN·m" },
  "End S_L": { size: 1, unit: "MPa" },
  "End S_E": { size: 1, unit: "MPa" },
};
const NAMES = Object.keys(QUANTITIES);
const ACTIONS = ["End force", "End moment"];
const STRESS = { SUS: "End S_L", EXP: "End S_E" };
const KINDS = ["OPE", "SUS", "EXP", "OCC", "HYD", "HGR", "FAT", "ALT-SUS"];

const isId = n => Number.isSafeInteger(n);
const key = (node, to) => `${node}>${to}`;
const flip = k => k.split(">").reverse().join(">");
const finite = (v, size) => Array.isArray(v) && v.length === size && v.every(Number.isFinite);
const stats = errors => ({
  max: errors.length ? errors.reduce((a, b) => Math.max(a, b), 0) : null,
  rms: errors.length ? Math.sqrt(errors.reduce((s, x) => s + x * x, 0) / errors.length) : null,
});

// Both directed ends of a run, N>M and M>N. A run from a node to itself has no pair.
function pairs(ends) {
  let n = 0;
  for (const k of ends) {
    const other = flip(k);
    if (k < other && ends.has(other)) n++;
  }
  return n;
}

const joint = sets => {
  const ends = new Set([...sets[0]].filter(k => sets.every(s => s.has(k))));
  return { ends: ends.size, completePairs: pairs(ends) };
};

function inspect(entry, position) {
  const label = /\(([A-Z-]+)\)/i.exec(entry.name)?.[1].toUpperCase();
  const kind = KINDS.includes(label) ? label : "other"; // never echo free text
  const universe = new Set(), declared = new Set();
  const rows = Object.fromEntries(NAMES.map(q => [q, new Map()]));
  const badKey = Object.fromEntries(NAMES.map(q => [q, 0]));
  let unreadOmissions = 0, unknownEndRows = 0;

  for (const row of entry.rows) {
    if (!Object.hasOwn(QUANTITIES, row.quantity)) {
      if (String(row.quantity).startsWith("End ")) unknownEndRows++;
      continue;
    }
    if (!isId(row.node) || !isId(row.to)) { badKey[row.quantity]++; continue; }
    const k = key(row.node, row.to), found = rows[row.quantity];
    universe.add(k);
    found.set(k, [...(found.get(k) ?? []), row]);
  }
  // Fixed categories keep identifiers and arbitrary XML content out of aggregate reports.
  const reasons = new Map();
  const rigid = new Set((entry.unstressedRigidEnds ?? []).map(([n,to]) => key(n,to)));
  for (const [node,to] of entry.unstressedEnds ?? []) {
    if (!isId(node) || !isId(to)) { unreadOmissions++; continue; }
    const k = key(node,to);
    universe.add(k);
    reasons.set(k, rigid.has(k) ? "unstressedRigid" : "noPrintedStressOrSif");
  }
  for (const text of entry.unmatched) {
    if (!/^End\b/.test(text)) continue;
    const m = /^End\b[^·]*?\bN(\d+) toward N(\d+)\b/.exec(text);
    if (!m) { unreadOmissions++; continue; }
    const k = key(Number(m[1]), Number(m[2]));
    universe.add(k);
    declared.add(k);
    if (text.includes("· stress ·")) {
      const category = [
        ["modeled as rigid", "rigid"],
        ["far tangent lies at different distances", "tangentDistance"],
        ["the printed element is not the bend", "bendElement"],
        ["unbalanced actions", "intermediateLoad"],
        ["different stress factors", "differentFactors"],
      ].find(([pattern]) => text.includes(pattern));
      reasons.set(k, category?.[1] ?? "otherStressOmission");
    }
  }

  const valid = {}, quantities = {}, errors = {};
  for (const q of NAMES) {
    const { size, unit } = QUANTITIES[q];
    valid[q] = new Set();
    errors[q] = [];
    let duplicateEnds = 0, duplicateRows = 0, invalidEnds = 0;
    for (const [k, list] of rows[q]) {
      // No copy is trusted, even when they agree.
      if (list.length > 1) { duplicateEnds++; duplicateRows += list.length; continue; }
      const { reference, calculated } = list[0];
      if (!finite(reference, size) || !finite(calculated, size)) { invalidEnds++; continue; }
      valid[q].add(k);
      errors[q].push(Math.hypot(...reference.map((v, i) => calculated[i] - v)));
    }
    quantities[q] = {
      unit, ends: valid[q].size, completePairs: pairs(valid[q]), ...stats(errors[q]),
      omitted: { total: universe.size - valid[q].size,
        noRow: universe.size - rows[q].size, duplicateEnds, invalidEnds },
      duplicateRows, rowsWithoutEnd: badKey[q],
    };
  }

  const stress = STRESS[kind] ?? NAMES.slice(2).find(q => rows[q].size) ?? null;
  const missing = {};
  const withheld = entry.notes.some(n => n.startsWith("End stresses withheld"));
  if (stress) for (const k of universe) {
    const absent = [...ACTIONS,stress].filter(q => !valid[q].has(k));
    if (!absent.length) continue;
    const category = absent.some(q => rows[q].has(k)) ? "invalidOrDuplicate"
      : valid[stress].has(k) ? "missingActions"
      : reasons.get(k) ?? (withheld ? "noCalculatedState" : "otherOmission");
    missing[category] = (missing[category] ?? 0) + 1;
  }
  return {
    errors,
    report: {
      position, kind, missing: stress ? missing : null,
      skipped: entry.notes.some(n => n.startsWith("Skipped")),
      uniqueEnds: universe.size, uniquePairs: pairs(universe),
      declaredOmissions: declared.size, unreadOmissions, unknownEndRows,
      quantities,
      forceAndMoment: joint(ACTIONS.map(q => valid[q])),
      // null: this kind of case has no end stress. Zero: expected, but none usable.
      forceMomentAndStress: stress && { stress, ...joint([...ACTIONS, stress].map(q => valid[q])) },
    },
  };
}

/** Aggregate one successful comparison. The result holds no identifiers from the exports. */
export function coverage(data) {
  const names = data.cases.map(c => c.name);
  const inspected = data.cases.map((c, i) => inspect(c, i + 1));
  const cases = inspected.map(c => c.report);
  const sum = pick => cases.reduce((s, c) => s + pick(c), 0);
  const withStress = cases.filter(c => c.forceMomentAndStress);
  return {
    signOff: false,
    // False: the quantity never appears. An old WASM and a full omission look the same here.
    present: Object.fromEntries(NAMES.map(q =>
      [q, data.cases.some(c => c.rows.some(r => r.quantity === q))])),
    repeatedCaseNames: names.length - new Set(names).size,
    // An end counts once per case. RMS pools ends from every case.
    allCases: {
      missing: withStress.reduce((totals,c) => {
        for (const [k,v] of Object.entries(c.missing)) totals[k] = (totals[k] ?? 0) + v;
        return totals;
      }, {}),
      cases: cases.length, casesWithEnds: cases.filter(c => c.uniqueEnds).length,
      endCases: sum(c => c.uniqueEnds), pairCases: sum(c => c.uniquePairs),
      quantities: Object.fromEntries(NAMES.map(q => [q, {
        unit: QUANTITIES[q].unit, ends: sum(c => c.quantities[q].ends),
        completePairs: sum(c => c.quantities[q].completePairs),
        ...stats(inspected.flatMap(c => c.errors[q])),
      }])),
      forceAndMoment: { ends: sum(c => c.forceAndMoment.ends),
        completePairs: sum(c => c.forceAndMoment.completePairs) },
      forceMomentAndStress: {
        eligibleEnds: withStress.reduce((s, c) => s + c.uniqueEnds, 0),
        ends: withStress.reduce((s, c) => s + c.forceMomentAndStress.ends, 0),
        completePairs: withStress.reduce((s, c) => s + c.forceMomentAndStress.completePairs, 0) },
    },
    cases,
  };
}

// Raw messages can name nodes, so only a fixed category leaves the worker.
const reason = message => /^Unconverged/.test(message) ? "unconverged" : "comparison rejected";

const replay = (input, output, bilinear) => new Promise(resolve => {
  const w = new Worker(new URL(import.meta.url), { workerData: { endCoverage: true, input, output, bilinear } });
  w.once("message", resolve);
  w.once("error", () => resolve({ withheld: "replay failed" }));
  w.once("exit", () => resolve({ withheld: "replay failed" }));
});

if (!isMainThread && workerData?.endCoverage) {
  const { input, output, bilinear } = workerData;
  const wasm = await import("../../web/src/wasm/piping_wasm.js");
  wasm.initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const r = JSON.parse(wasm.compare_caesar_exports(readFileSync(input, "utf8"), readFileSync(output, "utf8"), bilinear));
  if (r.status === "ok") {
    const { screenReport } = await import("../../web/src/commercial-screen.ts");
    const report = coverage(r.data);
    // Only send fixed fields from the workbench screen. Its case notes can contain identifiers.
    const { version, limits, totals } = screenReport(r.data);
    const { eligibleEnds, ends } = report.allCases.forceMomentAndStress;
    if (totals.ends !== eligibleEnds || totals.complete !== ends) {
      parentPort.postMessage({ withheld: "inconsistent end counts" });
    } else {
      parentPort.postMessage({ ...report, screen: { version, limits, totals } });
    }
  } else parentPort.postMessage({ withheld: reason(r.message) });
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), files = args.filter(a => a !== "--bilinear");
  if (!files.length || files.length % 2 || files.some(f => f.startsWith("--"))) {
    console.error("Usage: node end-coverage.mjs [--bilinear] INPUT OUTPUT [INPUT OUTPUT ...]");
    process.exitCode = 2;
  } else {
    const bilinear = args.includes("--bilinear"), jobs = [];
    for (let i = 0; i < files.length; i += 2) jobs.push(replay(files[i], files[i + 1], bilinear));
    // Models are numbered in argument order; file names stay out of the report.
    const models = (await Promise.all(jobs)).map((r, i) => ({ model: i + 1, ...r }));
    console.log(JSON.stringify({ requestedStopLaw: bilinear ? "bilinear" : "K1", models },
      (_, v) => typeof v === "number" ? +v.toPrecision(6) : v, 1));
    if (models.some(m => m.withheld)) process.exitCode = 1;
  }
}
