import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, evaluate_network_json, execute_command_json } from "../src/wasm/piping_wasm.js";
import { DEFAULT_CONSTRAINTS, normalizeBundle } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";

const unique = (rows, match, name) => {
  const hits = rows.filter(match);
  assert.equal(hits.length, 1, name + " must occur exactly once");
  return hits[0];
};

function unpack(text) {
  const reply = JSON.parse(text);
  assert.equal(reply.status, "ok", reply.message);
  return reply.data;
}

// Independent load path for the two-condition P-101V fixture. Cutting out E18
// at its fixed faces leaves two complete, independently supported pipe runs.
// No pump check, nozzle load set or enveloped reaction supplies a load here.
export async function verifyPairs(network, rows) {
  initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const net = toWasmNetwork(normalizeBundle({ network }).network);
  const pump = unique(net.edges, e => e.kind.kind === "pump", "P-101V");
  assert.deepEqual([pump.id, pump.from, pump.to], [18, 19, 20]);
  assert.deepEqual(net.stressData.pumps[18].shaftAxis, [0, 0, 1]);
  assert.deepEqual(net.conditions.map(c => c.id).sort(), ["COOL", "HOT"]);
  assert.equal(rows.length, 6);
  const options = {
    ...DEFAULT_CONSTRAINTS,
    hydraulicOptions: { useFluidProperties: !!net.fluid.propertyModel, includeLossDetails: true },
  };
  // Freeze the pressure and temperature fields from the coupled solution.
  const { evaluation } = unpack(evaluate_network_json(JSON.stringify(net), JSON.stringify(options)));
  const pressure = id => unique(evaluation.hydraulics.nodes, n => n.nodeId === id, "Pressure N" + id).pressurePa;
  let components = 0;
  for (const condition of net.conditions) {
    const id = condition.id;
    const temps = unique(evaluation.temperatureMaps, m => m.conditionId === id, id + " temperatures");
    const supports = unique(evaluation.stress.conditionReactions, c => c.conditionId === id, id + " reactions");
    for (const [port, node] of [["suction", pump.from], ["discharge", pump.to]]) {
      const half = structuredClone(net);
      half.conditions = [condition];
      delete half.stressData.pumps;
      half.edges = half.edges.filter(e => port === "suction" ? e.id <= 7 : e.id > 7 && e.id !== pump.id);
      const ids = new Set(half.edges.flatMap(e => [e.from, e.to]));
      half.nodes = half.nodes.filter(n => ids.has(n.id));
      const face = unique(half.nodes, n => n.id === node, "Face N" + node);
      assert.equal(face.support.kind, "anchor");
      // Only the cut discharge side lacks a hydraulic datum. solveStress
      // uses the explicitly supplied edge fields below.
      if (port === "discharge") face.hydraulic = { kind: "reservoir", total_head_m: 30 };
      const options = { autoCheckApi610: false, edgePressuresPa: {}, edgeTemperaturesC: {} };
      for (const e of half.edges) {
        options.edgePressuresPa[e.id] = (pressure(e.from) + pressure(e.to)) / 2;
        options.edgeTemperaturesC[e.id] = unique(temps.edges, t => t.edgeId === e.id, "Temperature E" + e.id).stressTemperatureC;
      }
      const solved = unpack(execute_command_json(JSON.stringify({ command: "solveStress", network: half, options })));
      assert.equal(solved.converged, true);
      const r = unique(solved.reactions, row => row.nodeId === node, "Cut reaction N" + node);
      const factor = unique(supports.reactions, row => row.nodeId === node, "Modulus N" + node).reactionModulusRatio;
      const installed = [...r.susForceKn, ...r.susMomentKnm];
      const held = [...(r.susHeldForceKn ?? r.susForceKn), ...(r.susHeldMomentKnm ?? r.susMomentKnm)];
      // Removing the pump can change the node's modulus ratio. Recover the
      // unscaled OPE vector, then use the full model's factor for each basis.
      const raw = [...r.opeForceKn, ...r.opeMomentKnm].map((v, i) => held[i] + (v - held[i]) / r.reactionModulusRatio);
      for (const basis of id === "HOT" ? ["held", "installed"] : ["common"]) {
        for (const operating of [true, false]) {
          const key = [id, basis, operating ? "OPE" : "SUS", port].join(" ");
          const pair = unique(rows, row => row.conditionId === id && row.frictionlessRepeat === false &&
            row.operating === operating && row.basis === basis, key);
          const { forceKn, momentKnm } = pair.input[port];
          assert.equal(forceKn.length, 3);
          assert.equal(momentKnm.length, 3);
          const actual = [...forceKn, ...momentKnm];
          const sustained = basis === "installed" ? installed : held;
          sustained.forEach((s, i) => {
            // The cut anchor's reaction acts on the pipe. The review takes
            // the equal and opposite action of the pipe on the equipment.
            const expected = -(operating ? s + factor * (raw[i] - s) : s);
            assert.ok(Number.isFinite(actual[i]) && Math.abs(actual[i] - expected) < 1e-8,
              key + " " + ["Fx", "Fy", "Fz", "Mx", "My", "Mz"][i] + " expected " + expected + ", got " + actual[i]);
            components++;
          });
        }
      }
    }
  }
  assert.equal(components, 72);
}
