import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { equipmentColumns, equipmentWorksheet } from "../src/equipment-sheet.ts";

const network = (name = "industrial-station") =>
  normalizeBundle(JSON.parse(readFileSync(new URL("../../docs/examples/" + name + ".json", import.meta.url)))).network;

test("a shared shell must fit all terminals in the final register, regardless of paste order", () => {
  const n = network();
  const original = structuredClone(n);
  const sheet = equipmentWorksheet(n, n.plantEquipment);
  const partial = sheet.paste(new Map(), 0, 4, "3100\t450");
  const invalid = sheet.review(partial);
  assert.equal(invalid.specs, undefined);
  assert.deepEqual([...invalid.failures.keys()], [17, 46]);
  const valid = sheet.review(sheet.paste(partial, 1, 4, "3100\t450"));
  assert.deepEqual(valid.specs, n.plantEquipment.map(row => ({ ...row, lengthM: 3.1, projectionM: 0.45 })));
  assert.deepEqual(valid.placed.get(17).centre, valid.placed.get(46).centre);
  assert.deepEqual(valid.placed.get(46).face, [22.6, 5, 7]);
  assert.deepEqual(valid.confirmLimits, []);
  assert.equal(sheet.review(partial).specs, undefined);
  assert.deepEqual(n, original);
});

test("a projection error at a nozzle outside the pasted range blocks the batch", () => {
  const n = network(), sheet = equipmentWorksheet(n, n.plantEquipment);
  const result = sheet.review(sheet.paste(new Map(), 0, 5, "450"));
  assert.equal(result.specs, undefined);
  assert.match([...result.failures.get(46).values()].join(" "), /50 mm from/);
});

test("reject ragged or clipped pastes and keep the prior draft intact", () => {
  const n = network(), sheet = equipmentWorksheet(n, n.plantEquipment);
  const draft = sheet.paste(new Map(), 0, 1, "Inlet\r\nOutlet\r\n");
  const copy = structuredClone(draft);
  for (const [i, j, text] of [
    [0, 0, "a\tb\nc"], [0, 0, '"name\tquoted"'], [0, 0, "x\u0000x"], [0, 0, ""],
    [1, 0, "one\ntwo"], [0, equipmentColumns.length-1, "1\t"], [0, -1, "x"], [-1, 0, "x"],
  ]) {
    assert.throws(() => sheet.paste(draft, i, j, text));
    assert.deepEqual(draft, copy);
  }
  assert.deepEqual(sheet.review(draft).confirmLimits, [17, 46]);
  assert.throws(() => sheet.review(new Map([[17, ["x"]]])), /invalid worksheet/);
  assert.throws(() => sheet.review(new Map([[999, draft.get(17)]])), /Unknown terminal/);
});

test("no empty row deletes equipment, no invalid field becomes zero or an omitted limit", () => {
  const n = network(), sheet = equipmentWorksheet(n, n.plantEquipment);
  for (const [j, value] of [
    [0, " "], [1, "A".repeat(49)], [2, "tank"], [3, "30"], [4, "3,200"], [5, "50 mm"],
    [6, " "], [6, "x".repeat(161)], [7, "Infinity"], [8, "-1"], [9, "0x10"], [10, "1e999"],
    [11, "1e-999"], [12, "0"], [0, "\t".repeat(12)],
  ]) {
    const result = sheet.review(sheet.paste(new Map(), 0, j, value));
    assert.equal(result.specs, undefined, value);
    assert.ok(result.failures.has(17));
  }
  const cleared = sheet.review(sheet.paste(new Map(), 0, 6, "\t".repeat(6)));
  assert.equal(cleared.specs[0].limits, undefined);
  assert.deepEqual(cleared.specs[1].limits, n.plantEquipment[1].limits);
});

test("empty terminals can be populated together without editing the pipe or changing register order", () => {
  const n = network("cooling-water-p101");
  const sheet = equipmentWorksheet(n, []);
  const inputs = "V-101\tN1\tvessel\t1400\t1400\t350\nHX-201\tN1\texchanger\t900\t3200\t350";
  const { specs } = sheet.review(sheet.paste(new Map(), 0, 0, inputs));
  assert.deepEqual(specs.map(s => [s.nodeId, s.dn]), [[1, 150], [18, 150]]);
  assert.equal(n.plantEquipment, undefined);
  const ordered = equipmentWorksheet(n, [specs[1]]);
  assert.deepEqual(ordered.slots.map(s => s.port.nodeId), [18, 1]);
  assert.deepEqual(ordered.review(ordered.paste(new Map(), 1, 0, inputs.split("\n")[0])).specs, [...specs].reverse());
  const same = structuredClone(specs);
  same[0].projectionM = 0.3501234567891234;
  const precise = equipmentWorksheet(n, same);
  assert.equal(precise.review(precise.paste(new Map(), 0, 0, "V-102")).specs[0].projectionM, same[0].projectionM);
});

test("reject stale or ambiguous connections before exposing editable rows", () => {
  for (const edit of [
    n => n.plantEquipment[0].dn = 100,
    n => n.plantEquipment[1].nodeId = 17,
    n => n.plantEquipment[1].nodeId = 999,
    n => n.plantEquipment[1].unsupported = true,
    n => n.nodes.push(structuredClone(n.nodes[0])),
    n => n.nodes.find(p => p.id === 17).position[0] = NaN,
  ]) {
    const n = network();
    edit(n);
    assert.throws(() => equipmentWorksheet(n, n.plantEquipment), String(edit));
  }
});

test("reorienting a compressor requires review of the original global limits",()=>{
  const n=network("cooling-water-review");
  const row={...n.plantEquipment.find(e=>e.nodeId===18),kind:"compressor",
    compressor:{axisDeg:0,direction:"axial-",stationM:0}, limits:{source:"demo",fx:2}};
  const sheet=equipmentWorksheet(n,[row]);
  const axis=equipmentColumns.indexOf("Axis");
  assert.deepEqual(sheet.review(new Map()).specs,[row]);
  const change=sheet.paste(new Map(),0,axis,"180\t0\taxial+");
  assert.deepEqual(sheet.review(change).confirmLimits,[18]);
  for(const invalid of ["\t0\taxial-","0\t\taxial-","0\t0\t","360\t0\taxial-","0\t0\ttop","0\t5\taxial-"])
    assert.equal(sheet.review(sheet.paste(new Map(),0,axis,invalid)).specs,undefined);
  assert.equal(sheet.review(sheet.paste(new Map(),0,2,"vessel")).specs,undefined);
  const clear=sheet.paste(sheet.paste(new Map(),0,2,"vessel"),0,axis,"\t\t");
  assert.equal(sheet.review(clear).specs[0].compressor,undefined);
});
