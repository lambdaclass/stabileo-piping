import { test } from "node:test";
import assert from "node:assert/strict";
import { commonConditions, compareResults } from "../src/revision-results.ts";

function bundle() {
  return {
    network: {
      nodes: [{ id: 10 }, { id: 20 }, { id: 30 }],
      edges: [
        { id: 1, from: 10, to: 20, kind: { kind: "pipe" } },
        { id: 2, from: 20, to: 30, kind: { kind: "valve" } },
      ],
      conditions: [{ id: "hot" }],
    },
    evaluation: {
      stress: {
        converged: true,
        elements: [
          { edgeId: 1, governingRatio: .8, slMpa: 56, seMpa: 75 },
          { edgeId: 2, governingRatio: .5, slMpa: 97, seMpa: 33 },
        ],
        displacements: [
          { nodeId: 10, bendPoint: "near", ope: { translationM: [0, 0, .003] } },
          { nodeId: 10, bendPoint: "far", ope: { translationM: [.003, 0, .004] } },
        ],
        reactions: [{ nodeId: 20, opeForceKn: [0, -3, -4], opeMomentKnm: [12, 0, 5] }],
      },
      hydraulics: {
        converged: true,
        edges: [{ edgeId: 1, flowM3S: -.01, velocityMS: -1.5 }],
        nodes: [{ nodeId: 30, pressurePa: 150000, totalHeadM: 9 }],
      },
    },
  };
}

test("signed deltas match IDs, sort by magnitude and keep true zeroes", () => {
  const after = bundle();
  after.network.edges.reverse();
  const runs = after.evaluation.stress.elements;
  runs.reverse();
  runs[0].governingRatio = .625;
  runs[1].governingRatio = .60;
  runs[0].slMpa = 110;
  const compare = metric => compareResults(bundle(), after, metric, "hot");
  assert.deepEqual(compare("ratio").map(r => [r.item, r.before, r.after, r.delta]),
    [["E1", 80, 60, -20], ["E2", 50, 62.5, 12.5]]);
  assert.deepEqual(compare("sustained").map(r => r.delta), [13, 0]);
  assert.deepEqual(compare("expansion").map(r => r.delta), [0, 0]);
  assert.deepEqual(compare("ratio")[0].target, { kind: "edge", id: 1 });
});

test("compare OPE magnitudes by station and keep SI conversions and flow sign", () => {
  const after = bundle();
  after.evaluation.stress.displacements.reverse();
  after.evaluation.stress.displacements[0].ope.translationM = [0, .001, 0];
  after.evaluation.stress.reactions[0].opeForceKn = [0, 0, -6];
  after.evaluation.hydraulics.edges[0].flowM3S = .01;
  const compare = metric => compareResults(bundle(), after, metric, "hot");
  assert.deepEqual(compare("movement").map(r => [r.item, r.delta]), [["N10 far", -4], ["N10 near", 0]]);
  assert.equal(compare("force")[0].delta, 1);
  assert.equal(compare("moment")[0].after, 13);
  assert.equal(compare("pressure")[0].before, 1.5);
  assert.equal(compare("head")[0].before, 9);
  assert.equal(compare("flow")[0].delta, 72);
  assert.equal(compare("velocity")[0].before, -1.5);
  assert.deepEqual(compare("force")[0].target, { kind: "node", id: 20 });
});

test("mixed load cases require explicit condition slices and a common hydraulic reference", () => {
  const after = bundle();
  const stress = after.evaluation.stress;
  after.network.conditions.unshift({ id: "cold" });
  assert.deepEqual(commonConditions(bundle().network, after.network), ["hot"]);
  const compare = (metric, id = "hot") => compareResults(bundle(), after, metric, id);
  assert.throws(() => compare("ratio", "cold"), /shared/);
  assert.throws(() => compare("ratio"), /Missing or ambiguous/);
  assert.throws(() => compare("movement"), /Missing or ambiguous/);
  assert.throws(() => compare("force"), /Missing or ambiguous/);
  assert.throws(() => compare("flow"), /first operating condition/);
  stress.conditionStresses = [
    { conditionId: "cold", edges: stress.elements },
    { conditionId: "hot", edges: [{ edgeId: 1, governingRatio: .4 }] },
  ];
  assert.equal(compare("ratio")[0].delta, -40);
  stress.conditionStresses.push(stress.conditionStresses[1]);
  assert.throws(() => compare("ratio"), /ambiguous/);
  after.network.conditions.push({ id: "hot" });
  assert.throws(() => compare("ratio"), /duplicate/);
});

test("no invented zeroes for removed, added, reversed, replaced or non-finite results", () => {
  const after = bundle();
  const runs = after.evaluation.stress.elements;
  const compare = () => compareResults(bundle(), after, "ratio", "hot");
  after.network.edges[1].kind.kind = "pipe";
  assert.equal(compare()[1].reason, "Run changed");
  after.network.edges[0].to = 10;
  after.network.edges[0].from = 20;
  assert.deepEqual(compare().map(r => r.delta), [undefined, undefined]);
  after.network.edges[1].id = runs[1].edgeId = 7;
  const removed = compare().find(r => r.item === "E2");
  assert.equal(removed.reason, "Baseline only");
  assert.equal(removed.target, undefined);
  assert.equal(compare().find(r => r.item === "E7").reason, "Current only");
  after.network.edges[0] = bundle().network.edges[0];
  runs[0].governingRatio = Infinity;
  assert.equal(compare()[0].reason, "No finite pair");
  assert.equal(compare()[0].after, undefined);
});

test("reject repeated or unknown results, stale case IDs and unconverged solutions", () => {
  const after = bundle();
  const { stress, hydraulics } = after.evaluation;
  const compare = (metric = "ratio") => compareResults(bundle(), after, metric, "hot");
  stress.elements.push(stress.elements[0]);
  assert.throws(() => compare(), /repeated/);
  stress.elements.pop();
  stress.elements[1].edgeId = 999;
  assert.throws(() => compare(), /Unknown/);
  stress.conditionId = "cold";
  assert.throws(() => compare(), /different operating condition/);
  stress.converged = hydraulics.converged = false;
  assert.throws(() => compare(), /converge/);
  assert.throws(() => compare("velocity"), /converge/);
});

test("hydraulic comparisons explain different first conditions even with a later shared ID", () => {
  const before = bundle(), after = bundle();
  before.network.conditions = [{id:"C"},{id:"B"}];
  after.network.conditions = [{id:"A"},{id:"B"}];
  for (const metric of ["flow","velocity","pressure","head"])
    assert.throws(()=>compareResults(before,after,metric,"A"),/same first operating condition/);
});

test("global components and vector distance distinguish a complete reversal from a magnitude change", () => {
  const after = bundle();
  after.evaluation.stress.reactions[0].opeForceKn = [0, 3, 4];
  const change = component => compareResults(bundle(), after, "force", "hot", component)[0].delta;
  assert.deepEqual(["norm","x","y","z","distance"].map(change), [0,0,6,8,10]);
  after.evaluation.stress.displacements[0].ope.translationM[2] *= -1;
  assert.equal(compareResults(bundle(), after, "movement", "hot", "z")[0].delta, -6);
  assert.equal(compareResults(bundle(), after, "moment", "hot", "x")[0].after, 12);
});
