import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildChangeReport, changeReportCsv, changeReportHtml, signReversals, unpairedRows,
} from "../src/revision-report.ts";

function bundle() {
  return {
    network: {
      name: "Line 7", version: 3,
      nodes: [{ id: 10 }, { id: 20, name: "Shoe S-2" }, { id: 30 }],
      edges: [
        { id: 1, from: 10, to: 20, kind: { kind: "pipe" } },
        { id: 2, from: 20, to: 30, kind: { kind: "pipe" } },
      ],
      conditions: [{ id: "OPE" }],
    },
    evaluation: {
      designVerdict: "pass", violations: [],
      stress: {
        converged: true, unverifiedSifNodes: [], warnings: [],
        elements: [
          { edgeId: 1, governingRatio: .8, slMpa: 56, seMpa: 75 },
          { edgeId: 2, governingRatio: .5, slMpa: 40, seMpa: 33 },
        ],
        displacements: [{ nodeId: 30, ope: { translationM: [.002, 0, -.001] } }],
        reactions: [{ nodeId: 20, opeForceKn: [0, -3, -4], opeMomentKnm: [1, 0, 0] }],
      },
      hydraulics: {
        converged: true, warnings: [],
        edges: [{ edgeId: 1, flowM3S: .01, velocityMS: 1.5 }, { edgeId: 2, flowM3S: .01, velocityMS: 1.5 }],
        nodes: [{ nodeId: 30, pressurePa: 150000, totalHeadM: 9 }],
      },
    },
  };
}

const labels = { baseline: "Issued rev A", current: "Current model" };
const report = (before, after, inputs = []) => buildChangeReport(before, after, inputs, labels, "2026-12-19T00:00:00Z");
const csvRows = csv => csv.trim().split("\n").slice(1).map(line => line.split(","));

test("a reaction that reverses with the same magnitude is flagged in the report, HTML and CSV", () => {
  const after = bundle();
  after.evaluation.stress.reactions[0].opeForceKn = [0, 3, 4];
  const r = report(bundle(), after);
  assert.deepEqual(r.reversals.map(x => [x.metric, x.item, x.axis, x.before, x.after]),
    [["force", "N20", "y", -3, 3], ["force", "N20", "z", -4, 4]]);
  const norm = r.sections.find(s => s.metric === "force" && s.component === "norm");
  assert.equal(norm.rows[0].delta, 0);
  const html = changeReportHtml(r);
  assert.match(html, /2 signed components reverse direction/);
  assert.match(html, /<td>N20 · Shoe S-2<\/td><td>Y<\/td><td class="num">−3<\/td><td class="num">\+3<\/td>/);
  const rows = csvRows(changeReportCsv(r)).filter(c => c[2] === "OPE reaction force" && c[5] === "N20");
  assert.deepEqual(rows.map(c => [c[4], c[9], c[12]]), [
    ["magnitude", "0", "Y Z"], ["global X", "0", ""], ["global Y", "6", "Y"], ["global Z", "8", "Z"], ["|Δ vector|", "10", "Y Z"],
  ]);
  assert.equal(rows[0][11], "Unchanged");
});

test("solver noise around zero and one-sided zeroes are not sign reversals", () => {
  const after = bundle();
  after.evaluation.stress.reactions[0].opeForceKn = [1e-9, -3, -4];
  after.evaluation.stress.reactions[0].opeMomentKnm = [-1, 0, 0];
  const before = bundle();
  before.evaluation.stress.reactions[0].opeForceKn = [-1e-9, -3, -4];
  assert.deepEqual(signReversals(before, after, "force", "OPE"), []);
  assert.deepEqual(signReversals(before, after, "moment", "OPE").map(r => r.axis), ["x"]);
  after.evaluation.stress.displacements[0].ope.translationM = [0, 0, -.001];
  assert.deepEqual(signReversals(before, after, "movement", "OPE"), []);
});

test("a renumbered run stays unpaired everywhere and never gets a delta against zero", () => {
  const after = bundle();
  after.network.edges[1].id = after.evaluation.stress.elements[1].edgeId = 7;
  after.evaluation.hydraulics.edges[1].edgeId = 7;
  const inputs = [
    { item: "E2", state: "Removed", field: "Entire item", before: "{}", after: "—" },
    { item: "E7", state: "Added", field: "Entire item", before: "—", after: "{}" },
  ];
  const r = report(bundle(), after, inputs);
  assert.deepEqual(r.inputs.added, ["E7"]);
  assert.deepEqual(r.inputs.removed, ["E2"]);
  const lost = unpairedRows(r);
  assert.deepEqual(lost.map(u => [u.condition, u.item, u.reason]), [
    ["OPE", "E2", "Baseline only"], ["OPE", "E7", "Current only"],
  ]);
  assert.ok(lost[0].metrics.has("Stress ratio") && lost[0].metrics.has("Flow"));
  for (const c of csvRows(changeReportCsv(r)).filter(c => c[5] === "E2" || c[5] === "E7")) {
    assert.equal(c[9], "", "no delta for " + c.join(","));
    assert.equal(c[10], "");
    assert.match(c[11], /only/);
  }
  const html = changeReportHtml(r);
  assert.match(html, /2 result IDs without a counterpart/);
  assert.match(html, /<td>E2<\/td><td>Baseline only<\/td>/);
  assert.doesNotMatch(html.split("<h2>Largest changes")[1], /E7|E2/);
});

