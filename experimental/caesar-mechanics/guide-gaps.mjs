// Compare two solves of the same XML pair. Keep the stop law fixed and track
// the initial directed ends even when their errors drop below the filters.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { LIMITS } from "./action-outliers.mjs";

function stats(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  return {
    count: n,
    rms: n ? Math.sqrt(sorted.reduce((sum, x) => sum + x * x, 0) / n) : null,
    median: n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null,
    peak: sorted.at(-1) ?? null,
  };
}

function values(report) {
  const records = new Map(),
    cases = new Set();
  let unmatched = 0;
  for (const c of report.cases) {
    if (cases.has(c.name)) throw Error("Ambiguous case");
    cases.add(c.name);
    const ends = new Map();
    for (const r of c.rows) {
      if (!["End force", "End moment", "End S_E", "End S_L"].includes(r.quantity)) continue;
      const key = JSON.stringify([c.name, r.node, r.to]);
      if (!ends.has(key)) ends.set(key, new Map());
      const end = ends.get(key);
      const length = ["End force", "End moment"].includes(r.quantity) ? 3 : 1;
      if (
        end.has(r.quantity) ||
        r.reference.length !== length ||
        r.calculated.length !== length ||
        ![...r.reference, ...r.calculated].every(Number.isFinite)
      )
        throw Error("Incomplete or repeated value");
      end.set(r.quantity, r);
    }
    for (const [key, end] of ends) {
      for (const q of ["End S_E", "End S_L"]) {
        if (!end.has(q)) continue;
        if (!end.has("End force") || !end.has("End moment")) {
          unmatched++;
          continue;
        }
        const rows = [q, "End force", "End moment"].map((k) => end.get(k));
        const [stress, force, moment] = rows.map((r) =>
          Math.hypot(...r.calculated.map((v, i) => v - r.reference[i])),
        );
        if (![stress, force, moment].every(Number.isFinite)) throw Error("Invalid difference");
        const high = stress > LIMITS.stressMpa;
        records.set(key + q, {
          quantity: q,
          reference: JSON.stringify(rows.map((r) => r.reference)),
          stress,
          force,
          moment,
          high,
          selected: high && (force >= LIMITS.forceKn || moment >= LIMITS.momentKnm),
        });
      }
    }
  }
  return { records, unmatched };
}

export function compareGaps(base, trial) {
  if (
    base.bilateralGuides?.length ||
    !trial.bilateralGuides?.length ||
    base.bilinear !== trial.bilinear ||
    base.vertical !== trial.vertical
  )
    throw Error("Expected a guide-only change with the same axes and stop law");
  const a = values(base),
    b = values(trial);
  if (!a.records.size || a.records.size !== b.records.size || a.unmatched !== b.unmatched)
    throw Error("Different coverage or no comparable ends");
  const original = [],
    replayed = [];
  let retained = 0,
    added = 0;
  for (const [key, x] of a.records) {
    const y = b.records.get(key);
    if (!y || x.reference !== y.reference) throw Error("Different ends or references");
    if (x.selected) {
      original.push(x);
      replayed.push(y);
      if (y.selected) retained++;
    } else if (y.selected) added++;
  }
  const statsFor = (all, group) => ({
    allExpansionMpa: stats([...all.records.values()].filter((r) => r.quantity === "End S_E").map((r) => r.stress)),
    totalAboveStress: [...all.records.values()].filter((r) => r.high).length,
    initialGroupAboveStress: group.filter((r) => r.high).length,
    stressMpa: stats(group.map((r) => r.stress)),
    forceKn: stats(group.map((r) => r.force)),
    momentKnm: stats(group.map((r) => r.moment)),
  });
  return {
    status: "hold",
    signOff: false,
    verdict: null,
    bilinear: base.bilinear,
    guides: trial.bilateralGuides.length,
    matched: a.records.size,
    unpairedStressRows: a.unmatched,
    initial: original.length,
    retained,
    added,
    final: retained + added,
    base: statsFor(a, original),
    trial: statsFor(b, replayed),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw Error();
    const wasm = await import("../../web/src/wasm/piping_wasm.js");
    wasm.initSync({
      module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)),
    });
    const [input, output] = process.argv.slice(2).map((p) => readFileSync(p, "utf8"));
    const base = JSON.parse(wasm.compare_caesar_exports(input, output, true));
    const trial = JSON.parse(
      wasm.compare_caesar_trial(input, output, JSON.stringify({ bilinear: true, bilateralGuides: true })),
    );
    console.log(JSON.stringify(compareGaps(base.data, trial.data), null, 2));
  } catch {
    // Engine errors may include project identifiers.
    console.error(
      "Guide replay withheld. Supply matching input and output XML with a supported two-way guide and identical comparison coverage.",
    );
    process.exitCode = 1;
  }
}
