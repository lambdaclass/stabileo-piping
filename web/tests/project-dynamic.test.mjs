import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, import_text_and_solve_with_options_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { seismicBases } from "../src/seismic-bases.ts";
import { projectDynamic, stationDynamic } from "../src/station-dynamic.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const example = (name) => readFileSync(new URL("../../docs/examples/" + name, import.meta.url), "utf8");
const network = (name) => normalizeBundle(JSON.parse(example(name))).network;
function pcf(text) {
  const reply = JSON.parse(import_text_and_solve_with_options_json(text, "{}"));
  return normalizeBundle(reply.data ?? reply.details).network;
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, what + ": " + a + " vs " + b);
const G = 9.80665;

const HEAD =
  "ISOGEN-FILES ISOGEN.FLS\nUNITS-BORE MM\nUNITS-CO-ORDS MM\nUNITS-WEIGHT KG\nPIPELINE-REFERENCE PD-1\n";
const pipe = (a, b) => `PIPE\n    END-POINT ${a} 100\n    END-POINT ${b} 100\n`;
const support = (at, name) => `SUPPORT\n    CO-ORDS ${at}\n    NAME ${name}\n`;
const CANTILEVER = HEAD + pipe("0 0 1000", "4000 0 1000") + support("0 0 1000", "ANCHOR");
const LINE =
  HEAD +
  pipe("0 0 1000", "5000 0 1000") +
  pipe("5000 0 1000", "9000 0 1000") +
  pipe("9000 0 1000", "9000 4000 1000") +
  support("0 0 1000", "ANCHOR") +
  support("5000 0 1000", "REST") +
  support("9000 4000 1000", "ANCHOR");

/** Statements that hold for every accepted network. */
function consistent(r) {
  assert.deepEqual([r.format, r.status, r.verdict, r.synthetic], ["project-dynamic/1", "hold", null, true]);
  assert.deepEqual(
    r.cases.map((c) => c.axis),
    ["X", "Y"],
  );
  assert.deepEqual(r.modal.targetAxes, ["X", "Y"]);
  const spectra = r.cases.flatMap((c) => [c.modalDiagnostics.coarse, c.modalDiagnostics.fine]);
  for (const record of [r.modal.modalDiagnostics, ...spectra]) {
    assert.ok(Number.isSafeInteger(record.nullModeCount));
    assert.equal(typeof record.finiteSpectrumReported, "boolean");
    assert.ok(Array.isArray(record.solver));
  }
  const { coarse, fine, mass } = r.modal.modeCounts;
  assert.ok(coarse <= fine && fine <= mass && mass === r.modal.modes.length);
  assert.ok(r.modal.modes[coarse - 1].hz > r.demand.rigidHz);
  const share = (r.modal.totalMassKg * G * 0.1) / 1000;
  for (const [i, c] of r.cases.entries()) {
    assert.ok(c.checks.converged);
    near(
      c.supports.reduce((s, x) => s + x.static[i], 0),
      share,
      1e-4,
      "static " + c.axis,
    );
    for (const s of c.supports)
      s.amplitude.forEach((v, k) => near(v, Math.hypot(s.oscillatory[k], s.static[k]), 1e-9, "N" + s.node));
  }
}

test("a PCF cantilever gives the beam frequency, mass and base shear", () => {
  const net = pcf(CANTILEVER);
  const r = projectDynamic(net, { conditionIndex: 0 });
  consistent(r);
  const od = 0.1143,
    id = od - 2 * 0.00602,
    L = 4,
    m = net.materials[net.edges[0].material];
  const perM = (Math.PI / 4) * ((od ** 2 - id ** 2) * m.densityKgM3 + id ** 2 * net.fluid.densityKgM3);
  near(r.modal.totalMassKg, perM * L, 1e-3 * perM * L, "mass");
  const EI = m.eAmbientMpa * 1e6 * (Math.PI / 64) * (od ** 4 - id ** 4);
  const f = (3.51602 / (2 * Math.PI)) * Math.sqrt(EI / (perM * L ** 4));
  near(r.modal.fundamentalHz, f, 0.01 * f, "first mode");
  const y = r.cases[1];
  near(y.supports[0].static[5], (perM * L * G * 0.1 * L) / 2000, 1e-3, "root moment");
  assert.ok(y.baseShearKn.ratio > 1);
  near(r.cases[0].baseShearKn.ratio, 1, 1e-6, "axial direction is rigid");
});

test("an imported PCF line reports its supports, contact and assumptions", () => {
  const net = pcf(LINE),
    before = structuredClone(net);
  const r = projectDynamic(net, { conditionIndex: 0 });
  assert.deepEqual(net, before);
  consistent(r);
  assert.equal(r.supports.length, 3);
  const types = Object.fromEntries(r.supports.map((s) => [s.node, s.type]));
  for (const s of r.cases[0].supports) assert.equal(s.contact === null, types[s.node] === "anchor");
  assert.ok(r.warnings.some((w) => /taken as full/.test(w)));
});

