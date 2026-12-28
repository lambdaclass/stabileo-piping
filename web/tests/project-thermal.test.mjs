import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, import_text_and_solve_json } from "../src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../src/engine.ts";
import { normalizeBundle } from "../src/types.ts";
import { projectThermal } from "../src/project-thermal.ts";

const options = (o) => ({ stepsPerLeg: 4, cycles: 2, conditionIndex: 0, ...o });
const text = (file) => readFileSync(new URL("../../docs/examples/" + file, import.meta.url), "utf8");
const model = (file) => normalizeBundle(JSON.parse(text(file))).network;

test("Calling before WASM initialization names the cause", () => {
  assert.throws(() => projectThermal(model("rack-coupling.json"), options()), /initialize the WASM module/);
  initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
});

function imported(content) {
  const reply = JSON.parse(import_text_and_solve_json(content));
  assert.notEqual(reply.status, "error", reply.message);
  return normalizeBundle(reply.data.bundle ?? reply.data).network;
}

/** Every reported state must be the engine's, and every event must follow from the states. */
function verify(network, o) {
  const before = structuredClone(network);
  const r = projectThermal(network, o);
  assert.deepEqual(network, before);
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const raw = plain(
    JSON.parse(
      execute_command_json(
        JSON.stringify({
          command: "reviewLoadPath",
          network: toWasmNetwork(network),
          conditionId: r.condition.id,
          stepsPerLeg: o.stepsPerLeg,
          cycles: o.cycles,
        }),
      ),
    ).data,
  );
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.equal(r.steps.length, 2 * o.stepsPerLeg * o.cycles + 1);
  assert.deepEqual(plain(r), r);
  for (const w of raw.warnings) assert.ok(r.warnings.includes(w));
  assert.ok(r.limitations.some((l) => l.includes("Contact forces are not reported")));
  const open = new Set(r.initiallyOpenGapIds);
  raw.steps.forEach((s, i) => {
    assert.equal(r.steps[i].maxTravelM, s.maxShiftM);
    for (const e of r.events.filter((e) => e.stepIndex === i)) {
      assert.equal(open.has(e.gapId), e.event === "reseat");
      if (e.event === "lift") open.add(e.gapId);
      else open.delete(e.gapId);
    }
    s.contacts.forEach((c, j) => {
      const mine = r.steps[i].contacts[j];
      assert.equal(mine.state, !c.closed ? "open" : c.sliding ? "slide" : "stick");
      assert.equal(mine.openingM, c.openingM);
      assert.equal(mine.normalTravelM, c.relativeM);
      assert.equal(open.has(c.gapId), !c.closed);
    });
  });
  return r;
}

test("Public stations keep contacts, lift, reseat and slip memory", () => {
  for (const [file, contacts] of [
    ["industrial-station.json", 24],
    ["twin-pump-station.json", 13],
    ["twin-pump-station-table5.json", 15],
  ]) {
    const r = verify(model(file), options({ cycles: 1 }));
    assert.equal(r.contacts.length, contacts, file);
    assert.ok(r.events.length && r.steps.some((s) => s.slidingContacts > 0), file);
    assert.ok(
      r.memory.coldReturns[0].residualTravelM > 1e-6,
      file + " must not return exactly after sliding",
    );
    assert.ok(r.memory.pathDependent.length, file);
  }
});

test("Rack lines lift and reseat in each cycle", () => {
  for (const file of [
    "rack-coupling.json",
    "rack-friction.json",
    "rack-near-lift.json",
    "rack-cyclic.json",
  ]) {
    const r = verify(model(file), options());
    for (const cycle of [1, 2])
      for (const event of ["lift", "reseat"])
        assert.ok(
          r.events.some((e) => e.cycle === cycle && e.event === event),
          file,
        );
  }
});

test("Legs, cycles and factors follow the path", () => {
  const r = verify(model("rack-coupling.json"), options({ stepsPerLeg: 2 }));
  assert.deepEqual(
    r.steps.map((s) => [s.cycle, s.leg[0], s.factor]),
    [
      [0, "i", 0],
      [1, "h", 0.5],
      [1, "h", 1],
      [1, "c", 0.5],
      [1, "c", 0],
      [2, "h", 0.5],
      [2, "h", 1],
      [2, "c", 0.5],
      [2, "c", 0],
    ],
  );
});

test("A PCF import runs once its condition has a temperature", () => {
  const network = imported(`ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE THERMAL-TEST
PIPE
    END-POINT 0 0 0 100
    END-POINT 4000 0 0 100
PIPE
    END-POINT 4000 0 0 100
    END-POINT 8000 0 0 100
SUPPORT
    CO-ORDS 4000 0 0
    SKEY HGR
SUPPORT
    CO-ORDS 8000 0 0
    SKEY HGR
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
`);
  assert.throws(
    () => projectThermal(network, options()),
    /no temperature change.*Set its operating temperature/,
  );
  network.conditions[0].temperatureC = 120;
  const r = verify(network, options());
  assert.equal(r.contacts.length, 2);
  assert.ok(r.steps[4].slidingContacts > 0);
  assert.ok(r.memory.coldReturns[0].residualTravelM > 0);
});

test("A public PCF without enough restraint is refused with advice", () => {
  const reply = JSON.parse(import_text_and_solve_json(text("branch-conditioning.pcf")));
  const network = normalizeBundle(reply.data.bundle ?? reply.data).network;
  network.conditions[0].temperatureC = 120;
  assert.throws(() => projectThermal(network, options()), /was not solved.*mechanism.*Review the supports/s);
});

test("Tee comparison model and a line without contacts are valid histories", () => {
  assert.ok(verify(model("tee-comparison.json"), options()).events.length);
  const r = verify(model("cooling-water-straight.json"), options());
  assert.equal(r.contacts.length, 0);
  assert.ok(r.warnings.some((w) => w.includes("no contact supports")));
});

test("The selected condition is solved", () => {
  const network = model("pressure-guide.json");
  network.conditions[1].temperatureC = 90;
  assert.throws(() => projectThermal(network, options()), /no temperature change/);
  assert.equal(verify(network, options({ conditionIndex: 1 })).condition.id, network.conditions[1].id);
});

test("Unsupported input gets an actionable error", () => {
  const base = model("rack-coupling.json");
  const fails = (edit, pattern, o = {}) => {
    const network = structuredClone(base);
    edit(network);
    assert.throws(() => projectThermal(network, options(o)), pattern);
  };
  const same = () => {};
  for (const stepsPerLeg of [0, 33, 1.5, NaN]) fails(same, /1 to 32 whole steps/, { stepsPerLeg });
  for (const cycles of [0, 5]) fails(same, /1 to 4 whole cycles/, { cycles });
  for (const conditionIndex of [-1, 1, 0.5])
    fails(same, /condition index .* does not exist/, { conditionIndex });
  fails((n) => (n.conditions = []), /no operating condition/);
  fails((n) => (n.edges = []), /no piping/);
  fails((n) => n.conditions.push({ ...n.conditions[0] }), /is repeated/);
  fails((n) => (n.nodes[0].position[0] = NaN), /non-finite/);
  fails((n) => (n.conditions[0].temperatureC = Infinity), /must be finite/);
});

test("Prescribed movements are named in the warnings", () => {
  const network = model("rack-coupling.json");
  const anchor = network.nodes.find((n) => n.support.kind === "anchor");
  network.stressData.cases = {};
  anchor.imposedDisplacementM = [0, 0, 0.002];
  const r = verify(network, options());
  assert.ok(r.warnings.some((w) => w.startsWith("Prescribed movements at N" + anchor.id)));
});
