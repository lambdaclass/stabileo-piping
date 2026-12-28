import test from "node:test";
import assert from "node:assert/strict";
import { recover, attributeEnd, components, corrosion, locate, owners, study, summarize, planeAt, outside, LIMITS } from "./stress-attribution.mjs";
import { section, legs } from "./end-actions.mjs";

// All data are invented: one straight 100 mm pipe along X with a 2 mm corrosion allowance.
const OD = 0.1, WALL = 0.01, CA = 0.002;
const nominal = { name: "own nominal", ...section(OD, WALL) }, corroded = { name: "own corroded", ...section(OD, WALL - CA) };
const frame = { axis: [1, 0, 0], normal: [0, 0, 1] };
const factors = { iIn: 2, iOut: 2, iT: 1, iA: 1 }, unit = { iIn: 1, iOut: 1, iT: 1, iA: 1 };
const ref = { force: [4000, 300, -200], moment: [500, 1500, -1200] };
const moved = { force: [4100, 350, -150], moment: [600, 2100, -1500] }; // under 1 kN and 1 kN·m away
const end = (calculatedPa, extra = {}) => ({ reference: ref, calculated: moved, sections: [nominal, corroded], frame,
  printed: factors, stressPa: { reference: recover(ref, { ...frame, ...factors, ...nominal }), calculated: calculatedPa }, ...extra });

test("recovery combines axial, bending and torsion and ignores the action sign", () => {
  const cfg = { ...frame, ...unit, z: 2, area: 4 };
  const s = recover({ force: [8, 0, 0], moment: [12, 0, 6] }, cfg);
  assert.ok(Math.abs(s - Math.hypot(2 + 3, 2*3)) < 1e-12);
  assert.ok(Math.abs(recover({ force: [-8, 0, 0], moment: [-12, 0, -6] }, cfg) - s) < 1e-12);
  assert.ok(Math.abs(recover({ force: [8, 0, 0], moment: [0, 0, 6] }, { ...cfg, axial: false, pressurePa: 1 }) - 4) < 1e-12);
});

test("the same rule on different actions is an action error with no recovery part", () => {
  const got = attributeEnd(end(recover(moved, { ...frame, ...factors, ...nominal })));
  assert.equal(got.cause, "actions");
  assert.equal(got.basis, "own nominal");
  assert.ok(Math.abs(got.recoveryMpa) < 1e-9 && got.actionMpa > LIMITS.stressMpa);
});

test("a calculation without the printed factors is named and split from the action part", () => {
  const calc = recover(moved, { ...frame, ...unit, ...nominal }), got = attributeEnd(end(calc));
  assert.equal(got.cause, "unit factors");
  const same = recover(moved, { ...frame, ...factors, ...nominal });
  assert.ok(Math.abs(got.actionMpa - (same - end(calc).stressPa.reference)/1e6) < 1e-9);
  assert.ok(Math.abs(got.recoveryMpa - (calc - same)/1e6) < 1e-9);
});

test("a calculation on another section is named by that section", () => {
  assert.equal(attributeEnd(end(recover(moved, { ...frame, ...factors, ...corroded }))).cause, "section own corroded");
});

test("nothing is said when the reference does not close or no listed departure fits", () => {
  const open = end(1e6);
  open.stressPa.reference *= 1.2;
  assert.deepEqual(attributeEnd(open), { cause: "reference not reproduced" });
  const odd = attributeEnd(end(1.37*recover(moved, { ...frame, ...factors, ...nominal })));
  assert.equal(odd.cause, "unattributed");
  assert.equal(odd.candidates, 0);
});

test("two departures that fit equally well stay unattributed", () => {
  // With no axial force, dropping it changes nothing, so it must not compete with the real cause.
  const noForce = { force: [0, 0, 0], moment: ref.moment }, calc = recover(noForce, { ...frame, ...unit, ...nominal });
  const got = attributeEnd({ ...end(calc), reference: noForce, calculated: noForce,
    stressPa: { reference: recover(noForce, { ...frame, ...factors, ...nominal }), calculated: calc } });
  assert.equal(got.cause, "unit factors");
  // Equal sections under two names are indistinguishable.
  const twin = attributeEnd({ ...end(recover(moved, { ...frame, ...factors, ...corroded })),
    sections: [nominal, corroded, { ...corroded, name: "adjacent corroded" }] });
  assert.equal(twin.cause, "unattributed");
});

