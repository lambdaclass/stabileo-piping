import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, evaluate_network_json } from "../src/wasm/piping_wasm.js";
import { DEFAULT_CONSTRAINTS, normalizeBundle } from "../src/types.ts";
import { designSummary } from "../src/design-check.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
function solve({ required = true, outside = false, factor } = {}) {
  const { network } = JSON.parse(readFileSync("../docs/examples/cooling-water-p101.json", "utf8"));
  const points = [
    { flowM3S: 0, headM: 34, efficiency: 0, npshRequiredM: 2 },
    { flowM3S: .01, headM: 32, efficiency: .72, npshRequiredM: 2.3 },
    { flowM3S: .02, headM: 28, efficiency: .78, npshRequiredM: 2.8 },
    { flowM3S: .04, headM: 10, efficiency: .55, npshRequiredM: 5 },
  ];
  network.edges.find(e => e.id === 18).hydraulicData = { pumpCurve: {
    points: outside ? points.slice(0, 2) : points, speedRatio: outside ? 1 : .99, npshRequiredFactor: factor,
  } };
  const result = JSON.parse(evaluate_network_json(JSON.stringify(network), JSON.stringify({
    ...DEFAULT_CONSTRAINTS, requireNpshPositive: required,
    hydraulicOptions: { useFluidProperties: true, includeLossDetails: true },
  })));
  assert.equal(result.status, "ok");
  return result.data;
}

const operatingPoint = data => data.evaluation.hydraulics.edges.find(e => e.edgeId === 18).pump;
for (const outside of [false, true]) {
  test(outside ? "outside the rated flow range" : "scaled pump without measured NPSHr factor", () => {
    const held = solve({ outside });
    const waived = solve({ outside, required: false });
    assert.equal(operatingPoint(held).outsideRatedFlow, outside);
    assert.equal(operatingPoint(held).npshMarginM ?? null, null);
    assert.deepEqual(held.evaluation.hydraulics, waived.evaluation.hydraulics);
    assert.equal(held.evaluation.feasible, false);
    assert.equal(waived.evaluation.feasible, true);
    for (let value of [held, waived]) {
      const needed = value === held;
      for (let i = 0; i < 2; i++) {
        value = normalizeBundle(JSON.parse(JSON.stringify(value)));
        const e = value.evaluation;
        assert.equal(e.requireNpshPositive, needed);
        assert.equal(e.overallPass, !needed);
        assert.equal(e.designVerdict, needed ? "incomplete" : "pass");
        assert.equal(e.issues.filter(i => i.source === "npsh").length, Number(needed));
        if (needed) assert.match(designSummary(e).text, /Required NPSH margin unavailable/);
      }
    }
  });
}

test("a negative margin is a failure and a positive one permits review", () => {
  const negative = normalizeBundle(solve({ factor: 100 }));
  assert.ok(operatingPoint(negative).npshMarginM < 0);
  assert.equal(negative.evaluation.designVerdict, "fail");
  assert.equal(normalizeBundle(solve({ factor: 1 })).evaluation.designVerdict, "pass");
});

test("a legacy PASS cannot borrow parabolic head data or a duplicate summary", () => {
  for (const how of ["missing margin", "missing available", "missing required", "missing point", "missing row", "duplicate row"]) {
    const old = normalizeBundle(solve({ factor: 1 }));
    delete old.evaluation.requireNpshPositive;
    const h = old.evaluation.hydraulics;
    const row = h.edges.find(e => e.edgeId === 18);
    if (how === "missing margin") delete row.pump.npshMarginM;
    if (how === "missing available") delete row.pump.npshAvailableM;
    if (how === "missing required") delete row.pump.npshRequiredM;
    if (how === "missing point") delete row.pump;
    if (how === "missing row") h.edges = h.edges.filter(e => e !== row);
    if (how === "duplicate row") h.edges.push(structuredClone(row));
    old.report = "Design PASS";
    const held = normalizeBundle(old);
    assert.equal(held.report, undefined, how);
    assert.equal(held.evaluation.designVerdict, "incomplete", how);
    assert.equal(held.evaluation.overallPass, false);
    assert.equal(normalizeBundle(held).evaluation.issues.filter(i => i.source === "npsh").length, 1);
    old.evaluation.issues.push({ source: "supports", severity: "fail", message: "Independent failure" });
    old.evaluation.violations.push("Independent failure");
    assert.equal(normalizeBundle(old).evaluation.designVerdict, "fail");
  }
});
