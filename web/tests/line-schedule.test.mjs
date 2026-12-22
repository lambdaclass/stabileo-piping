import { assignLine, restoreLineSpecs, restoreLoopLine, restoreSupportLines, withLineChanges } from "../src/line-spec.ts";
import { lineGroups, lineListCsv } from "../src/line-schedule.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, pipe_metal_area_m2 as area, generate_bom_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { PipingEngine, toWasmNetwork } from "../src/engine.ts";
import { catalogueSize, lineSchedule, scheduleColumns, scheduleCsv, scheduleFilename, scheduleMatches } from "../src/line-schedule.ts";
import { applySheet, draftNetwork, pasteBlock, editablePipes } from "../src/pipe-sheet.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const fixture = (file) => normalizeBundle(JSON.parse(read("../../docs/examples/" + file + ".json"))).network;
const bom = (net) => {
  const raw = JSON.parse(generate_bom_json(JSON.stringify(toWasmNetwork(net))));
  const found = [raw, raw.data, raw.bom, raw.data?.bom].find((x) => x?.pipeItems);
  assert.ok(found, "BOM response");
  return found;
};
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, a + " vs " + b);

const node = (id, position, support = { kind: "free" }) => ({ id, position, support, hydraulic: { kind: "junction", demandM3S: 0 } });
const pipe = (id, from, to, extra = {}) => ({ id, from, to, material: "cs",
  kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, ...extra } });
const model = (nodes, edges, extra = {}) => ({ name: "L-100", nodes, edges, materials: { cs: { name: "A106 Gr. B" } }, obstacles: [], conditions: [], ...extra });

// A strict reader catches broken quoting that a split on commas would hide.
function parse(csv) {
  const rows = [[]];
  const cell = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n)/y;
  while (cell.lastIndex < csv.length) {
    const m = cell.exec(csv);
    assert.ok(m, "malformed CSV");
    rows.at(-1).push(m[1].startsWith('"') ? m[1].slice(1, -1).replaceAll('""', '"') : m[1]);
    if (m[2] === "\r\n" && cell.lastIndex < csv.length) rows.push([]);
  }
  const [header, ...body] = rows;
  for (const row of body) assert.equal(row.length, header.length);
  return body.map((row) => Object.fromEntries(header.map((h, i) => [h, row[i]])));
}

test("The pump installation lists one continuous route and agrees with the BOM", () => {
  const net = fixture("cooling-water-p101"), before = structuredClone(net);
  const s = lineSchedule(net, area), b = bom(net);
  assert.deepEqual(net, before);
  assert.equal(s.routes, 1);
  assert.equal(s.rows.length, net.edges.length);
  for (const [i, row] of s.rows.entries()) if (i) assert.equal(row.from.id, s.rows[i - 1].to.id);
  near(s.pipeLengthM, b.totalPipeLengthM, 1e-6);
  assert.equal(s.supports, b.supports.reduce((n, x) => n + x.count, 0));
  assert.equal(s.rows.filter((r) => r.bend).length, b.fittings.reduce((n, f) => n + f.count, 0));
  const pump = s.rows.find((r) => r.kind === "Pump");
  assert.equal(pump.tag, "P-101");
  near(pump.lengthM, 0.9);
  assert.equal(pump.odM, undefined);
  assert.equal(pump.straightM, undefined);
  assert.deepEqual([s.minZ, s.maxZ], [1.1, 4.6]);
});

