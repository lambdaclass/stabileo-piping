import { test } from "node:test";
import assert from "node:assert/strict";
import { simpleSpan, beamCases } from "../src/pump-seat-beam.ts";
import { rank } from "../src/pump-routing.ts";
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " != " + b);
test("End reactions and absolute peak include uplift and coincident point loads", () => {
  const point = (stationM, downKn) => ({ stationM, downKn });
  for (const f of [12, -12, 0]) {
    const s = simpleSpan(8, [point(2, f)]);
    near(s.startKn, 0.75 * f);
    near(s.endKn, 0.25 * f);
    near(s.peakKnm, Math.abs(1.5 * f));
  }
  const pair = simpleSpan(4, [point(1, 3), point(1, -1), point(3, 2)]);
  assert.deepEqual(
    pair.diagram.map((p) => p.momentKnm),
    [0, 2, 2, 0],
  );
  for (const p of [point(5, 2), point(1, NaN), point(-0.1, 2)]) assert.throws(() => simpleSpan(4, [p]));
});
test("Group loads by member, case and basis, preserve station from the declared start and flag missing data", () => {
  const beam = { id: 8, a: [1, 3, 2], b: [1, -3, 2] };
  const rest = (node, y) => ({ node, position: [1, y, 2.2], bearing: { member: 8 } });
  const seats = [rest(2, 2), rest(3, -2)];
  const row = (conditionId, node, fz) => ({
    node,
    conditionId,
    member: 8,
    opeForceKn: [1, 2, fz],
    susForceKn: [4, 2, -4],
    ...(node === 3 ? { susHeldForceKn: [2, 3, -8] } : {}),
  });
  const rows = [row("hot", 2, -6), row("hot", 3, 0), row("cold", 2, 0), row("cold", 3, -6)];
  const cases = beamCases([beam], seats, rows);
  assert.equal(cases.length, 6);
  for (const [i, reaction] of [5, 4, undefined, 1, 4, undefined].entries()) {
    if (reaction === undefined) assert.equal(cases[i].span, null);
    else {
      near(cases[i].span.startKn, reaction);
      near(cases[i].span.peakKnm, i % 3 === 0 ? 5 : 4);
    }
  }
  assert.throws(() => beamCases([beam], seats, rows.slice(1)));
  assert.throws(() => beamCases([beam], seats, [...rows, rows[0]]));
  assert.throws(() => beamCases([{ ...beam, a: [2, 3, 2] }], seats, rows));
});
test("A favorable modelled value cannot outrank a better worst-case beam, stress or nozzle result", () => {
  for (const by of ["nozzle", "expansion", "beam"]) {
    const row = (a, b) => ({
      metrics: { verdict: "pass", [by]: a },
      frictionless: { verdict: "pass", [by]: b },
      pattern: { outletFraction: 0.5 },
    });
    const x = row(0.1, 0.8),
      y = row(0.32, 0.4),
      z = row(0.01, undefined);
    assert.deepEqual(rank([x, z, y], by), [y, x, z]);
  }
});