test("corrosion allowance is inherited by blank legs", () => {
  const c = corrosion('<PIPINGELEMENT FROM_NODE="1" TO_NODE="2" CORR_ALLOW="2"/><PIPINGELEMENT FROM_NODE="2" TO_NODE="3" CORR_ALLOW="-1.010100">');
  assert.deepEqual([...c], [["1>2", 0.002], ["2>3", 0.002]]);
});

test("a study reads both exports, proves the reference basis and reports counts only", () => {
  const input = '<LENGTH LABEL="mm."/><DIAMETER LABEL="mm."/><THICKNESS LABEL="mm."/>' +
    '<PIPINGELEMENT FROM_NODE="1" TO_NODE="2" DELTA_X="1000" DELTA_Y="-1.010100" DELTA_Z="-1.010100" DIAMETER="100" WALL_THICK="10" CORR_ALLOW="2"/>';
  const slp = 5e6;
  const printed = { EXP: recover(ref, { ...frame, ...factors, ...nominal }), SUS: recover(ref, { ...frame, ...factors, ...corroded, pressurePa: slp }) };
  const pair = (tag, v) => `<${tag} FROM="${v}" TO="${v}"/>`;
  const report = name => ["STRESS_REPORT", "COMPONENT_STRESS_REPORT"].map(r => `<${r} LOADCASE="${name}">` +
    '<ELEMENT FROM_NODE="1" TO_NODE="2" STRESS_UNITS=" KPa">' + pair("CODE_STRESS", printed[name]/1e3) + pair("SIF_IN_PLANE", 2) +
    pair("SIF_OUT_PLANE", 2) + pair("SIF_TORSION", 1) + pair("SIF_AXIAL", 1) + pair("SLP", slp/1e3) + `</ELEMENT></${r}>`).join("");
  const rows = (quantity, ends) => ends.flatMap(([node, to, calc, actions]) => [
    { quantity: "End force", node, to, reference: ref.force.map(v => v/1e3), calculated: actions.force.map(v => v/1e3) },
    { quantity: "End moment", node, to, reference: ref.moment.map(v => v/1e3), calculated: actions.moment.map(v => v/1e3) },
    { quantity, node, to, reference: [printed[quantity === "End S_E" ? "EXP" : "SUS"]/1e6], calculated: [calc/1e6] }]);
  const compared = { cases: [
    { name: "EXP", rows: rows("End S_E", [[1, 2, recover(moved, { ...frame, ...unit, ...nominal }), moved],
      [2, 1, recover(moved, { ...frame, ...factors, ...nominal }), moved]]) },
    { name: "SUS", rows: rows("End S_L", [[1, 2, recover(moved, { ...frame, ...factors, ...nominal, pressurePa: slp }), moved],
      [2, 1, recover(ref, { ...frame, ...factors, ...corroded, pressurePa: slp }), ref]]) },
    { name: "GONE", rows: rows("End S_E", [[1, 2, 0, moved]]) }] };
  const total = summarize([study(input, report("EXP") + report("SUS"), compared)]);
  assert.deepEqual(total.S_E.causes, { "unit factors": 1, actions: 1, "no reference report": 1 });
  assert.deepEqual(total.S_E.referenceBasis, { "own nominal": 2 });
  assert.equal(total.S_E.target, 3);
  assert.deepEqual(total.S_L.causes, { "section own nominal": 1 });
  assert.deepEqual(total.S_L.referenceBasis, { "own corroded": 2 });
  assert.deepEqual(total.S_L.check, { ends: 1, reproduced: 1 });
  assert.ok(total.S_E.partsMpa.actions.recovery.peak < 1e-9);
  assert.ok(!/"(node|to|from|key)"/.test(JSON.stringify(total)));
});

