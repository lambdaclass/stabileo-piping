import { test } from "node:test";
import assert from "node:assert/strict";
import { strainerClearance } from "../src/strainer-clearance.ts";

const basket = { kind: "basket", flow: "forward", lengthMm: 450, bodyDiaMm: 250,
  branchDiaMm: 150, projectionMm: 350, pullMm: 500, rollDeg: 0 };
const point = (id, position) => ({ id, position, support: { kind: "free" } });
const pipe = (id, from, to) => ({ id, from, to, kind: { kind: "pipe", dn: 100 } });
const host = () => ({
  nodes: [point(1, [-1, 0, 0]), point(2, [1, 0, 0])],
  edges: [pipe(1, 1, 2)], obstacles: [],
});
const check = (net, d = basket) => strainerClearance(net, net.edges[0], d);
function crossing(x, z = .6) {
  const net = host();
  net.nodes.push(point(3, [x, -1, z]), point(4, [x, 1, z]));
  net.edges.push(pipe(2, 3, 4));
  return net;
}

test("obstacle checks cover the whole pull and its margin, bounded by the two end planes", () => {
  const net = host();
  net.obstacles.push(
    { id: "A", name: "Wall", min: [.1, -.05, .51], max: [.2, .05, .52], marginM: .026 },
    { id: "B", min: [-.01, -.01, .30], max: [.01, .01, .34] },
    { id: "C", min: [-.01, -.01, .86], max: [.01, .01, .9] },
    { id: "D", min: [.06, .06, .5], max: [.08, .08, .6] },
  );
  const original = structuredClone(net);
  assert.deepEqual(check(net), { conflicts: ["Obstacle Wall"], omissions: [] });
  assert.deepEqual(net, original);
  net.obstacles[0].marginM = .024;
  assert.deepEqual(check(net).conflicts, []);
  net.obstacles[0].marginM = .025;
  assert.deepEqual(check(net).conflicts, ["Obstacle Wall"]);
  net.obstacles[0].marginM = .026;
  assert.deepEqual(check(net, { ...basket, rollDeg: 90 }).conflicts, []);
});

test("Y pull follows the installed orientation and only the declared travel", () => {
  const net = host();
  const y = { ...basket, kind: "y" };
  net.obstacles.push({ id: "tray", min: [.41, -.01, -.43], max: [.43, .01, -.41] });
  assert.deepEqual(check(net, y).conflicts, ["Obstacle tray"]);
  assert.deepEqual(check(net, { ...y, flow: "reverse" }).conflicts, []);
  assert.deepEqual(check(net, { ...y, pullMm: 100 }).conflicts, []);
});

test("pipe checks include catalogue or recorded OD and insulation, without extra gap", () => {
  // DN100 OD 114.3 mm, 30 mm jacket and 75 mm cap radius.
  for (const [x, expected] of [[.16214, ["Pipe E2"]], [.16216, []]]) {
    const net = crossing(x);
    assert.deepEqual(check(net).conflicts, []);
    net.edges[1].kind.insulationThicknessM = .03;
    assert.deepEqual(check(net).conflicts, expected);
    net.stressData = { sections: { 2: { odM: .2, insulationThicknessM: 0 } } };
    assert.deepEqual(check(net).conflicts, ["Pipe E2"]);
  }
  assert.deepEqual(check(crossing(0, .91)).conflicts, []);
});

test("a swept bend can reach the pull even though both straight runs miss it", () => {
  const net = host();
  const radius = .6, d = radius * (1 - Math.SQRT1_2);
  net.nodes.push(point(3, [d - 1, -d, .6]), point(4, [d, -d, .6]), point(5, [d, 1 - d, .6]));
  net.edges.push(pipe(2, 3, 4), pipe(3, 4, 5));
  assert.deepEqual(check(net).conflicts, []);
  net.edges[1].kind.bendRadiusM = radius;
  assert.deepEqual(check(net), { conflicts: ["Pipe E2", "Pipe E3"], omissions: [] });
});

test("screen against installed strainer bodies and caps, excluding their empty pull space", () => {
  for (const [x, expected] of [[.18, ["Strainer E2"]], [.35, ["Strainer E2"]], [.7, []]]) {
    const net = crossing(x);
    net.edges[0].strainer = basket;
    assert.deepEqual(check(net).conflicts, []);
    net.edges[1].strainer = { ...basket, rollDeg: -90 };
    assert.deepEqual(check(net).conflicts, expected);
  }
});

test("unsupported or damaged geometry reports omissions without losing known hits", () => {
  const n = crossing(0);
  n.edges[1].kind.dn = 123;
  n.edges[1].strainer = basket;
  n.nodes[0].support.kind = "anchor";
  n.obstacles.push({ id: "invalid", min: [1, 1, 1], max: [0, 0, 0] },
    { id: "wall", min: [-.2, -.2, .4], max: [.2, .2, .6] });
  const result = check(n);
  assert.deepEqual(result.conflicts, ["Obstacle wall"]);
  assert.match(result.omissions.join(" "), /Unknown OD.*E2/);
  assert.match(result.omissions.join(" "), /Strainer E2/);
  assert.match(result.omissions.join(" "), /support/);
  assert.match(result.omissions.join(" "), /Obstacle invalid/);
  n.edges[1].kind = { kind: "valve", dn: 100 };
  delete n.edges[1].strainer;
  assert.match(check(n).omissions.join(" "), /valve/);
  n.nodes.pop();
  assert.match(check(n).omissions.join(" "), /incomplete/);
  assert.throws(() => check(n, { ...basket, pullMm: 0 }), /positive/);
});
