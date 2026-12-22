import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { planBasis, readPlans, replacePlan } from "../src/line-plan.ts";
import { lineSchedule, lineGroups } from "../src/line-schedule.ts";
import { planSpools } from "../src/line-spools.ts";
import { lineDrawing, registerCsv } from "../src/line-drawing.ts";
import { buildLineReview } from "../src/line-review.ts";
import { checkPipingClasses, pipingClassRules } from "../src/piping-class.ts";
import { checkWelds, readWelds, weldNodes, weldTable } from "../src/line-weld.ts";

const net = normalizeBundle(
  JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-review.json", import.meta.url), "utf8")),
).network;
const groups = lineGroups(lineSchedule(net, () => undefined));
const line = groups.find((g) => g.number === "CW-102").schedule;
const shop = { id: "W-01", node: 13, place: "shop", detail: "Butt weld, pipe to elbow", source: "D-01 rev A" };
const field = { id: "W-02", node: 13, place: "field", detail: "Butt weld, closing", source: "D-01 rev A" };
const welds = [shop, field];
const plan = { line: "CW-102", basis: planBasis(net, line), breaks: [], allowances: [] };
const info = { project: "Example", title: "CW-102", warningCount: 0, networkSha256: "a".repeat(64) };
const marks = (svg) => [...svg.matchAll(/data-weld="([^"]+)"/g)].map((m) => m[1]);

test("a weld-only plan persists, and plans without welds keep their earlier shape", () => {
  const input = structuredClone({ ...plan, welds });
  const edited = replacePlan(net, input);
  input.welds[0].node = 14;
  const reopened = normalizeBundle({ network: JSON.parse(JSON.stringify(edited)) }).network;
  assert.deepEqual(reopened.linePlans, [{ ...plan, welds }]);
  assert.equal(planBasis(reopened, line), plan.basis);
  assert.deepEqual(replacePlan(edited, plan), net);
  assert.deepEqual(replacePlan(edited, { ...plan, welds: [] }), net);
  assert.equal("welds" in readPlans([{ ...plan, breaks: [13] }])[0], false);
  assert.equal("welds" in readPlans([{ ...plan, breaks: [13], welds: [] }])[0], false);
});

test("invalid and duplicate entries and nodes off the line are rejected", () => {
  for (const bad of [
    { id: "" },
    { id: "=W1" },
    { id: "W 1" },
    { id: "W".repeat(21) },
    { node: undefined },
    { node: 1.5 },
    { node: "13" },
    { place: "" },
    { place: "Shop" },
    { detail: " " },
    { source: "" },
    { source: "a\nb" },
    { detail: "x".repeat(161) },
  ])
    assert.throws(() => readWelds([{ ...shop, ...bad }], "CW-102"), undefined, JSON.stringify(bad));
  for (const bad of [{}, null, [null], [1]]) assert.throws(() => readWelds(bad, "CW-102"));
  assert.throws(() => readWelds([shop, { ...field, id: "w-01" }], "CW-102"), /Duplicate weld ID/);
  assert.throws(() => checkWelds(line, [{ ...shop, node: 9999 }]), /W-01 is at N9999/);
  checkWelds(line, welds);
  const saved = replacePlan(net, { ...plan, welds });
  const other = { ...plan, line: "CW-101", welds: [shop] };
  assert.throws(() => replacePlan(saved, other), /already recorded on CW-102/);
  assert.equal(replacePlan(saved, { ...other, welds: [{ ...shop, node: 1 }] }).linePlans.length, 2);
});