// Invented layout: a straight leg 1>2, then a bend leg 2>3 with stations 31 (near) and 32 (mid), then 3>4.
// The report prints 1>2 through a generated node 90 and the bend through its stations.
const UNITS = '<LENGTH LABEL="mm."/><DIAMETER LABEL="mm."/><THICKNESS LABEL="mm."/>';
const legXml = (from, to, d, extra = "", body = "") => `<PIPINGELEMENT FROM_NODE="${from}" TO_NODE="${to}" DELTA_X="${d[0]}" DELTA_Y="${d[1]}" ` +
  `DELTA_Z="-1.010100" DIAMETER="100" WALL_THICK="10" ${extra}>${body}</PIPINGELEMENT>`;
const BEND = '<BEND RADIUS="150" NODE1="32" ANGLE1="-2.020200" NODE2="31" ANGLE2="0" NODE3="0" ANGLE3="0"/>';
const layout = (bend = BEND, tail = legXml(3, 4, [0, 1000])) => UNITS + legXml(1, 2, [1000, 0]) + legXml(2, 3, [1000, 0], "", bend) + tail;
const printedMap = (pairs, code = 40e3) => new Map(pairs.map(([from, to, c = code]) => [`${from}>${to}`, { from, to, CODE_STRESS: [c, c + 1e3] }]));
const CHAIN = [[1, 90], [90, 2], [2, 31], [31, 32], [32, 3]];
const find = (pairs, node, to, mpa, xml = layout()) => { const model = legs(xml); return locate(printedMap(pairs), model, owners(model), node, to, mpa); };

test("a run printed in pieces is located at its outer element ends", () => {
  const near = find(CHAIN, 1, 2, 40), far = find(CHAIN, 2, 1, 41);
  assert.deepEqual([near.key, near.end, near.via], ["1>90", 0, "split"]);
  assert.deepEqual([far.key, far.end, far.via], ["90>2", 1, "split"]);
  assert.equal(near.owner.leg.to, 2);
  // Whole bend leg, and a run that stops at a generated station.
  const bend = find(CHAIN, 3, 2, 41), station = find(CHAIN, 2, 32, 40);
  assert.deepEqual([bend.key, bend.end, Boolean(bend.owner.path)], ["32>3", 1, true]);
  assert.deepEqual([station.key, station.end, station.via], ["2>31", 0, "split"]);
  // A record under the same pair is taken as printed, in either direction, with no further test.
  assert.deepEqual(find([[1, 2]], 2, 1, 999), { key: "1>2", end: 1, owner: find([[1, 2]], 1, 2, 0).owner, via: "direct" });
});

test("a split run is refused when the print does not single out one leg and one end", () => {
  // The stress printed at the outer end must be the reference stress of the run end.
  assert.deepEqual(find(CHAIN, 1, 2, 40 + 2*LIMITS.printMpa), { why: "printed stress differs" });
  assert.deepEqual(find(CHAIN, 2, 1, 40), { why: "printed stress differs" });
  assert.equal(find(CHAIN, 1, 2, 40 + 0.9*LIMITS.printMpa).via, "split");
  // Two printed chains, a loop and no chain at all.
  assert.deepEqual(find([...CHAIN, [1, 91], [91, 2]], 1, 2, 40), { why: "no single printed chain" });
  assert.deepEqual(find([...CHAIN, [2, 92], [92, 1]], 1, 2, 40), { why: "no single printed chain" });
  assert.deepEqual(find([[1, 90], [32, 3]], 1, 2, 40), { why: "no single printed chain" });
  // Nodes that are not on one input leg: the section may change on the way.
  assert.deepEqual(find(CHAIN, 1, 3, 40), { why: "no single input leg" });
  assert.deepEqual(find(CHAIN, 1, 31, 40), { why: "no single input leg" });
  // The chain passes a node the input uses elsewhere, here the end of a branch.
  const branch = layout() + legXml(50, 90, [0, 500]);
  assert.deepEqual(find(CHAIN, 1, 2, 40, branch), { why: "chain crosses an input node" });
  // Another bend's station is an input node too.
  const other = layout().replace('NODE2="31"', 'NODE2="90"');
  assert.deepEqual(find(CHAIN, 1, 2, 40, other), { why: "chain crosses an input node" });
  // A rigid leg and a duplicated leg are not used.
  assert.deepEqual(find(CHAIN, 1, 2, 40, layout().replace("></PIPINGELEMENT>", "><RIGID /></PIPINGELEMENT>")), { why: "no single input leg" });
  assert.deepEqual(find(CHAIN, 1, 2, 40, layout() + legXml(1, 2, [1000, 0])), { why: "no single input leg" });
  // A bend with no single next leg has no known axis past its start.
  assert.deepEqual(find(CHAIN, 3, 2, 41, layout(BEND, "")), { why: "bend geometry unavailable" });
});

