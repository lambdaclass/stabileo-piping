import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports } from "../src/wasm/piping_wasm.js";
import { endCoverage, endCsv, fittingIndex, members } from "../src/commercial-ends.ts";
import { locationLabel } from "../src/commercial-benchmark.ts";
import { printable } from "../src/commercial-benchmark-print.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map((k) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + k + ".XML", import.meta.url), "utf8"),
);
function compare(xml = output) {
  const response = JSON.parse(compare_caesar_exports(input, xml, false));
  assert.equal(response.status, "ok", response.message);
  return { ...response.data, synthetic: true, inputSha256: "abc", outputSha256: "def", version: "test" };
}

test("Each end on a straight pipe recovers its own pressure, bending and torsion stress", () => {
  const [ope, sus, exp] = compare().cases;
  const d = 168.3,
    bore = d - 2 * 7.11;
  const area = (Math.PI / 4) * (d * d - bore * bore);
  const z = (Math.PI * (d ** 4 - bore ** 4)) / (32 * d);
  const thrust = (Math.PI / 4) * bore ** 2; // 1 MPa over the bore, N
  assert.ok(!ope.rows.some((r) => r.quantity.startsWith("End S_")));
  for (const [c, q] of [
    [sus, "S_L"],
    [exp, "S_E"],
  ]) {
    const ends = members(c).find((m) => m.a === 10 && m.b === 20).ends;
    const values = ends.map((end, i) => {
      const [fx] = end.get("End force").calculated;
      const [mx, my, mz] = end.get("End moment").calculated;
      const tensionN = (i ? 1 : -1) * fx * 1000;
      const axial = Math.abs(tensionN + (c === sus ? thrust : 0)) / area;
      const expected = Math.hypot(axial + (Math.hypot(my, mz) * 1e6) / z, (mx * 1e6) / z);
      const actual = end.get("End " + q);
      assert.equal(locationLabel(actual), i ? "N20 → N10" : "N10 → N20");
      assert.ok(Math.abs(actual.calculated[0] - expected) < 1e-6, JSON.stringify({ actual, expected }));
      return actual.calculated[0];
    });
    assert.ok(Math.abs(values[0] - values[1]) > 1);
    assert.ok(
      Math.abs(
        c.rows.find((x) => x.node === 10 && x.to === 20 && x.quantity === q).calculated[0] -
          Math.max(...values),
      ) < 1e-6,
    );
  }
});

test("Swapping printed stress values affects only the reference at those ends", () => {
  const edited = output.replace('CODE_STRESS FROM="14" TO="14"', 'CODE_STRESS FROM="1.125" TO="96.375"');
  const [a, b] = [edited, output].map((xml) =>
    members(compare(xml).cases[1])[0].ends.map((e) => e.get("End S_L")),
  );
  assert.deepEqual(
    a.map((x) => x.reference[0]),
    [1.125, 96.375],
  );
  assert.deepEqual(
    a.map((x) => x.calculated),
    b.map((x) => x.calculated),
  );
});

test("Unpaired and duplicate end rows stay distinct from run maxima, including in CSV", () => {
  const force = { node: 20, to: 10, quantity: "End force", reference: [1, 0, 0], calculated: [-1, 0, 0] };
  const c = {
    name: '=CMD("demo")',
    unmatched: [],
    rows: [
      force,
      { ...force, node: 10, to: 20 },
      { ...force, node: 10, to: 20 },
      { ...force, quantity: "S_L", reference: [19], calculated: [12] },
    ],
  };
  const [pair] = members(c);
  assert.equal(pair.ends[0].get("End force"), null);
  assert.equal(pair.ends[1].get("End force"), force);
  assert.equal(pair.ends[0].has("End S_L"), false);
  const [f, m, s] = endCoverage(c);
  assert.deepEqual(f, { quantity: "End force", count: 1, both: 0, rms: 2 });
  assert.equal(m.rms, null);
  assert.equal(s.rms, null);
  const csv = endCsv({ vertical: "Y", synthetic: true, inputSha256: "abc", outputSha256: "def" }, c, {
    "End force": 1,
  });
  assert.match(csv, /"'=CMD\(""demo""\)"/);
  assert.match(csv, /"Ambiguous"/);
  assert.match(csv, /"Unavailable"/);
  assert.match(csv, /20,10,"End force","kN","X",1,-1,-2,2,1,"true"/);
  assert.doesNotMatch(csv, /19,12/);
  assert.throws(() => members({ ...c, rows: [{ ...force, reference: [1] }] }), /components/);
});

test("The printed summary counts only runs with two matched ends", () => {
  const report = compare();
  const c = report.cases[1];
  c.rows = c.rows.filter((row) => !(row.node === 10 && row.quantity === "End S_L"));
  assert.deepEqual(
    endCoverage(c).map((x) => x.both),
    [7, 7, 6],
  );
  const html = printable(report, {});
  assert.match(html, /End S_L · 6 of 7 runs/);
  assert.match(html, /End S_E · 7 of 7 runs/);
});

test("The named heated SUS case uses its actual primary forces and keeps its basis in exports", () => {
  const hot = compare(output.replaceAll("CASE 2 (SUS) W+P1", "CASE 2 (SUS) W+T1+P1"));
  const [ope, sus] = hot.cases;
  assert.equal(sus.primarySustained, true);
  const actions = c => c.rows.filter(r => r.quantity === "End force").map(r => r.calculated);
  assert.ok(actions(ope).length > 0);
  assert.deepEqual(actions(sus), actions(ope));
  assert.ok(sus.rows.some(r => r.quantity === "End S_L"));
  assert.match(endCsv(hot,sus,{}), /Heated primary SUS/);
  assert.match(printable(hot,{}), /Heated primary SUS/);
  assert.match(printable(hot,{}), /Above screen/);
  const cold = compare().cases[1];
  assert.notDeepEqual(actions(cold),actions(sus));
  assert.equal(cold.primarySustained, undefined);
});

test("Reducer checks preserve separate input and reference warnings at the directed end", () => {
  const flags = fittingIndex({
    fittingChecks: [[10, 20, "offTableLength"]],
    reducerLimits: [[10, 20, "wallRatio"], [20, 10, "smallEndSlenderness"]],
    expansionSectionConflicts: [[10, 20]],
  });
  assert.match(flags.get("10/20"), /off-table length.*Wall ratio outside B31J range.*EXP section conflict/);
  assert.match(flags.get("20/10"), /Small-end D\/t outside B31J range/);
  assert.doesNotMatch(flags.get("20/10"), /conflict/);
  assert.equal(flags.has("10/30"), false);
});
