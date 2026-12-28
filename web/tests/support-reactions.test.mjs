import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { engine } from "../src/engine.ts";
import { initSync } from "../src/wasm/piping_wasm.js";

const at = (path) => new URL(path, import.meta.url);
initSync({ module: readFileSync(at("../src/wasm/piping_wasm_bg.wasm")) });
assert.equal((await engine.init()).mode, "wasm");

const solved = new Map();
async function solve(name) {
  if (!solved.has(name)) {
    const saved = JSON.parse(readFileSync(at("../../docs/examples/" + name + ".json")));
    const { bundle } = await engine.evaluate(normalizeBundle(saved).network);
    // A plain JSON copy is what a saved project holds.
    solved.set(name, JSON.stringify(bundle));
  }
  return JSON.parse(solved.get(name));
}

const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const zero = (v) => v.every((x) => x === 0);
const supported = (network) => network.nodes.filter((n) => n.support.kind !== "free").map((n) => n.id);
const sets = (bundle) => bundle.evaluation.stress.conditionReactions;

// ---------------------------------------------------------------------------------------
// 1. Engine contract
// ---------------------------------------------------------------------------------------

for (const name of ["pressure-rests", "pressure-contact", "rack-bays", "guide-friction-boundary"]) {
  test(`engine: ${name} reports one complete row per supported node in every condition`, async () => {
    const { network, evaluation } = await solve(name);
    const ids = network.conditions.map((c) => c.id);
    assert.ok(ids.length > 1);
    assert.deepEqual(evaluation.stress.conditionReactions.map((c) => c.conditionId), ids);
    const expected = supported(network).sort((a,b)=>a-b);
    for (const set of evaluation.stress.conditionReactions) {
      assert.deepEqual(set.reactions.map((r) => r.nodeId).sort((a,b)=>a-b), expected, set.conditionId);
      for (const r of set.reactions) {
        for (const key of ["susForceKn", "susMomentKnm", "opeForceKn", "opeMomentKnm"]) {
          assert.ok(vector(r[key]), `${set.conditionId} N${r.nodeId} ${key}`);
        }
        // check.rs sets both held vectors from one `held_differs` flag.
        assert.equal(r.susHeldForceKn === undefined, r.susHeldMomentKnm === undefined);
        if (r.susHeldForceKn) assert.ok(vector(r.susHeldForceKn) && vector(r.susHeldMomentKnm));
      }
    }
    // The summary rows are those of the governing condition.
    const governing = evaluation.stress.conditionReactions.find((c) => c.conditionId === evaluation.stress.governingConditionId);
    assert.deepEqual(evaluation.stress.reactions, governing.reactions);
  });
}

test("engine: an exact zero is a real answer for a lifted rest", async () => {
  const { evaluation } = await solve("pressure-rests");
  const lift = sets({ evaluation }).find((c) => c.conditionId === "HOT_LIFT").reactions.find((r) => r.nodeId === 4);
  assert.ok(zero(lift.opeForceKn) && zero(lift.opeMomentKnm));
  assert.ok(!zero(lift.susForceKn));
});

test("engine: the held state is reported per support and per condition, not for all of them", async () => {
  const boundary = await solve("guide-friction-boundary");
  for (const set of sets(boundary)) {
    const held = set.reactions.filter((r) => r.susHeldForceKn).length;
    assert.ok(held > 0 && held < set.reactions.length, set.conditionId);
  }
  const rests = await solve("pressure-rests");
  const withHeld = sets(rests).filter((c) => c.reactions.some((r) => r.susHeldForceKn)).map((c) => c.conditionId);
  assert.deepEqual(withHeld, ["HOT_LIFT"]);
});

// ---------------------------------------------------------------------------------------
// 2. Controls: none of these is a defect
// ---------------------------------------------------------------------------------------

function review(bundle) {
  const normal = normalizeBundle(bundle);
  return { normal, cases: buildLoadCases(normal, []).cases };
}

test("control: a solved result reopens unchanged and without a hold", async () => {
  for (const name of ["pressure-rests", "guide-friction-boundary", "rack-bays", "cooling-water-p101"]) {
    const fresh = await solve(name);
    const { normal, cases } = review(fresh);
    assert.notEqual(normal.evaluation.evidenceIncomplete, true, name);
    assert.equal(normal.evaluation.designVerdict, fresh.evaluation.designVerdict, name);
    // Through JSON: the normalizer leaves absent held vectors as undefined keys.
    const plain = (v) => JSON.parse(JSON.stringify(v ?? []));
    assert.deepEqual(plain(normal.evaluation.stress.conditionReactions), plain(fresh.evaluation.stress.conditionReactions), name);
    assert.deepEqual(plain(normal.evaluation.stress.reactions), fresh.evaluation.stress.reactions, name);
    for (const lc of cases.filter((c) => c.key.startsWith("ope:") || c.key.startsWith("sus:"))) {
      assert.equal(lc.reactions.length, supported(fresh.network).length, name + " " + lc.key);
      assert.equal(lc.reactionsNA, undefined);
    }
  }
});

test("control: one condition needs no per-condition list", async () => {
  const fresh = await solve("cooling-water-p101");
  assert.equal(fresh.network.conditions.length, 1);
  assert.equal((fresh.evaluation.stress.conditionReactions ?? []).length, 0);
  const { normal, cases } = review(fresh);
  assert.notEqual(normal.evaluation.evidenceIncomplete, true);
  assert.equal(cases.find((c) => c.type === "OPE").reactions.length, supported(fresh.network).length);
});

