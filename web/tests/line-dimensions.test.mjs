import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, pipe_metal_area_m2 as area } from "../src/wasm/piping_wasm.js";
import { PipingEngine } from "../src/engine.ts";
import { lineGroups, lineSchedule } from "../src/line-schedule.ts";
import { planSpools } from "../src/line-spools.ts";
import { lineDrawing, rowsPerSheet } from "../src/line-drawing.ts";
import { dimensionSpans, touches } from "../src/line-dimensions.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const engine = new PipingEngine();
await engine.init();
const load = async (name) =>
  (await engine.importText(readFileSync(new URL("../../docs/examples/" + name, import.meta.url)).toString())).bundle
    .network;
const net = await load("industrial-station.json");
const [plan] = net.linePlans;
const line = lineGroups(lineSchedule(net, area)).find((g) => g.number === "HW-103").schedule;
const info = { project: "Station", title: "HW-103", warningCount: 0, networkSha256: "a".repeat(64) };
const planned = { ...info, breaks: plan.breaks, welds: plan.welds };

// Reads the finished SVG. Collisions are checked by sampling points, not with the
// separating-axis routine that placed the labels.
const nums = (s) => s.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number);
const lines = (s) =>
  [...s.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)" stroke="([^"]+)" stroke-width="([^"]+)"/g)].map(
    (m) => ({ p: m.slice(1, 5).map(Number), color: m[5], w: +m[6] }),
  );
function parse(svg) {
  const dims = [...svg.matchAll(/<g data-dimension="([^"]+)"><title>([^<]+)<\/title>(.*?)<\/g>/g)].map((m) => {
    const box = nums(m[3].match(/<polygon points="([^"]+)" fill="white"/)[1]);
    return {
      id: m[1],
      about: m[2],
      label: m[3].match(/>([^<]+)<\/text>/)[1],
      angle: +m[3].match(/rotate\((\S+)/)[1],
      box: [0, 1, 2, 3].map((i) => box.slice(2 * i, 2 * i + 2)),
      lines: lines(m[3]).map((l) => l.p),
    };
  });
  const rest = svg.replace(/<g data-dimension=.*?<\/g>/g, "");
  return {
    dims,
    pipes: lines(rest).filter((l) => l.w === 7).map((l) => l.p),
    labels: [...rest.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="26"/g)].map((m) => m.slice(1).map(Number)),
    omitted: Number(svg.match(/(\d+) not drawn, see run table/)?.[1] ?? 0),
    note: svg.match(/>([^<]*(?:Dimension lines:|not drawn,|Bend chords:)[^<]*)</)?.[1],
  };
}
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const steps = Array.from({ length: 21 }, (_, i) => i / 20);
const fill = ([a, b, c, d]) => steps.flatMap((u) => [0, 0.5, 1].map((v) => mix(mix(a, b, u), mix(d, c, u), v)));
const samples = (p) => Array.from({ length: 201 }, (_, i) => mix(p.slice(0, 2), p.slice(2), i / 200));
const off = ([x, y], [a, b, c, d]) => {
  const dx = c - a, dy = d - b;
  const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a - t * dx, y - b - t * dy);
};
const within = ([x, y], [l, t, w]) => x > l && x < l + w && y > t && y < t + 26;
const inBox = (p, [a, b, , d]) => {
  const at = (q) => ((p[0] - a[0]) * (q[0] - a[0]) + (p[1] - a[1]) * (q[1] - a[1])) / ((q[0] - a[0]) ** 2 + (q[1] - a[1]) ** 2);
  return at(b) > 0 && at(b) < 1 && at(d) > 0 && at(d) < 1;
};
function legible(svg, name) {
  const { dims, pipes, labels, note } = parse(svg);
  assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
  assert.ok((note ?? "").length <= 145, name + " note overruns the title block: " + note);
  for (const d of dims) {
    const at = name + " " + d.id;
    const ink = d.lines.flatMap(samples);
    const text = fill(d.box);
    assert.ok(d.angle > -90.01 && d.angle <= 90.01, at + " upside down");
    for (const [x, y] of [...ink, ...d.box]) assert.ok(x > 18 && x < 840 && y > 136 && y < 681, at + " is clipped");
    for (const p of pipes) assert.ok([...ink, ...text].every((q) => off(q, p) > 3.5), at + " touches pipe");
    for (const l of labels) assert.ok(![...ink, ...text].some((q) => within(q, l)), at + " touches a callout");
    for (const o of dims)
      if (o !== d) {
        assert.ok(!text.some((q) => inBox(q, o.box)), at + " text over " + o.id);
        assert.ok(!ink.some((q) => inBox(q, o.box)), at + " line through " + o.id);
      }
  }
  return dims;
}
const values = (dims) => Object.fromEntries(dims.map((d) => [d.id, d.label]));

