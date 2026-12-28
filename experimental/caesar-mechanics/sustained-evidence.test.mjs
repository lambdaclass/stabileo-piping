import { test } from "node:test";
import assert from "node:assert/strict";
import { study } from "./sustained-evidence.mjs";
import { factors } from "./reducer-replay.mjs";
import { section } from "./end-actions.mjs";

// Synthetic size change on +X. Only the output side sees the alternative wall.
function fixture(thick) {
  const small = { od: 0.06, wall: thick ? 0.014 : 0.006 };
  const large = { od: 0.09, wall: small.wall + 0.001 };
  const i = thick ? 1 : Math.max(1, 0.75*factors(large, small).applied.bending);
  const body = (a, s, blank) => `<PIPINGELEMENT FROM_NODE="${a}" TO_NODE="${a+1}" DELTA_X="100"
    DELTA_Y="0" DELTA_Z="0" DIAMETER="${1000*s.od}" WALL_THICK="${1000*s.wall}"
    PRESSURE1="${blank ? -1.0101 : 20000}" PRESSURE2="${blank ? -1.0101 : 2000}" CORR_ALLOW="${blank ? -1.0101 : 1}"/>`;
  const input = '<LENGTH LABEL="mm."/><DIAMETER LABEL="mm."/><THICKNESS LABEL="mm."/><PRESSURE LABEL="KPa" FACTOR="6.894757"/>' +
    body(1, small, false) + body(2, large, true);
  const cases = [];
  let output = "";
  const point = { node: 2, to: 1 };
  for (const slot of thick ? [1, 0] : [1, 2, 0]) {
    const name = slot ? `CASE ${slot} (SUS) W+P${slot}` : "CASE 3 (EXP) L3=L1-L2";
    const p = slot === 1 ? 20 : slot === 2 ? 2 : 0, axial = slot ? 1 : 2;
    const moment = thick ? 2000 : 110;
    const stress = (wall, index) => {
      const { area, z } = section(0.09, wall - (slot ? 0.001 : 0));
      const thrust = p*(Math.PI*0.09**2/(4*area) - 1);
      const force = -1000*axial/area/1e6, b = index*moment/z/1e6, t = 10/(2*z)/1e6;
      return { SLP: thrust, F_A: force, AXIAL_STRESS: thrust + force, BENDING_STRESS: b, TORSION_STRESS: t,
        CODE_STRESS: Math.hypot(Math.abs(thrust + force) + b, 2*t) };
    };
    const ref = stress(thick ? large.wall : 0.015, 2);
    const pair = (quantity, reference, calculated = reference) => ({ ...point, quantity, reference, calculated });
    cases.push({ name, rows: [pair(slot ? "End S_L" : "End S_E", [ref.CODE_STRESS], [stress(large.wall, i).CODE_STRESS]),
      pair("End force", [-1,0,0]), pair("End moment", [0.01,0,moment/1000])],
      reducerLimits: thick ? [[2,1,"smallEndSlenderness"]] : [],
      endFactors: [{ node: 2, toward: 1, bending: [i,i], reported: [2,2], axial: 1, torsion: 1,
        withReportedBendingMpa: stress(large.wall, 2).CODE_STRESS }] });
    const report = (tag, content) => `<${tag} LOADCASE="${name}"><ELEMENT FROM_NODE="1" TO_NODE="2" STRESS_UNITS="N./sq.mm.">${content}</ELEMENT></${tag}>`;
    const values = { ...ref, SIF_IN_PLANE: 2, SIF_OUT_PLANE: 2, SIF_AXIAL: axial, SIF_TORSION: 1 };
    const fields = Object.entries(values).map(([k,v]) => `<${k} FROM="0" TO="${v}"/>`).join("");
    output += report("STRESS_REPORT", fields) + report("COMPONENT_STRESS_REPORT", fields) +
      report("GLOBAL_FORCE_REPORT", `<UNITS FORCE="N." MOMENT="N.m."/>
      <FORCES><FROM FX="0" FY="0" FZ="0"/><TO FX="-1000" FY="0" FZ="0"/></FORCES>
      <MOMENTS><FROM MX="0" MY="0" MZ="0"/><TO MX="10" MY="0" MZ="${moment}"/></MOMENTS>`);
  }
  return [input, output, { cases }];
}

test("A full printed bending index on the corroded section rejects both unit and reduced alternatives", () => {
  const result = study(...fixture(true));
  assert.deepEqual(result.smallEndSlenderness.printedBending, { 2: 1 });
  assert.equal(result.smallEndSlenderness.applied, 1);
  assert.ok(result.smallEndSlenderness.minReducedMissMpa > 0.5);
  assert.equal(result.signOff, false);
  const [input, output, trial] = fixture(true);
  const reduced = output.replaceAll(/BENDING_STRESS FROM="0" TO="([^"]+)"/g,
    (_, b) => `BENDING_STRESS FROM="0" TO="${0.75*b}"`);
  assert.equal(study(input, reduced, trial).unresolved, 1);
  trial.cases[0].reducerLimits = [];
  assert.equal(study(input, output, trial).unresolved, 1);
});

test("Pressure alone predicts a different annulus, independently checked at a second pressure and in expansion", () => {
  const result = study(...fixture(false));
  assert.equal(result.outsideSections, 1);
  const d = result.isolatedMpa.delta;
  assert.ok(d.pressure > 10 && result.isolatedMpa.control.total < 10);
  const { section, actions, index } = result.isolatedMpa.steps;
  assert.ok(section > d.total && index < 0);
  assert.ok(Math.abs(section + actions + index - d.total) < 1e-9);
  assert.ok(Math.abs(d.pressure + d.force + d.bend + d.torsionContribution - d.total) < 1e-9);
});

test("Contradictory components, unpaired actions and ambiguous comparison records withhold attribution", () => {
  for (const change of [
    ([, , t]) => t.cases[1].rows[1].reference[0] *= -1,
    ([, , t]) => t.cases[2].rows[2].reference[0] *= 2,
    ([, , t]) => t.cases[0].rows.push(t.cases[0].rows[1]),
    ([, , t]) => t.cases[0].endFactors[0].withReportedBendingMpa++,
    f => f[0] = f[0].replace("KPa", "bar"),
    f => f[1] = f[1].replace(/F_A FROM="0" TO="[^"]*"/g, 'F_A FROM="0" TO="0"'),
    f => f[1] = f[1].replace('FY="0" FZ="0"/><TO FX="-1000"', 'FY="0" FZ="0"/><TO FX="1000"')
  ]) {
    const f = fixture(false);
    change(f);
    assert.equal(study(...f).unresolved, 1);
  }
});
