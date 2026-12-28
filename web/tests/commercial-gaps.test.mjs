import { withSusReactions, guideAt20 } from "./commercial-reaction-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_trial, compare_caesar_exports } from "../src/wasm/piping_wasm.js";
import { guideTable } from "../src/commercial-benchmark.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });

const file = (name) =>
  readFileSync(
    new URL("../../docs/examples/commercial-review/DEMO_" + name + ".XML", import.meta.url),
    "utf8",
  );
const demo = file("INPUT"),
  output = withSusReactions(file("OUTPUT"), guideAt20);
const rows = [
  [2, 0, 1, 0, -1.0101, 0.3],
  [7, 0, 0, 1, 4, 0],
  [10, 1, 0, 0, 3, 0],
].map(
  ([type, x, y, z, gap, mu]) =>
    `<RESTRAINT NODE="20" TYPE="${type}" STIFFNESS="-1.0101" GAP="${gap}" FRIC_COEF="${mu}" CNODE="-1.0101" XCOSINE="${x}" YCOSINE="${y}" ZCOSINE="${z}"/>`,
);
const model = (rs) => demo.replace("</PIPINGELEMENT>", rs.join("\n") + "</PIPINGELEMENT>");
const xml = model(rows);
function trial(src, ref = output, settings = {}) {
  return JSON.parse(compare_caesar_trial(src, ref, JSON.stringify({ bilateralGuides: true, ...settings })));
}

test("A trial requiring a confirmed vertical cannot rely on a filtered SUS table", () => {
  const partial = trial(xml, file("OUTPUT"));
  assert.equal(partial.status, "error");
  assert.match(partial.message, /confirmed Y-up/);
});

test("Two-way gap replay uses input axes, ignores reference travel and leaves the base unchanged", () => {
  const base = compare_caesar_exports(xml, output, false);
  assert.equal(JSON.parse(base).data.bilateralGuides, undefined);
  const run = trial(xml);
  assert.equal(run.status, "ok", run.message);
  assert.deepEqual(run.data.bilateralGuides, [
    { node: 20, sideMm: 4, axialMm: 3, friction: 0.3, side: [0, 0, 1], axial: [1, 0, 0] },
  ]);
  const table = guideTable(run.data, run.data.cases[0]);
  assert.deepEqual(table[1].slice(0, 4), ["N20", "Guide", "4.0000", "-0.5000"]);
  assert.deepEqual(table[2].slice(0, 4), ["N20", "Axial stop", "3.0000", "1.8000"]);
  assert.ok(+table[1][4] < -1 && +table[2][4] > 1);
  for (const row of table.slice(1)) assert.ok(Math.abs(+row[2] - Math.abs(+row[4]) - row[5]) < 0.00011);
  const changed = trial(xml, output.replace('DX="1.8000"', 'DX="99"'));
  const calculated = (r) => r.data.cases.flatMap((c) => c.rows.map((x) => x.calculated));
  assert.deepEqual(calculated(changed), calculated(run));
  assert.notDeepEqual(calculated(trial(xml, output, { frictionless: true })), calculated(run));
  assert.equal(compare_caesar_exports(xml, output, false), base);
  assert.deepEqual(trial(xml, output, { bilateralGuides: false }), JSON.parse(base));
});

test("Closing the axial gap limits travel independently of guide clearance", () => {
  const short = trial(xml.replace('GAP="3"', 'GAP="0.5"'));
  assert.equal(short.status, "ok", short.message);
  const table = guideTable(short.data, short.data.cases[0]);
  assert.equal(table[1][2], "4.0000");
  assert.equal(table[2][2], "0.5000");
  assert.ok(+table[2][4] >= 0.5 && +table[2][4] < 0.6);
  assert.ok(+table[2][5] <= 0);
});

test("A missing or ambiguous bearing never falls back to the locked translations", () => {
  for (const bad of [
    demo,
    model([...rows, rows[2]]),
    model(rows.slice(0, 2)),
    xml.replace('GAP="3"', 'GAP="0"'),
    xml.replace('GAP="4"', 'GAP="-2"'),
    xml.replace('GAP="-1.0101"', 'GAP="1"'),
    xml.replace('FRIC_COEF="0.3"', ""),
    xml.replace('FRIC_COEF="0"', 'FRIC_COEF="0.1"'),
    xml.replace('TYPE="7"', 'TYPE="9"'),
    xml.replace('XCOSINE="1"', 'XCOSINE="0"'),
    xml.replace('ZCOSINE="1"', 'ZCOSINE="-0.7"'),
    xml.replace('CNODE="-1.0101"', 'CNODE="30"'),
    xml.replace('STIFFNESS="-1.0101"', 'STIFFNESS="100"'),
    xml.replace('STIFFNESS="-1.0101"', 'STIFFNESS="oops"'),
    xml.replace('DELTA_Y="0"', 'DELTA_Y="1"'),
  ])
    assert.equal(trial(bad).status, "error");
});

