import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { assignLine, withLineChanges } from "../src/line-spec.ts";
import {
  areaStatus,
  checkPipingClasses,
  classColumns,
  designColumns,
  npsMm,
  parsePipingClasses,
  pipingClassCsv,
  pipingClassesJson,
  pipingClassRules,
  unmatchedScenarios,
} from "../src/piping-class.ts";
import { componentColumns, componentIdentity, unmatchedDatasheets } from "../src/class-component.ts";

const load = () =>
  normalizeBundle(JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url))))
    .network;
const suction = [1, 2, 3, 4, 5, 6, 7],
  discharge = [19, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
function cooling() {
  const net = load();
  let draft = assignLine(net, new Map(), new Set(suction), {
    number: "CW-101",
    service: "Suction",
    pipingClass: "T1",
  });
  draft = assignLine(net, draft, new Set(discharge), { number: "CW-102", service: "Discharge", pipingClass: "T1" });
  return withLineChanges(net, draft);
}
// Invented values that exercise the comparison. They are not a piping specification.
const rule = (extra = {}) => ({
  name: "T1",
  revision: "A",
  source: "Test data",
  limitSource: "Test data",
  minTemperatureC: 0,
  sizes: [{ dnMin: 50, dnMax: 200, schedules: ["40"], material: "ASTM A106 Gr. B" }],
  minBendRadiusNps: 1.5,
  limits: [
    { maxTemperatureC: 50, maxPressureBarG: 10 },
    { maxTemperatureC: 100, maxPressureBarG: 8 },
  ],
  ...extra,
});
const pressures = (net, pa) => new Map(net.nodes.map((n) => [n.id, pa]));
const check = (net, r = rule(), pa = 3e5) => checkPipingClasses(net, pipingClassRules([r]), pressures(net, pa));
const run = (rows, id) => rows.find((r) => r.id === id);
const texts = (row, status) =>
  row.findings
    .filter((f) => f.status === status)
    .map((f) => f.text)
    .join("; ");

test("P-101 lines pass only what the class covers and the pump stays unassigned", () => {
  const net = cooling(),
    before = structuredClone(net),
    rows = check(net);
  assert.deepEqual(net, before);
  assert.equal(rows.length, 19);
  assert.equal(rows.filter((r) => r.status === "within").length, 18);
  assert.equal(run(rows, 18).status, "unassigned");
  assert.match(texts(run(rows, 1), "within"), /Bend R 229 mm, minimum 228\.6 mm/);
});

test("Absent rules, classes and sources never pass", () => {
  const net = cooling();
  assert.equal(run(checkPipingClasses(net, []), 1).status, "undefined");
  const bare = check(net, { name: "T1" });
  assert.ok(suction.every((id) => run(bare, id).status !== "within"));
  assert.equal(areaStatus(run(bare, 1), "Size"), "undefined");
  assert.equal(areaStatus(run(bare, 1), "Limits"), "undefined");
  assert.equal(run(check(net, rule({ source: "" })), 1).status, "missing");
  assert.equal(run(check(net, rule({ limitSource: "" })), 1).status, "missing");
  assert.equal(run(check(net, rule({ minTemperatureC: undefined })), 3).status, "undefined");
  for (const id of suction) net.edges.find((e) => e.id === id).lineSpec.pipingClass = "";
  assert.match(texts(run(check(net), 1), "missing"), /CW-101 has no piping class/);
});

test("Size, schedule and material are matched as one combination", () => {
  const net = cooling(),
    size = (s) => rule({ sizes: [{ ...rule().sizes[0], ...s }] });
  assert.match(texts(run(check(net, size({ dnMax: 100 })), 1), "deviation"), /DN150 is outside/);
  assert.match(texts(run(check(net, size({ schedules: ["80"] })), 1), "deviation"), /Sch 40 is not listed/);
  assert.match(texts(run(check(net, size({ material: "Other" })), 1), "deviation"), /A106 Gr\. B is not listed/);
  const split = rule({
    sizes: [
      { ...rule().sizes[0], schedules: ["80"] },
      { ...rule().sizes[0], material: "Other" },
    ],
  });
  assert.equal(areaStatus(run(check(net, split), 1), "Size"), "deviation");
  net.edges[0].material = "gone";
  assert.equal(areaStatus(run(check(net), 1), "Size"), "missing");
  net.edges[1].kind.schedule = "80";
  assert.equal(run(check(net), 2).status, "deviation");
});

test("Pressure uses the hotter row and solved pump pressures", () => {
  const net = cooling();
  assert.match(texts(run(checkPipingClasses(net, pipingClassRules([rule()])), 8), "missing"), /network has a pump/);
  assert.equal(run(check(net, rule(), 10e5), 8).status, "within");
  assert.match(texts(run(check(net, rule(), 10.1e5), 8), "deviation"), /10\.1 bar\(g\), limit 10/);
  net.conditions[0].temperatureC = 50.1;
  assert.match(texts(run(check(net, rule(), 9e5), 8), "deviation"), /limit 8/);
  net.conditions[0].temperatureC = 101;
  assert.match(texts(run(check(net), 8), "deviation"), /above 100/);
  net.conditions[0].temperatureC = -1;
  assert.match(texts(run(check(net), 8), "deviation"), /below 0/);
  net.conditions = [];
  assert.equal(areaStatus(run(check(net), 8), "Limits"), "missing");
});

test("Run temperatures count and absolute pressures are flagged", () => {
  const net = cooling();
  net.edges[0].hydraulicData.temperatureC = 120;
  net.edges[1].hydraulicData.pressureAbsPa = 4e5;
  assert.equal(run(check(net), 1).status, "deviation");
  assert.match(texts(run(check(net), 2), "missing"), /bar\(a\)/);
});

test("Bends, miters, branches and joints follow their own rules", () => {
  const net = cooling();
  assert.ok(Math.abs(npsMm(80) - 76.2) < 1e-9);
  assert.equal(npsMm(77), undefined);
  assert.match(texts(run(check(net, rule({ minBendRadiusNps: 3 })), 1), "deviation"), /minimum 457\.2/);
  net.stressData.miterBends = { 1: { joints: 2 } };
  assert.equal(run(check(net), 1).status, "undefined");
  assert.equal(run(check(net, rule({ miters: "prohibited" })), 1).status, "deviation");
  net.stressData.joints = { 4: "threaded" };
  assert.equal(run(check(net, rule({ joints: [] })), 3).status, "deviation");
  assert.equal(run(check(net, rule({ joints: ["threaded"] })), 3).status, "within");
  net.nodes.push({ ...structuredClone(net.nodes[3]), id: 90, position: [1.1, 1.5, 3] });
  net.edges.push({ ...structuredClone(net.edges[2]), id: 90, from: 4, to: 90 });
  assert.match(
    texts(run(check(net, rule({ joints: ["threaded"], branches: [] })), 90), "missing"),
    /Branch type at N4/,
  );
  net.stressData.branches = { 4: "weldingTee" };
  assert.equal(run(check(net, rule({ joints: ["threaded"], branches: [] })), 90).status, "deviation");
  assert.equal(run(check(net, rule({ joints: ["threaded"], branches: ["weldingTee"] })), 90).status, "within");
});

test("Unrecorded corners, recorded sections and equipment need review", () => {
  const net = cooling();
  net.edges[0].kind.bendRadiusM = 0;
  assert.match(texts(run(check(net), 1), "missing"), /Corner at N2/);
  net.stressData.sections = { 3: { odM: 0.1683, wallM: 0.00711 } };
  assert.match(texts(run(check(net), 3), "missing"), /Recorded section 168\.3 × 7\.11/);
  net.edges.find((e) => e.id === 18).lineSpec = { ...net.edges[0].lineSpec };
  assert.match(texts(run(check(net), 18), "missing"), /Pump rating/);
});

test("Rules survive JSON and reject bad input", () => {
  const rules = pipingClassRules([rule({ branches: ["weldingTee"], joints: [], miters: "prohibited" })]);
  assert.deepEqual(parsePipingClasses(pipingClassesJson(rules)), rules);
  assert.deepEqual(pipingClassRules(JSON.parse(JSON.stringify(rules))), rules);
  assert.deepEqual(pipingClassRules(undefined), []);
  assert.throws(() => parsePipingClasses('{"classes":[]}'), /Not a piping class file/);
  assert.throws(() => pipingClassRules([rule(), rule()]), /defined twice/);
  assert.throws(
    () => pipingClassRules([rule({ limits: [{ maxTemperatureC: NaN, maxPressureBarG: 1 }] })]),
    /limit row 1 temperature/,
  );
  assert.throws(
    () => pipingClassRules([rule({ sizes: [{ dnMin: 200, dnMax: 50, schedules: ["40"], material: "x" }] })]),
    /exceeds/,
  );
  assert.throws(() => pipingClassRules([rule({ branches: ["toString"] })]), /unknown type/);
  assert.throws(() => pipingClassRules("x"), /must be a list/);
});

test("The CSV lists every run with its source and guards formulas", () => {
  const net = cooling();
  net.edges[0].name = "=1+1";
  const lines = pipingClassCsv(check(net), "Plant, A", "abc").trimEnd().split("\r\n");
  assert.equal(lines.length, 20);
  assert.equal(lines[0], classColumns.join(","));
  assert.match(
    lines[1],
    /^CW-101,Suction,T1,A,Test data,Test data,E1,'=1\+1,Pipe,150,40,ASTM A106 Gr\. B,Within rules,/,
  );
  assert.match(lines[1], /"Plant, A",abc$/);
  assert.match(
    lines.find((l) => l.includes(",E18,")),
    /No line number,Not checked/,
  );
});

test("Imported edge cases and hot run fluid use the matching pressure limit", () => {
  const net = cooling();
  net.stressData = { cases: { OPE1: { edges: { 1: { pressurePa: 9e5, temperatureC: 80 } } } } };
  const rows = check(net);
  assert.match(texts(run(rows, 1), "deviation"), /OPE1 E1 9 bar\(g\), limit 8/);
  assert.equal(run(rows, 2).status, "within");
  net.edges[1].hydraulicData.temperatureC = 80;
  assert.match(texts(run(check(net, rule(), 9e5), 2), "deviation"), /Solved N.*at 80 °C/);
});

const blocked = (extra = {}) => ({
  name: "Blocked outlet",
  line: "CW-102",
  source: "Test datasheet",
  pressureBarG: 9,
  temperatureC: 40,
  ...extra,
});
const designed = (...scenarios) => rule({ designScenarios: scenarios });
const designTexts = (row, status) =>
  row.design.findings
    .filter((f) => f.status === status)
    .map((f) => f.text)
    .join("; ");

test("Classes without scenarios keep their results, file and CSV", () => {
  const net = cooling(),
    rows = check(net);
  assert.ok(rows.every((r) => !("design" in r)));
  assert.equal(pipingClassesJson([rule({ designScenarios: [] })]), pipingClassesJson([rule()]));
  assert.ok(!pipingClassesJson([rule()]).includes("designScenarios"));
  assert.equal(pipingClassCsv(rows, "n", "s").split("\r\n")[0], classColumns.join(","));
});

test("P-101 blocked outlet deviates without changing the operating result", () => {
  const net = cooling(),
    before = check(net),
    rows = check(net, designed(blocked({ pressureBarG: 12 })));
  assert.deepEqual(
    rows.map(({ status, findings }) => ({ status, findings })),
    before.map(({ status, findings }) => ({ status, findings })),
  );
  for (const id of discharge) {
    assert.equal(run(rows, id).status, "within");
    assert.equal(run(rows, id).design.status, "deviation");
  }
  assert.match(designTexts(run(rows, 8), "deviation"), /Blocked outlet: 12 bar\(g\) at 40 °C, limit 10/);
  for (const id of suction) assert.equal(run(rows, id).design.status, "missing");
  assert.match(designTexts(run(rows, 1), "missing"), /No design scenario entered for line CW-101/);
  assert.equal(run(rows, 18).design, undefined);
});

test("The entered temperature selects the limit, with no interpolation", () => {
  const net = cooling(),
    at = (extra, r = {}) => run(check(net, { ...designed(blocked(extra)), ...r }), 8).design;
  assert.equal(at({}).status, "within");
  assert.equal(at({ pressureBarG: 10, temperatureC: 50 }).status, "within");
  assert.equal(at({ temperatureC: 50.1 }).status, "deviation");
  assert.equal(at({ temperatureC: 101 }).status, "deviation");
  assert.equal(at({ temperatureC: -1 }).status, "deviation");
  assert.equal(at({ pressureBarG: -0.5 }).status, "undefined");
  assert.equal(at({ source: "" }).status, "missing");
  assert.equal(at({}, { limitSource: "" }).status, "missing");
  assert.equal(at({}, { minTemperatureC: undefined }).status, "undefined");
  assert.equal(at({}, { limits: [], minTemperatureC: undefined }).status, "undefined");
});

test("The worst scenario governs, and equipment and mistyped lines never pass", () => {
  const net = cooling();
  const two = run(check(net, designed(blocked(), blocked({ name: "Hot", temperatureC: 90 }))), 8).design;
  assert.equal(two.scenarios, 2);
  assert.equal(two.status, "deviation");
  assert.match(designTexts(two && { design: two }, "within"), /^Blocked outlet/);
  const typo = designed(blocked(), blocked({ name: "Surge", line: "CW-12" }));
  assert.deepEqual(unmatchedScenarios(net, [typo]), [{ pipingClass: "T1", line: "CW-12", scenario: "Surge" }]);
  assert.match(designTexts(run(check(net, typo), 8), "missing"), /CW-12 has no run/);
  net.edges.find((e) => e.id === 18).lineSpec = { ...net.edges.find((e) => e.id === 8).lineSpec };
  assert.match(designTexts(run(check(net, designed(blocked())), 18), "missing"), /Pump rating/);
});

test("Scenarios survive project and rule files and reject bad input", () => {
  const net = cooling(),
    rules = pipingClassRules([designed(blocked())]);
  assert.deepEqual(parsePipingClasses(pipingClassesJson(rules)), rules);
  net.pipingClasses = rules;
  const saved = normalizeBundle(JSON.parse(JSON.stringify({ network: net }))).network;
  assert.deepEqual(pipingClassRules(saved.pipingClasses), rules);
  for (const [extra, error] of [
    [{ name: " " }, /needs a name/],
    [{ line: "" }, /needs a line number/],
    [{ pressureBarG: undefined }, /pressure must be a number/],
    [{ pressureBarG: -2 }, /pressure must be a number/],
    [{ temperatureC: NaN }, /temperature must be a number/],
    [{ temperatureC: "40" }, /temperature must be a number/],
  ])
    assert.throws(() => pipingClassRules([designed(blocked(extra))]), error);
  assert.throws(() => pipingClassRules([designed(blocked(), blocked())]), /repeats a design scenario/);
  assert.throws(() => pipingClassRules([rule({ designScenarios: {} })]), /must be a list/);
});

test("The CSV appends design results and guards scenario text", () => {
  const net = cooling(),
    csv = pipingClassCsv(check(net, designed(blocked({ name: "=1+1", source: "=2+2" }))), "n", "s"),
    lines = csv.trimEnd().split("\r\n");
  assert.equal(lines[0], [...classColumns, ...designColumns].join(","));
  const row = (id) => lines.find((l) => l.includes(",E" + id + ","));
  assert.match(row(8), /,n,s,1,Within rules,"?Within rules: =1\+1: 9 bar/);
  assert.match(row(8), /'=1\+1: =2\+2"?$/);
  assert.match(row(1), /,0,Missing data,/);
  assert.match(row(18), /,0,Not checked,No design scenarios entered for this class,$/);
});

const wallRule = (params = {}) =>
  rule({
    sizes: [
      { ...rule().sizes[0], minRemainingWallMm: 5.22125, millTolerancePct: 12.5, minCorrosionMm: 1, ...params },
    ],
  });
const area150 = () => Math.PI * 0.00711 * (0.1683 - 0.00711);
const checkWallRow = (net, r = wallRule(), area = area150) =>
  run(checkPipingClasses(net, pipingClassRules([r]), pressures(net, 3e5), area), 1);
test("wall comparison uses unrounded values and preserves an explicit zero section allowance", () => {
  const net = cooling();
  net.stressData = { ...net.stressData, corrosionAllowanceM: 0.001 };
  const r = checkWallRow(net);
  assert.equal(r.wall.status, "within");
  assert.equal(r.status, "within");
  assert.equal(r.wall.allowanceBasis, "Network");
  assert.ok(Math.abs(r.wall.remainingMm - 5.22125) < 1e-10);
  assert.equal(checkWallRow(net, wallRule({ minRemainingWallMm: 5.221251 })).status, "deviation");
  net.stressData.sections = { 1: { odM: 0.1683, wallM: 0.008, corrosionAllowanceM: 0 } };
  const local = checkWallRow(net);
  assert.equal(local.wall.basis, "Recorded section");
  assert.equal(local.wall.remainingMm, 7);
  assert.equal(local.wall.corrosionMm, 0);
  assert.equal(local.wall.status, "deviation");
  assert.equal(local.status, "deviation");
  assert.equal(checkWallRow(net, wallRule({ minCorrosionMm: 0 })).status, "missing");
});
test("missing catalogue sizes, invalid overrides and missing sources stay unresolved", () => {
  const net = cooling();
  net.stressData = { corrosionAllowanceM: 0.001 };
  assert.equal(checkWallRow(net, wallRule(), () => undefined).wall.status, "missing");
  assert.equal(checkWallRow(net, { ...wallRule(), source: "" }).wall.status, "missing");
  net.stressData.sections = { 1: { odM: 0.1683, wallM: 0.1 } };
  assert.equal(checkWallRow(net).wall.status, "missing");
  net.stressData = {};
  assert.equal(checkWallRow(net).wall.status, "deviation");
  assert.equal(checkWallRow(net).wall.allowanceBasis, "Model default");
});
test("incomplete, invalid or conflicting size limits reject the file before comparison", () => {
  for (const v of [
    { millTolerancePct: undefined },
    { millTolerancePct: 100 },
    { minCorrosionMm: -1 },
    { minRemainingWallMm: 0 },
    { minRemainingWallMm: NaN },
  ]) {
    assert.throws(() => pipingClassRules([wallRule(v)]));
  }
  const r = wallRule();
  r.sizes.push({ ...rule().sizes[0], dnMin: 200 });
  assert.throws(() => pipingClassRules([r]), /overlapping wall/);
  r.sizes[1].dnMin = 201;
  r.sizes[1].dnMax = 300;
  assert.doesNotThrow(() => pipingClassRules([r]));
});
test("sourced wall records round-trip, optional CSV columns identify unchecked components", () => {
  const net = cooling();
  net.stressData = { corrosionAllowanceM: 0.001 };
  const raw = pipingClassesJson([wallRule()]);
  assert.equal(JSON.parse(raw).version, 2);
  assert.equal(JSON.parse(pipingClassesJson([rule()])).version, 1);
  const rules = parsePipingClasses(raw);
  assert.deepEqual(rules, pipingClassRules([wallRule()]));
  const rows = checkPipingClasses(net, rules, pressures(net, 3e5), area150);
  const csv = pipingClassCsv(rows, "n", "s");
  assert.match(csv, /Catalogue,7.11,12.5,Network,1,1,5.22125,5.22125,Within rules/);
  assert.match(csv, /Not checked\r\n/);
  assert.equal(run(rows, 18).wall, undefined);
});

// Datasheet values below are invented, like the class values above.
const VALVE = 10,
  FLANGE = 12;
function fitted() {
  const net = cooling(),
    valve = run(net.edges, VALVE);
  valve.name = "HV-101";
  valve.kind = { kind: "valve", dn: 150, schedule: "40", minorLossK: 0.2 };
  net.stressData = { ...net.stressData, inlineComponents: { [FLANGE]: { kind: "flange", massKg: 20 } } };
  return net;
}
const sheet = (net, id, extra = {}) => ({
  identity: componentIdentity(net, run(net.edges, id)),
  source: "DS-1 rev A p. 2",
  ratingClass: "Test 10",
  material: "Body X",
  dn: 150,
  minTemperatureC: 0,
  limits: [
    { maxTemperatureC: 50, maxPressureBarG: 10 },
    { maxTemperatureC: 100, maxPressureBarG: 6 },
  ],
  ...extra,
});
const accepted = ["valve", "flange"].map((type) => ({
  type,
  dnMin: 50,
  dnMax: 200,
  ratingClass: "test 10",
  material: "Body X",
}));
const withSheets = (net, extra = {}, ruleExtra = {}) =>
  rule({
    componentRules: accepted,
    componentDatasheets: [sheet(net, VALVE, extra), sheet(net, FLANGE, extra)],
    ...ruleExtra,
  });

test("Sourced datasheets resolve valves and flanges, and only them", () => {
  const net = fitted(),
    legacy = check(net),
    rows = check(net, withSheets(net));
  for (const id of [VALVE, FLANGE]) {
    assert.equal(run(legacy, id).status, "missing");
    assert.ok(!("component" in run(legacy, id)));
    assert.equal(run(rows, id).status, "within");
    assert.equal(run(rows, id).component.status, "within");
  }
  assert.deepEqual(run(rows, 8), { ...run(legacy, 8), rule: run(rows, 8).rule });
  const none = run(check(net, rule({ componentRules: accepted })), VALVE);
  assert.equal(none.component.status, "missing");
  assert.equal(none.component.sheet, undefined);
  net.stressData.inlineComponents[FLANGE].kind = "inline";
  assert.equal(run(check(net, withSheets(fitted())), FLANGE).status, "missing");
});

test("Incomplete or incompatible datasheets never pass", () => {
  const net = fitted(),
    at = (extra, ruleExtra) => run(check(net, withSheets(net, extra, ruleExtra)), VALVE).component.status;
  for (const extra of [{ source: "" }, { ratingClass: "" }, { material: "" }, { dn: undefined }, { limits: [] }])
    assert.equal(at(extra), "missing", JSON.stringify(extra));
  assert.equal(at({ minTemperatureC: undefined }), "undefined");
  assert.equal(at({}, { componentRules: [] }), "undefined");
  assert.equal(at({}, { componentRules: [accepted[1]] }), "undefined");
  for (const extra of [{ dn: 100 }, { ratingClass: "Test 20" }, { material: "Body Y" }, { minTemperatureC: 40 }])
    assert.equal(at(extra), "deviation", JSON.stringify(extra));
  assert.equal(at({}, { componentRules: [{ ...accepted[0], dnMax: 100 }] }), "deviation");
});

test("Datasheet limits cover operating, solved and run fluid values", () => {
  const net = fitted(),
    own = (pa) => run(check(net, withSheets(net), pa), VALVE);
  assert.equal(
    run(checkPipingClasses(net, pipingClassRules([withSheets(net)])), VALVE).component.status,
    "missing",
  );
  assert.equal(own(10.5e5).component.status, "deviation");
  net.conditions[0].temperatureC = 80;
  const row = own(7e5);
  assert.equal(row.component.status, "deviation");
  assert.equal(row.status, "deviation");
  assert.match(texts(row, "deviation"), /^Datasheet: Solved N.*7 bar\(g\), limit 6/);
  net.conditions[0].temperatureC = 32;
  run(net.edges, VALVE).hydraulicData = { temperatureC: 80 };
  assert.equal(own(7e5).component.status, "deviation");
});

test("Datasheets are compared with design scenarios separately", () => {
  const net = fitted(),
    at = (scenario, extra) =>
      run(check(net, withSheets(net, extra, { designScenarios: scenario ? [blocked(scenario)] : [] })), VALVE);
  assert.equal(at({}).component.designStatus, "within");
  assert.equal(at({}).design.status, "within");
  const hot = at({ pressureBarG: 7, temperatureC: 90 });
  assert.equal(hot.component.status, "within");
  assert.equal(hot.component.designStatus, "deviation");
  assert.match(designTexts(hot, "deviation"), /^Datasheet: Blocked outlet: 7 bar\(g\) at 90 °C, limit 6/);
  assert.match(designTexts(hot, "within"), /^Blocked outlet: .*limit 8/);
  assert.equal(at({ line: "CW-101" }).component.designStatus, "missing");
  assert.equal(at({ source: "" }).component.designStatus, "missing");
  assert.equal(at({}, { source: "" }).component.designStatus, "missing");
  assert.equal(at({}, { limits: [] }).component.designStatus, "missing");
  assert.equal(at().component.designStatus, undefined);
});

test("A changed run makes its datasheet out of date until confirmed", () => {
  const changes = {
    tag: (e) => (e.name = "HV-102"),
    DN: (e) => (e.kind.dn = 100),
    schedule: (e) => (e.kind.schedule = "80"),
    line: (e) => (e.lineSpec.number = "CW-103"),
    "valve control": (e) => (e.kind.control = { type: "check" }),
    "end node": (e) => (e.to = 1),
  };
  for (const [name, change] of Object.entries(changes)) {
    const net = fitted(),
      r = withSheets(net, {}, { designScenarios: [blocked()] });
    change(run(net.edges, VALVE));
    const row = run(check(net, r), VALVE);
    assert.equal(row.component.status, "missing", name);
    assert.equal(row.component.designStatus, "missing", name);
    assert.ok(row.component.changes[0].startsWith(name), row.component.changes[0]);
    assert.ok(!row.findings.some((f) => f.text.startsWith("Datasheet: ")));
    r.componentDatasheets[0].identity = componentIdentity(net, run(net.edges, VALVE));
    assert.deepEqual(run(check(net, r), VALVE).component.changes, []);
  }
  const net = fitted(),
    r = withSheets(net);
  run(net.edges, VALVE).kind = structuredClone(run(net.edges, 8).kind);
  net.edges = net.edges.filter((e) => e.id !== FLANGE);
  assert.match(texts(run(check(net, r), VALVE), "missing"), /no longer a valve or flange/);
  assert.deepEqual(
    unmatchedDatasheets(net, [r]).map((u) => [u.run, u.reason]),
    [
      [VALVE, "the run is no longer a valve or flange"],
      [FLANGE, "the run no longer exists"],
    ],
  );
});

test("Datasheets survive project and rule files and reject bad input", () => {
  const net = fitted(),
    rules = pipingClassRules([withSheets(net)]),
    json = pipingClassesJson(rules);
  assert.equal(JSON.parse(json).version, 3);
  assert.deepEqual(parsePipingClasses(json), rules);
  net.pipingClasses = rules;
  const saved = normalizeBundle(JSON.parse(JSON.stringify({ network: net }))).network;
  assert.deepEqual(pipingClassRules(saved.pipingClasses), rules);
  assert.equal(run(check(saved, saved.pipingClasses[0]), VALVE).component.status, "within");
  const one = sheet(net, VALVE);
  for (const [extra, error] of [
    [{ componentDatasheets: [one, one] }, /two datasheets for E10/],
    [{ componentDatasheets: [{ ...one, identity: undefined }] }, /run must be a whole number/],
    [{ componentDatasheets: [{ ...one, identity: { ...one.identity, type: "pump" } }] }, /valve or a flange/],
    [{ componentDatasheets: [{ ...one, dn: NaN }] }, /DN must be a number/],
    [{ componentDatasheets: [{ ...one, minTemperatureC: 101 }] }, /exceeds its last limit/],
    [{ componentDatasheets: [{ ...one, limits: [one.limits[0], one.limits[0]] }] }, /repeats a limit/],
    [{ componentRules: [{ ...accepted[0], ratingClass: "" }] }, /needs a rating class/],
    [{ componentRules: [{ ...accepted[0], dnMin: 300 }] }, /exceeds/],
  ])
    assert.throws(() => pipingClassRules([rule(extra)]), error);
});

test("The CSV appends datasheet evidence and guards its text", () => {
  const net = fitted(),
    r = withSheets(net, { source: "=1+1" }),
    lines = pipingClassCsv(check(net, r), "n", "s").trimEnd().split("\r\n"),
    row = (id) => lines.find((l) => l.includes(",E" + id + ","));
  assert.equal(lines[0], [...classColumns, ...componentColumns].join(","));
  assert.match(
    row(VALVE),
    /,Valve,Within rules,Not checked,'=1\+1,150,Test 10,Body X,0,10 bar\(g\) up to 50 °C; 6/,
  );
  assert.match(row(VALVE), /E10 \/ HV-101 \/ CW-102 \/ DN150 Sch 40/);
  assert.match(row(8), /,n,s,,Not checked,Not checked,,,,,,,,$/);
});

test("Valve and flange records cannot suppress run section, schedule or corrosion checks", () => {
  for (const id of [VALVE, FLANGE]) {
    const net = fitted();
    const current = () =>
      run(
        checkPipingClasses(
          net,
          pipingClassRules([withSheets(net, {}, { sizes: wallRule().sizes })]),
          pressures(net, 3e5),
          area150,
        ),
        id,
      );
    net.stressData.corrosionAllowanceM = 0.001;
    assert.equal(current().status, "within");
    net.stressData.corrosionAllowanceM = 0;
    assert.equal(current().status, "deviation");
    assert.equal(current().wall.status, "deviation");
    net.stressData.corrosionAllowanceM = 0.001;
    net.stressData.sections = { [id]: { odM: 0.1683, wallM: 0.002 } };
    assert.equal(current().status, "deviation");
    assert.equal(current().wall.basis, "Recorded section");
    net.stressData.sections[id].wallM = 0.008;
    assert.equal(current().status, "missing");
    delete net.stressData.sections;
    run(net.edges, id).kind.schedule = "10";
    assert.equal(current().status, "deviation");
  }
});

test("Design scenarios require an accepted component with complete rating, material and DN", () => {
  const net = fitted();
  for (const [extra, expected] of [
    [{ dn: undefined }, "missing"],
    [{ material: "" }, "missing"],
    [{ ratingClass: "" }, "missing"],
    [{ dn: 100 }, "deviation"],
    [{ material: "Other" }, "deviation"],
    [{ ratingClass: "Class 300" }, "deviation"],
  ]) {
    const rules = withSheets(net, extra, { designScenarios: [blocked()] });
    for (const id of [VALVE, FLANGE]) {
      const row = run(check(net, rules), id);
      assert.equal(row.design.status, expected);
      assert.equal(row.component.designStatus, expected);
    }
  }
});

test("Deleted component records stay visible in results CSV even if the class has no matching components", () => {
  const net = fitted(),
    r = withSheets(net, {}, { designScenarios: [blocked()] });
  r.componentDatasheets[0].identity.tag = "=example";
  net.edges = net.edges.filter((e) => ![VALVE, FLANGE].includes(e.id));
  const rows = check(net, r);
  const lines = pipingClassCsv(rows, "Test", "sha", unmatchedDatasheets(net, [r]))
    .trimEnd()
    .split("\r\n");
  assert.equal(lines.length, rows.length + 3);
  const missing = lines.slice(-2);
  assert.match(missing[0], /E10,'=example,Unmatched datasheet/);
  for (const record of missing) {
    assert.equal(record.split(",").length, lines[0].split(",").length);
    assert.match(record, /Missing data.*the run no longer exists,Test,sha/);
  }
});
