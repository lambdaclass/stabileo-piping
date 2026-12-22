import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { normalizeBundle } from "../src/types.ts";
import { lineGroups, lineSchedule } from "../src/line-schedule.ts";
import { planSpools } from "../src/line-spools.ts";
import { spoolDetailSheets } from "../src/spool-detail.ts";

// DN100 Sch 40 from its published size. Other sizes stay out of the catalogue.
const area = (dn, sch) =>
  dn === 100 && sch === "40" ? (Math.PI / 4) * (0.1143 ** 2 - (0.1143 - 2 * 0.00602) ** 2) : undefined;
const info = { project: "Test", title: "L-1", spool: "SP-01", revision: "B", warningCount: 0, networkSha256: "a".repeat(64) };

/** A chain through the given points. The run between points i and i+1 is E(i+1). */
function chain(points, { runs = {}, nodes = {}, ...more } = {}) {
  return {
    version: 1,
    name: "Test",
    materials: { m1: { name: "A106 Gr. B" } },
    conditions: [],
    obstacles: [],
    nodes: points.map((position, i) => ({ id: i + 1, name: "J-" + (i + 1), position, support: { kind: "free" }, ...nodes[i + 1] })),
    edges: points.slice(1).map((_, i) => {
      const { kind, ...rest } = runs[i + 1] ?? {};
      return {
        id: i + 1, name: "P-" + (i + 1), from: i + 1, to: i + 2, material: "m1",
        kind: { kind: "pipe", dn: 100, schedule: "40", roughnessM: 0.00005, ...kind }, ...rest,
      };
    }),
    ...more,
  };
}
const elbow = (options = {}) =>
  chain([[0, 0, 0], [2, 0, 0], [2, 3, 0]], { ...options, runs: { 1: { kind: { bendRadiusM: 0.15 } }, ...options.runs } });
const sheets = (net, allowances = [], more = {}) =>
  spoolDetailSheets(net, lineSchedule(net, area), { ...info, ...more }, allowances);

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const texts = (svg) =>
  [...svg.matchAll(/<text x="([^"]+)" y="([^"]+)" text-anchor="([^"]+)"[^>]*>([^<]*)<\/text>/g)].map((m) => ({
    x: +m[1], y: +m[2], end: m[3] === "end", text: decode(m[4]),
  }));
const words = (pages) => pages.flatMap(texts).map((t) => t.text).join(" ");
/** First line of the numeric cells on the run's own row. */
function figures(pages, run) {
  for (const svg of pages) {
    const all = texts(svg);
    const start = all.find((t) => t.text === run && t.x === 36);
    if (start) return all.filter((t) => t.y === start.y && t.end).map((t) => t.text);
  }
}

test("Tangents, entered deductions, source and net come through for each straight run", () => {
  const pages = sheets(elbow(), [
    { run: 1, fromMm: 10, toMm: 5.5, source: "Detail D-01" },
    { run: 2, fromMm: 0, toMm: 0, source: "Detail D-02" },
  ]);
  // 90 degree corner: the tangent equals the 150 mm radius on both runs.
  assert.deepEqual(figures(pages, "E1"), ["2000", "0", "150", "1850", "10", "5.5", "1834.5"]);
  assert.deepEqual(figures(pages, "E2"), ["3000", "150", "0", "2850", "0", "0", "2850"]);
  const all = words(pages);
  for (const s of ["Source: Detail D-01", "Source: Detail D-02", "DN100", "Sch 40", "A106 Gr. B", "J-2", "REV B"])
    assert.ok(all.includes(s), s);
  assert.match(all, /OD 114\.3 × 6\.02/);
  assert.match(all, /REVIEW ONLY\. NOT A CUT LIST\. NOT RELEASED FOR FABRICATION\./);
});

