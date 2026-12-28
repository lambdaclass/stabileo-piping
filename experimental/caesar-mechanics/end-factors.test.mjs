import assert from "node:assert/strict";
import test from "node:test";
import { expansionStats, factorCounts } from "./end-factors.mjs";

test("the bending-only trial uses the same end and excludes unavailable pairs", () => {
  const make = (i, trial) => ({
    delta: -15, stress: { reference: [50] },
    factor: { bending: [1,1], reported: [i,1], withReportedBendingMpa: trial },
  });
  assert.deepEqual(factorCounts([make(2,40), make(2,66), make(2,null), make(1.0001,50), make(null,null)]),
    { ends:5, unknown:1, different:3, trials:2, smallerError:1, within10Mpa:1 });
});

test("no expansion is distinct from zero difference and from a sustained end", () => {
  const report = { cases:[{ rows:[{ quantity:"End S_L", reference:[1], calculated:[100] }] }] };
  assert.equal(expansionStats(report).maxMpa,null);
  report.cases[0].rows.push({ quantity:"End S_E", reference:[1], calculated:[1] });
  assert.deepEqual(expansionStats(report),{ ends:1, above10Mpa:0, maxMpa:0, rmsMpa:0 });
});