test("Every catalogue wall matches the dimensions behind the BOM", () => {
  let checked = 0;
  for (const dn of [15, 20, 25, 32, 40, 50, 65, 80, 90, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 900, 1000, 1200])
    for (const schedule of ["5S", "5", "10S", "10", "20", "30", "STD", "40", "60", "XS", "80", "100", "120", "140", "160", "XXS"]) {
      if (!area(dn, schedule)) continue;
      const net = structuredClone(fixture("cooling-water-straight"));
      net.edges = [net.edges.find((e) => e.kind.kind === "pipe")];
      Object.assign(net.edges[0].kind, { dn, schedule });
      const [item] = bom(net).pipeItems, size = catalogueSize(dn, schedule, area);
      near(size.odM * 1000, item.odMm, 1e-6);
      near(size.wallM * 1000, item.wallMm, 1e-6);
      checked++;
    }
  assert.ok(checked > 100, String(checked));
  assert.equal(catalogueSize(150, "no such", area), undefined);
  assert.equal(catalogueSize(155, "40", area), undefined);
});

test("Straight lengths deduct both tangents and report overlaps", () => {
  const nodes = [node(1, [0, 0, 0]), node(2, [2, 0, 0]), node(3, [2, 0, 3]), node(4, [3, 0, 4])];
  const edges = [pipe(1, 1, 2, { bendRadiusM: 0.229 }), pipe(2, 2, 3, { bendRadiusM: 0.229 }), pipe(3, 3, 4)];
  const s = lineSchedule(model(nodes, edges), area);
  const t45 = 0.229 * Math.tan(Math.PI / 8);
  near(s.rows[0].bend.angleDeg, 90);
  near(s.rows[1].bend.angleDeg, 45);
  near(s.rows[0].straightM, 2 - 0.229);
  near(s.rows[1].straightM, 3 - 0.229 - t45);
  near(s.rows[2].straightM, Math.SQRT2 - t45);
  assert.equal(s.gaps, 0);
  nodes[2].position = [2, 0, 0.3];
  nodes[3].position = [3, 0, 0.3];
  const tight = lineSchedule(model(nodes, edges), area);
  assert.equal(tight.rows[1].straightM, undefined);
  assert.match(tight.rows[1].gaps.join(), /overlap by 158 mm/);
  near(tight.rows[1].lengthM, 0.3);
});

test("Branches, reversed runs and closed loops list each run once", () => {
  const nodes = [node(1, [0, 0, 0]), node(2, [1, 0, 0]), node(3, [2, 0, 0]), node(4, [1, 2, 0]), node(5, [1, 4, 0])];
  // E3 is drawn toward the tee, E4 away from the end of that branch.
  const edges = [pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 4, 2), pipe(4, 4, 5)];
  const s = lineSchedule(model(nodes, edges), area);
  assert.equal(s.routes, 3);
  assert.deepEqual(s.rows.map((r) => r.id).sort(), [1, 2, 3, 4]);
  const branch = s.rows.filter((r) => r.route === 3);
  assert.deepEqual(branch.map((r) => [r.id, r.against]), [[3, true], [4, false]]);
  assert.equal(branch[0].from.id, 4);
  assert.equal(s.gaps, 1);
  assert.match(s.rows[0].gaps[0], /N2 branch type not recorded/);
  const typed = lineSchedule(model(nodes, edges, { stressData: { branches: { 2: "weldingTee" } } }), area);
  assert.equal(typed.gaps, 0);
  assert.deepEqual(typed.rows[0].connections, ["Welding tee at N2"]);
  const loop = lineSchedule(model(nodes.slice(0, 3), [pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 3, 1)]), area);
  assert.deepEqual(loop.rows.map((r) => r.id), [1, 2, 3]);
  assert.equal(loop.routes, 1);
});