test("A net is withheld without entered deductions, a straight length or positive material", () => {
  assert.deepEqual(figures(sheets(elbow()), "E1"), ["2000", "0", "150", "1850", "MISSING", "MISSING", "HOLD"]);
  assert.match(words(sheets(elbow())), /End deductions and their source not entered/);

  // The two bends need 400 mm of tangent on a 300 mm run.
  const tight = chain([[0, 0, 0], [2, 0, 0], [2, 0.3, 0], [4, 0.3, 0]], {
    runs: { 1: { kind: { bendRadiusM: 0.2 } }, 2: { kind: { bendRadiusM: 0.2 } } },
  });
  const overlap = sheets(tight, [{ run: 2, fromMm: 1, toMm: 1, source: "x" }]);
  assert.deepEqual(figures(overlap, "E2"), ["300", "200", "200", "MISSING", "1", "1", "HOLD"]);
  assert.match(words(overlap), /bend tangents overlap by 100 mm/);

  for (const [toMm, left] of [[1850, "0"], [1900, "-50"]]) {
    const pages = sheets(elbow(), [{ run: 1, fromMm: 0, toMm, source: "x" }]);
    assert.equal(figures(pages, "E1").at(-1), "HOLD");
    assert.ok(words(pages).includes("Entered deductions leave " + left + " mm. Check them"));
  }
});

test("Missing size, material, tags and revision are visible and counted", () => {
  const net = elbow({ runs: { 2: { name: "", kind: { dn: 90, schedule: "" } } } });
  net.materials.m1.name = " ";
  net.edges[1].material = " ";
  const all = words(sheets(net, [], { revision: undefined, draft: true, warningCount: 2 }));
  for (const s of ["Tag MISSING", "OD / wall MISSING", "Material MISSING", "Schedule not recorded", "Run tag not recorded",
    "Revision not recorded", "Spool plan has unsaved changes", "2 import warnings to review", "REV MISSING", "UNSAVED PLAN"])
    assert.ok(all.includes(s), s);
  assert.doesNotMatch(all, /undefined|NaN|Infinity/);
  assert.doesNotMatch(all, /\b0 OPEN HOLDS/);
});

test("Welds are only those entered, with their source and runs outside the spool", () => {
  const net = elbow();
  const spool = planSpools(net, lineSchedule(net, area), [2])[0];
  const weld = (id, node) => ({ id, node, place: "field", detail: "Butt " + id, source: "WPS list " + id });
  const pages = spoolDetailSheets(net, spool.line, { ...info, spool: spool.id, welds: [weld("W-1", 2), weld("W-9", 3)] }, []);
  const all = words(pages);
  for (const s of ["1 entered weld", "Butt W-1", "WPS list W-1", "◇ Field", "E2 (outside this", "No weld entered at N1."])
    assert.ok(all.includes(s), s);
  assert.ok(!all.includes("W-9"));
  assert.equal(figures(pages, "E2"), undefined);
  assert.match(words(sheets(net)), /MISSING: no welds entered for this spool\..*No weld entered at N1, N2, N3\./);
});

test("Bend chords are listed apart, never with a net", () => {
  const net = elbow({ stressData: { sections: { 2: { odM: 0.1143, wallM: 0.006, bendArc: { radiusM: 0.5 } } } } });
  const pages = sheets(net, [{ run: 2, fromMm: 5, toMm: 5, source: "Wrong item" }]);
  assert.deepEqual(figures(pages, "E2"), ["3000"]);
  const all = words(pages);
  assert.match(all, /Bend chord/);
  assert.match(all, /Entered end deductions do not/);
  assert.match(all, /angle not recorded/);
});

test("Refuses an unnamed or empty spool, invalid deductions and a stale schedule", () => {
  const net = elbow(), scope = lineSchedule(net, area);
  assert.throws(() => spoolDetailSheets(net, scope, { ...info, spool: undefined }, []), /Select a spool/);
  assert.throws(() => spoolDetailSheets(net, { ...scope, rows: [] }, info, []), /No runs/);
  assert.throws(() => sheets(net, [{ run: 1, fromMm: -1, toMm: 0, source: "x" }]), /Invalid allowance/);
  assert.throws(() => sheets(net, [{ run: 1, fromMm: 1, toMm: 0, source: " " }]), /source/);
  const moved = structuredClone(net);
  moved.nodes[2].position = [2, 4, 0];
  assert.throws(() => spoolDetailSheets(moved, scope, info, []), /Refresh the line schedule/);
});

