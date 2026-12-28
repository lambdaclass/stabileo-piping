import { test } from "node:test";
import assert from "node:assert/strict";
import { operatingReport } from "./operating-report.mjs";

function inputs() {
  const common = { synthetic: true, status: "hold", verdict: null, warnings: [] };
  const t = {
    ...common,
    schema: "hx201-thermal-path/1",
    condition: { id: "OPE1", installTemperatureC: 21, temperatureC: 150 },
    path: { steps: 5, stepsPerLeg: 1, cycles: 2 },
    steps: Array.from({ length: 5 }, (_, i) => ({
      supports: [31, 17, 30, 48].map((node) => ({ node, actionKn: [0, 0, i - 2] })),
    })),
    memory: {
      firstReturn: [{ node: 31, fromKn: [0, 0, 1], toKn: [0, 0, -1], differenceKn: 2 }],
      lastCycleKn: 0,
    },
    limitations: ["<script>"],
  };
  const l = {
    ...common,
    format: "hx201-lateral-contact/1",
    conditionId: "OPE1",
    motion: null,
    supports: [{ node: 31 }],
    settings: { windSpeedMS: 30, accelerationG: 0.1 },
    cases: [
      {
        id: "Wind +X",
        action: "Wind",
        direction: "+X",
        solved: true,
        actions: { 31: [0, 0, -5] },
        openNodes: [],
      },
    ],
  };
  const f = {
    ...common,
    schema: "hx201-flexible-bases/1",
    conditionId: "OPE1",
    frameSha256: "fixture",
    cases: [
      {
        id: "rigid",
        supports: [31, 17].map((node) => ({ node, actionKn: [0, 0, -1] })),
        openNodes: [],
        convergence: { iterations: 10 },
      },
    ],
    stiffness: {
      applied: Object.fromEntries(["pump", "exchanger", "steelBase"].map((k) => [k, { translationKnM: 1 }])),
    },
    groupTotalsKn: { rigid: { pump: [0, 0, -1], steel: [0, 0, -1] } },
  };
  const p = {
    ...common,
    format: "hx201-lateral-feedback/1",
    trial: { action: "Wind", direction: "+X" },
    conditionId: "OPE1",
    frameSha256: "fixture",
    settings: l.settings,
    history: [{}],
    finalOpen: [],
    replay: { forceResidualKn: 0, motionResidualM: 0, momentResidualKnm: 0 },
    supports: [{ node: 31, role: "steel", before: [0, 0, -5], after: [0, 0, -3], motionM: [0, 0, -0.001] }],
  };
  return { t, l, f, p };
}

test("A missing coupled case has no substituted result and notes are text only", () => {
  const { t, l, f, p } = inputs();
  const html = operatingReport(t, l, f);
  assert.match(html, /Withheld/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|NaN|undefined/);
  assert.match(operatingReport(t, l, f, [p]), /passed replay in 1 of 1/);
});

test("A stale comparison, duplicate case and failed replay never reach the report", () => {
  const { t, l, f, p } = inputs();
  assert.throws(() => operatingReport(t, l, f, [p, p]));
  assert.throws(() => operatingReport(t, l, { ...f, status: "pass" }, [p]));
  assert.throws(() => operatingReport(t, l, f, [{ ...p, frameSha256: "other" }]));
  assert.throws(() => operatingReport(t, l, f, [{ ...p, replay: { ...p.replay, forceResidualKn: 0.01 } }]));
  p.supports[0].before[2] = -5.1;
  assert.throws(() => operatingReport(t, l, f, [p]));
});

test("Extra studies must describe the same station and a verified numerical replay", () => {
  const { t, l, f } = inputs();
  const moving = {
    schema: "hx201-thermal-feedback/1",
    synthetic: true,
    status: "hold",
    verdict: null,
    station: t.station,
    condition: t.condition,
    frameSha256: f.frameSha256,
    path: t.path,
    steps: t.steps,
    checks: [],
  };
  assert.throws(() => operatingReport(t, l, f, [], { moving }), /Unverified moving/);
  const spectrum = {
    format: "station-dynamic/1",
    network: "foreign",
    synthetic: true,
    status: "hold",
    verdict: null,
    conditionId: "OPE1",
  };
  assert.throws(() => operatingReport(t, l, f, [], { spectrum }), /spectrum/);
  t.fixture = { proposedFrameSha256: "edited" };
  assert.throws(() => operatingReport(t, l, f), /fingerprints/);
});
test("Fitted springs cannot be rescaled and still count as evidence", () => {
  const { t, l, f } = inputs();
  f.evidence = { status: "hold", verdict: null };
  f.stiffness.factor = 2;
  assert.throws(() => operatingReport(t, l, f), /Spring results/);
});