const [seat, side, stop] = guideAt20.map(row => [...row]);
side[4] = 5000;
// Opposing Z forces in L2. Omitting just the lateral row used to select Z-up.
const loaded = file("OUTPUT").replace(/<RESTRAINT_REPORT [^>]*CASE 2 [^]+?<\/RESTRAINT_REPORT>/,
  block => block.replace('FZ="0"', 'FZ="-5000"'));
const reactions = parts => withSusReactions(loaded, parts);
const compare = (source, ref) => {
  const result = JSON.parse(compare_caesar_exports(source, ref, false));
  assert.equal(result.status, "ok", result.message);
  return result.data;
};
const reaction = r => r.cases[1].rows.find(row => row.node === 20 && row.quantity === "Force");

test("a partial or duplicated directional report at one guide cannot choose gravity", () => {
  for (const parts of [[seat, stop], [seat, side], [side, stop], [seat], [seat, seat, stop], [seat, side, stop, side]]) {
    const ref = reactions(parts);
    const actual = compare(xml, ref);
    assert.deepEqual(actual.replayBasis.gravity, []);
    assert.match(actual.notes.join(" "), /Gravity inference withheld for L2.*components at N20/);
    assert.ok(reaction(actual));
    assert.equal(actual.vertical, "Y");
    assert.match(trial(xml, ref).message, /confirmed Y-up/);
  }
});

test("a complete guide remains comparable in either row order", () => {
  const ref = reactions([seat, side, stop]);
  const expected = compare(xml, ref);
  assert.deepEqual(expected.replayBasis.gravity[0].resultantN, [0, -4400, 0]);
  assert.deepEqual(reaction(expected).reference, [0, -1, 5]);
  const other = reactions([stop, seat, side]);
  const reversed = compare(model([...rows].reverse()), other);
  assert.deepEqual(reaction(reversed), reaction(expected));
  assert.deepEqual(reversed.replayBasis.gravity, expected.replayBasis.gravity);
  assert.equal(trial(xml, other).status, "ok");
});

test("node totals and single supports are not assumed to be split guide reports", () => {
  const total = reactions([[20, "", 0, -1000, 5000]]).replace(' TYPE=""', "");
  const grouped = compare(xml, total);
  assert.deepEqual(grouped.replayBasis.gravity[0].resultantN, [0, -4400, 0]);
  assert.deepEqual(reaction(grouped).reference, [0, -1, 5]);
  const single = compare(model([rows[0]]), withSusReactions(file("OUTPUT"), [seat]));
  assert.equal(single.replayBasis.gravity[0].axis, "Y");
  assert.deepEqual(reaction(single).reference, [0, -1, 0]);
});