test("a study attributes a split run and keeps it unresolved when the print disagrees", () => {
  const input = UNITS + legXml(1, 2, [1000, 0]);
  const exp = recover(ref, { ...frame, ...factors, ...nominal });
  const pair = (tag, a, b = a) => `<${tag} FROM="${a}" TO="${b}"/>`;
  const piece = (from, to, sif, code) => `<ELEMENT FROM_NODE="${from}" TO_NODE="${to}" STRESS_UNITS=" KPa">` + pair("CODE_STRESS", ...code) +
    pair("SIF_IN_PLANE", sif[0]) + pair("SIF_OUT_PLANE", sif[1]) + pair("SIF_TORSION", 1) + pair("SIF_AXIAL", 1) + pair("SLP", 0) + "</ELEMENT>";
  const report = (sif, shift = 0) => ["STRESS_REPORT", "COMPONENT_STRESS_REPORT"].map(r => `<${r} LOADCASE="EXP">` +
    piece(1, 90, sif, [exp/1e3 + shift, 1]) + piece(90, 2, sif, [1, exp/1e3 + shift]) + `</${r}>`).join("");
  const calc = recover(moved, { ...frame, ...unit, ...nominal });
  const compared = { cases: [{ name: "EXP", rows: [[1, 2], [2, 1]].flatMap(([node, to]) => [
    { quantity: "End force", node, to, reference: ref.force.map(v => v/1e3), calculated: moved.force.map(v => v/1e3) },
    { quantity: "End moment", node, to, reference: ref.moment.map(v => v/1e3), calculated: moved.moment.map(v => v/1e3) },
    { quantity: "End S_E", node, to, reference: [exp/1e6], calculated: [calc/1e6] }]) }] };
  const good = summarize([study(input, report([2, 2]), compared)]).S_E;
  assert.deepEqual(good.causes, { "unit factors": 2 });
  assert.deepEqual(good.records, { all: { split: 2 }, target: { split: 2 } });
  // The same print 20 kPa off is not the run end: nothing is attributed and the end stays listed.
  const off = summarize([study(input, report([2, 2], 20), compared)]).S_E;
  assert.deepEqual(off.causes, { "no reference record": 2 });
  assert.deepEqual(off.records.target, { "printed stress differs": 2 });
  assert.equal(off.target, 2);
  // Unequal factors on a straight piece have no known plane, split or not.
  assert.deepEqual(summarize([study(input, report([2, 3]), compared)]).S_E.causes, { "unknown plane": 2 });
  assert.ok(!/"(node|to|from|key)"/.test(JSON.stringify(good)));
});

test("measured end factors must reproduce both the calculated and bending-only stress",()=>{
  const applied={reported:[2,2],bending:[2.6,2.6],axial:1.4,torsion:1.2};
  const cfg={...frame,...factors,...nominal,iA:applied.axial,iT:applied.torsion};
  applied.withReportedBendingMpa=recover(moved,cfg)/1e6;
  const actual=recover(moved,{...cfg,iIn:2.6,iOut:2.6});
  assert.equal(attributeEnd(end(actual,{applied})).cause,"applied end factors");
  for(const change of [{withReportedBendingMpa:null},{withReportedBendingMpa:0},{reported:[1,1]},{bending:[2.6,2.7]},{axial:5}]){
    assert.notEqual(attributeEnd(end(actual,{applied:{...applied,...change}})).cause,"applied end factors");
  }
});

