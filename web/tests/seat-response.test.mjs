import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { seatLayout } from "../src/seat-layout.ts";
import { checkBearing, seatResponse } from "../src/seat-response.ts";
import { stationSeatOption } from "../src/station-seats.ts";
import { normalizeBundle } from "../src/types.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const sample = (ext) =>
  readFileSync(new URL("../../docs/examples/industrial-station." + ext, import.meta.url), "utf8");
const net = normalizeBundle(JSON.parse(sample("json"))).network;
const text = stationSeatOption(sample("frame.txt"), sample("seats.txt"));
const settings = { condition: 0, bases: [1], eMPa: 200000, density: 7850 };

test("Mixed steel geometry keeps pump and exchanger loads outside the moving rack", () => {
  const l = seatLayout(net, text + sample("braces.txt"));
  assert.equal(l.seats.length, 20);
  assert.equal(l.bases.length, 47);
  assert.deepEqual(
    l.external.map((s) => s.node),
    [1, 4, 5, 6, 7, 17, 46],
  );
  assert.equal(Object.values(l.frame.elements).length, 137);
  assert.ok(l.seats.every((s) => Math.abs(s.dropM - 0.24) < 1e-9));
  assert.equal(l.seats.find((s) => s.node === 12).kind, "guide");
  for (const line of [
    "support 1 1 fixed3d",
    "member 170 frame 1 2 sectionId=2 rollAngle=30",
    "node 1 5 5 5",
    "load 1 nodal 30 fx=2",
    "material 1 e=200000 nu=0.3",
  ])
    assert.throws(() => seatLayout(net, text + "\n" + line), /Unsupported or duplicate/);
  assert.throws(() => seatLayout(net, text + "\nmember 180 frame 104 105 sectionId=5"), /competing/);
  const moved = structuredClone(net);
  moved.nodes[1].imposedDisplacementM = [0, 0, 0];
  assert.throws(() => seatLayout(moved, text), /Existing/);
  for (const edit of [
    { condition: 3 },
    { bases: [1, 1] },
    { bases: [10000] },
    { density: 0 },
    { eMPa: Infinity },
  ])
    assert.throws(() => seatResponse(net, text, { ...settings, ...edit }), /condition, material/);
});

test("Moving supports checks the contact sign, friction and any unbalanced moment", () => {
  const row = {
    nodeId: 101,
    verticalSeat: { operating: "closed", gapId: 1, operatingOpeningM: 0 },
    gaps: [
      {
        gapId: 1,
        normal: [0, 0, 1],
        frictionCoefficient: 0.2,
        frictionAxes: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        operating: { normalKn: 5, frictionKn: [0.5, -0.5], status: "closed", unsettled: false },
      },
    ],
  };
  const a = [0.5, -0.5, -5, 0, 0, 0];
  assert.equal(checkBearing(row, a).state, "closed");
  for (const i of [0, 1, 2, 3, 4, 5]) {
    const bad = [...a];
    bad[i] += 0.01;
    assert.throws(() => checkBearing(row, bad), /N101/);
  }
  row.gaps[0].frictionCoefficient = 0.1;
  assert.throws(() => checkBearing(row, a), /N101/);
});

test("A single portal can carry one rest of a different piping installation", () => {
  const project = normalizeBundle(
    JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url), "utf8")),
  ).network;
  const snapshot = JSON.stringify(project);
  const n = project.nodes.find((n) => n.support.kind === "rest");
  assert.ok(n);
  const [x, y, z] = n.position;
  const frame = `stabileo-model 1
mode 3d
section 5 shape="H" b=0.24 h=0.24 tw=0.012 tf=0.018
node 11 ${x} ${y - 0.5} ${z - 1.2}
node 12 ${x} ${y + 0.5} ${z - 1.2}
node 13 ${x} ${y - 0.5} ${z - 0.24}
node 14 ${x} ${y + 0.5} ${z - 0.24}
member 101 frame 11 13 sectionId=5
member 102 frame 12 14 sectionId=5
member 103 frame 13 14 sectionId=5`;
  const slender = frame.replace(
    'shape="H" b=0.24 h=0.24 tw=0.012 tf=0.018',
    'shape="I" b=0.14 h=0.16 tw=0.008 tf=0.012',
  );
  assert.throws(
    () => seatResponse(project, slender, { ...settings, bases: [11, 12] }),
    /second-order equilibrium/,
  );
  const r = seatResponse(project, frame, { ...settings, bases: [11, 12] });
  assert.equal(r.seats.length, 1);
  assert.equal(r.seats[0].node, n.id);
  assert.ok(r.replay.motionResidualM <= 1e-9);
  assert.ok(r.replay.forceResidualKn <= 1e-6);
  assert.equal(r.status, "hold");
  assert.equal(JSON.stringify(project), snapshot);
});