test("control: a support without a held reading shows its installed reaction in the held case", async () => {
  const fresh = await solve("guide-friction-boundary");
  const { cases } = review(fresh);
  for (const set of sets(fresh)) {
    const held = cases.find((c) => c.key === "susHeld:" + set.conditionId);
    assert.ok(held);
    for (const r of set.reactions) {
      const shown = held.reactions.find((x) => x.nodeId === r.nodeId);
      assert.deepEqual(shown.forceKn, r.susHeldForceKn ?? r.susForceKn);
      assert.deepEqual(shown.momentKnm, r.susHeldMomentKnm ?? r.susMomentKnm);
    }
  }
});

test("control: a condition with no change of support state has no held case", async () => {
  const { cases } = review(await solve("pressure-rests"));
  assert.deepEqual(cases.filter((c) => c.key.startsWith("susHeld:")).map((c) => c.key), ["susHeld:HOT_LIFT"]);
});

// ---------------------------------------------------------------------------------------
// 3. Damaged results: no calculated-looking number from data that is not there
// ---------------------------------------------------------------------------------------

/**
 * Every affected case must withhold its ambiguous table, even if another
 * warning already holds the design.
 */
function assertHeld(bundle, conditionId, label) {
  const { normal, cases } = review(bundle);
  const hold = normal.evaluation.evidenceIncomplete === true && normal.evaluation.designVerdict !== "pass";
  const affected = cases.filter((c) => c.conditionId === conditionId && ["OPE", "SUS"].includes(c.type));
  const withdrawn = affected.length > 0 && affected.every((c) => c.reactions === undefined && !!c.reactionsNA);
  assert.ok(withdrawn, label + ": shown as a normal result");
  if (hold) assert.equal(normal.report, undefined, label + ": printable report kept");
}

const model = "pressure-rests";
const condition = "HOT_LIFT";
const damage = {
  "a row without its operating force": (rows) => { delete rows[0].opeForceKn; },
  "a row without its sustained moment": (rows) => { delete rows[1].susMomentKnm; },
  "a non-finite component saved as null": (rows) => { rows[0].opeForceKn[1] = null; },
  "a two-component force": (rows) => { rows[0].susForceKn.pop(); },
  "a held force without its held moment": (rows) => { delete rows.find((r) => r.susHeldForceKn).susHeldMomentKnm; },
  "a held force with a null component": (rows) => { rows.find((r) => r.susHeldForceKn).susHeldForceKn[2] = null; },
  "a supported node without a row": (rows) => { rows.splice(1, 1); },
  "two rows for one node": (rows) => { rows.push({ ...rows[0], opeForceKn: [9, 9, 9] }); },
  "a row without a node number": (rows) => { delete rows[0].nodeId; },
  "a row for a node that is not in the model": (rows) => { rows[0].nodeId = 987654; },
  "an empty list for a condition with supports": (rows) => { rows.length = 0; },
};

for (const [label, apply] of Object.entries(damage)) {
  test(`damaged: ${label}`, async () => {
    const bundle = await solve(model);
    apply(sets(bundle).find((c) => c.conditionId === condition).reactions);
    assertHeld(bundle, condition, label);
    const {normal, cases} = review(bundle);
    assert.equal(normal.report, undefined);
    assert.ok(cases.find(c => c.key === "ope:COLD_LOW").reactions.length);
    assertHeld(JSON.parse(JSON.stringify(normal)), condition, label);
  });
}

test("damaged: two result sets for one condition", async () => {
  const bundle = await solve(model);
  const list = sets(bundle);
  const first = list.find((c) => c.conditionId === condition);
  const second = JSON.parse(JSON.stringify(first));
  for (const r of second.reactions) r.opeForceKn = [9, 9, 9];
  list.push(second);
  assertHeld(bundle, condition, "duplicate set");
});

test("damaged: a condition without a result set", async () => {
  const bundle = await solve(model);
  const list = sets(bundle);
  list.splice(list.findIndex((c) => c.conditionId === condition), 1);
  assertHeld(bundle, condition, "missing set");
});

test("damaged: a result set for a condition that is not in the model", async () => {
  const bundle = await solve(model);
  sets(bundle).find((c) => c.conditionId === condition).conditionId = "GHOST";
  assertHeld(bundle, condition, "renamed set");
});

test("damaged: the summary rows of one condition, a row without its operating force", async () => {
  const bundle = await solve("cooling-water-p101");
  delete bundle.evaluation.stress.reactions[0].opeForceKn;
  assertHeld(bundle, bundle.network.conditions[0]?.id ?? "DEFAULT", "single condition");
});

test("damaged: the summary rows of the governing condition, with several conditions", async () => {
  // main.ts refreshStopReaction and the 3D tooltip read stress.reactions directly.
  const bundle = await solve(model);
  delete bundle.evaluation.stress.reactions[0].opeForceKn;
  const { normal } = review(bundle);
  assert.ok(normal.evaluation.evidenceIncomplete === true && normal.evaluation.designVerdict !== "pass",
    "governing summary row shown as a normal result");
});

test("reaction coverage is independent of support input and result order", async () => {
  const bundle = await solve(model);
  bundle.network.nodes.reverse();
  for (const c of sets(bundle)) c.reactions.reverse();
  const {normal, cases} = review(bundle);
  assert.notEqual(normal.evaluation.evidenceIncomplete, true);
  const rows = cases.find(c => c.key === "ope:" + condition).reactions;
  for (const r of sets(bundle).find(c => c.conditionId === condition).reactions) {
    const shown = rows.find(x => x.nodeId === r.nodeId);
    assert.deepEqual(shown.forceKn, r.opeForceKn);
    assert.deepEqual(shown.momentKnm, r.opeMomentKnm);
  }
});