test("a plane comes only from joint geometry that agrees with itself", () => {
  const axis = [1, 0, 0];
  const up = planeAt(axis, [], [[-2, 0, 0], [0, 3, 0]]); // collinear run and one branch
  assert.ok(Math.abs(Math.abs(up[2]) - 1) < 1e-12);
  assert.equal(planeAt(axis, [], [[-1, 0, 0]]), null);
  assert.equal(planeAt(axis, [], [[0, 1, 0], [0, 0, 1]]), null); // two branches, two planes
  const bend = { axis: [-1, 0, 0], normal: [0, 1, 0] };
  assert.deepEqual(planeAt(axis, [bend], []), [0, 1, 0]);
  assert.equal(planeAt(axis, [{ ...bend, axis: [0, 0, 1] }], []), null); // bend does not leave along this end
  assert.equal(planeAt(axis, [bend], [[0, 1, 0]]), null); // bend and branch disagree
});

test("unequal applied factors need a plane and must pass both checks in it", () => {
  const one = { iIn: 1, iOut: 1, iT: 1, iA: 1 }, cfg = { ...frame, ...nominal };
  const used = { iIn: 2.4, iOut: 1.3, iT: 1.6, iA: 1.3 };
  const calc = recover(moved, { ...cfg, ...used }), trial = recover(moved, { ...cfg, ...used, iIn: 1, iOut: 1 })/1e6;
  const applied = { reported: [1, 1], bending: [2.4, 1.3], axial: 1.3, torsion: 1.6, withReportedBendingMpa: trial };
  const at = (plane, a = applied, f = frame) => attributeEnd({ ...end(calc), printed: one, frame: { ...f, plane }, applied: a,
    stressPa: { reference: recover(ref, { ...cfg, ...one }), calculated: calc } }).cause;
  assert.equal(at(true), "applied end factors");
  assert.equal(at(false), "unattributed");
  assert.equal(at(true, { ...applied, withReportedBendingMpa: trial + 1 }), "unattributed");
  // The same factors in the wrong plane do not rebuild the calculated stress.
  assert.equal(at(true, applied, { axis: [1, 0, 0], normal: [0, 1, 0] }), "unattributed");
});

test("own nominal and corroded wall that both fit are named with the wall left open", () => {
  const thin = { name: "own corroded", ...section(OD, WALL - 1e-5) }, big = { name: "adjacent nominal", ...section(2*OD, WALL) };
  const base = end(recover(moved, { ...frame, ...unit, ...nominal }));
  const got = attributeEnd({ ...base, sections: [big, nominal, thin], stressPa: { ...base.stressPa, reference: recover(ref, { ...frame, ...factors, ...big }) } });
  assert.equal(got.basis, "adjacent nominal");
  assert.equal(got.cause, "section own either wall + unit factors");
  // Different legs are still not merged.
  const twin = attributeEnd({ ...base, sections: [big, nominal, { ...nominal, name: "other nominal" }],
    stressPa: { ...base.stressPa, reference: recover(ref, { ...frame, ...factors, ...big }) } });
  assert.equal(twin.cause, "unattributed");
});

test("a reference section outside the candidates needs bending and torsion to agree on it", () => {
  const hidden = section(1.4*OD, WALL), z = hidden.z, m = ref.moment;
  const bendingPa = factors.iIn*Math.hypot(m[1], m[2])/z, torsionPa = -Math.abs(m[0])/(2*z);
  const printed = { ...factors, bendingPa, torsionPa }, sections = [nominal, corroded];
  assert.equal(outside(ref, sections, printed, frame), true);
  const open = { ...end(1e6), printed };
  open.stressPa.reference = recover(ref, { ...frame, ...factors, ...hidden });
  assert.deepEqual(attributeEnd(open), { cause: "reference section outside candidates" });
  assert.equal(outside(ref, sections, { ...printed, torsionPa: torsionPa*1.2 }, frame), false); // components disagree
  assert.equal(outside(ref, [...sections, { name: "adjacent nominal", ...hidden }], printed, frame), false); // it is a candidate
  assert.equal(outside(ref, sections, { ...printed, iOut: 3 }, frame), false); // plane would enter
  assert.equal(outside(ref, sections, factors, frame), false); // no printed components
  // Torsion too small to tell the sections apart proves nothing.
  const flat = { force: ref.force, moment: [1, 1500, -1200] };
  assert.equal(outside(flat, sections, { ...factors, bendingPa, torsionPa: -1/(2*z) }, frame), false);
});

