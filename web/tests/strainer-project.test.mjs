import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calculatedFile, recordMismatch } from "../src/calculation-record.ts";
import { PipingEngine, toProjectNetwork, toWasmNetwork } from "../src/engine.ts";
import { ModelHistory, parseAutosave, snapshotNetwork } from "../src/history.ts";
import { collectIssues, issueTarget } from "../src/issues.ts";
import { restoreLineSpecs } from "../src/line-spec.ts";
import { editPipe, pipeCells } from "../src/pipe-sheet.ts";
import { studyPipes } from "../src/pipe-study.ts";
import { stageTaps, tapSites } from "../src/pipe-taps.ts";
import { calculationNetwork } from "../src/pump-declaration.ts";
import { normalizeBundle } from "../src/types.ts";
import { initSync } from "../src/wasm/piping_wasm.js";

const raw = readFileSync(new URL("../../docs/examples/cooling-water-straight.json", import.meta.url), "utf8");
const y = { kind: "y", flow: "forward", lengthMm: 450, bodyDiaMm: 250, branchDiaMm: 150,
  projectionMm: 350, pullMm: 500, rollDeg: 0 };
const basket = { ...y, kind: "basket", flow: "reverse", rollDeg: -30 };
const line = { number: "CW-01", service: "Cooling water", pipingClass: "" };
const run = net => net.edges.find(e => e.id === 1);
function example(withLine = false) {
  const net = normalizeBundle(JSON.parse(raw)).network;
  if (withLine) run(net).lineSpec = { ...line };
  return net;
}

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const engine = new PipingEngine();
await engine.init();
assert.equal(engine.mode, "wasm");

test("a strainer changes the project only, leaving the full calculation payload intact", () => {
  const n = example(true);
  const baseline = toWasmNetwork(n);
  run(n).strainer = { ...y };
  const before = structuredClone(n);
  const project = toProjectNetwork(n);
  assert.deepEqual(run(project).strainer, y);
  assert.deepEqual(run(project).lineSpec, line);
  assert.deepEqual(toWasmNetwork(n), baseline);
  assert.deepEqual(calculationNetwork(project), baseline);
  assert.ok(!Object.hasOwn(run(toWasmNetwork(n)), "strainer"));
  assert.deepEqual(n, before);
});

test("restoration follows the directed pipe identity across reordering and rejects ambiguous or changed runs", () => {
  const source = example(true);
  run(source).strainer = { ...y };
  const target = example();
  target.edges.reverse();
  restoreLineSpecs(source, target);
  assert.deepEqual(target.edges.filter(e => e.strainer).map(e => e.id), [1]);
  assert.deepEqual(run(target).strainer, y);
  assert.notEqual(run(target).strainer, run(source).strainer);
  assert.deepEqual(run(target).lineSpec, line);
  for (const change of [
    n => run(n).id = 91, n => run(n).from = 2, n => run(n).to = 2,
    n => Object.assign(run(n), { from: 8, to: 1 }),
    n => run(n).kind.dn = 125, n => run(n).kind.kind = "valve",
    n => n.edges.push(structuredClone(run(n))),
  ]) {
    const changed = example();
    change(changed);
    assert.throws(() => restoreLineSpecs(source, changed), /strainer|duplicate/i);
    assert.ok(!changed.edges.some(e => e.strainer));
  }
  source.edges.push(structuredClone(run(source)));
  assert.throws(() => restoreLineSpecs(source, example()), /duplicate/i);
});

test("a newly installed strainer also blocks stale tie-in choices while other pipes remain editable", () => {
  const net = example();
  const stale = tapSites(net);
  assert.ok(stale.has(1));
  run(net).strainer = { ...y };
  const before = structuredClone(net);
  const sites = tapSites(net);
  assert.ok(!sites.has(1));
  assert.throws(() => stageTaps(net, stale, [{ edge: 1, at: stale.get(1).middle }]), /tie-in/);
  const changed = stageTaps(net, sites, [{ edge: 6, at: sites.get(6).middle }]).net;
  assert.equal(changed.edges.length, net.edges.length + 1);
  assert.deepEqual(changed.edges.filter(e => e.strainer), [run(net)]);
  assert.deepEqual(net, before);
});