test("Missing data stays blank and is named", () => {
  const nodes = [node(1, [0, 0, 0], { kind: "spring", rateKnM: 50 }), node(2, [1, 0, 0]), node(3, [2, 0, 0]), node(4, [3, 0, 0]), node(5, [3, 0, 0])];
  const edges = [pipe(1, 1, 2, { schedule: "77" }), pipe(2, 2, 3, { dn: 100, bendRadiusM: 0.2 }), pipe(3, 3, 4, { dn: 100 }),
    { ...pipe(4, 4, 5), kind: { kind: "valve", dn: 100, schedule: "40", minorLossK: 1 } }, { ...pipe(5, 5, 9), material: "ghost" }];
  const s = lineSchedule(model(nodes, edges), area), gaps = s.rows.flatMap((r) => r.gaps).join("\n");
  for (const text of [/N1 spring cold load/, /DN150 Sch 77 is not in the catalogue/, /DN150 \/ DN100 at N2 has no reducer/, /N3 has a bend radius on a straight run/,
    /E4 has no length/, /E4 valve tag/, /E4 valve type/, /material ghost/, /N9 is missing/]) assert.match(gaps, text);
  assert.equal(s.rows[0].wallM, undefined);
  assert.equal(s.rows[1].straightM, undefined);
  const [first, , , , last] = parse(scheduleCsv(s));
  assert.equal(first["OD (mm)"] + first["Nominal wall (mm)"] + first["OD and wall source"], "");
  assert.equal(last["Length node to node (m)"] + last["To Z centreline (m)"] + last["Rise From to To (m)"], "");
  assert.throws(() => lineSchedule(model([...nodes, nodes[0]], edges), area), /duplicate node/);
  const taper = structuredClone(edges);
  taper[0].hydraulicData = { fittings: [{ kind: "transition" }] };
  assert.doesNotMatch(lineSchedule(model(nodes, taper), area).rows[0].gaps.join(), /reducer/);
});

test("Recorded sections replace the catalogue and rigid links stay out of the pipe total", () => {
  const nodes = [node(1, [0, 0, 0]), node(2, [1, 0, 0]), node(3, [2, 0, 0]), node(4, [2.2, 0.2, 0])];
  const sections = { 1: { odM: 0.17, wallM: 0.01, insulationThicknessM: 0.05 }, 2: { odM: 0.17, wallM: 0.01, rigidMassKg: 0 },
    3: { odM: 0.17, wallM: 0.01, bendArc: { radiusM: 0.2, normal: [0, 0, 1], angleRad: Math.PI / 2 } } };
  const s = lineSchedule(model(nodes, [pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 3, 4)], { stressData: { sections } }), area);
  assert.deepEqual(s.rows.map((r) => r.kind), ["Pipe", "Rigid link", "Bend chord"]);
  assert.deepEqual([s.rows[0].odM, s.rows[0].wallM, s.rows[0].sizeSource, s.rows[0].insulationM], [0.17, 0.01, "recorded", 0.05]);
  near(s.pipeLengthM, 1 + Math.hypot(0.2, 0.2));
  assert.equal(s.rows[2].straightM, undefined);
  const chord = parse(scheduleCsv(s))[2];
  assert.equal(chord["Bend radius at To (mm)"], "");
  assert.match(chord.Connections, /Bend chord, radius 200 mm/);
});

test("CSV keeps numbers numeric and neutralizes formulas in every text field", () => {
  const nodes = [node(1, [-12.5, 0, -0.75], { kind: "guide", clearanceM: 0.003, friction: 0.3 }), node(2, [1e-7, 0, 1e6])];
  nodes[0].name = '=HYPERLINK("http://x","y")';
  nodes[1].name = " \t@SUM(1)";
  const edge = { ...pipe(1, 1, 2), name: "+A,\r\nB", material: "-m" };
  const net = model(nodes, [edge], { name: "＝cmd", materials: { "-m": { name: "-2+3" } } });
  const csv = scheduleCsv(lineSchedule(net, area), {revision:"=1+1", networkSha256:"a".repeat(64), warningCount:2});
  const [row, ...rest] = parse(csv);
  assert.equal(rest.length, 0);
  assert.deepEqual(Object.keys(row), scheduleColumns);
  assert.equal(row.Line, "'＝cmd");
  assert.equal(row["Report revision"], "'=1+1");
  assert.equal(row["Network SHA-256"], "a".repeat(64));
  assert.equal(row["Original import warnings (network count)"], "2");
  assert.equal(row.Tag, "'+A,\r\nB");
  assert.equal(row.Material, "'-2+3");
  assert.equal(row["From tag"], "'" + nodes[0].name);
  assert.equal(row["To tag"], "'" + nodes[1].name);
  assert.equal(row["From X (m)"], "-12.5");
  assert.equal(row["From Z centreline (m)"], "-0.75");
  assert.equal(row["To X (m)"], "0");
  assert.equal(row["To Z centreline (m)"], "1000000");
  assert.equal(row["OD (mm)"], "168.3");
  assert.equal(row["Nominal wall (mm)"], "7.11");
  assert.equal(row["Support at From"], "Guide, gap 3 mm, friction 0.3");
  assert.equal(scheduleFilename("../Cooling water · P-101"), "cooling-water-p-101-line-schedule.csv");
  assert.equal(scheduleFilename("＝＝"), "line-schedule.csv");
});

