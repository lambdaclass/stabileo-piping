import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execute_command_json, initSync } from "../src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../src/engine.ts";
import { normalizeBundle } from "../src/types.ts";
import { projectLateral } from "../src/project-lateral.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });

const text = (name) => readFileSync(new URL("../../docs/examples/" + name, import.meta.url), "utf8");
const sample = (name) => normalizeBundle(JSON.parse(text(name))).network;
const command = (request) => JSON.parse(execute_command_json(JSON.stringify(request)));
function pcf(content) {
  const r = command({ command: "importPcf", content });
  assert.equal(r.status, "ok", r.message);
  return normalizeBundle({ network: r.data.network }).network;
}
const options = { conditionIndex: 0, windSpeedMS: 30, accelerationG: 0.1 };
const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, label + ": " + a + " / " + b);
const get = (r, id) => r.cases.find((c) => c.id === id);

/** Checks that do not use the study's own balance. */
function review(r, network) {
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.ok(r.limitations.length > 0);
  assert.deepEqual(
    r.cases.map((c) => c.id),
    ["Wind +X", "Wind -X", "Wind +Y", "Wind -Y", "Inertia +X", "Inertia -X", "Inertia +Y", "Inertia -Y"],
  );
  assert.deepEqual(
    r.unsolved,
    r.cases.filter((c) => !c.solved).map((c) => c.id),
  );
  const nodes = network.nodes
    .filter((n) => n.support.kind !== "free")
    .map((n) => n.id)
    .sort((a, b) => a - b);
  for (const c of r.cases) {
    assert.equal(c.status, "hold");
    if (!c.solved) {
      assert.ok(c.reason);
      assert.equal(c.supports, undefined);
      continue;
    }
    assert.deepEqual(
      c.supports.map((s) => s.node).sort((a, b) => a - b),
      nodes,
    );
    const axis = c.direction.endsWith("X") ? 0 : 1,
      sign = c.direction[0] === "+" ? 1 : -1;
    assert.ok(sign * c.appliedKn[axis] > 0, c.id + " has the wrong sign");
    for (const i of [0, 1, 2])
      near(
        c.supports.reduce((s, x) => s + x.changeKn[i], 0),
        c.appliedKn[i],
        2e-3,
        c.id,
      );
    if (c.action === "Inertia") near(c.appliedKn[axis], sign * 0.1 * r.checks.modelWeightKn, 1e-9, c.id);
    const change = Math.max(...c.supports.map((s) => Math.hypot(...s.changeKn.slice(0, 3))));
    near(c.largestChange.kn, change, 1e-12, c.id);
  }
}

const IMPORTED = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
UNITS-WEIGHT KG
PIPELINE-REFERENCE LAT-1
PIPE
    END-POINT 0 0 6000 100
    END-POINT 5848 0 6000 100
ELBOW
    END-POINT 5848 0 6000 100
    END-POINT 6000 152 6000 100
    CENTRE-POINT 6000 0 6000
PIPE
    END-POINT 6000 152 6000 100
    END-POINT 6000 4000 6000 100
FLANGE
    END-POINT 6000 4000 6000 100
    END-POINT 6000 4100 6000 100
    WEIGHT 12
PIPE
    END-POINT 6000 4100 6000 100
    END-POINT 6000 8000 6000 100
SUPPORT
    CO-ORDS 0 0 6000
    NAME ANCHOR
SUPPORT
    CO-ORDS 3000 0 6000
    NAME REST
SUPPORT
    CO-ORDS 6000 6000 6000
    NAME GUIDE
