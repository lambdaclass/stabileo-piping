import {test} from "node:test";
import assert from "node:assert/strict";
import {pointReference} from "../src/stress-data.ts";

test("a terminal's own support prevents pruning even without stressData", () => {
  const free = {id: 13, support: {kind: "free"}};
  for (const support of [
    {kind: "spring", rateKnM: 67, coldLoadKn: 0.88},
    {kind: "flexible", kTransKnM: [1,240,0], kRotKnmRad: [4,0,35]},
    {kind: "anchor"}, {kind: "rest", friction: 0.1},
    {kind: "guide", clearanceM: 0.002}, {kind: "lineStop", clearanceM: 0.001},
  ]) {
    const net = {nodes: [free, {id: 4, support}]};
    const before = structuredClone(net);
    assert.match(pointReference(net, 4), /support/i, support.kind);
    assert.equal(pointReference(net, 13), undefined);
    assert.deepEqual(net, before);
    net.stressData = {cases: {HOT: {loads: {4: [0, 0, 1, 0, 0, 0]}}}};
    assert.match(pointReference(net, 4), /load in case HOT/);
  }
});

test("a hydraulic terminal must be explicitly released before pruning", () => {
  const free = {id:5, support:{kind:"free"}};
  for (const [hydraulic, why] of [
    [{kind:"junction", demandM3S:0.06}, /demand.*216 m³\/h/],
    [{kind:"junction", demandM3S:-0.06}, /demand.*-216 m³\/h/],
    [{kind:"junction", demandM3S:Number.MIN_VALUE}, /demand/],
    [{kind:"reservoir", totalHeadM:0}, /reservoir.*0 m/],
    [{kind:"tank", levelM:0, diameterM:3}, /tank.*0 m/],
  ]) {
    const net = {nodes:[{...free, hydraulic}]};
    const before = structuredClone(net);
    const message = pointReference(net,5);
    assert.match(message, why);
    assert.match(message, /zero demand/i);
    assert.deepEqual(net, before);
    net.nodes[0].externalLoadKn = [0,0,-1,0,0,0];
    assert.match(pointReference(net,5), /load or movement/);
    net.nodes[0].support = {kind:"guide"};
    assert.match(pointReference(net,5), /support/);
    net.stressData = {cases:{HOT:{loads:{5:[0,0,1,0,0,0]}}}};
    assert.match(pointReference(net,5), /load in case HOT/);
  }
  for (const demandM3S of [0,-0]) {
    const net = {nodes:[{...free, hydraulic:{kind:"junction", demandM3S}}]};
    assert.equal(pointReference(net,5), undefined);
  }
});
