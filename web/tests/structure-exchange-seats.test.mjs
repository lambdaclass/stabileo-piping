import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { prepareExchange } from "../src/structure-exchange.ts";
import { solveCoupled, solveFeedback } from "../src/structure-exchange-coupled.ts";
const read = (p) => readFileSync(new URL(p, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const { network } = normalizeBundle(JSON.parse(read("../../docs/examples/rack-bays.json")));
const text = read("../../docs/examples/rack-bays.stabileo.txt").toString();
const cmd = (request) => {
  const result = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(result.status, "ok", result.message);
  return result.data;
};
async function prepare(code, placementGeometry = code) {
  const sheets = network.conditions.map((_, conditionIndex) =>
    cmd({
      command: "supportLoadSheet",
      network: toWasmNetwork(network),
      conditionIndex,
      sheetOptions: { occasional: [] },
    }),
  );
  const transfers = sheets.map((sheet) =>
    cmd({ command: "exportStabileoLoads", sheet, options: { structuralModel: placementGeometry, toleranceM: 0.16 } }),
  );
  return prepareExchange({
    network,
    model: { text: code },
    sheets,
    exports: transfers,
    cases: network.conditions.flatMap(({ id }) =>
      ["OPE", "SUS"].map((type) => ({ type, key: type.toLowerCase() + ":" + id, conditionId: id })),
    ),
  });
}
const exchange = await prepare(text);
const manual =
  text.replace(/member [56] frame .*\n/g, "") +
  `
node 21 10 -4 1.85
node 22 12.5 -4 1.85
node 23 15 -4 1.85
node 24 15 -1 2.25
member 5 frame 11 21 materialId=1 sectionId=1
member 6 frame 13 24 materialId=1 sectionId=1
member 9 frame 21 22 materialId=1 sectionId=1
member 10 frame 22 23 materialId=1 sectionId=1
member 11 frame 23 12 materialId=1 sectionId=1
member 12 frame 24 14 materialId=1 sectionId=1
`;
test("Three seats on the same member and a rising outlet match an explicitly meshed frame under both conditions", async () => {
  const before = structuredClone(exchange);
  const actual = await solveFeedback(text, exchange, network, 7850, [], true);
  const expected = await solveFeedback(manual, await prepare(manual), network, 7850, [], true);
  assert.deepEqual(exchange, before);
  assert.equal(actual.selfWeight.loads.length, 12);
  assert.ok(Math.abs(expected.selfWeight.totalWeightKN - actual.selfWeight.totalWeightKN) < 1e-10);
  assert.deepEqual(
    actual.stations.map((s) => s.stationM),
    [1, 3.5, 6, 1],
  );
  assert.deepEqual(
    actual.conditions.map((c) => c.conditionId),
    ["HOT", "COLD"],
  );
  for (const [i, c] of actual.conditions.entries())
    for (const key of ["linear", "secondOrder"]) {
      for (const [j, load] of c[key].cases.entries()) {
        const other = expected.conditions[i][key].cases[j];
        assert.equal(load.caseKey, other.caseKey);
        for (const [k, r] of load.connections.entries()) {
          const ref = other.connections[k];
          assert.equal(r.state, ref.state);
          for (const field of ["onPipe", "onRack", "seatMotion", "pipeMotion"])
            r[field].forEach((v, index) => assert.ok(Math.abs(v - ref[field][index]) < 1e-8));
        }
      }
    }
});
test("Offset, point location, ambiguous beam and generated node loads require a valid original placement", async () => {
  await assert.rejects(solveCoupled(text, exchange, network), /explicit rigid offset/);
  const changed = structuredClone(exchange);
  for (const e of changed.entries) e.supports[0].target.aM += 1;
  await assert.rejects(solveCoupled(text, changed, network, undefined, [], true), /placement/);
  const dup = text + "member 15 frame 12 11 materialId=1 sectionId=1\n";
  await assert.rejects(prepare(dup), /ambiguous destination.*members/);
  // A legacy placement could have chosen one of the two beams. Exercise the
  // independent coupling guard by reusing the targets from the original frame.
  const legacy = await prepare(dup, text);
  await assert.rejects(solveCoupled(dup, legacy, network, undefined, [], true), /placement/);
  await assert.rejects(
    solveCoupled(
      text,
      exchange,
      network,
      undefined,
      [{ nodeId: 15, fx: 1, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }],
      true,
    ),
    /existing/,
  );
});