`;

test("An imported PCF line with an elbow and a flange is solved without changing it", () => {
  const network = pcf(IMPORTED);
  assert.ok(
    network.edges.some((e) => e.kind.bendRadiusM > 0),
    "the elbow was not imported",
  );
  const saved = structuredClone(network);
  const r = projectLateral(network, options);
  assert.deepEqual(network, saved);
  review(r, network);
  assert.deepEqual(r.unsolved, []);
  assert.ok(r.checks.meshChange < 1e-4);
});

test("A PCF line without enough supports is refused, not completed", () => {
  for (const name of ["transfer-header.pcf", "overhanging-guides.pcf"])
    assert.throws(() => projectLateral(pcf(text(name)), options), /mechanism/);
});

test("A small tee reports the coarser load spacing the engine needed", () => {
  const network = pcf(text("branch-conditioning.pcf"));
  const r = projectLateral(network, options);
  review(r, network);
  assert.ok(r.settings.spacingM > 1);
  assert.ok(r.warnings.some((w) => /lumped/.test(w)));
  assert.ok(r.warnings.some((w) => /study is linear/.test(w)));
});

test("Stations with pumps, valves, tees and other support numbers are solved", () => {
  const network = sample("twin-pump-station.json");
  review(projectLateral(network, options), network);
});

test("The industrial station agrees with the reviewed HX-201 study", () => {
  const network = sample("industrial-station.json");
  const r = projectLateral(network, options);
  review(r, network);
  assert.deepEqual(r.unsolved, []);
  assert.deepEqual(r.reference.openNodes, [10, 30, 48]);
  // docs/STATION_LATERAL_CONTACT.md
  for (const [id, applied, open, node, kn] of [
    ["Wind +X", 2.769, [10, 30], 17, 1.735],
    ["Wind -Y", -4.929, [10, 30], 1, 0.719],
    ["Inertia +X", 5.146, [10, 30, 48], 17, 1.437],
    ["Inertia -Y", -5.146, [10, 30, 48], 1, 0.895],
  ]) {
    const c = get(r, id);
    near(c.appliedKn[id.endsWith("X") ? 0 : 1], applied, 6e-4, id);
    assert.deepEqual(c.openNodes, open);
    assert.equal(c.largestChange.node, node);
    near(c.largestChange.kn, kn, 6e-4, id);
  }
  assert.deepEqual(get(r, "Wind +X").reseated, [48]);
});

test("Wind on a straight pipe matches a hand calculation and declared loads stay in place", () => {
  const network = sample("blocked-corridor.json");
  const [a, b] = network.nodes.map((n) => n.position);
  const along = a[0] !== b[0] ? 0 : 1;
  assert.equal(a[2], b[2]);
  const length = Math.hypot(...a.map((v, i) => v - b[i]));
  const od =
    { 100: 0.1143, 150: 0.1683 }[network.edges[0].kind.dn] +
    2 * (network.edges[0].kind.insulationThicknessM ?? 0);
  const kz = 2.01 * (Math.max(a[2], 4.572) / 274.32) ** (2 / 9.5);
  const expected = (0.613 * kz * 0.95 * 900 * 0.85 * 0.7 * od * length) / 1000;
  const r = projectLateral(network, options);
  near(get(r, along ? "Wind +X" : "Wind +Y").appliedKn[1 - along], expected, 1e-9, "wind");
  near(Math.hypot(...get(r, along ? "Wind +Y" : "Wind +X").appliedKn), 0, 1e-12, "wind along the pipe");

  const loaded = structuredClone(network);
  loaded.stressData = {
    ...loaded.stressData,
    cases: { [loaded.conditions[0].id]: { loads: { [loaded.nodes[0].id]: [0, 0, -5, 0, 0, 0] } } },
  };
  const q = projectLateral(loaded, options);
  const fz = (s) => s.reduce((t, x) => t + x.actionKn[2], 0);
  near(fz(q.reference.supports) - fz(r.reference.supports), -5, 1e-6, "declared load");
  near(fz(get(q, "Wind +X").supports) - fz(get(r, "Wind +X").supports), -5, 1e-6, "declared load under wind");
});

test("Imported sections set the wind diameter and the mass", () => {
  const network = sample("tee-comparison.json");
  assert.ok(Object.keys(network.stressData.sections).length);
  const flanged = Object.entries(network.stressData.sections).filter(([, s]) => s.bendFlangedEnds);
  assert.ok(flanged.length, "The example needs a flanged bend on a run the study divides");
  const before = structuredClone(network);
  const result = projectLateral(network, options);
  review(result, network);
  assert.deepEqual(result.unsolved, []);
  assert.deepEqual(network, before);
  // The declaration must reach the engine. It changes the bend flexibility and the reactions.
  const plain = structuredClone(network);
  for (const [id] of flanged) delete plain.stressData.sections[id].bendFlangedEnds;
  const other = projectLateral(plain, options);
  assert.ok(
    result.cases.some((c, i) =>
      c.supports.some((s, j) => s.changeKn.some((v, k) => Math.abs(v - other.cases[i].supports[j].changeKn[k]) > 1e-9)),
    ),
  );
});

test("The study reads the selected condition", () => {
  const network = sample("rack-near-lift.json");
  network.conditions = [
    { ...network.conditions[0], id: "COLD", temperatureC: network.installTemperatureC, pressurePa: 0 },
    ...network.conditions,
  ];
  assert.equal(projectLateral(network, options).conditionId, "COLD");
  assert.equal(
    projectLateral(network, { ...options, conditionIndex: 1 }).conditionId,
    network.conditions[1].id,
  );
});

test("Unusable input, unsettled contact and unreviewed data are refused", () => {
  const network = sample("rack-near-lift.json");
  for (const bad of [
    { windSpeedMS: 0 },
    { windSpeedMS: NaN },
    { accelerationG: -0.1 },
    { accelerationG: Infinity },
    { conditionIndex: 9 },
    { conditionIndex: 0.5 },
  ])
    assert.throws(
      () => projectLateral(network, { ...options, ...bad }),
      /Enter a positive|Select an operating/,
    );
  assert.throws(() => projectLateral(sample("guide-friction-ambiguity.json"), options), /did not converge/);
  assert.throws(() => projectLateral(sample("stop-reversal.json"), options), /bilinear/);
  const linked = structuredClone(network);
  linked.stressData = { ...linked.stressData, nodeLinks: [{}] };
  assert.throws(() => projectLateral(linked, options), /linked nodes/);
  const unknown = structuredClone(network);
  unknown.edges[0].kind.dn = 123;
  assert.throws(() => projectLateral(unknown, options));
  assert.equal(
    command({ command: "supportLoadSheet", network: toWasmNetwork(network), conditionIndex: 0 }).status,
    "ok",
  );
});