test("splits and nodes create no weld, and a shared boundary weld is listed on both spools", () => {
  const spools = planSpools(net, line, [13]);
  assert.equal(weldTable(net, line, [], spools, [13]).length, 1);
  assert.deepEqual(marks(lineDrawing(line, { ...info, breaks: [13] })), []);
  const [, a, b] = weldTable(net, line, welds, spools, [13]);
  assert.equal(a[7], "SP-01, SP-02");
  assert.match(a[8], /Shop weld at a manual split/);
  assert.doesNotMatch(b[8], /split/);
  for (const s of spools) assert.equal(weldTable(net, s.line, welds, spools, [13], line).length, 3);
  const inner = weldNodes(spools[0].line).find((n) => n.id !== 13).id;
  assert.equal(weldTable(net, spools[1].line, [{ ...shop, node: inner }], spools, [13], line).length, 1);
  const csv = registerCsv(weldTable(net, line, [{ ...shop, detail: "=1+1" }], spools, [13]), info);
  assert.match(csv, /W-01,N13,[^,]*,Shop,'=1\+1,D-01 rev A/);
  const headers = csv.split("\r\n")[0].split(",");
  assert.equal(new Set(headers).size, headers.length);
});

test("drawings label each weld once, and report callouts that do not fit", () => {
  for (const flip of [false, true]) {
    const svg = lineDrawing(line, { ...info, welds }, 0, flip);
    assert.deepEqual(marks(svg), ["W-01", "W-02"]);
    assert.match(svg, /W-01  ·  Shop/);
    assert.match(svg, /W-02  ·  Field/);
    assert.doesNotMatch(svg, /NaN|do not fit/);
  }
  const many = Array.from({ length: 200 }, (_, i) => ({ ...shop, id: "W-" + i }));
  const svg = lineDrawing(line, { ...info, welds: many });
  const missing = Number(svg.match(/(\d+) callouts do not fit/)[1]);
  assert.equal(marks(svg).length + missing, 200);
  const plain = lineDrawing(line, info);
  assert.equal(lineDrawing(line, { ...info, welds: [] }), plain);
});

test("the line package prints the register and callouts only when welds were entered", () => {
  const classes = new Map(
    checkPipingClasses(net, pipingClassRules(net.pipingClasses), undefined, () => undefined).map((c) => [c.id, c]),
  );
  const build = (list) =>
    buildLineReview(net, line, planSpools(net, line, [13]), { ...info, breaks: [13] }, true, classes, [], [], [], list);
  const html = build(welds);
  assert.match(html, /Weld register · entered records only, no fabrication approval/);
  assert.match(html, /Butt weld, closing/);
  assert.equal(html.match(/data-weld%3D%22W-02/g).length, 3);
  assert.doesNotMatch(build(undefined), /Weld register/);
  assert.throws(() => build([{ ...shop, node: 9999 }]), /not on this line/);
});

test("Welds at shared nodes cross-reference the other line in both registers and exports", () => {
  const station = normalizeBundle(
    JSON.parse(readFileSync(new URL("../../docs/examples/industrial-station.json", import.meta.url), "utf8")),
  ).network;
  const lines = lineGroups(lineSchedule(station, () => undefined));
  const classes = new Map(
    checkPipingClasses(station, pipingClassRules(station.pipingClasses), undefined, () => undefined).map((c) => [c.id, c]),
  );
  station.linePlans = readPlans(["HW-101", "HW-103"].map((number, i) => ({
    ...plan, line: number, welds: [{ ...shop, id: "W-" + i, node: 1 }],
  })));
  for (const [index, current] of station.linePlans.entries()) {
    const other = station.linePlans[1 - index];
    const schedule = lines.find((g) => g.number === current.line).schedule;
    const spools = planSpools(station, schedule, []);
    const rows = weldTable(station, schedule, current.welds, spools, []);
    assert.equal(rows.length, 2);
    const reference = other.line + " / " + other.welds[0].id;
    assert.ok(rows[1][8].includes(reference));
    assert.ok(!rows[1][8].includes(current.line + " / "));
    assert.ok(registerCsv(rows, info).includes(reference));
    const html = buildLineReview(station, schedule, spools, { ...info, title: current.line }, true,
      classes, [], [], [], current.welds);
    assert.ok(html.includes(reference));
    assert.ok(html.includes("manual reconciliation"));
  }
});

test("Weld CSV guards fullwidth formula prefixes in user text", () => {
  for (const prefix of "＝＋－＠") {
    const rows = weldTable(net, line, [{ ...shop, detail: " " + prefix + "1" }], [], []);
    assert.ok(registerCsv(rows, info).includes("' " + prefix + "1"));
  }
});
