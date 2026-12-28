import { test } from "node:test";
import assert from "node:assert/strict";
import { hydraulicTable, parsePumpPoints, pumpRows } from "../src/hydraulic-input.ts";

test("table entries use complete decimal cells, including explicit zeros", () => {
  assert.deepEqual(hydraulicTable(" 0, 34, 0, 2\n\n +72 28 7.8e1 0 ", 4), [[0,34,0,2],[72,28,78,0]]);
  for (const row of ["72,28,78,", "72,,78,50", ",28,78,50", "72,28,   ,50", "72,28,78,,50",
    "72 28 78", "10,5 40,2", "72,28,78,0x32", "72,28,78,1e999", "72 28 78 1e-999", "72 28 NaN 0"]) {
    assert.throws(() => hydraulicTable("0,34,0,2\n" + row, 4), /Row 2/);
  }
  assert.throws(() => parsePumpPoints("5e-324, 28, 78, 0"), /too small/);
  assert.throws(() => hydraulicTable("1,2,3,4,", 5), /column 5/);
  assert.throws(() => hydraulicTable("20,", 2), /column 2/);
});

test("editing head keeps converted flow and efficiency in the original model units", () => {
  const curve = { points: [
    { flowM3S: .01012345678901234, headM: 32, efficiency: .78, npshRequiredM: 2.3 },
    { flowM3S: .02, headM: 28, efficiency: .78000000000001, npshRequiredM: 2.8 },
    { flowM3S: .02 + 1e-15, headM: 27.8, efficiency: .75, npshRequiredM: 3 },
  ] };
  const shown = pumpRows(curve);
  assert.deepEqual(parsePumpPoints(shown, curve), curve.points);
  const updated = parsePumpPoints(shown.replace(", 28,", ", 29,"), curve);
  assert.deepEqual(updated, [curve.points[0], { ...curve.points[1], headM: 29 }, curve.points[2]]);
});