const node = (id, position) => ({ id, tag: "", position, support: "" });
const run = (id, a, b, more = {}) => ({
  id, tag: "", kind: "Pipe", route: 1, against: false, from: a, to: b, dn: 100, schedule: "40", sizeSource: "",
  material: "", lengthM: Math.hypot(...a.position.map((v, i) => v - b.position[i])), insulationM: 0,
  connections: [], losses: [], gaps: [], ...more,
});
const scope = (rows) => ({
  name: "T", rows, routes: 1, pipeRuns: rows.length, pipeLengthM: rows.reduce((s, r) => s + (r.lengthM ?? 0), 0),
  equipment: 0, supports: 0, gaps: 0,
});

test("HW-103 full line dimensions its straight legs and the parts between splits", () => {
  const first = legible(lineDrawing(line, planned), "sheet 1");
  // Entered coordinates: 24 m header at EL 5.5, split at x = 16 and x = 8.
  assert.deepEqual(values(first), {
    "46-47": "1400", "47-49": "3000", "49-50": "1500",
    "50-61": "8000", "61-62": "8000", "62-57": "8000", "50-57": "24000",
  });
  assert.match(first.find((d) => d.id === "50-57").about, /24000 mm between model centreline nodes, E50 E51 E52 E61 E53/);
  assert.deepEqual(values(legible(lineDrawing(line, planned, 1), "sheet 2")), { "57-60": "8000", "60-1": "1500" });
});

test("Each HW-103 spool carries its own dimensions, in both views", () => {
  const expected = {
    "SP-01": { "46-47": "1400", "47-49": "3000", "49-50": "1500", "50-61": "8000" },
    "SP-02": { "61-62": "8000" },
    "SP-03": { "62-57": "8000", "57-60": "8000", "60-1": "1500" },
  };
  const spools = planSpools(net, line, plan.breaks);
  assert.equal(spools.length, 3);
  for (const s of spools)
    for (const flip of [false, true])
      assert.deepEqual(values(legible(lineDrawing(s.line, { ...planned, spool: s.id }, 0, flip), s.id)), expected[s.id]);
});

test("Every sheet of both examples stays legible, keeps its callouts and accounts for each span", async () => {
  for (const file of ["industrial-station.json", "cooling-water-review.json"])
    for (const { number, schedule } of lineGroups(lineSchedule(await load(file), area)))
      for (let page = 0; page < Math.ceil(schedule.rows.length / rowsPerSheet); page++)
        for (const flip of [false, true]) {
          const header = number === "HW-103" ? planned : info;
          const svg = lineDrawing(schedule, header, page, flip);
          const rows = schedule.rows.slice(page * rowsPerSheet, (page + 1) * rowsPerSheet);
          const dims = legible(svg, [file, number, page, flip].join(" "));
          const spans = dimensionSpans(rows, schedule.rows, header.breaks);
          assert.equal(dims.length + parse(svg).omitted, spans.length);
          for (const r of rows) assert.ok(svg.includes(">E" + r.id + "  ·  "), "callout E" + r.id);
        }
});

test("A leg cut by paging is marked as a part, with its on-sheet length only", () => {
  const nodes = Array.from({ length: 17 }, (_, i) => node(i + 1, [i, 0, 0]));
  const rows = nodes.slice(1).map((n, i) => run(i + 1, nodes[i], n));
  for (const [page, id, label] of [[0, "1-15", "14000  PART"], [1, "15-17", "2000  PART"]]) {
    const svg = lineDrawing(scope(rows), info, page);
    const [d] = legible(svg, "page " + page);
    assert.deepEqual([d.id, d.label], [id, label]);
    assert.match(d.about, /continues on another sheet/);
    assert.match(svg, /PART: leg continues on another sheet/);
  }
});