test("A heated primary case must independently reproduce pressure thrust on both sections", () => {
  const name = "CASE 2 (SUS) W+T2+P1+H";
  const input = UNITS + '<PRESSURE LABEL="bars" FACTOR="0.068946"/>' +
    legXml(1, 2, [1000,0], 'PRESSURE1="100"') +
    legXml(2, 3, [1000,0], 'PRESSURE1="-1.010100"').replace('WALL_THICK="10"', 'WALL_THICK="5"');
  // 10 MPa over each bore plus 5 kN tension, in N and mm. No moment or intensification.
  const slp = bore => 10*bore**2/(100**2-bore**2);
  const stress = bore => slp(bore) + 5000/(Math.PI/4*(100**2-bore**2));
  const pair = (tag,v) => `<${tag} FROM="${v}" TO="${v}"/>`;
  const output = ["STRESS_REPORT", "COMPONENT_STRESS_REPORT"].map(tag =>
    `<${tag} LOADCASE="${name}"><ELEMENT FROM_NODE="1" TO_NODE="2" STRESS_UNITS=" KPa">` +
    ["SIF_IN_PLANE","SIF_OUT_PLANE","SIF_AXIAL","SIF_TORSION"].map(k=>pair(k,1)).join("") +
    pair("CODE_STRESS",stress(90)*1e3) + pair("SLP",slp(90)*1e3) + `</ELEMENT></${tag}>`).join("");
  const row = (quantity,reference,calculated=reference) => ({node:2,to:1,quantity,reference,calculated});
  const c = { name, primarySustained:true, rows:[
    row("End force",[5,0,0]), row("End moment",[0,0,0]), row("End S_L",[stress(90)],[stress(80)]),
  ], endFactors:[{node:2,toward:1,bending:[1,1],reported:[1,1],axial:1,torsion:1}] };
  const cause = (xml, data=c) => study(xml, output, {cases:[data]}).S_L.causes["own section and pressure thrust"];
  assert.equal(cause(input),1);
  assert.equal(cause(input.replace('LABEL="bars" FACTOR="0.068946"', 'LABEL="KPa" FACTOR="6.894757"')
    .replace('PRESSURE1="100"', 'PRESSURE1="10000"')),1);
  for (const xml of [
    input.replace('PRESSURE1="100"', 'PRESSURE1="80"'),
    input.replace('PRESSURE1="100"', 'PRESSURE1="-1.0101"'),
    input.replace('PRESSURE1="-1.010100"', 'PRESSURE1="90"'),
    input.replace('WALL_THICK="5"', 'WALL_THICK="6"'),
    input.replace('LABEL="bars"', 'LABEL="KPa"'),
    input + legXml(2,4,[0,1000],'PRESSURE1="100"'),
  ]) assert.equal(cause(xml),undefined);
  assert.equal(cause(input,{...c,primarySustained:false}),undefined);
  assert.equal(cause(input,{...c,endFactors:[]}),undefined);
});