test("a station network gives the same response through both functions", () => {
  const net = network("cooling-water-p101.json");
  const fixed = stationDynamic(net),
    free = projectDynamic(net, { conditionIndex: 0 });
  consistent(free);
  assert.deepEqual(Object.keys(free), Object.keys(fixed));
  for (const [i, c] of free.cases.entries()) {
    const other = fixed.cases[i];
    assert.deepEqual(Object.keys(c), Object.keys(other));
    near(c.baseShearKn.amplitude, other.baseShearKn.amplitude, 1e-3, "base shear");
    near(c.peakDisplacement.m, other.peakDisplacement.m, 1e-5, "movement");
    c.supports.forEach((s, j) =>
      s.amplitude.forEach((v, k) => near(v, other.supports[j].amplitude[k], 2e-3, "N" + s.node)),
    );
    assert.deepEqual(c.linearContactQuestioned, other.linearContactQuestioned);
  }
});

test("the chosen condition is the one studied", () => {
  const net = network("pressure-guide.json"),
    last = net.conditions.length - 1;
  const r = projectDynamic(net, { conditionIndex: last });
  consistent(r);
  assert.equal(r.conditionId, net.conditions[last].id);
  const alone = projectDynamic({ ...net, conditions: [net.conditions[last]] }, { conditionIndex: 0 });
  assert.deepEqual(r.cases, alone.cases);
  assert.deepEqual(r.supports, alone.supports);
  assert.ok(r.warnings.some((w) => /Only condition/.test(w)));
});

test("modes close to the rigid range, springs and line stops are covered", () => {
  consistent(projectDynamic(network("pressure-tee.json"), { conditionIndex: 0 }));
  const r = projectDynamic(network("rack-restraints.json"), { conditionIndex: 0 });
  consistent(r);
  for (const text of [/springs keep/, /line stops hold/, /Declared loads/])
    assert.ok(
      r.warnings.some((w) => text.test(w)),
      String(text),
    );
});

test("declared loads change OPE and not the dynamic response", () => {
  const net = pcf(LINE),
    mid = net.nodes.find((n) => n.support.kind === "free");
  const loaded = {
    ...net,
    nodes: net.nodes.map((n) => (n === mid ? { ...n, externalLoadKn: [0, 0, -1, 0, 0, 0] } : n)),
  };
  const a = projectDynamic(net, { conditionIndex: 0 }),
    b = projectDynamic(loaded, { conditionIndex: 0 });
  a.cases.forEach((c, i) => assert.deepEqual(b.cases[i].baseShearKn, c.baseShearKn));
  const down = (r) => r.supports.reduce((s, x) => s + x.opeKn[2], 0);
  near(down(b) - down(a), -1, 1e-3, "declared load reaches the supports");
});

test("a run held at both ends says that no node moved", () => {
  const r = projectDynamic(network("blocked-corridor.json"), { conditionIndex: 0 });
  consistent(r);
  assert.ok(r.warnings.some((w) => /No node moves along X/.test(w)));
});

test("input that cannot be represented is refused with a reason", () => {
  const net = pcf(LINE),
    at =
      (n, options = { conditionIndex: 0 }) =>
      () =>
        projectDynamic(n, options);
  for (const options of [
    undefined,
    {},
    { conditionIndex: -1 },
    { conditionIndex: 1 },
    { conditionIndex: 0.5 },
  ])
    assert.throws(() => projectDynamic(net, options), /conditionIndex/);
  assert.throws(at({ ...net, edges: [] }), /no runs/);
  assert.throws(
    at({ ...net, nodes: net.nodes.map((n) => ({ ...n, support: { kind: "free" } })) }),
    /no supports/,
  );
  assert.throws(
    at({ ...net, nodes: net.nodes.map((n, i) => (i ? n : { ...n, position: [NaN, 0, 0] })) }),
    /valid position/,
  );
  assert.throws(at({ ...net, edges: net.edges.map((e, i) => (i ? e : { ...e, to: 9999 })) }), /missing node/);
  assert.throws(at({ ...net, materials: {} }), /material density/);
  assert.throws(at(network("stop-reversal.json")), /yield load/);
  // Imported section data the dynamic mass ignores.
  const heavy = Object.fromEntries(
    net.edges.map((e) => [e.id, { odM: 0.1143, wallM: 0.00602, fluidDensityKgM3: 3000 }]),
  );
  assert.throws(at({ ...net, stressData: { ...net.stressData, sections: heavy } }), /dynamic mass weighs/);
  // A PCF whose supports leave the line free to slide.
  assert.throws(at(pcf(example("overhanging-guides.pcf"))), /mechanism/);
});