test("The preview resolves a draft without changing the model or the atomic apply", () => {
  const net = fixture("cooling-water-p101"), before = structuredClone(net), pipes = editablePipes(net);
  const draft = pasteBlock(pipes, new Map(), 0, 1, "200\t80\n200\t80");
  const { network, changed } = draftNetwork(net, draft, area);
  assert.deepEqual([...changed], pipes.slice(0, 2).map((e) => e.id));
  assert.deepEqual(network, applySheet(net, draft, area));
  assert.deepEqual(net, before);
  assert.match(lineSchedule(network, area).rows.flatMap((r) => r.gaps).join(), /no reducer entry/);
  assert.throws(() => draftNetwork(net, pasteBlock(pipes, new Map(), 0, 1, "200\tbad"), area), /Unknown DN/);
  const same = pasteBlock(pipes, new Map(), 0, 2, " 40 ");
  assert.equal(draftNetwork(net, same, area).changed.size, 0);
  assert.throws(() => applySheet(net, same, area), /No changes/);
});

test("Filters match tags, materials, runs and nodes exactly", () => {
  const { rows } = lineSchedule(fixture("cooling-water-p101"), area);
  assert.equal(rows.filter((r) => scheduleMatches(r, "E1")).length, 1);
  assert.deepEqual(rows.filter((r) => scheduleMatches(r, "n2")).map((r) => [r.from.id, r.to.id]).flat().filter((x) => x === 2).length, 2);
  // The pump and both runs that share its tagged nozzle nodes.
  const pump = rows.findIndex((r) => r.kind === "Pump");
  assert.deepEqual(rows.filter((r) => scheduleMatches(r, "p-101")), rows.slice(pump - 1, pump + 2));
  assert.equal(rows.filter((r) => scheduleMatches(r, "")).length, rows.length);
});

test("Station examples keep every run and a finite total", () => {
  for (const file of ["twin-pump-station", "twin-pump-station-table5", "tee-comparison", "surge-branch", "pressure-double-tee", "blocked-corridor", "rack-bays"]) {
    const net = fixture(file), s = lineSchedule(net, area);
    assert.deepEqual(s.rows.map((r) => r.id).sort((a, b) => a - b), net.edges.map((e) => e.id).sort((a, b) => a - b), file);
    near(s.pipeLengthM, bom(net).totalPipeLengthM, 1e-5);
    assert.equal(parse(scheduleCsv(s)).length, net.edges.length);
  }
});

test("The schedule lists applied valve mass and respects the recorded section override", () => {
  const edge = { id: 1, from: 1, to: 2, name: "V-1", material: "cs",
    kind: { kind: "valve", dn: 100, schedule: "40", massKg: 45.359237, open: true, minorLossK: 1 } };
  const net = model([node(1, [0, 0, 0]), node(2, [1, 0, 0])], [edge]);
  const row = () => parse(scheduleCsv(lineSchedule(net, area)))[0];
  assert.equal(row()["Component mass (kg)"], "45.359237");
  assert.equal(row()["Mass source"], "valve");
  for (const value of [0, undefined, NaN, -1]) {
    edge.kind.massKg = value;
    assert.equal(row()["Component mass (kg)"], "");
    assert.match(row()["Data gaps"], /valve mass missing or zero/);
  }
  edge.kind.massKg = 200;
  const section = {odM: 0.1143, wallM: 0.00602};
  net.stressData = {sections: {1: section}};
  assert.equal(row()["Component mass (kg)"], "");
  assert.match(row()["Data gaps"], /Valve mass is not applied/);
  for (const value of [0, 62]) {
    section.rigidMassKg = value;
    assert.equal(row()["Component mass (kg)"], String(value));
    assert.equal(row()["Mass source"], "recorded rigid");
  }
});