test("a section past the flexible legs closes only when it also reproduces both printed components", () => {
  const far = { name: "rigid adjacent nominal", extended: true, ...section(0.15, 0.012) };
  const x = { ...frame, ...factors, ...far };
  const bendingPa = 2*Math.hypot(ref.moment[1], ref.moment[2])/far.z, torsionPa = -Math.abs(ref.moment[0])/(2*far.z);
  const make = (printed, sections = [nominal, corroded, far]) => ({ ...end(recover(moved, { ...frame, ...unit, ...nominal })), sections,
    printed: { ...factors, ...printed }, stressPa: { reference: recover(ref, x), calculated: recover(moved, { ...frame, ...unit, ...nominal }) } });
  const got = attributeEnd(make({ bendingPa, torsionPa }));
  assert.equal(got.basis, "rigid adjacent nominal");
  assert.equal(got.cause, "section own nominal + unit factors");
  assert.ok(components(ref, far, { ...factors, bendingPa, torsionPa }, frame) && !components(ref, nominal, { ...factors, bendingPa, torsionPa }, frame));
  // The total alone is not enough: a contradicting component, a missing one or unequal factors refuse the closure.
  for (const printed of [{ bendingPa: bendingPa + 0.1e6, torsionPa }, { bendingPa, torsionPa: torsionPa*1.5 }, { bendingPa }, {}])
    assert.deepEqual(attributeEnd(make(printed)), { rejected: true, cause: "reference not reproduced" });
  // Without the flag the same section closes on the total as before, and an earlier candidate keeps priority.
  assert.equal(attributeEnd(make({}, [nominal, corroded, { ...far, extended: false }])).basis, "rigid adjacent nominal");
  assert.equal(attributeEnd(make({ bendingPa, torsionPa }, [{ ...far, name: "adjacent nominal", extended: false }, far])).basis, "adjacent nominal");
});

test("a study offers the rigid neighbour and the leg past a lone neighbour, and nothing further", () => {
  const big = section(0.15, 0.012), cfg = { ...frame, ...factors, ...big };
  const el = (from, to, extra, body = "") => `<PIPINGELEMENT FROM_NODE="${from}" TO_NODE="${to}" DELTA_X="1000" DELTA_Y="-1.010100" DELTA_Z="-1.010100" ${extra}>${body}</PIPINGELEMENT>`;
  const first = el(1, 2, 'DIAMETER="100" WALL_THICK="10"'), blank = 'WALL_THICK="-1.010100"';
  const rigid = UNITS + first + el(2, 3, 'DIAMETER="150" WALL_THICK="12"', "<RIGID />");
  const onward = UNITS + first + el(2, 3, `DIAMETER="150" ${blank}`) + el(3, 4, 'DIAMETER="-1.010100" WALL_THICK="12"');
  const small = 'DIAMETER="100" WALL_THICK="10"', branched = onward + el(2, 5, small), forked = onward + el(3, 6, small);
  const pair = (tag, v) => `<${tag} FROM="${v}" TO="${v}"/>`;
  const bending = 2*Math.hypot(ref.moment[1], ref.moment[2])/big.z/1e3, torsion = Math.abs(ref.moment[0])/(2*big.z)/1e3;
  const report = (b = bending) => ["STRESS_REPORT", "COMPONENT_STRESS_REPORT"].map(r => `<${r} LOADCASE="EXP">` +
    '<ELEMENT FROM_NODE="1" TO_NODE="2" STRESS_UNITS=" KPa">' + pair("CODE_STRESS", recover(ref, cfg)/1e3) + pair("SIF_IN_PLANE", 2) + pair("SIF_OUT_PLANE", 2) +
    pair("SIF_TORSION", 1) + pair("SIF_AXIAL", 1) + pair("SLP", 0) + pair("BENDING_STRESS", b) + pair("TORSION_STRESS", torsion) + `</ELEMENT></${r}>`).join("");
  const compared = { cases: [{ name: "EXP", rows: [
    { quantity: "End force", node: 2, to: 1, reference: ref.force.map(v => v/1e3), calculated: moved.force.map(v => v/1e3) },
    { quantity: "End moment", node: 2, to: 1, reference: ref.moment.map(v => v/1e3), calculated: moved.moment.map(v => v/1e3) },
    { quantity: "End S_E", node: 2, to: 1, reference: [recover(ref, cfg)/1e6], calculated: [recover(moved, { ...frame, ...unit, ...nominal })/1e6] }] }] };
  const run = (xml, out = report()) => summarize([study(xml, out, compared)]).S_E;
  assert.deepEqual(run(rigid).referenceBasis, { "rigid adjacent nominal": 1 });
  assert.deepEqual(run(rigid).causes, { "section own nominal + unit factors": 1 });
  assert.deepEqual(run(onward).referenceBasis, { "beyond adjacent nominal": 1 });
  // A second leg at the node, or a fork past the neighbour, leaves no single onward leg.
  for (const xml of [branched, forked]) assert.deepEqual(run(xml).causes, { "reference section outside candidates": 1 });
  // A printed bending stress that contradicts the section refuses the closure and is counted.
  const refused = run(rigid, report(bending*1.01));
  assert.deepEqual(refused.causes, { "reference not reproduced": 1 });
  assert.equal(refused.rejectedByComponents, 1);
  assert.equal(run(rigid).rejectedByComponents, 0);
});

