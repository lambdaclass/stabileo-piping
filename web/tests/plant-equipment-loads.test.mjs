import { lineSchedule, lineGroups } from "../src/line-schedule.ts";
import { buildLineReview } from "../src/line-review.ts";
import { checkPipingClasses, pipingClassRules } from "../src/piping-class.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { PipingEngine } from "../src/engine.ts";
import { nozzleSchedule } from "../src/nozzle-schedule.ts";
import { Units } from "../src/units.ts";
import { equipmentSpec, loadAxes, readLimits } from "../src/plant-equipment.ts";
import { equipmentLoads, equipmentLoadsCsv } from "../src/plant-equipment-loads.ts";
const read = (name) => readFileSync(new URL(name, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const engine = new PipingEngine();
await engine.init();
const json = read("../../docs/examples/cooling-water-review.json").toString();
const { bundle: original } = await engine.importText(json);
const edited = () => {
  const copy = structuredClone(original);
  copy.network.plantEquipment[1].limits = { source: '=example,"demo"', fx: 1, my: 0.8 };
  return copy;
};

test("P-101 vessel and exchanger preserve all signed actions and the existing schedule", () => {
  const rows = equipmentLoads(original);
  const si = new Units("SI");
  const report = nozzleSchedule(
    original,
    si,
    new Map([
      [1, "V-101"],
      [18, "HX-201"],
    ]),
  );
  assert.equal(rows.length, 4);
  for (const row of rows) {
    const ref = report.rows.find((r) => r[0].text === row.port.tag && r[4].text === row.label);
    assert.ok(ref);
    assert.equal(row.note, "");
    assert.deepEqual(row.ratios, {});
    assert.deepEqual(
      ref.slice(6, 12).map((c) => c.text),
      loadAxes.map((k) => si.fmt(k[0] === "f" ? "force" : "moment", row.load[k], 4)),
    );
    const reaction = original.evaluation.stress.reactions.find((r) => r.nodeId === row.port.nodeId);
    assert.ok(reaction);
    const components =
      row.label === "OPE"
        ? [...reaction.opeForceKn, ...reaction.opeMomentKnm]
        : [...reaction.susForceKn, ...reaction.susMomentKnm];
    for (const [i, k] of loadAxes.entries()) assert.equal(row.load[k] + components[i], 0);
  }
  assert.ok(Math.abs(rows[0].load.fz + 0.68175626) < 1e-6);
  assert.ok(Math.abs(rows[2].load.fx - 1.38536823) < 1e-6);
});

test("Only entered components are compared, independently for every simultaneous case", async () => {
  const { network } = JSON.parse(json);
  network.plantEquipment[1].limits = edited().network.plantEquipment[1].limits;
  const { bundle } = await engine.importText(JSON.stringify({ network }));
  const before = structuredClone(bundle);
  const rows = equipmentLoads(bundle);
  assert.deepEqual(bundle.network.plantEquipment[1].limits, network.plantEquipment[1].limits);
  assert.deepEqual(rows[2].exceeded, ["fx"]);
  assert.deepEqual(rows[3].exceeded, []);
  assert.equal(rows[2].ratios.my, Math.abs(rows[2].load.my) / 0.8);
  assert.equal(rows[2].ratios.fz, undefined);
  assert.equal(rows[3].ratios.fx, -rows[3].load.fx);
  const csv = equipmentLoadsCsv(bundle);
  assert.ok(csv.includes(createHash("sha256").update(JSON.stringify(bundle.network)).digest("hex")));
  assert.ok(csv.includes('"\'=example,""demo"""'));
  assert.match(csv, /Over FX · 2\/6/);
  assert.match(csv, /Within entered limits · 2\/6/);
  assert.match(csv, /No limits/);
  assert.equal(csv.trim().split("\r\n").length, 5);
  assert.deepEqual(before, bundle);
  bundle.network.plantEquipment[0].limits = { source: "Test", fz: Math.abs(rows[0].load.fz) };
  assert.deepEqual(equipmentLoads(bundle)[0].exceeded, []);
  bundle.network.plantEquipment[0].limits.fz -= 1e-9;
  assert.deepEqual(equipmentLoads(bundle)[0].exceeded, ["fz"]);
});

test("Unconverged, ambiguous, unsupported, incomplete or invalid results never compare", () => {
  for (const [alter, note] of [
    [
      (b) => {
        b.evaluation.stress.converged = false;
      },
      "Unconverged",
    ],
    [
      (_, s) => {
        s.converged = false;
      },
      "Unconverged",
    ],
    [
      (_, s) => {
        s.initialStiffnessOnly = true;
      },
      "Initial stiffness",
    ],
    [
      (b) => {
        delete b.evaluation.stress.nozzleLoadSets;
      },
      "Unavailable",
    ],
    [
      (b, s) => {
        b.evaluation.stress.nozzleLoadSets.push(s);
      },
      "Unavailable",
    ],
    [
      (_, s) => {
        s.loads.push(...s.loads);
      },
      "Unavailable",
    ],
    [
      (_, s) => {
        s.loads.forEach((l) => (l.load.fx = Infinity));
      },
      "Unavailable",
    ],
    [
      (_, s) => {
        s.loads.forEach((l) => (l.pumpEdgeId = 18));
      },
      "Unavailable",
    ],
    [
      (b) => {
        b.network.conditions.push(b.network.conditions[0]);
      },
      "Unavailable",
    ],
    [
      (b) => {
        b.network.nodes.find((n) => n.id === 18).support = { kind: "free" };
      },
      "Needs anchor or flexible support",
    ],
  ]) {
    const b = edited();
    alter(b, b.evaluation.stress.nozzleLoadSets[0]);
    const row = equipmentLoads(b).find((r) => r.port.nodeId === 18);
    assert.equal(row.note, note);
    assert.deepEqual(row.ratios, {});
    assert.deepEqual(row.exceeded, []);
    assert.doesNotMatch(equipmentLoadsCsv(b), /Within entered limits|Over FX/);
  }
});
test("Held and installed vectors stay separate in two conditions and friction repeats", () => {
  const b = edited(),
    s = b.evaluation.stress.nozzleLoadSets[0];
  b.network.conditions.push({ ...b.network.conditions[0], id: "OPE2" });
  s.splitSupportState = true;
  s.loads = s.loads.flatMap((l) =>
    ["held", "installed"].map((basis) => ({ ...l, basis, load: { ...l.load, fx: basis === "held" ? -2 : 0.75 } })),
  );
  b.evaluation.stress.nozzleLoadSets.push({ ...s, conditionId: "OPE2" }, { ...s, frictionlessRepeat: true });
  const rows = equipmentLoads(b).filter((r) => r.port.nodeId === 18);
  assert.equal(rows.length, 12);
  assert.equal(rows.filter((r) => r.exceeded.length).length, 6);
  assert.equal(rows.filter((r) => r.friction === "μ = 0").length, 4);
  assert.equal(rows.filter((r) => r.condition === "OPE2").length, 4);
  for (const row of rows) assert.equal(row.ratios.fx, row.label.endsWith("held") ? 2 : 0.75);
});
test("Limits require a source and at least one valid positive global component", () => {
  const spec = original.network.plantEquipment[1];
  for (const limits of [
    null,
    {},
    { source: "s" },
    { source: "", fx: 1 },
    { source: "s", axial: 1 },
    { source: "s", fx: 1, fz: -1 },
    { source: "s", fx: NaN },
    { source: "s", my: 0 },
    { source: "s", mz: Infinity },
  ])
    assert.throws(() => equipmentSpec({ ...spec, limits }));
  assert.deepEqual(readLimits({ source: " Test ", mx: 5 }), { source: "Test", mx: 5 });
});
test("Two nozzles on one exchanger keep separate loads, limits and export rows by node", () => {
  const b = structuredClone(original);
  const before = equipmentLoads(b);
  const node = (id) => b.network.nodes.find((n) => n.id === id);
  const hx = b.network.plantEquipment.find((e) => e.nodeId === 18);
  // Reposition N1 as the opposed terminal. The solved actions are reused as data only.
  const [x, y, z] = node(18).position;
  const span = 2 * hx.projectionM + hx.lengthM + hx.diameterM / 2;
  node(1).position = [x + span, y, z];
  node(2).position = [x + span + 2, y, z];
  b.network.plantEquipment = [
    { ...hx, nozzle: "N1", limits: { source: "Inlet", fx: 1 } },
    { ...hx, nodeId: 1, nozzle: "N2", limits: { source: "Outlet", fz: 0.5 } },
  ];
  const rows = equipmentLoads(b);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    const ref = before.find((r) => r.port.nodeId === row.port.nodeId && r.label === row.label);
    assert.deepEqual(row.load, ref.load);
    assert.deepEqual(Object.keys(row.ratios), [row.port.nodeId === 18 ? "fx" : "fz"]);
  }
  assert.deepEqual(rows.map((r) => [r.port.tag, r.port.nozzle, r.port.nodeId]), [
    ["HX-201", "N1", 18],
    ["HX-201", "N1", 18],
    ["HX-201", "N2", 1],
    ["HX-201", "N2", 1],
  ]);
  const csv = equipmentLoadsCsv(b);
  assert.equal(csv.match(/^HX-201,N1,N18,/gm).length, 2);
  assert.equal(csv.match(/^HX-201,N2,N1,/gm).length, 2);
  assert.equal(csv.match(/,Outlet,/g).length, 2);
});

test("a compressor compares only explicitly entered plant components",()=>{
  const bundle=edited(), {network}=bundle;
  const port=network.plantEquipment.find(row=>row.nodeId===18);
  const before=equipmentLoads(bundle).filter(r=>r.port.nodeId===18);
  network.plantEquipment=[{...port,kind:"compressor",compressor:{axisDeg:0,direction:"axial-",stationM:0}}];
  const rows=equipmentLoads(bundle);
  assert.ok(rows.length>0 && rows.every(r=>r.load));
  assert.deepEqual(rows.map(r=>r.load),before.map(r=>r.load));
  assert.match(equipmentLoadsCsv(bundle),/Machine axes and interaction unchecked/);
});

test("an ignored bend holds every nozzle, keeps component exceedances and never invents missing loads", async () => {
  const { network } = JSON.parse(json);
  network.plantEquipment[1].limits = edited().network.plantEquipment[1].limits;
  // N4 is a rest, remote from both vessel terminals and the pump.
  network.edges.find(e => e.id === 3).kind.bend_radius_m = 0.229;
  const { bundle } = await engine.importText(JSON.stringify({ network }));
  assert.deepEqual(bundle.evaluation.stress.ignoredBendNodes, [4]);
  const rows = equipmentLoads(bundle);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(r => r.ratios), equipmentLoads(edited()).map(r => r.ratios));
  assert.deepEqual(rows[2].exceeded, ["fx"]);
  for (const row of rows) assert.match(row.note, /ignored bend radii at N4/i);
  const csv = equipmentLoadsCsv(bundle);
  assert.match(csv, /Over FX · 2\/6 · Ignored bend radii at N4/);
  assert.match(csv, /Incomplete · 2\/6 · Ignored bend radii at N4/);
  assert.doesNotMatch(csv, /Within entered limits/);

  const net = bundle.network;
  const line = lineGroups(lineSchedule(net, () => undefined))
    .find(g => g.schedule.rows.some(r => r.id === rows[2].port.edgeId)).schedule;
  const classes = new Map(checkPipingClasses(net, pipingClassRules(net.pipingClasses), undefined,
    () => undefined).map(c => [c.id, c]));
  const info = {project: net.name, title:"Nozzle review", warningCount:1, networkSha256:"a".repeat(64)};
  const html = buildLineReview(net, line, [], info, false, classes, [], rows, []);
  assert.match(html, /Over FX · 2\/6 · Ignored bend radii at N4/);
  assert.match(html, /Incomplete · 2\/6 · Ignored bend radii at N4/);
  assert.doesNotMatch(html, /Within entered limits/);

  const report = b => nozzleSchedule(b, new Units("SI"), new Map([[1, "V-101"], [18, "HX-201"]]));
  const schedule = report(bundle);
  const control = report(original);
  assert.equal(schedule.columns.at(-1), "Review");
  assert.equal(schedule.rows.length, 8);
  for (const [i, row] of schedule.rows.entries()) {
    assert.deepEqual(row.slice(0, 12), control.rows[i].slice(0, 12));
    assert.match(row.at(-1).text, /ignored bend radii at N4/i);
  }
  delete bundle.evaluation.stress.nozzleLoadSets;
  for (const row of report(bundle).rows) {
    assert.ok(row.slice(6, 12).every(cell => cell.text === "—"));
    assert.match(row.at(-1).text, /Unavailable.*N4/);
  }
  assert.doesNotMatch(equipmentLoadsCsv(bundle), /Within entered limits|Over FX/);
});