test("Weighted spans are excluded from pipe stock, locked and validated on reopen",()=>{
  const original = fixture("cooling-water-straight");
  const pipe = original.edges.find(e=>e.kind.kind==="pipe" && !e.kind.bendRadiusM);
  const span = {kind:"flange",massKg:9.0718474};
  const load = (id,value) => normalizeBundle({network:{...original,stressData:{inlineComponents:{[id]:value}}}}).network;
  const net=load(pipe.id,span);
  const schedule=lineSchedule(net,area);
  const entry=schedule.rows.find(r=>r.id===pipe.id);
  assert.equal(entry.kind,"Flange");
  assert.equal(entry.componentMassKg,span.massKg);
  assert.ok(!editablePipes(net).find(e=>e.id===pipe.id));
  near(schedule.pipeLengthM,bom(net).totalPipeLengthM,1e-6);
  assert.throws(()=>load(123456,span),/inline component/);
  for (const massKg of [-1,0,Infinity,"9"]) assert.throws(()=>load(pipe.id,{...span,massKg}),/inline component/);
});

test("Line assignments preserve tags, include locked components and cannot give one line two classes", () => {
  const net=fixture("cooling-water-p101"), before=structuredClone(net);
  const spec={number:" CW-101 ",service:" Supply ",pipingClass:" A "};
  const draft=assignLine(net,new Map(),new Set([1,2,18]),spec);
  const conflict={...spec,pipingClass:"B"};
  assert.throws(()=>assignLine(net,draft,new Set([1]),conflict),/every run/);
  assert.throws(()=>assignLine(net,draft,new Set([1,2,3,9999]),spec),/Selection changed/);
  for(const bad of [" ","\n","e\t2","x".repeat(65),1]) {
    assert.throws(()=>assignLine(net,draft,new Set([1]),{...spec,number:bad}),/line number/i);
  }
  const changed=withLineChanges(net,draft);
  const pump=changed.edges.find(e=>e.id===18);
  assert.equal(pump.name,"P-101");
  assert.deepEqual(pump.lineSpec,{number:"CW-101",service:"Supply",pipingClass:"A"});
  const update=assignLine(net,draft,new Set([1,2,18]),conflict);
  assert.equal(withLineChanges(net,update).edges[0].lineSpec.pipingClass,"B");
  const undo=assignLine(net,draft,new Set([1,2,18]),null);
  assert.equal(undo.size,0);
  assert.deepEqual(net,before);
});

test("Line totals retain cross-line bend deductions, count shared seats once per line and escape CSV fields",()=>{
  const net=fixture("cooling-water-p101");
  const first={number:"=A1",service:'@Water,"cold"',pipingClass:"＋formula"};
  const lines=assignLine(net,new Map(),new Set([1,2,3]),first);
  const next=withLineChanges(net,lines);
  const full=lineSchedule(next,area);
  const [group,rest]=lineGroups(full);
  near(group.schedule.pipeLengthM+rest.schedule.pipeLengthM,full.pipeLengthM);
  assert.equal(group.schedule.rows[2].straightM,lineSchedule(net,area).rows[2].straightM);
  assert.equal(group.schedule.supports,2);
  assert.equal(rest.number,"");
  const source={networkSha256:"b".repeat(64),warningCount:0};
  for(const csv of [scheduleCsv(full,source),lineListCsv(full,source)]){
    const [row]=parse(csv);
    assert.equal(row["Line number"],"'=A1");
    assert.equal(row.Service,"'"+first.service);
    assert.equal(row["Piping class"],"'＋formula");
    assert.equal(row["Network SHA-256"],source.networkSha256);
  }
  assert.equal(parse(lineListCsv(full,source))[1]["Line number"],"");
});