test("Installed pressure on a corroded rigid neighbour needs two bores, the applied factors and independent bending substitution", () => {
  const name = "CASE 2 (SUS) W+P1";
  const input = UNITS + '<PRESSURE LABEL="KPa" FACTOR="6.894757"/>' +
    legXml(1,2,[1000,0],'CORR_ALLOW="2" PRESSURE1="10000"') +
    legXml(2,3,[200,0],'CORR_ALLOW="-1.010100" PRESSURE1="-1.010100"','<RIGID TYPE="Valve"/>')
      .replace('DIAMETER="100"', 'DIAMETER="150"').replace('WALL_THICK="10"', 'WALL_THICK="8"') +
    legXml(3,4,[1000,0],'PRESSURE1="9000"');
  // Direct check in N, mm and MPa. Loads are at the far end and act on the member.
  const stress=(od,t,i)=>{
    const bore=od-2*t, area=Math.PI/4*(od**2-bore**2), z=Math.PI/32*(od**4-bore**4)/od;
    const slp=10*(Math.PI/4*bore**2)/area, bend=i*2e6/z, twist=4e5/(2*z);
    return {slp,bend,twist,total:Math.hypot(slp+5000/area+bend,2*twist)};
  };
  const ref=stress(150,6,2), here=stress(100,8,1);
  const pair=(tag,v)=>`<${tag} FROM="${v}" TO="${v}"/>`;
  const output=["STRESS_REPORT","COMPONENT_STRESS_REPORT"].map(tag=>
    `<${tag} LOADCASE="${name}"><ELEMENT FROM_NODE="1" TO_NODE="2" STRESS_UNITS=" KPa">`+
    pair("SIF_IN_PLANE",2)+pair("SIF_OUT_PLANE",2)+pair("SIF_AXIAL",1)+pair("SIF_TORSION",1)+
    pair("BENDING_STRESS",ref.bend*1e3)+pair("TORSION_STRESS",ref.twist*1e3)+
    pair("CODE_STRESS",ref.total*1e3)+pair("SLP",ref.slp*1e3)+`</ELEMENT></${tag}>`).join("");
  const row=(quantity,reference,calculated=reference)=>({node:2,to:1,quantity,reference,calculated});
  const data={name,rows:[row("End force",[5,0,0]),row("End moment",[0.4,2,0]),row("End S_L",[ref.total],[here.total])],
    endFactors:[{node:2,toward:1,bending:[1,1],reported:[2,2],axial:1,torsion:1,withReportedBendingMpa:stress(100,8,2).total}]};
  const find=(xml,c=data)=>study(xml,output,{cases:[c]}).S_L.causes;
  const key="own section and pressure thrust + unit factors";
  assert.deepEqual(find(input),{[key]:1});
  for(const xml of [input.replace('PRESSURE1="-1.010100"', 'PRESSURE1="11000"'),input.replace('KPa','bar'),
    input.replace('CORR_ALLOW="2"', 'CORR_ALLOW="0"'),input.replace('PRESSURE1="10000"', 'PRESSURE1=""'),
    input.replace('FACTOR="6.894757"', 'FACTOR="1"')]) assert.equal(find(xml)[key],undefined);
  assert.equal(find(input,{...data,endFactors:[{...data.endFactors[0],withReportedBendingMpa:0}]})[key],undefined);
});