test("mass and each direction and refinement keep their own modal solver record", (t) => {
  const net = pcf(LINE);
  const record = (code, severity = "warning") => ({
    nullModeCount: 0,
    finiteSpectrumReported: false,
    solver: [{ code, severity }],
  });
  const spectra = [
    record("CoarseX"),
    record("FineX", "error"),
    { ...record("CoarseY"), nullModeCount: 1 },
    { ...record("FineY"), finiteSpectrumReported: true },
  ];
  // Make only the diagnostics distinct. The WASM numbers and convergence checks stay intact.
  let i = 0;
  const parse = JSON.parse;
  t.mock.method(JSON, "parse", (...args) => {
    const reply = parse(...args);
    const data = reply?.data;
    if (data?.shapeMesh && data.modes) data.modalDiagnostics = record("Mass" + data.modes.length);
    if (data?.spectrum?.modal) data.spectrum.modal.modalDiagnostics = spectra[i++];
    return reply;
  });
  const r = projectDynamic(net, { conditionIndex: 0 });
  consistent(r);
  assert.equal(i, 4);
  assert.deepEqual(r.modal.modalDiagnostics, record("Mass" + r.modal.modes.length));
  assert.deepEqual(r.cases.flatMap((c) => [c.modalDiagnostics.coarse, c.modalDiagnostics.fine]), spectra);
  const { rows, review } = seismicBases(r);
  assert.match(review, /X · fine, Y · coarse$/);
  assert.match(rows[1][2], /Warning · CoarseX/);
  assert.match(rows[2][2], /Solver errors: FineX/);
  assert.match(rows[3][2], /Zero-frequency modes excluded: 1/);
  assert.match(rows[4][2], /Warning · FineY.*Finite spectrum reported/);
});

test("missing diagnostics are unknown and invalid ones are rejected", () => {
  const r = projectDynamic(pcf(LINE), { conditionIndex: 0 });
  delete r.modal.modalDiagnostics;
  delete r.cases[1].modalDiagnostics;
  const { rows, review } = seismicBases(r);
  assert.match(review, /Mass, Y · coarse, Y · fine$/);
  for (const i of [0, 3, 4]) assert.equal(rows[i][2], "Diagnostics unavailable");
  r.cases[0].modalDiagnostics.coarse = { solver: [] };
  assert.throws(() => seismicBases(r), /Invalid modal solver/);
});

test("the compiled seat state governs contact even at zero bearing load", t => {
  const net = pcf(LINE);
  const node = net.nodes.find(n => n.support.kind === "rest").id;
  const parse = JSON.parse;
  let state;
  t.mock.method(JSON, "parse", (...args) => {
    const reply = parse(...args);
    const sheet = reply?.data;
    if (sheet?.supports && sheet.cases) {
      const row = sheet.supports.find(s => s.nodeId === node);
      if (state === undefined) delete row.verticalSeat;
      else row.verticalSeat.operating = state;
      // Keep the same global force balance while unloading this support.
      const i = sheet.cases.findIndex(c => c.id === "OPE");
      sheet.supports.find(s => s.nodeId !== node).loads[i][2] += row.loads[i][2];
      row.loads[i][2] = 0;
    }
    return reply;
  });
  for (const [seat, expected] of [[undefined,null], ["closed","closed, unloaded in OPE"],
      ["unknown","unknown in OPE"], ["open","open in OPE"]]) {
    state = seat;
    for (const c of projectDynamic(net,{conditionIndex:0}).cases) {
      assert.equal(c.supports.find(s => s.node === node).contact, expected);
      assert.equal(c.linearContactQuestioned.includes(node), seat !== undefined);
    }
  }
});

test("a single available spectrum basis cannot establish convergence", t => {
  const net = pcf(LINE);
  const parse = JSON.parse;
  t.mock.method(JSON, "parse", (...args) => {
    const reply = parse(...args);
    const modal = reply?.data;
    // Force the selector to reach the rigid range only at the last mode.
    // Keep the actual shapes, modal masses and spectrum solves intact.
    if (modal?.shapeMesh && modal.modes)
      modal.modes.forEach((m,i) => { m.frequencyHz = i === modal.modes.length-1 ? 34 : 30; });
    return reply;
  });
  const result = projectDynamic(net,{conditionIndex:0});
  assert.equal(result.modal.modeCounts.coarse,result.modal.modeCounts.fine);
  for (const {checks} of result.cases) {
    assert.equal(checks.converged,false);
    assert.equal(checks.reactionChangeKn,null);
  }
  assert.ok(result.warnings.some(w => /No larger modal basis/.test(w)));
});