const nasty = `</text><script>alert("x")</script>&amp; <img onerror='1'> \u0001\u202e\ud800 end`;
const long = "TAG-" + "WM0123456789".repeat(150) + "-LAST";
function hard() {
  const points = Array.from({ length: 41 }, (_, i) => [i, i % 2, 0]);
  const net = chain(points, {
    runs: { 3: { name: nasty }, 5: { name: long }, 7: { name: "配管".repeat(30) }, 9: { name: "word ".repeat(60).trim() } },
    nodes: { 4: { name: nasty }, 6: { name: "N".repeat(200) } },
  });
  const welds = Array.from({ length: 30 }, (_, i) => ({
    id: "W-" + (i + 1), node: i + 1, place: i % 2 ? "shop" : "field",
    detail: i ? "Butt weld" : nasty, source: i === 1 ? "W".repeat(160) : "Register R-1",
  }));
  return sheets(net, [{ run: 2, fromMm: 1, toMm: 2, source: nasty }, { run: 4, fromMm: 1, toMm: 2, source: "S".repeat(160) }],
    { project: nasty.repeat(4), title: "L".repeat(64), spool: "SP-".repeat(20), welds });
}

test("Long and hostile text is wrapped across pages without loss and cannot become markup", () => {
  const pages = hard();
  assert.ok(pages.length > 4);
  const all = pages.flatMap(texts);
  assert.ok(all.map((t) => t.text).join("").includes("-LAST"));
  // The long tag fills its own column over more than one page.
  const column = pages.flatMap((p) => texts(p).filter((t) => t.x === 36 && t.y > 176 && t.y < 700)).map((t) => t.text);
  const joined = column.filter((t) => !/continued|^Run$|^\d  /.test(t)).join("");
  assert.ok(joined.includes(long), "long tag lost text");
  for (let i = 1; i <= 40; i++) assert.ok(figures(pages, "E" + i), "E" + i);
  pages.forEach((svg, i) => {
    assert.ok(svg.includes(`SHEET ${i + 1} / ${pages.length} `));
    assert.match(svg, /REVIEW ONLY\. NOT A CUT LIST/);
    assert.doesNotMatch(svg, /<script|<img|undefined|NaN/);
    assert.doesNotMatch(svg, /[\u0000-\u0008\u202e]|[\ud800-\udfff]/u);
  });
  assert.deepEqual(hard(), pages);
});

test("Rendered pages are valid SVG images with no clipped or overlapping text", async () => {
  const station = normalizeBundle(JSON.parse(readFileSync(new URL("../../docs/examples/industrial-station.json", import.meta.url)))).network;
  const [plan] = station.linePlans;
  const line = lineGroups(lineSchedule(station, area)).find((g) => g.number === plan.line).schedule;
  const real = planSpools(station, line, plan.breaks).flatMap((s) =>
    spoolDetailSheets(station, s.line, { ...info, title: plan.line, spool: s.id, breaks: plan.breaks, welds: plan.welds }, plan.allowances));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [i, svg] of [...real, ...hard()].entries()) {
      const faults = await page.evaluate(async (source) => {
        const doc = new DOMParser().parseFromString(source, "image/svg+xml");
        if (doc.querySelector("parsererror")) return ["not well-formed"];
        const image = new Image();
        image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
        await image.decode();
        document.body.style.margin = "0";
        document.body.replaceChildren(document.importNode(doc.documentElement, true));
        const boxes = [...document.querySelectorAll("text")].map((t) => ({ t: t.textContent, b: t.getBoundingClientRect() }));
        const out = boxes.filter(({ b }) => b.left < 18 || b.right > 1222 || b.top < 18 || b.bottom > 782).map(({ t }) => "outside: " + t);
        boxes.forEach((p, k) => {
          for (const q of boxes.slice(k + 1)) {
            const w = Math.min(p.b.right, q.b.right) - Math.max(p.b.left, q.b.left);
            const h = Math.min(p.b.bottom, q.b.bottom) - Math.max(p.b.top, q.b.top);
            if (w > 0.5 && h > 3) out.push("overlap: " + p.t + " | " + q.t);
          }
        });
        return out;
      }, svg);
      assert.deepEqual(faults, [], "page " + (i + 1));
    }
  } finally {
    await browser.close();
  }
});