test("an unconverged or unverified revision is reported as not compared, never as approved", () => {
  const after = bundle();
  after.evaluation.stress.converged = false;
  after.evaluation.designVerdict = "incomplete";
  after.evaluation.stress.unverifiedSifNodes = [20];
  after.evaluation.stress.warnings = ["Tee at N20 has no verified SIF"];
  const r = report(bundle(), after);
  const failed = r.sections.filter(s => s.error);
  assert.equal(failed.length, 3 + 3 * 5);
  assert.ok(failed.every(s => s.scope === "case" && /converge/.test(s.error)));
  assert.equal(r.reversalErrors.length, 3);
  assert.ok(r.sections.some(s => s.metric === "flow" && !s.error));
  const html = changeReportHtml(r);
  assert.match(html, /Diagnostic comparison, not an approval/);
  assert.match(html, /incomplete or unverified/);
  assert.match(html, /<strong>not converged<\/strong>/);
  assert.match(html, /Tee at N20 has no verified SIF/);
  assert.doesNotMatch(html, /No reversals, unpaired IDs/);
  const csv = csvRows(changeReportCsv(r));
  assert.equal(csv.filter(c => c[11].startsWith("Not compared")).length, failed.length);
});

test("shared case IDs with changed inputs and one-sided cases are called out", () => {
  const before = bundle(), after = bundle();
  after.network.conditions = [{ id: "OPE", temperatureC: 120 }, { id: "HYD" }];
  before.network.conditions = [{ id: "OPE", temperatureC: 90 }, { id: "SUS" }];
  for (const b of [before, after]) {
    const s = b.evaluation.stress;
    s.conditionStresses = [{ conditionId: "OPE", edges: s.elements }];
    s.conditionDisplacements = [{ conditionId: "OPE", displacements: s.displacements }];
    s.conditionReactions = [{ conditionId: "OPE", reactions: s.reactions }];
  }
  const inputs = [{ item: "Condition OPE", state: "Changed", field: "temperatureC", before: "90", after: "120" }];
  const r = report(before, after, inputs);
  assert.deepEqual(r.conditions, { shared: ["OPE"], baselineOnly: ["SUS"], currentOnly: ["HYD"] });
  assert.equal(r.conditionChanges.length, 1);
  const html = changeReportHtml(r);
  assert.match(html, /Shared case IDs have changed inputs \(OPE\)/);
  assert.match(html, /exist in only one revision/);
  assert.match(html, /<td>OPE<\/td><td>temperatureC<\/td><td>90<\/td><td>120<\/td>/);
});

test("largest changes carry units and signs, and names cannot inject markup or formulas", () => {
  const after = bundle();
  after.network.edges[0].name = "=HYPERLINK(\"x\")<script>";
  after.evaluation.stress.elements[0].governingRatio = .6;
  const r = report(bundle(), after);
  const html = changeReportHtml(r);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Stress ratio · case OPE.*Δ \(pp\).*E1 · =HYPERLINK\(&quot;x&quot;\)&lt;script&gt;<\/td><td class="num">80<\/td><td class="num">60<\/td><td class="num">−20<\/td>/s);
  const line = changeReportCsv(r).split("\n").find(l => l.includes("E1") && l.startsWith("OPE,case,Stress ratio"));
  assert.ok(line.includes(",\"'=HYPERLINK(\"\"x\"\")<script>\",80,60,-20,pp,Compared,"), line);
  assert.match(changeReportHtml(report(bundle(), bundle())), /No reversals, unpaired IDs, changed shared cases or incomplete results were found/);

  const failing = bundle();
  failing.evaluation.designVerdict = "fail";
  const verdicts = changeReportHtml(report(bundle(), failing));
  assert.match(verdicts, /The current design verdict is not pass\. This report does not change either verdict\./);
  assert.doesNotMatch(verdicts, /incomplete or unverified/);
});

test("every quantity carries its full unit and reaction reversals are listed before displacements", async () => {
  const { metricUnit, deltaUnit } = await import("../src/revision-report.ts");
  assert.equal(metricUnit("moment"), "kN·m");
  assert.equal(deltaUnit("ratio"), "pp");
  assert.equal(metricUnit("flow"), "m³/h");
  const after = bundle();
  after.evaluation.stress.reactions[0].opeMomentKnm = [-1, 0, 0];
  after.evaluation.stress.displacements[0].ope.translationM = [-.002, 0, -.001];
  const r = report(bundle(), after);
  assert.deepEqual(r.reversals.map(x => x.metric), ["moment", "movement"]);
  assert.match(changeReportHtml(r), /<td class="num">\+1<\/td><td class="num">−1<\/td><td>kN·m<\/td>/);
});

test("a held bend identifies the revision and affected nodes", () => {
  const after = bundle();
  after.evaluation.stress.ignoredBendNodes = [3, 17];
  const revision = report(bundle(), after);
  after.evaluation.stress.ignoredBendNodes.pop();
  assert.deepEqual(revision.current.ignoredBendNodes, [3, 17]);
  const html = changeReportHtml(revision);
  assert.match(html, /Ignored bend radii.*N3, N17/);
  assert.match(html, /incomplete or unverified/);
});