test("Legs stop at bends and chords, branches split them, and overlapping pipe is not joined", () => {
  const [a, b, c, d, e] = [[0, 0, 0], [2, 0, 0], [5, 0, 0], [2, 3, 0], [4, 0, 0]].map((p, i) => node(i + 1, p));
  const ids = (rows, breaks) =>
    dimensionSpans(rows, rows, breaks).map((s) => [s.kind, s.from.id, s.to.id, +s.lengthM.toFixed(6)]);
  // The second run is stored backwards. Direction of entry must not matter.
  const through = [run(1, a, b), run(2, c, b)];
  assert.deepEqual(ids(through), [["leg", 1, 3, 5]]);
  assert.deepEqual(ids(through, [2]), [["part", 1, 2, 2], ["part", 2, 3, 3], ["leg", 1, 3, 5]]);
  assert.deepEqual(ids([...through, run(3, b, d)]), [
    ["part", 1, 2, 2], ["part", 2, 3, 3], ["leg", 1, 3, 5], ["leg", 2, 4, 3],
  ]);
  assert.deepEqual(ids([run(1, a, b), run(2, b, c, { kind: "Bend chord" })]), [["leg", 1, 2, 2]]);
  assert.equal(ids([run(1, a, b), run(2, b, c), run(3, b, e)]).length, 3);
  // One millimetre off line over two metres is a real offset.
  assert.equal(ids([run(1, a, b), run(2, b, node(9, [4, 0.001, 0]))]).length, 2);
});

test("Dimensions that cannot be shown honestly are omitted and named", () => {
  const o = node(1, [0, 0, 0]), p = node(2, [3, 0, 0]);
  // This run points straight at the viewer.
  const svg = lineDrawing(scope([run(1, o, p), run(2, p, node(3, [5, 2, 2]))]), info);
  assert.deepEqual(values(legible(svg, "end-on")), { "1-2": "3000" });
  assert.match(svg, /1 not drawn, see run table: N2–N3\./);
  // A recorded length that disagrees with the coordinates is never dimensioned.
  for (const lengthM of [2.9, undefined, NaN]) {
    const bad = lineDrawing(scope([run(1, o, p, { lengthM })]), info).replaceAll("NaN", "");
    assert.equal(parse(bad).dims.length, 0);
    assert.match(bad, /1 not drawn, see run table: N1–N2\./);
    assert.doesNotMatch(bad, /Dimension lines:/);
    assert.match(bad, /Run dimensions in mm, node to node/);
  }
  const chord = lineDrawing(scope([run(1, o, p, { kind: "Bend chord" })]), info);
  assert.equal(parse(chord).dims.length, 0);
  assert.match(chord, /Bend chords: callout only/);
});

test("Dense random routes never draw a colliding or clipped dimension", () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let drawn = 0;
  for (let k = 0; k < 24; k++) {
    const nodes = [node(1, [0, 0, 0])];
    const rows = [];
    for (let i = 0; i < 14; i++) {
      const from = nodes[random(4) ? nodes.length - 1 : random(nodes.length)];
      const at = [...from.position];
      at[random(3)] += (random(2) ? 1 : -1) * (0.2 + random(40) / 10);
      const to = { ...node(1001 + i, at), support: random(3) ? "" : "Rest" };
      nodes.push(to);
      rows.push(run(i + 1, from, to));
    }
    const breaks = [nodes[4].id, nodes[9].id];
    const welds = breaks.map((n, i) => ({ id: "W-" + i, node: n, place: "field", detail: "x", source: "y" }));
    const svg = lineDrawing(scope(rows), { ...info, breaks, welds }, 0, !!(k % 2));
    const dims = legible(svg, "random " + k);
    drawn += dims.length;
    assert.equal(dims.length + parse(svg).omitted, dimensionSpans(rows, rows, breaks).length);
  }
  assert.ok(drawn > 100, "only " + drawn + " drawn");
});

test("Outline separation handles rotated boxes, crossings and collinear segments", () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(touches(square, [[-5, 5], [15, 5]]), true);
  assert.equal(touches(square, [[8, 16], [16, 8]]), false);
  assert.equal(touches(square, [[12, 0], [12, 10]], 1), false);
  assert.equal(touches(square, [[12, 0], [12, 10]], 3), true);
  assert.equal(touches([[0, 0], [5, 0]], [[6, 0], [9, 0]]), false);
  assert.equal(touches([[0, 0], [5, 0]], [[4, 0], [9, 0]]), true);
});