test("public P-101 import and live recalculation preserve a declared strainer through project and preview formats", async () => {
  const n = example(true);
  const baseline = (await engine.evaluate(n)).bundle;
  run(n).strainer = { ...y };
  const solved = (await engine.evaluate(n)).bundle;
  assert.deepEqual(run(solved.network).strainer, y);
  assert.deepEqual(solved.evaluation.hydraulics.edges, baseline.evaluation.hydraulics.edges);
  assert.equal(solved.evaluation.stress.maxRatio, baseline.evaluation.stress.maxRatio);
  const network = toProjectNetwork(solved.network);
  const saved = await calculatedFile({ ...solved, network });
  const expected = snapshotNetwork(solved.network);
  for (const doc of [network, { network }, { status: "ok", data: { network } }, solved, JSON.parse(saved)]) {
    const imported = await engine.importText(JSON.stringify(doc));
    assert.equal(snapshotNetwork(imported.bundle.network), expected);
  }
  const preview = new PipingEngine();
  assert.equal(snapshotNetwork((await preview.importText(saved)).bundle.network), expected);
  const changed = JSON.parse(saved);
  run(changed.network).strainer.pullMm += 1;
  await assert.rejects(preview.importText(JSON.stringify(changed)), { message: recordMismatch });
});

test("invalid declarations and non-pipe locations cannot be silently discarded on live import", async () => {
  const doc = JSON.parse(raw);
  run(doc.network).strainer = { ...y, branchDiaMm: 0 };
  await assert.rejects(engine.importText(JSON.stringify(doc)), /strainer/i);
  delete run(doc.network).strainer;
  doc.network.edges.find(e => e.kind.kind === "pump").strainer = y;
  assert.throws(() => normalizeBundle(doc), /strainer/i);
  await assert.rejects(engine.importText(JSON.stringify(doc)), /strainer/i);
});

test("sizing is locked and later fit problems retain an editable declaration with a targeted warning", async () => {
  const n = example();
  const host = run(n);
  host.strainer = { ...y };
  const cells = pipeCells(host);
  cells[1] = "125";
  assert.throws(() => editPipe(host, cells, n, () => 1), /strainer/i);
  assert.throws(() => studyPipes(n, [host.id]), /strainer/i);
  assert.deepEqual(studyPipes(n, [6]).map(e => e.id), [6]);

  const warning = bundle => collectIssues(bundle).find(i => i.source === "Strainer" && i.edgeId === 1);
  const valid = (await engine.evaluate(n)).bundle;
  assert.doesNotMatch(warning(valid).message, /hidden/i);
  host.kind.insulationThicknessM = .1;
  const insulated = (await engine.evaluate(n)).bundle;
  assert.deepEqual(run(insulated.network).strainer, y);
  const issue = warning(insulated);
  assert.match(issue.message, /hidden.*insulation/i);
  assert.deepEqual(issueTarget(issue, insulated.network), { kind: "edge", id: 1 });
});

for (const withLine of [false, true]) {
  test("reload and undo reproduce exact strainer snapshots " + (withLine ? "with" : "without") + " a line specification", async () => {
    const n = example(withLine);
    const solve = async input => (await engine.evaluateStored(input)).bundle.network;
    const history = new ModelHistory();
    history.reset(snapshotNetwork(await solve(n)), {});
    for (const spec of [y, basket, undefined]) {
      if (spec) run(n).strainer = { ...spec };
      else delete run(n).strainer;
      const result = await solve(n);
      assert.deepEqual(run(result).strainer, spec);
      assert.deepEqual(run(result).lineSpec, withLine ? line : undefined);
      assert.ok(history.record(snapshotNetwork(result), spec?.kind ?? "Remove strainer", {}));
    }
    const current = history.undo().entry;
    const saved = parseAutosave(JSON.stringify({ network: JSON.parse(current.snapshot), ...history.serialize() }));
    const accepted = snapshotNetwork(await solve(saved.network));
    const restored = new ModelHistory();
    restored.reset(accepted, {});
    assert.ok(restored.restore(saved));
    assert.deepEqual(restored.journal, history.journal);
    assert.equal(restored.record(accepted, "Solve again", {}), false);
    assert.equal(restored.redoLabel, "Remove strainer");
    for (const direction of [-1, -1, 1, 1, 1]) {
      const target = restored.adjacent(direction);
      const result = await solve(JSON.parse(target.snapshot));
      assert.equal(snapshotNetwork(result), target.snapshot);
      if (direction < 0) restored.undo();
      else restored.redo();
    }
    assert.equal(restored.current.revision, 4);
    assert.equal(run(JSON.parse(restored.current.snapshot)).strainer, undefined);
  });
}
