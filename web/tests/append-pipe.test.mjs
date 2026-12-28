import test from "node:test";
import assert from "node:assert/strict";
import { planLeg, readOffsets } from "../src/append-pipe.ts";

function branch() {
  const nodes = [1,2,3].map(id => ({id, position:[id, 1, 1], support:{kind:"free"},
    hydraulic:{kind:"junction",demandM3S:-0.002}}));
  const edges = [1,2].map(id => ({id, from:id, to:id + 1, material:"pipe" + id,
    kind:{kind:"pipe",dn:100,roughnessM:0.000062,minorLossK:1,
      insulationThicknessM:0.04,insulationDensityKgM3:80}}));
  return {nodes,edges};
}

test("A direction change requires three decimal inputs and a representable length", () => {
  assert.deepEqual(readOffsets(["0,05","0","0"]).delta,[0.05,0,0]);
  for (const values of [["1e308","1.7e308","0"],["1","","0"],["0","1","0x10"],["1","0","1e-490"]])
    assert.ok(readOffsets(values).error);
  const net = branch();
  assert.equal(planLeg(net,"3",["1","0","1e-22"],true).field, "add-dz");
  net.nodes[2].position[0] = 1e308;
  assert.equal(planLeg(net,"3",["1e308","0","0"],false).field,"add-dx");
});

test("Planning a turn preserves signed demand, insulation, roughness and the original model", () => {
  const net = branch(), before = structuredClone(net);
  const plan = planLeg(net,"3",["0","2","0"],true);
  assert.equal(plan.bend.radius,0.152);
  assert.equal(plan.bend.edge.id,2);
  assert.equal(plan.outlet.demandM3S,-0.002);
  assert.equal(plan.material,"pipe2");
  assert.deepEqual(plan.properties,{roughnessM:0.000062,minorLossK:0.3,insulationThicknessM:0.04,insulationDensityKgM3:80});
  assert.equal(planLeg(net,"2",["0","1","0"],true).outlet,undefined);
  assert.equal(planLeg(net,"1",["0","1","0"],true).outlet,undefined);
  assert.deepEqual(net,before);
});

test("Reducer midpoint and elbow branches are identified before editing", () => {
  const net = branch();
  assert.equal(planLeg(net,"",["0","1","0"],true).field,"add-from-node");
  assert.equal(planLeg(net,"4",["0","1","0"],true).field,"add-from-node");
  net.stressData = {ciiReducerMidpoints:[2]};
  assert.match(planLeg(net,"2",["0","1","0"],true).error,/imported reducer/);
  delete net.stressData;
  net.edges[0].kind.bendRadiusM = 0.2;
  const plan = planLeg(net,"2",["0","1","0"],false);
  assert.match(plan.warning,/N2.*elbow/);
  assert.equal(plan.bend,undefined);
});