test("A refreshed solver bundle restores only identical oriented run IDs",()=>{
  const source=fixture("cooling-water-p101");
  const target=structuredClone(source);
  for (const e of source.edges)e.lineSpec={number:"L-"+e.id,service:"Feed",pipingClass:""};
  target.edges.reverse();
  const reversed=target.edges[0];
  [reversed.from,reversed.to]=[reversed.to,reversed.from];
  restoreLineSpecs(source,target);
  assert.equal(reversed.lineSpec,undefined);
  for(const edge of target.edges.slice(1))assert.equal(edge.lineSpec.number,"L-"+edge.id);
  assert.throws(()=>restoreLineSpecs({...source,edges:[source.edges[0],source.edges[0]]},target),/Duplicate/);
});

test("An expansion loop must trace the complete original line before copying labels",()=>{
  const original=pipe(10,1,6);
  original.lineSpec={number:"CW-101",service:"Water",pipingClass:"A1"};
  const source={edges:[original]};
  const target={edges:[1,2,3,4,5].map(i=>pipe(i+9,i,i+1)).reverse()};
  target.edges[0].to=100;
  assert.throws(()=>restoreLoopLine(source,target,10),/Cannot trace/);
  assert.ok(target.edges.every(e=>!e.lineSpec));
  target.edges[0].to=6;
  restoreLoopLine(source,target,10);
  assert.ok(target.edges.every(e=>e.lineSpec.number==="CW-101"));
});

test("Support placement retains labels through multiple splits and refuses ambiguous junctions",()=>{
  const nodes=[1,2,3].map(id=>({id}));
  const source={nodes,edges:[pipe(1,1,2),pipe(2,2,3)]};
  for(const edge of source.edges) edge.lineSpec={number:"CW-"+edge.id,service:"Water",pipingClass:""};
  const split={edges:[pipe(5,6,3),pipe(4,5,2),pipe(1,1,4),pipe(2,2,6),pipe(3,4,5)]};
  const fork=structuredClone(split);
  fork.edges.push(pipe(6,5,7));
  assert.throws(()=>restoreSupportLines(source,fork),/Cannot trace/);
  assert.ok(fork.edges.every(e=>!e.lineSpec));
  restoreSupportLines(source,split);
  assert.deepEqual(split.edges.map(e=>e.lineSpec.number),["CW-2","CW-1","CW-1","CW-2","CW-1"]);
});

test("WASM auto-supports carry every original line number through new pipe segments", async () => {
  const engine = new PipingEngine();
  assert.equal((await engine.init()).mode, "wasm");
  const net = fixture("cooling-water-p101");
  for (const n of net.nodes) n.position[0] *= 5;
  for (const e of net.edges) {
    if (e.kind.kind === "pipe") e.lineSpec = {number:"L-"+e.id,service:"Water",pipingClass:"A"};
  }
  const source = structuredClone(net);
  const {bundle:{network:placed}} = await engine.placeSupports(net);
  assert.deepEqual(net, source);
  assert.ok(placed.edges.length > net.edges.length);
  assert.deepEqual(placed.edges.filter(e=>!e.lineSpec).map(e=>e.id), [18]);
  for (const run of source.edges.filter(e=>e.lineSpec)) {
    const pieces = placed.edges.filter(e=>e.lineSpec?.number===run.lineSpec.number);
    const byStart = new Map(pieces.map(e=>[e.from,e.to]));
    let at = run.from;
    for (const _ of pieces) at = byStart.get(at);
    assert.equal(at,run.to);
  }
});
