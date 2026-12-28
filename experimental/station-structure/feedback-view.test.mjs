import { test } from "node:test";
import assert from "node:assert/strict";
import { feedbackView } from "./feedback-view.mjs";

// Invented numbers, used only to exercise the page.
const seat = (node, before, after, extra = {}) => ({
  node,
  member: 100 + node,
  positionM: [node * 0.7, (node % 4) * 2, 3],
  initialKn: [0.1, -0.2, -before, 0, 0.01, 0],
  finalKn: [0.2, -0.1, -after, 0, 0.02, -0],
  initialOpeningM: 0,
  openingM: 0,
  motionM: [0.001, -0.002, -0.002],
  ...extra,
});
const mock = (extra = {}) => ({
  status: "hold",
  verdict: null,
  layout: "Braced platform",
  caseId: "OPE",
  history: [
    { iteration: 1, motionResidualM: 4e-3, forceChangeKn: 6 },
    { iteration: 2, motionResidualM: 2e-5, forceChangeKn: 0.03 },
    { iteration: 3, motionResidualM: 1e-9, forceChangeKn: 0 },
  ],
  warnings: ["Mock warning"],
  seats: [
    seat(1, 10, 14.5),
    seat(2, 12, 5),
    seat(3, 3, 0, { openingM: 0.0012 }),
    seat(4, 0, 2, { initialOpeningM: 0.0005 }),
    seat(5, 0, 0, { initialOpeningM: 0.002, openingM: 0.003 }),
    seat(6, 8, 8, { openingM: 1e-9 }),
    ...Array.from({ length: 14 }, (_, i) => seat(i + 7, 4 + i, 4 + i + (i % 3) * 0.3 - 0.2)),
  ],
  replay: { forceResidualKn: 2e-7, motionResidualM: 3e-10 },
  equilibrium: { forceResidualKn: 1e-8, momentResidualKnm: 4e-8 },
  ...extra,
});
const body = (html, id) => html.match(new RegExp(`<table id="${id}">.*?<tbody>(.*?)</tbody>`, "s"))[1];
const rows = (html, id) =>
  [...body(html, id).matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, r]) => [...r.matchAll(/<td>(.*?)<\/td>/g)].map(([, v]) => v));

test("The page is standalone and draws and lists every seat", () => {
  const html = feedbackView(mock());
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<\/html>$/);
  assert.doesNotMatch(html, /NaN|undefined|Infinity|<script|https?:\/\/|−0\.0+</);
  assert.equal(html.match(/<g class="seat">/g).length, 20);
  assert.equal(html.match(/class="bubble /g).length, 20);
  assert.equal(rows(html, "seats").length, 20);
  assert.equal(rows(html, "components").length, 40);
  assert.match(html, /On hold<\/b>No verdict or capacity sign-off/);
  assert.match(html, /steel self-weight, nonlinear static contact at the seats and P-Delta/);
});

test("Changes use downward load and rank by size", () => {
  const html = feedbackView(mock());
  assert.match(html, /Largest increase<\/span><b>\+4\.50 kN<\/b><small>N1, from 10\.00 to 14\.50 kN/);
  assert.match(html, /Largest decrease<\/span><b>−7\.00 kN<\/b><small>N2, from 12\.00 to 5\.00 kN/);
  const worst = rows(html, "worst");
  assert.deepEqual(worst.slice(0, 4).map((r) => r[0]), ["N2", "N1", "N3", "N4"]);
  assert.deepEqual(worst[0], ["N2", "12.00", "5.00", "−7.00", "−58.3"]);
  assert.equal(worst[3][4], "—");
  const row = rows(html, "seats")[1];
  assert.deepEqual(row.slice(0, 5), ["N2", "M102", "−12.00", "−5.00", "−7.00"]);
  assert.deepEqual(row.slice(8), ["1.000", "−2.000", "−2.000", "3.000"]);
});

test("Contact changes follow the opening threshold", () => {
  const html = feedbackView(mock());
  assert.match(html, /<b>Lifts off:<\/b> N3 \(0 → 1\.200 mm\)</);
  assert.match(html, /<b>Closes:<\/b> N4 \(0\.500 → 0 mm\)</);
  assert.match(html, /<b>Open in both:<\/b> N5 /);
  assert.equal(rows(html, "seats")[5][7], "Closed");
  const barely = feedbackView(mock({ seats: [seat(1, 1, 0, { openingM: 1.1e-9 })] }));
  assert.match(barely, /N1 \(0 → &lt;0\.001 mm\)/);
});

test("Text from the result is escaped", () => {
  const html = feedbackView(mock({ layout: `<b>"x"</b>`, warnings: ["<img src=x onerror='a'> & more"] }));
  assert.match(html, /&lt;b&gt;&quot;x&quot;&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=&#39;a&#39;&gt; &amp; more/);
  assert.doesNotMatch(html, /<img|<b>"x"/);
});

test("Sparse, unchanged and uplift results still draw", () => {
  const html = feedbackView(mock({ history: [], warnings: [], seats: [seat(1, 0, 0)] }));
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
  assert.match(html, /No iteration history was supplied/);
  assert.match(html, /The solver returned no warnings. The result is still on hold/);
  const uplift = feedbackView(mock({ seats: [seat(1, 2, -3), seat(2, 0.01, 0.02)] }));
  assert.doesNotMatch(uplift, /NaN|undefined|Infinity/);
  assert.match(uplift, /<b>−5\.00 kN<\/b>/);
  const missing = feedbackView(mock({ history: [{ iteration: 0, motionResidualM: null, forceChangeKn: null }] }));
  assert.doesNotMatch(missing, /NaN|undefined|Infinity/);
});

test("Other cases, verdicts and missing numbers are refused", () => {
  assert.throws(() => feedbackView(mock({ caseId: "SUS" })), /OPE case only/);
  assert.throws(() => feedbackView(mock({ status: "ok" })), /held result/);
  assert.throws(() => feedbackView(mock({ verdict: "pass" })), /held result/);
  assert.throws(() => feedbackView(mock({ seats: [] })), /at least one seat/);
  assert.throws(() => feedbackView(mock({ seats: [seat(7, NaN, 1)] })), /seat N7 initial load/);
});

test("the contact label does not obscure guide and bearing forces", () => {
  const contact = { normalKn: 1, frictionKn: [0.24, -0.18], guideYKn: -0.04 };
  const html = feedbackView(mock({seats: [seat(12, 0, 1, {initialOpeningM: 0.001, contact})]}));
  assert.match(html, /Friction and guide contact/);
  assert.deepEqual(rows(html,"friction")[0],["N12", "1.000", "0.240", "−0.180", "0.300", "0.300", "−0.040"]);
  assert.ok(rows(html,"seats")[0].includes("Closes"));
  assert.doesNotMatch(html, /\[object Object\]/);
});