test("guide coverage survives blank gaps, alternative codes and a one-way seat", () => {
  const blank = rows.map(r => r.replace(/ GAP="[^"]+"/, ' GAP="-1.0101"'));
  const alternate = rows.map(r => r.replace('TYPE="7"', 'TYPE="9"').replace('TYPE="10"', 'TYPE="12"'));
  const oneWay = rows.map(r => r.replace('TYPE="2"', 'TYPE="17"'));
  for (const parts of [blank, alternate, oneWay]) {
    const support = parts === oneWay ? [20, "Rigid +Y", 0, -1000, 0] : seat;
    const ref = group => {
      const xml = reactions(group);
      return parts === blank ? xml.replaceAll(" w/gap", "") : xml;
    };
    const src = model(parts);
    assert.equal(compare(src, ref([support, side, stop])).replayBasis.gravity[0].axis, "Y");
    const partial = compare(src, ref([support, stop]));
    assert.deepEqual(partial.replayBasis.gravity, []);
    assert.match(partial.notes.join(" "), /components at N20/);
  }
});

const rxInput = '<RESTRAINT NODE="20" TYPE="4"/>';
const rx = [20, "Rigid RX", 0, 0, 0];
const oneWaySeat = [20, "Rigid +Y", 0, -1000, 0];
const sensitivity = (src, ref) => {
  const result = trial(src, ref, { bilateralGuides: false, frictionless: true });
  assert.equal(result.status, "ok", result.message);
  return result.data;
};

for (const [name, run] of [["base", compare], ["frictionless", sensitivity]]) {
  for (const [label, input, rest] of [
    ["seat", rows.slice(0, 2), [seat]],
    ["one-way seat", [rows[0].replace('TYPE="2"', 'TYPE="17"'), rows[1]], [oneWaySeat]],
    ["stop", rows.slice(1), [stop]],
    ["seat, stop and RX", [...rows, rxInput], [seat, stop, rx]],
    ["RX", [rows[1], rxInput], [rx]],
  ]) {
    test(name + " · L2 without GUI alongside " + label + " cannot orient the model", () => {
      const source = model(input);
      const complete = run(source, reactions([side, ...rest]));
      assert.equal(complete.replayBasis.gravity[0].axis, "Y");
      const partial = run(source, reactions(rest));
      assert.deepEqual(partial.replayBasis.gravity, []);
      assert.match(partial.notes.join(" "), /Gravity inference withheld for L2.*components at N20/);
      assert.ok(reaction(partial));
      assert.equal(partial.vertical, "Y");
      const at = (r,n) => r.cases.find(c => c.name.startsWith("CASE " + n + " ")).rows;
      assert.deepEqual(at(partial,1), at(complete,1));
      assert.deepEqual(at(partial,2).filter(r=>r.node!==20),at(complete,2).filter(r=>r.node!==20));
    });
  }
}

test("a guide pair accepts a node total, not a repeated seat in place of GUI", () => {
  const source = model(rows.slice(0, 2));
  const total = reactions([[20, "", 0, -1000, 5000]]).replace(' TYPE=""', "");
  assert.deepEqual(compare(source, total).replayBasis.gravity[0].resultantN, [0, -4400, 0]);
  assert.deepEqual(compare(source, reactions([seat, seat])).replayBasis.gravity, []);
  assert.deepEqual(compare(source, reactions([side])).replayBasis.gravity, []);
});

test("a rotation at the same guide contributes no force and needs no printed row", () => {
  const source = model([...rows, rxInput]);
  const forces = [seat, side, stop];
  for (const group of [forces, [rx, ...forces]]) {
    assert.deepEqual(compare(source, reactions(group)).replayBasis.gravity[0].resultantN, [0, -4400, 0]);
  }
  const withForce = [...forces, [20, "Rigid RX", 0, 0, 5000]];
  assert.deepEqual(compare(source, reactions(withForce)).replayBasis.gravity, []);
});

test("multi-axis support rows include forces without a guide and retain a declared stiffness", () => {
  const lateral = [20, "Rigid Z", 0, 0, 5000];
  for (const [parts, horizontal] of [
    [[rows[0], '<RESTRAINT NODE="20" TYPE="3"/>'], lateral],
    [[rows[0].replace('STIFFNESS="-1.0101"', 'STIFFNESS="100"'),rows[1]], side],
    [[rows[0], rows[2]], [20, "Rigid LIM w/gap", 0, 0, 5000]],
  ]) {
    const source=model(parts);
    for (const run of [compare,sensitivity]) {
      const full=run(source,reactions([horizontal,seat]));
      assert.deepEqual(full.replayBasis.gravity[0].resultantN,[0,-4400,0]);
      const partial=run(source,reactions([seat]));
      assert.deepEqual(partial.replayBasis.gravity,[]);
      assert.equal(partial.vertical,full.vertical);
      assert.deepEqual(reaction(partial).reference,[0,-1,0]);
    }
  }
});

test("an unrecognized typed total or a CNODE in a component group needs independent review", () => {
  const source=model(rows.slice(0,2));
  const unrecognized=compare(source,reactions([[20,"Seat and guide",0,-1000,5000]]));
  assert.deepEqual(unrecognized.replayBasis.gravity,[]);
  assert.match(unrecognized.notes.join(" "), /unrecognized rows/);
  const connected=model([rows[0],rows[1].replace('CNODE="-1.0101"', 'CNODE="997"')]);
  const mixed=compare(connected,reactions([seat,side]));
  assert.deepEqual(mixed.replayBasis.gravity,[]);
  assert.match(mixed.notes.join(" "),/Cannot separate CNODE/);
});

for (const [name, run] of [["base", compare], ["frictionless", sensitivity]]) {
  for (const type of [8, 11]) {
    test(name + ": unmapped input TYPE " + type + " prevents inferring gravity from incomplete supports", () => {
      // No meaning is assigned to the unknown type. The reported lateral
      // load cancels N10 only when it is printed. Counts match in both XMLs.
      const skipped = rows[1].replace('TYPE="7"', 'TYPE="' + type + '"');
      const source = model([rows[0], skipped]);
      const check = result => {
        const notes = result.notes.join(" ");
        assert.match(notes, new RegExp("ciiRestraintSkipped .*20 TYPE " + type));
        assert.deepEqual(result.replayBasis.gravity, []);
        assert.match(notes, /Gravity inference withheld for L2.*TYPE.*coverage/);
        assert.equal(result.vertical, "Y");
        assert.doesNotMatch(notes, /inferred from sustained reactions/);
      };
      const partial = run(source, reactions([seat]));
      check(partial);
      assert.deepEqual(reaction(partial).reference, [0, -1, 0]);
      const both = run(source, reactions([seat, side]));
      check(both);
      assert.deepEqual(reaction(both).reference, [0, -1, 5]);
      assert.deepEqual(partial.cases[0].rows, both.cases[0].rows);
      assert.deepEqual(partial.replayBasis.pressureStretch, both.replayBasis.pressureStretch);
      // The imported model and report can both be missing the entire node's support.
      const absent = run(model([skipped]), loaded);
      check(absent);
      assert.equal(reaction(absent), undefined);
    });
  }
}

test("an unmapped restraint keeps the bilateral trial's specific diagnostic", () => {
  const skipped = '<RESTRAINT NODE="30" TYPE="8"/>';
  const result = trial(model([...rows, skipped]), reactions([seat, side, stop]));
  assert.equal(result.status, "error");
  assert.match(result.message, /skipped restraint types/);
});

test("an explicit input node with a missing restraint type also has unknown coverage", () => {
  for (const attr of ["", ' TYPE="-1.010100"']) {
    const unknown = rows[1].replace(' TYPE="7"', attr);
    const result = compare(model([rows[0], unknown]), reactions([seat]));
    assert.deepEqual(result.replayBasis.gravity, []);
    assert.match(result.notes.join(" "), /ciiRestraintSkipped .*20 TYPE missing/);
    assert.match(result.notes.join(" "), /Gravity inference withheld for L2.*TYPE.*coverage/);
    assert.deepEqual(reaction(result).reference, [0, -1, 0]);
  }
});

test("an empty restraint slot adds no support to the DEMO", () => {
  const empty = '<RESTRAINT NODE="-1.010100" TYPE="-1.010100"/>';
  const result = compare(model([empty]), file("OUTPUT"));
  assert.deepEqual(result.replayBasis.gravity[0].resultantN, [0, -3400, 0]);
  assert.doesNotMatch(result.notes.join(" "), /ciiRestraintSkipped/);
});

test("a typed restraint needs a valid node and a place on the imported pipe", () => {
  for (const node of ["", ' NODE="-1.0101"', ' NODE="0"', ' NODE="99999"']) {
    const r = compare(model(['<RESTRAINT' + node + ' TYPE="2"/>']), loaded);
    assert.deepEqual(r.replayBasis.gravity, []);
    assert.equal(r.vertical, "Y");
    assert.match(r.notes.join(" "), /Gravity inference withheld for L2.*coverage/);
    assert.match(r.notes.join(" "), node.includes('99999') ? /skipped during placement/ : /missing NODE for TYPE 2/);
  }
});

test("a Z restraint still sets the fallback orientation when a second type cannot be read", () => {
  const src = model(['<RESTRAINT NODE="20" TYPE="3"/>', '<RESTRAINT NODE="20" TYPE="11"/>']);
  const report = compare(src, withSusReactions(file("OUTPUT"), [[20,"Rigid Z",0,0,0]]));
  assert.deepEqual(report.replayBasis.gravity, []);
  assert.equal(report.vertical, "Z");
  assert.match(report.notes.join(" "), /No sustained gravity resultant is usable/);
  assert.doesNotMatch(report.notes.join(" "), /inferred from sustained reactions/);
});

test("malformed or fractional restraint codes cannot be rounded to mapped ones", () => {
  for (const code of ["foo", "2.4"]) {
    const src = model(['<RESTRAINT NODE="20" TYPE="' + code + '"/>']);
    const failure = JSON.parse(compare_caesar_exports(src, loaded, false));
    assert.equal(failure.status, "error");
    assert.match(failure.message, /invalid numeric attribute TYPE/);
  }
});
