import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strainerDeclaration, strainerFrame } from "../src/strainer.ts";
import { normalizeBundle } from "../src/types.ts";

const y = { kind: "y", flow: "forward", lengthMm: 450, bodyDiaMm: 250, branchDiaMm: 150,
  projectionMm: 350, pullMm: 500, rollDeg: 0 };
const basket = { ...y, kind: "basket" };
const pipe = (id, from, to) => ({ id, from, to, kind: { kind: "pipe", dn: 150 } });
const point = (id, position) => ({ id, position, support: { kind: "free" } });
const line = (end = [1, 0, 0]) => ({
  nodes: [point(1, [0, 0, 0]), point(2, end)], edges: [pipe(1, 1, 2)],
});
const frame = (net, d = y) => strainerFrame(net, net.edges[0], d);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + " != " + b);
const vector = (a, b) => b.forEach((n, i) => close(a[i], n));

test("declarations normalize roll and reject missing, extra and invalid fields", () => {
  assert.deepEqual(strainerDeclaration({ ...y, rollDeg: -450 }), { ...y, rollDeg: -90 });
  assert.deepEqual(strainerDeclaration({ ...basket, rollDeg: 360 }), basket);
  for (const bad of [null, [], {}, { ...y, extra: 1 }, { ...y, flow: "auto" }, { ...y, kind: "screen" },
    { ...y, rollDeg: Infinity }, { ...y, rollDeg: "0" }]) assert.throws(() => strainerDeclaration(bad));
  for (const key of Object.keys(y)) {
    const missing = { ...y };
    delete missing[key];
    assert.throws(() => strainerDeclaration(missing));
    if (!key.endsWith("Mm")) continue;
    for (const n of ["100", null, 0, -1, NaN, Infinity, Number.MAX_VALUE])
      assert.throws(() => strainerDeclaration({ ...y, [key]: n }));
  }
  assert.throws(() => strainerDeclaration({ ...y, branchDiaMm: 251 }), /diameter/);
  // The cap centre clears the shell in both cases. Only the second rim clears it.
  assert.throws(() => strainerDeclaration({ ...y, projectionMm: 250 }), /cap/);
  assert.doesNotThrow(() => strainerDeclaration({ ...y, projectionMm: 252 }));
  assert.throws(() => strainerDeclaration({ ...basket, projectionMm: 124 }), /cap/);
});

test("P-101 suction accepts a proposed Y without modifying the model or inventing hydraulic losses", () => {
  const file = new URL("../../docs/examples/cooling-water-straight.json", import.meta.url);
  const net = normalizeBundle(JSON.parse(readFileSync(file, "utf8"))).network;
  const before = structuredClone(net);
  const run = net.edges.find(e => e.id === 1);
  const f = strainerFrame(net, run, y);
  const s = Math.SQRT1_2;
  vector(f.center, [1.275, 0, 1.1]);
  vector(f.inlet, [1.05, 0, 1.1]);
  vector(f.outlet, [1.5, 0, 1.1]);
  vector(f.axis, [1, 0, 0]);
  vector(f.branch, [s, 0, -s]);
  vector(f.cap, [1.275 + .35 * s, 0, 1.1 - .35 * s]);
  vector(f.tip, [1.275 + .85 * s, 0, 1.1 - .85 * s]);
  const reverse = strainerFrame(net, run, { ...y, flow: "reverse" });
  vector(reverse.inlet, f.outlet);
  vector(reverse.outlet, f.inlet);
  vector(reverse.branch, [-s, 0, -s]);
  assert.deepEqual(net, before);
});

test("roll follows the declared flow on horizontal, sloped and vertical runs", () => {
  vector(frame(line(), basket).cap, [.5, 0, .35]);
  vector(frame(line(), { ...basket, rollDeg: 90 }).tip, [.5, -.85, 0]);
  vector(frame(line(), { ...basket, flow: "reverse", rollDeg: 90 }).tip, [.5, .85, 0]);
  vector(frame(line(), { ...y, rollDeg: 90 }).branch, [Math.SQRT1_2, Math.SQRT1_2, 0]);
  vector(frame(line([0, 0, 2]), basket).branch, [0, 1, 0]);
  vector(frame(line([0, 0, -2]), { ...basket, rollDeg: 90 }).branch, [1, 0, 0]);
  for (const spec of [y, basket]) {
    const f = frame(line([1, -2, 3]), { ...spec, rollDeg: -31 });
    close(Math.hypot(...f.axis), 1);
    close(Math.hypot(...f.branch), 1);
    close(f.axis.reduce((v, n, i) => v + n * f.branch[i], 0), spec.kind === "y" ? Math.SQRT1_2 : 0);
    close(Math.hypot(...f.tip.map((n, i) => n - f.cap[i])), .5);
  }
});

test("both bend tangencies constrain the installed cap but not the pull beyond it", () => {
  const n = line();
  n.edges[0].kind.bendRadiusM = .2;
  n.nodes.push(point(3, [1, 1, 0]));
  n.edges.push(pipe(2, 2, 3));
  // 300 mm available downstream. Body ends at 225 mm and cap rim at 300.52 mm.
  assert.throws(() => frame(n), /does not fit/);
  const reverse = { ...y, flow: "reverse" };
  assert.doesNotThrow(() => frame(n, reverse));
  assert.doesNotThrow(() => frame(n, { ...y, projectionMm: 349, pullMm: 2000 }));
  assert.doesNotThrow(() => frame(n, { ...basket, lengthMm: 600 }));
  assert.throws(() => frame(n, { ...basket, lengthMm: 601 }), /does not fit/);
  n.nodes.push(point(4, [0, 1, 0]));
  const incoming = pipe(3, 4, 1);
  incoming.kind.bendRadiusM = .2;
  n.edges.push(incoming);
  assert.throws(() => frame(n, reverse), /does not fit/);
  assert.doesNotThrow(() => frame(n, basket));
  assert.throws(() => frame(line([.44, 0, 0]), basket), /does not fit/);
});

test("ambiguous, occupied and undersized runs cannot accept a declaration", () => {
  for (const mutate of [
    n => n.edges.push(structuredClone(n.edges[0])), n => n.nodes.push(structuredClone(n.nodes[0])),
    n => n.nodes.pop(), n => n.nodes[1].position.fill(0), n => n.nodes[0].position[0] = NaN,
    n => n.edges[0].kind.kind = "valve", n => n.edges[0].kind.dn = 123,
    n => n.edges[0].kind.dn = 250, n => n.edges[0].kind.insulationThicknessM = .05,
    n => n.edges[0].hydraulicData = { fittings: [{ kind: "gateValve" }] },
    n => n.stressData = { inlineComponents: { 1: { kind: "flange", massKg: 2 } } },
    n => n.stressData = { sections: { 1: { bendArc: { radiusM: 1 } } } },
    n => n.stressData = { ciiReducerMidpoints: [2] },
  ]) {
    const net = line();
    mutate(net);
    assert.throws(() => frame(net));
  }
  const n = line();
  assert.throws(() => strainerFrame(n, pipe(1, 2, 1), y));
  n.edges[0].kind.insulationThicknessM = .04;
  n.edges[0].kind.minorLossK = 2;
  assert.doesNotThrow(() => frame(n));
});
