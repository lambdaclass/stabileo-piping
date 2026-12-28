import { test } from "node:test";
import assert from "node:assert/strict";
import { routeOffsets, matchRests, routeStations } from "../src/route-paste.ts";

test("TSV preserves signed XYZ offsets, vertical Z, precision and the final CRLF", () => {
  const expected = [[0.123456, -0.25, 0], [0, 0, -1.5]];
  assert.deepEqual(routeOffsets("+0.123456\t-0.25\t0\r\n0\t0\t-1.5\r\n", ".", "m"), expected);
  assert.deepEqual(routeOffsets("123,456\t-250\t0\r\n0\t0\t-1500\r\n", ",", "mm"), expected);
});

test("each leg must reach 50 mm in 3D, including the last row", () => {
  assert.deepEqual(routeOffsets("30\t0\t-40\n0\t50\t0", ".", "mm"), [[0.03, 0, -0.04], [0, 0.05, 0]]);
  for (const row of ["0\t0\t0", "0\t0\t-0.049999", "0.02\t0.02\t0.02"])
    assert.throws(() => routeOffsets("1\t0\t0\n" + row, ".", "m"), row);
  assert.throws(() => routeOffsets("0\t49,999\t0", ",", "mm"));
});

test("reject headers, missing or extra columns, blanks and malformed numbers", () => {
  for (const text of ["", "ΔX\tΔY\tΔZ\n1\t0\t0", "1\t0", "1\t0\t0\t", "1\t0\t0\t4",
    "\t1\t0", "1\t \t0", "1\t0\t", "1\t0\t0\n\n0\t0\t1", "1\t0\t0\n0\t2"])
    assert.throws(() => routeOffsets(text, ".", "m"), JSON.stringify(text));
  for (const token of ["2 m", "0x10", "1e+", "--4", "1 000", "1.2.3", '"2"'])
    assert.throws(() => routeOffsets("1\t" + token + "\t0", ".", "m"), token);
});

test("decimal and unit selectors are explicit and apply to the entire block", () => {
  for (const [decimal, units] of [["", "m"], [";", "m"], [".", ""], [",", "cm"]])
    assert.throws(() => routeOffsets("1\t0\t0", decimal, units));
  for (const [decimal, wrong] of [[".", "0,25"], [",", "0.25"], [".", "1,234.5"], [",", "1.234,5"]])
    assert.throws(() => routeOffsets("1\t0\t0\r\n1\t0\t" + wrong, decimal, "m"), wrong);
});

test("reject overflow and lost nonzero components even with a valid second axis", () => {
  for (const token of ["NaN", "Infinity", "-1e309", "1e-999"])
    assert.throws(() => routeOffsets(token + "\t1\t0", ".", "m"), token);
  assert.throws(() => routeOffsets("1.7e308\t1.7e308\t0", ".", "m"));
  assert.throws(() => routeOffsets("-1e-322\t1000\t0", ".", "mm"));
});

test("the CII Y-up convention rotates offsets only and keeps the stated origin", () => {
  const legs = routeOffsets("6000\t0\t0\n0\t0\t4000\n0\t2000\t0", ".", "mm", "Y");
  assert.deepEqual(legs, [[6,0,0],[0,-4,0],[0,0,2]]);
  assert.deepEqual(routeStations([10,20,30], legs).at(-1), [16,16,32]);
  assert.throws(() => routeOffsets("1\t0\t0", ".", "m", ""));
  assert.throws(() => routeOffsets("1\t0\t0", ".", "m", "X"));
  assert.throws(() => routeOffsets("1\t0\t0\n".repeat(1001), ".", "m"));
});

test("retaining a rest requires one exact physical location in both routes", () => {
  const x = n => [n,0,0], up = [0,0,2];
  const old = [x(4), x(6)];
  const match = (legs, previous = old) => matchRests([0,0,0], previous, [1], legs, (a,b) => a[0] > 0 && b[0] > 0);
  assert.deepEqual(match([x(2),x(2),x(6)]), { kept:[2], removed:[] });
  for (const legs of [[x(3.999999),x(6)], [x(4)], [x(4),up], [x(4),x(2),x(-2),x(3)]])
    assert.deepEqual(match(legs), {kept:[], removed:[1]});
  assert.deepEqual(match(old, [x(4),x(2),x(-2),x(3)]), {kept:[], removed:[1]});
});
