import { withSusReactions, guideAt20 } from "./commercial-reaction-fixture.mjs";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { open, download, save } from "./workbench.mjs";
const shot = async (d, name) => {
  if (process.env.BENCH_SHOTS) await d.screenshot({ path: "../thoughts/benchmark/" + name + ".png" });
};
async function start(p) {
  await p.setViewportSize({ width: 1500, height: 1130 });
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  return p.locator("#commercial-benchmark");
}
test("A mechanical-only comparison explains its scope on screen and in the printable report", async t => {
  const p = await open(t);
  const d = await start(p);
  const file = kind => "../docs/examples/commercial-review/DEMO_" + kind + ".XML";
  await d.locator("[data-input]").setInputFiles(file("INPUT"));
  const xml = readFileSync(file("OUTPUT"), "utf8").replace('CODE="B31.3"', 'CODE="B31.3 Chapter IX -2018, Aug 30, 2019"');
  await d.locator("[data-output]").setInputFiles({name:"dated.xml", mimeType:"application/xml", buffer:Buffer.from(xml)});
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-replay[open]").waitFor();
  const html = await download(p, () => d.locator("[data-html]").click());
  for (const text of [await d.locator(".cb-replay").innerText(), html]) {
    assert.match(text, /Stress comparison withheld for all cases .*B31.3 Chapter IX-2018/);
    assert.doesNotMatch(text, /No explicit edition/);
  }
  assert.ok(await d.locator('[data-display] option[value="stress"]').isDisabled());
});

test("Synthetic benchmark locates nodes, shows signed components, separates tolerances and records skipped cases", async (t) => {
  const p = await open(t),
    before = await save(p),
    d = await start(p);
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  await shot(d, "65-commercial");
  const replay = d.locator(".cb-replay");
  await replay.locator("summary").click();
  assert.match(await replay.innerText(), /Y-up inferred.*Bourdon on inferred.*Default bend options/);
  assert.match(await replay.innerText(), /L2 · 2 restraints · ΣF .*0, -3400, 0/);
  assert.match(await replay.innerText(), /L2 · P1 · .*upper median 9.2/);
  await shot(d, "basis");
  await replay.locator("summary").click();
  assert.match(await d.innerText(), /Synthetic example/);
  await d.locator("[data-node]").fill("N40");
  assert.match(await d.locator("h4").innerText(), /N40/);
  await d.locator("[data-node]").fill("");
  await d.locator("[data-limit]").fill("0.5");
  await d.locator("[data-only]").check();
  const v = await d.locator("svg").innerHTML();
  await d.getByText("Rotate 45°").click();
  assert.notEqual(await d.locator("svg").innerHTML(), v);
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("S_E");
  assert.equal(await d.locator("[data-limit]").inputValue(), "");
  await d.locator("[data-limit]").fill("10");
  await shot(d, "66-expansion");
  await d.locator("[data-case]").selectOption("3");
  assert.match(await d.locator(".cb-results").innerText(), /Skipped/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.deepEqual(report.limits, { Translation: 0.5, S_E: 10 });
  assert.equal(report.coverage.rows, 214);
  assert.equal(report.replayBasis.pressureStretch.cases[0].caseNumber, 2);
  assert.equal(report.replayBasis.bends.edition, null);
  assert.deepEqual(report.replayBasis.gravity[0].resultantN, [0, -3400, 0]);
  assert.equal(report.coverage.skipped, 1);
  assert.equal(report.verdict, null);
  assert.equal(report.synthetic, true);
  assert.equal(report.inputSha256.length, 64);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.ok(html.includes(report.inputSha256));
  assert.match(html, /WW\+HP/);
  const page = await p.context().browser().newPage();
  try {
    await page.setViewportSize({ width: 1210, height: 900 });
    await page.setContent(html);
    assert.match(await page.locator("body").innerText(), /Pooled upper median 9.2/);
    assert.match(await page.locator("body").innerText(), /Missing or undated CODE in L2, L3/);
    assert.equal(await page.locator("section").count(), 4);
    assert.equal(await page.locator("table").count(), 3);
    assert.equal(await page.locator("script").count(), 0);
    await shot(page, "67-report");
  } finally {
    await page.close();
  }
  await d.locator("[data-bilinear]").check();
  assert.equal(await d.locator("[data-json]").isVisible(), false);
  await d.getByLabel("Close benchmark").click();
  assert.deepEqual((await save(p)).network, before.network);
});
test("User XML pair needs confirmation, changing either file invalidates the comparison", async (t) => {
  const p = await open(t),
    d = await start(p),
    file = (x) => "../docs/examples/commercial-review/DEMO_" + x + ".XML";
  for (const name of ["input", "output"])
    await d.locator("[data-" + name + "]").setInputFiles(file(name.toUpperCase()));
  const run = d.locator("[data-run]");
  assert.ok(await run.isDisabled());
  await d.locator("[data-confirm] input").check();
  await run.click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-output]").setInputFiles(file("INPUT"));
  assert.ok(await run.isDisabled());
  assert.equal(await d.locator(".cb-current").count(), 0);
  await d.locator("[data-confirm] input").check();
  await run.click();
  await d.locator("[role=alert]").waitFor({ state: "visible" });
  assert.match(await d.locator("[role=alert]").innerText(), /output/i);
  assert.ok(await d.locator("[data-json]").isHidden());
});
test("A reported reducer keeps the base comparison and the source fingerprint in both exports", async (t) => {
  const p = await open(t),
    d = await start(p);
  await p.setViewportSize({ width: 1500, height: 1300 });
  const file = (x) => "../docs/examples/commercial-review/DEMO_" + x;
  await d.locator("[data-input]").setInputFiles(file("REDUCER_INPUT.XML"));
  await d.locator("[data-output]").setInputFiles(file("OUTPUT.XML"));
  await d.locator("[data-mode]").selectOption("report");
  const run = d.locator("[data-run]");
  await d.locator("[data-confirm] input").check();
  assert.ok(await run.isDisabled());
  await d.locator("[data-fittings]").setInputFiles(file("REDUCERS.txt"));
  assert.ok(await run.isDisabled());
  await d.locator("[data-confirm] input").check();
  await run.click();
  await d.locator(".cb-current").waitFor({ timeout: 7500 });
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("SIF");
  assert.match(await d.locator(".cb-trial").innerText(), /7 shared locations/);
  await shot(d, "68-trial");
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.trial.reportSha256.length, 64);
  assert.equal(report.verdict, null);
  assert.equal(report.synthetic, true);
  const metric = report.trial.cases[2].changes.find((x) => x.quantity === "SIF");
  assert.equal(metric.common, 7);
  assert.ok(metric.trial > metric.original);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.ok(html.includes(report.trial.reportSha256));
  assert.match(html, /peak error/);
  if (process.env.BENCH_SHOTS)
    (await import("node:fs")).writeFileSync("../thoughts/benchmark/69-reducer-report.html", html);
  await d.locator("[data-frictionless]").check();
  assert.ok(await d.locator("[data-json]").isHidden());
  assert.equal(await d.locator(".cb-trial").count(), 0);
});
test("The reference end and the opposite end give distinct signed vectors", async (t) => {
  const p = await open(t),
    d = await start(p);
  await p.setViewportSize({ width: 1500, height: 1310 });
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("End moment");
  const selected = d.locator("h4");
  assert.match(await d.locator(".cb-end-note").innerText(), /L1 minus L2/);
  const from = await selected.innerText();
  await shot(d, "71-end-moment");
  await d.getByText(/Inspect opposite end/).click();
  const [a, b] = from.split(" · ")[0].split(" → ");
  assert.equal((await selected.innerText()).split(" · ")[0], b + " → " + a);
});

test("alternate sustained stress names its operating case and offers no reaction export", async t => {
  const p = await open(t), d = await start(p);
  const { readFile } = await import("node:fs/promises");
  for (const kind of ["input", "output"]) {
    const name = "DEMO_" + kind.toUpperCase() + ".XML";
    const text = await readFile("../docs/examples/commercial-review/" + name, "utf8");
    await d.locator("[data-" + kind + "]").setInputFiles({
      name, mimeType: "application/xml",
      buffer: Buffer.from(text.replaceAll("CASE 2 (SUS)", "CASE 2 (Alt-SUS)")),
    });
  }
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("1");
  const warning = d.locator(".cb-results .cb-rotation-warning");
  assert.match(await warning.innerText(), /Alt-SUS from OPE L1.*stress only/);
  const quantities = await d.locator("[data-quantity] option").evaluateAll(options => options.map(o => o.value));
  assert.deepEqual(quantities.sort(), ["SIF", "S_L", "S_h"]);
  await shot(d, "alternate-sustained");
  await d.locator("[data-case]").selectOption("0");
  assert.equal(await warning.count(), 0);
});

test("Inferred reducer sensitivity stays separate in the app, JSON and print", async t => {
  const p = await open(t), d = await start(p);
  const { readFile } = await import("node:fs/promises");
  const src = await readFile("../docs/examples/commercial-review/DEMO_REDUCER_INPUT.XML", "utf8");
  await d.locator("[data-input]").setInputFiles({
    name: "DEMO_THIN.XML", mimeType: "application/xml",
    buffer: Buffer.from(src.replace('WALL_THICK="8.18"', 'WALL_THICK="7"')),
  });
  await d.locator("[data-output]").setInputFiles("../docs/examples/commercial-review/DEMO_OUTPUT.XML");
  await d.locator("[data-mode]").selectOption("infer");
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("S_E");
  const panel = d.locator(".cb-reducer");
  assert.equal(await panel.locator("tbody tr").count(), 2);
  assert.match(await panel.innerText(), /Extrapolation only/);
  await shot(d, "reducer-ends");
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.verdict, null);
  assert.equal(report.cases[2].reducerEnds.length, 2);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /Extrapolation only/);
  assert.ok(html.includes(report.cases[2].reducerEnds[1].trialActionsMpa.toFixed(3)));
  await d.locator("[data-case]").selectOption("0");
  assert.equal(await panel.count(), 0);
});

async function loadGappedGuide(d) {
const file=name=>readFileSync("../docs/examples/commercial-review/DEMO_"+name+".XML","utf8");
const directions=[[2,0,1,0,-1.0101,0.3],[7,0,0,1,4,0],[10,1,0,0,3,0]];
const inputXml=file("INPUT").replace('</PIPINGELEMENT>',directions.map(([type,x,y,z,gap,mu],i)=>`<RESTRAINT NUM="${i+2}" NODE="20" TYPE="${type}" STIFFNESS="-1.010100" GAP="${gap}" FRIC_COEF="${mu}" CNODE="-1.010100" XCOSINE="${x}" YCOSINE="${y}" ZCOSINE="${z}"/>`).join("\n")+'</PIPINGELEMENT>');
const outputXml=withSusReactions(file("OUTPUT"),guideAt20).replace('NUM_RESTRAINTS="2"','NUM_RESTRAINTS="5"').replace('</RESTRAINT_REPORT>',["Rigid Y","Rigid GUI w/gap","Rigid LIM w/gap"].map((type,i)=>`<RESTRAINT NODE="20" TYPE="${type}"><FORCES UNITS="N." FX="0" FY="${i?0:1000}" FZ="0" CNVCON="4.448222"/><MOMENTS MX="0" MY="0" MZ="0" CNVCON="0.112985"/></RESTRAINT>`).join("\n")+'</RESTRAINT_REPORT>');

  for(const [name,xml] of [["input",inputXml],["output",outputXml]])
    await d.locator("[data-"+name+"]").setInputFiles({name:name+".xml",buffer:Buffer.from(xml),mimeType:"text/xml"});
}

test("Bilateral guide replay shows both XML gaps, exports them and discards stale results", async t => {
  const p = await open(t), before = await save(p), d = await start(p);
  await loadGappedGuide(d);
  await d.locator("[data-guide-trial]").check();
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-quantity]").selectOption("Translation");
  const table = d.locator(".cb-guide");
  assert.match(await table.innerText(), /Guide\s+4.0000\s+-0.5000/);
  assert.match(await table.innerText(), /Axial stop\s+3.0000\s+1.8000/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.trial.settings.bilateralGuides, true);
  assert.equal(report.status, "hold");
  assert.equal(report.verdict, null);
  assert.equal(report.bilateralGuides[0].friction, 0.3);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /Trial margin mm/);
  assert.match(html, /XML clearances/);
  await d.locator("[data-guide-trial]").uncheck();
  assert.ok(await d.locator("[data-json]").isHidden());
  assert.equal(await table.count(), 0);
  await d.getByLabel("Close benchmark").click();
  assert.deepEqual(await save(p), before);
});

test("Both ends keeps directed stresses and exports all runs of the selected case", async t => {
  const p = await open(t), before = await save(p), d = await start(p);
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("1");
  await d.locator("[data-quantity]").selectOption("End S_L");
  await d.locator("[data-node]").fill("10");
  const selected = await d.locator("h4").innerText();
  await d.getByText(/Inspect opposite end/).click();
  assert.notEqual(await d.locator("h4").innerText(),selected);
  await d.locator("[data-display]").selectOption("ends");
  const run = d.locator("[data-member]");
  assert.equal(await run.locator("option").count(),1);
  assert.match(await d.locator(".ce-detail table").innerText(),/S_L · MPa/);
  assert.equal(await d.locator(".ce-missing").count(),0);
  const csv = await download(p,()=>d.getByText("Case ends CSV").click());
  assert.equal(csv.trim().split(/\r?\n/).length,99);
  assert.match(csv, /,10,20,"End S_L","MPa"/);
  assert.match(csv, /,20,10,"End S_L","MPa"/);
  assert.doesNotMatch(csv,/End S_E/);
  const displayed = await d.locator(".ce-detail tbody:last-child td").allTextContents();
  const stressRows = csv.split(/\r?\n/).filter(line => /,(10,20|20,10),"End S_L"/.test(line));
  assert.equal(stressRows.length, 2);
  const exported = stressRows.flatMap(line => line.split(",").slice(6, 9).map(Number));
  assert.deepEqual(displayed.slice(1).map(Number), exported.map(value => Number(value.toFixed(3))));
  await d.locator("[data-node]").fill("99999");
  assert.equal(await d.locator(".ce-detail table").count(),0);
  assert.ok(await run.isDisabled());
  await d.locator("[data-case]").selectOption("2");
  await d.getByLabel("Next run").click();
  assert.match(await run.locator("option:checked").innerText(),/N20 — N30/);
  assert.match(await d.locator(".ce-detail table").innerText(),/S_E · MPa/);
  assert.match(await d.locator(".ce-detail").innerText(),/L1 minus L2/);
  await d.locator("[data-case]").selectOption("3");
  assert.ok(await d.locator("[data-display]").isDisabled());
  assert.equal(await d.locator(".ce-detail").count(),0);
  await d.getByLabel("Close benchmark").click();
  assert.deepEqual(await save(p),before);
});

test("Stress review ranks signed section differences and drills down to the selected end",async t=>{
  const p=await open(t), d=await start(p);
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  const view=d.locator("[data-display]"),cases=d.locator("[data-case]");
  assert.ok(await view.locator('option[value="stress"]').isDisabled());
  const screen = d.locator(".cb-screen");
  assert.match(await screen.locator("summary").innerText(), /28 \/ 28 matched/);
  await screen.locator("summary").click();
  await screen.locator('button[data-drill="screen"]').last().click();
  assert.equal(await cases.inputValue(), "2");
  assert.equal(await view.inputValue(), "stress");
  assert.equal(await d.locator('[data-stress-filter="screen"]').getAttribute("aria-pressed"), "true");
  const rows=d.locator(".cs-scroll tbody tr");
  assert.equal(await rows.count(),14);
  await d.locator('[data-stress-filter="factors"]').click();
  assert.equal(await rows.count(),0);
  await d.locator('[data-stress-filter="large"]').click();
  assert.equal(await rows.count(),10);
  assert.match(await rows.first().innerText(),/N80 → N70.*-37\.705/);
  await d.locator('[data-stress-filter="focused"]').click();
  assert.equal(await rows.count(),0);
  await d.locator('[data-stress-filter="all"]').click();
  await d.locator('[data-node]').fill("N80");
  assert.equal(await rows.count(),2);
  await rows.first().locator("button").click();
  assert.equal(await view.inputValue(),"ends");
  assert.match(await d.locator(".ce-factors").innerText(),/Printed .*Applied .*Trial/s);
  assert.match(await d.locator(".ce-detail table").innerText(),/-37\.705/);
  await view.selectOption("stress");
  await cases.selectOption("1");
  assert.equal(await rows.count(),14);
  await cases.selectOption("0");
  assert.equal(await view.inputValue(),"quantity");
});

test("A length outside the table offers a labelled end hypothesis without splitting the body", async t => {
  const p = await open(t), d = await start(p);
  const source = readFileSync("../docs/examples/commercial-review/DEMO_REDUCER_INPUT.XML","utf8")
    .replace('DELTA_X="152"', 'DELTA_X="210"');
  await d.locator("[data-input]").setInputFiles({
    name:"DEMO_OFF_TABLE.XML", mimeType:"application/xml", buffer:Buffer.from(source),
  });
  await d.locator("[data-output]").setInputFiles("../docs/examples/commercial-review/DEMO_OUTPUT.XML");
  await d.locator("[data-mode]").selectOption("infer");
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("End S_E");
  const panel = d.locator(".cb-reducer");
  assert.equal(await panel.locator("tbody tr").count(), 2);
  assert.match(await panel.innerText(), /Off-table length/);
  assert.match(await panel.innerText(), /unconfirmed · L\/H/);
  assert.match(await download(p, () => d.locator("[data-html]").click()), /Off-table length/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.verdict, null);
  assert.ok(report.cases[2].endFactors.every(f => !f.reducer));
  assert.ok(report.cases[2].reducerEnds.every(e => e.basis === "unconfirmedLength"));
  await shot(d, "off-table-transition");
});

test("Short transitions compare against the identical intact trial and expose fitting checks", async t => {
  const p = await open(t), d = await start(p);
  const source = readFileSync("../docs/examples/commercial-review/DEMO_REDUCER_INPUT.XML", "utf8")
    .replace('DELTA_X="152"', 'DELTA_X="210"');
  await d.locator("[data-input]").setInputFiles({
    name: "DEMO_SHORT.XML", mimeType: "application/xml", buffer: Buffer.from(source),
  });
  await d.locator("[data-output]").setInputFiles("../docs/examples/commercial-review/DEMO_OUTPUT.XML");
  await d.locator("[data-mode]").selectOption("short");
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("End S_E");
  assert.match(await d.locator("[data-split-warning]").innerText(), /1 split and re-solved/);
  assert.match(await d.locator(".cb-trial").innerText(), /Intact/);
  assert.match(await d.locator(".cb-reducer").innerText(), /trial split/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.verdict, null);
  assert.deepEqual(report.splitTransitions, [[10, 20]]);
  assert.equal(report.trial.settings.splitShortTransitions, true);
  assert.deepEqual(report.trial.baselineSettings, { ...report.trial.settings, splitShortTransitions: false });
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /Baseline with the same settings/);
  assert.match(html, /Check fittings/);
  await shot(d, "short-transition-solve");
  await d.locator("[data-display]").selectOption("stress");
  await d.locator('[data-stress-filter="fittings"]').click();
  const rows = d.locator(".cs-scroll tbody tr");
  assert.equal(await rows.count(), 3);
  assert.equal(await rows.filter({hasText:"trial split"}).count(), 2);
  await shot(d, "short-transition-fittings");
  await d.locator("[data-mode]").selectOption("infer");
  assert.equal(await d.locator("[data-json]").isVisible(), false);
  assert.equal(await d.locator("[data-split-warning]").count(), 0);
});

test("A single plain junction keeps the inferred geometry and separates thick-end extrapolation", async t => {
  const p = await open(t), d = await start(p);
  const { input, output } = await import("./commercial-junction-fixture.mjs");
  const source = input.replace('WALL_THICK="8.18"', 'WALL_THICK="39"')
    .replaceAll('WALL_THICK="7.11"', 'WALL_THICK="36"')
    .replace('DELTA_X="152" DELTA_Y="0"', 'DELTA_X="152" DELTA_Y="0.3"');
  for (const [file, text] of [["input", source], ["output", output]]) {
    await d.locator("[data-" + file + "]").setInputFiles({
      name: "SYNTHETIC_" + file + ".XML", mimeType: "application/xml", buffer: Buffer.from(text),
    });
  }
  const single = d.locator("[data-single-junction]");
  await d.locator("[data-mode]").selectOption("infer");
  await single.check();
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current, [role=alert]:not(:empty)").first().waitFor({ timeout: 5000 });
  assert.equal(await d.locator("[role=alert]").innerText(), "");
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("End S_E");
  const panel = d.locator(".cb-expansion");
  assert.match(await panel.innerText(), /Original junction/);
  assert.match(await panel.innerText(), /Plain junction/);
  assert.match(await panel.innerText(), /extrapolation on 2 ends/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.verdict, null);
  assert.equal(report.plainSingleJunction, 30);
  assert.deepEqual(report.trial.baselineSettings, { ...report.trial.settings, plainSingleJunction: false });
  assert.equal(report.trial.settings.inferReducers, true);
  const review = report.trial.expansion;
  assert.equal(review.signOff, false);
  assert.equal(review.substituted, 2);
  assert.equal(review.baseline.ends, review.trial.ends);
  assert.equal(review.extrapolated.ends, review.trial.ends);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /Baseline retains the original junction/);
  assert.match(html, /extrapolation on 2 ends/);
  assert.doesNotMatch(html, /off-table bodies intact/);
  await shot(d, "single-junction-review");
  await d.locator("[data-case]").selectOption("1");
  await d.locator("[data-display]").selectOption("stress");
  await d.locator('[data-stress-filter="fittings"]').click();
  assert.match(await d.locator(".cs-scroll").innerText(), /Small-end D\/t outside B31J range/);
  if (process.env.BENCH_SHOTS) {
    await p.setViewportSize({ width: 1500, height: 1720 });
    await shot(d.locator(".cs-review"), "sustained-limits");
  }
  await d.locator("[data-mode]").selectOption("plain");
  assert.equal(await single.isChecked(), false);
  assert.equal(await single.isDisabled(), true);
  assert.equal(await panel.count(), 0);
  assert.equal(await d.locator("[data-json]").isVisible(), false);
});

test("A conflicting gravity report clears the last loaded case and its exports", async (t) => {
  const p = await open(t), d = await start(p);
  const dir = "../docs/examples/commercial-review/DEMO_";
  const output = readFileSync(dir + "OUTPUT.XML", "utf8");
  const extra = output.match(/<RESTRAINT_REPORT [^>]*CASE 2 [^]+?<\/RESTRAINT_REPORT>/)[0]
    .replace("CASE 2", "CASE 5").replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"');
  const run = async block => {
    const text = output.replace("<DISPLACEMENT_REPORT", block + "<DISPLACEMENT_REPORT");
    await d.locator("[data-output]").setInputFiles({ name: "DEMO_OUTPUT.XML", mimeType: "text/xml", buffer: Buffer.from(text) });
    await d.locator("[data-confirm] input").check();
    await d.locator("[data-run]").click();
  };
  await d.locator("[data-input]").setInputFiles(dir + "INPUT.XML");
  await run(extra.replace("W+P1", "W+P1+D1"));
  await d.locator(".cb-current").waitFor();
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.coverage.rows, 214);
  assert.equal(report.coverage.skipped, 2);
  assert.equal(report.verdict, null);
  await run(extra);
  await d.locator("[role=alert]").waitFor({ state: "visible" });
  assert.match(await d.locator("[role=alert]").innerText(), /Conflicting sustained gravity/);
  assert.equal(await d.locator(".cb-current").count(), 0);
  for (const format of ["json", "html"]) assert.ok(await d.locator("[data-" + format + "]").isHidden());
  await shot(d, "conflicting-gravity");
});

test("Disagreeing stretch cases open the evidence, then an unsupported code withdraws the results", async t => {
  const p = await open(t), d = await start(p);
  const dir = "../docs/examples/commercial-review/DEMO_";
  const output = readFileSync(dir + "OUTPUT.XML", "utf8");
  const extra = output.match(/<DISPLACEMENT_REPORT [^>]*CASE 2 [^]+?<\/DISPLACEMENT_REPORT>/)[0]
    .replace("CASE 2", "CASE 5").replaceAll(/D([XYZ])="-?[0-9.]+"/g, 'D$1="0"');
  const run = async text => {
    await d.locator("[data-output]").setInputFiles({ name: "DEMO_OUTPUT.XML", mimeType: "text/xml", buffer: Buffer.from(text) });
    await d.locator("[data-confirm] input").check();
    await d.locator("[data-run]").click();
  };
  await d.locator("[data-input]").setInputFiles(dir + "INPUT.XML");
  await run(output.replace("</PIPINGMODEL>", extra + "</PIPINGMODEL>"));
  const warning = d.locator(".cb-replay[open]");
  await warning.waitFor({timeout: 8000});
  assert.match(await warning.innerText(), /Pressure cases disagree/);
  assert.match(await warning.innerText(), /L5 · P1 · 6 straight spans · upper median 0 ×/);
  assert.match(await download(p, () => d.locator("[data-html]").click()), /Pressure cases disagree/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.replayBasis.pressureStretch.conflicting, true);
  assert.equal(report.verdict, null);
  await run(output.replace('CODE="B31.3"', 'CODE="B31.1"'));
  await d.locator("[role=alert]").waitFor({state:"visible"});
  assert.match(await d.locator("[role=alert]").innerText(), /Case 2.*Unsupported stress CODE/);
  assert.equal(await d.locator(".cb-replay, .cb-current").count(), 0);
  for (const name of ["json","html"]) assert.ok(await d.locator("[data-" + name + "]").isHidden());
});

test("a conflicting reaction scale clears the prior comparison before any export", async t => {
  const p = await open(t), before = await save(p), d = await start(p);
  const files = "../docs/examples/commercial-review/DEMO_";
  const output = readFileSync(files+"OUTPUT.XML","utf8");
  await d.locator("[data-input]").setInputFiles(files+"INPUT.XML");
  const compare = async xml => {
    await d.locator("[data-output]").setInputFiles({name:"reference.xml",buffer:Buffer.from(xml),mimeType:"text/xml"});
    await d.locator("[data-confirm] input").check();
    await d.locator("[data-run]").click();
  };
  await compare(output);
  await d.locator(".cb-current").waitFor();
  assert.ok(await d.locator("[data-json]").isVisible());
  await compare(output.replace('CNVCON="4.448222"','CNVCON="0.004448222"'));
  await d.locator("[role=alert]").waitFor({state:"visible"});
  assert.match(await d.locator("[role=alert]").innerText(),/FORCES.*UNITS conflicts with CNVCON/);
  assert.equal(await d.locator(".cb-current").count(),0);
  for(const attr of ["data-json","data-html"]) assert.ok(await d.locator("["+attr+"]").isHidden());
  if (process.env.CAESAR_UNIT_SHOTS) await d.screenshot({path:process.env.CAESAR_UNIT_SHOTS+"/unit-conflict.png"});
  await compare(output);
  await d.locator(".cb-current").waitFor();
  const saved = JSON.parse(await download(p,()=>d.locator("[data-json]").click()));
  assert.equal(saved.coverage.rows,214);
  assert.equal(saved.verdict,null);
  await d.getByLabel("Close benchmark").click();
  assert.deepEqual((await save(p)).network,before.network);
});

test("An unpaired SUS cannot change replay settings on screen, in print or in JSON", async t => {
  const p = await open(t), d = await start(p);
  const read = part => readFileSync("../docs/examples/commercial-review/DEMO_" + part + ".XML", "utf8");
  const input = read("INPUT").replaceAll('PRESSURE1="1000"', 'PRESSURE1="1000" PRESSURE2="2000"');
  const output = read("OUTPUT");
  const extra = kind => output.match(new RegExp("<" + kind + "_REPORT [^>]*CASE 2 [^]+?</" + kind + "_REPORT>"))[0]
    .replace("CASE 2", "CASE 5").replace("W+P1", "W+P2");
  const flipped = extra("RESTRAINT").replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"');
  const flat = extra("DISPLACEMENT").replaceAll(/D([XYZ])="-?[0-9.]+"/g, 'D$1="0"');
  const xml = output.replace("</PIPINGMODEL>", flipped + flat + "</PIPINGMODEL>");
  for (const [key, text] of [["input", input], ["output", xml]]) {
    await d.locator("[data-" + key + "]").setInputFiles({
      name: "DEMO_" + key.toUpperCase() + ".XML", mimeType: "application/xml", buffer: Buffer.from(text),
    });
  }
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor({timeout: 10000});
  const evidence = d.locator(".cb-replay");
  await evidence.locator("summary").click();
  assert.match(await evidence.innerText(), /Y-up inferred.*Bourdon on inferred/);
  assert.match(await evidence.innerText(), /L2 · P1 · 6 straight spans · upper median 9.20508/);
  assert.doesNotMatch(await evidence.innerText(), /L5 ·|Pressure cases disagree/);
  const choices = d.locator("[data-case]");
  const row = choices.locator("option").filter({hasText:"CASE 5 "});
  await choices.selectOption(await row.getAttribute("value"));
  assert.match(await d.locator(".cb-results").innerText(), /Skipped.*same pressure/);
  if (process.env.CAESAR_CASE_SHOTS) await d.screenshot({path:process.env.CAESAR_CASE_SHOTS+"/case-source.png"});
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.verdict, null);
  assert.equal(report.coverage.rows, 214);
  assert.equal(report.coverage.skipped, 2);
  assert.deepEqual(report.replayBasis.gravity.map(g => g.caseNumber), [2]);
  assert.deepEqual(report.replayBasis.pressureStretch.cases.map(c => c.caseNumber), [2]);
  assert.equal(report.replayBasis.bourdonEnabled, true);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /L2 · P1 · 6 straight spans · upper median 9.20508/);
  assert.doesNotMatch(html, /L5 · P2 ·|L5 · 2 restraints|Pressure cases disagree/);
});

test("an orphan expansion cannot authorize a single tee change or leave a stale download", async t => {
  const page = await open(t), before = await save(page), dialog = await start(page);
  const { input, output } = await import("./commercial-junction-fixture.mjs");
  const xml = output.replaceAll("CASE 3 (EXP) L3=L1-L2", "CASE 3 (EXP) L3=L1-L99");
  assert.notEqual(output, xml);
  for (const [key, text] of Object.entries({input, output:xml})) {
    await dialog.locator("[data-" + key + "]").setInputFiles({
      name: "DEMO_" + key.toUpperCase() + ".XML", mimeType: "application/xml", buffer: Buffer.from(text),
    });
  }
  const confirm = dialog.locator("[data-confirm] input");
  await confirm.check();
  await dialog.locator("[data-run]").click();
  await dialog.locator(".cb-current").waitFor();
  const base = JSON.parse(await download(page, () => dialog.locator("[data-json]").click()));
  assert.equal(base.coverage.rows, 131);
  assert.match(base.cases[2].notes.join(" "), /Skipped/);
  await dialog.locator("[data-single-junction]").check();
  await confirm.check();
  await dialog.locator("[data-run]").click();
  await dialog.locator("[role=alert]:not(:empty)").waitFor();
  assert.match(await dialog.locator("[role=alert]").innerText(), /comparable EXP.*N30/);
  for (const id of ["json", "html"]) assert.equal(await dialog.locator("[data-" + id + "]").isVisible(), false);
  if (process.env.CAESAR_SHOTS) await page.screenshot({path:process.env.CAESAR_SHOTS+"/tee.png"});
  await page.keyboard.press("Escape");
  assert.deepEqual((await save(page)).network, before.network);
});

test("gravity evidence shows signed components and distinguishes a close second axis from an exact tie",async t=>{
  const p=await open(t), d=await start(p);
  const dir="../docs/examples/commercial-review/DEMO_";
  const output=readFileSync(dir+"OUTPUT.XML","utf8");
  const sus=output.match(/<RESTRAINT_REPORT [^>]*CASE 2 [^]+?<\/RESTRAINT_REPORT>/)[0];
  await d.locator("[data-input]").setInputFiles(dir+"INPUT.XML");
  const panel=d.locator(".cb-replay");
  for (const z of [3400,3399.999999,0]) {
    const variant=sus.replaceAll('FY="-1700" FZ="0"','FY="0" FZ="0"')
      .replace('FY="0" FZ="0"',`FY="-3400" FZ="${z}"`);
    await d.locator("[data-output]").setInputFiles({name:"DEMO_OUTPUT.XML",mimeType:"text/xml",
      buffer:Buffer.from(output.replace(sus,variant))});
    await d.locator("[data-confirm] input").check();
    await d.locator("[data-run]").click();
    await panel.waitFor();
    assert.equal(await panel.evaluate(el=>el.open),z!==0);
    if(!z) {
      assert.doesNotMatch(await panel.textContent(),/Check gravity|exact tie|transverse components|upward resultant/);
      continue;
    }
    const tied=z===3400;
    const html=await download(p,()=>d.locator("[data-html]").click());
    for(const content of [await panel.innerText(),html]) {
      assert.match(content,/Check gravity/);
      assert.match(content,/Pipe on restraints in the original CAESAR II global axes/);
      assert.ok(content.includes("(0, -3400, "+z+") N"));
      assert.match(content,tied?/transverse components on Y/:/transverse components on Z/);
      if(tied) assert.match(content,/exact tie in absolute values on Y \/ Z · upward resultant on \+Z/);
      else assert.doesNotMatch(content,/exact tie|upward resultant/);
    }
    const r=JSON.parse(await download(p,()=>d.locator("[data-json]").click()));
    assert.equal(r.verdict,null);
    assert.equal(r.replayBasis.gravityConvention.side,"onRestraint");
    const g=r.replayBasis.gravity[0];
    assert.deepEqual(g.resultantN,[0,-3400,z]);
    assert.deepEqual(g.diagnostics.tiedAxes,tied?["Y","Z"]:[]);
    assert.equal(g.axis,tied?"Z":"Y");
    if(tied && process.env.AXIS_SHOTS) {
      await panel.scrollIntoViewIfNeeded();
      await p.mouse.move(0,0);
      await d.screenshot({path:process.env.AXIS_SHOTS+"/tie.png"});
    }
  }
});

test("hanger without a destination clears the previous benchmark and downloads", async t => {
  const p = await open(t);
  const d = await start(p);
  const { input, output } = await import("./commercial-active-fixture.mjs");
  const file = (key, xml) => ({
    name: "DEMO_" + key + ".XML", mimeType: "application/xml", buffer: Buffer.from(xml),
  });
  await d.locator("[data-output]").setInputFiles(file("OUTPUT", output));
  async function inspect(attrs) {
    const xml = input.replace("</PIPINGELEMENT>", "<HANGER " + attrs + "/></PIPINGELEMENT>");
    await d.locator("[data-input]").setInputFiles(file("INPUT", xml));
    await d.locator("[data-confirm] input").check();
    await d.locator("[data-run]").click();
  }
  await inspect('NODE="-1.010100" CNODE="0" TAG=" "');
  await d.locator(".cb-current").waitFor();
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.status, "hold");
  assert.equal(report.coverage.rows, 214);
  await inspect('NODE="-1.010100" COLD_LOAD="0"');
  await d.locator("[role=alert]").waitFor({ state: "visible" });
  assert.match(await d.locator("[role=alert]").innerText(), /input line 6: HANGER.*positive NODE/);
  assert.equal(await d.locator(".cb-replay, .cb-current").count(), 0);
  for (const name of ["json", "html"]) assert.ok(await d.locator("[data-" + name + "]").isHidden());
  if (process.env.HANGER_SHOTS) await p.screenshot({ path: process.env.HANGER_SHOTS + "/hanger.png" });
});

test("a generated tangent remains unmatched on screen, in JSON and in print", async t => {
  const p = await open(t), d = await start(p);
  const demo = "../docs/examples/commercial-review/DEMO_";
  const input = readFileSync(demo+"INPUT.XML","utf8")
    .replace(/(<PIPINGELEMENT FROM_NODE="20"[^>]*>)/,
      '$1<BEND RADIUS="381"/><FORCESMOMENTS NODE_NUM="30"><VECTOR NUMBER="1" FX="100"/></FORCESMOMENTS>');
  const output = readFileSync(demo+"OUTPUT.XML","utf8")
    .replaceAll("W+T1+P1","W+T1+P1+F1")
    .replaceAll('<NODE NUMBER="50">','<NODE NUMBER="90">');
  const upload = (field,xml) => d.locator("[data-"+field+"]").setInputFiles({
    name:field+".xml", mimeType:"text/xml", buffer:Buffer.from(xml)
  });
  await upload("input",input);
  await upload("output",output);
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator(".cb-notes summary").filter({hasText:"Case notes and unmatched records"}).click();
  const entry = d.locator(".cb-notes li").filter({hasText:"Motion N90"}).first();
  await entry.scrollIntoViewIfNeeded();
  assert(await entry.isVisible());
  if (process.env.MATCH_SHOTS) await d.screenshot({path:process.env.MATCH_SHOTS+"/motion.png"});
  const r = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert(r.cases[0].unmatched.includes("Motion N90"));
  assert(r.cases[0].rows.some(row => row.quantity === "Translation" && row.node === 30));
  assert(!r.cases.some(c => c.rows.some(row => row.node === 90 || row.to === 90)));
  assert.equal(r.verdict,null);
  assert.match(await download(p, () => d.locator("[data-html]").click()), /Motion N90/);
});

test("a displacement at an absorbed tangent cannot enable Bourdon in the review or its exports", async t => {
  const p = await open(t), d = await start(p);
  const demo = "../docs/examples/commercial-review/DEMO_";
  const input = readFileSync(demo+"INPUT.XML","utf8")
    .replace('DELTA_X="1500"', 'DELTA_X="2500"')
    .replace(/(<PIPINGELEMENT FROM_NODE="20"[^>]*>)/,'$1<BEND RADIUS="2000"/>');
  const output = readFileSync(demo+"OUTPUT.XML","utf8")
    .replace(/<DISPLACEMENT_REPORT [^>]*LOADCASE="CASE 2 [^]*?<\/DISPLACEMENT_REPORT>/, block =>
      block.replace('NUM_NODES="8"', 'NUM_NODES="2"')
        .replace(/<NODE NUMBER="(\d+)">[^]*?<\/NODE>/g,(row,id) => ["30","40"].includes(id) ? row : ""));
  for (const [name,xml] of Object.entries({input,output}))
    await d.locator("[data-"+name+"]").setInputFiles({name:name+".xml",mimeType:"text/xml",buffer:Buffer.from(xml)});
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator(".cb-notes summary").filter({hasText:"Import warnings and replay settings"}).click();
  const note="Pressure stretch L2: excluded 1 span";
  const entry = d.locator(".cb-notes li").filter({hasText:note});
  await entry.scrollIntoViewIfNeeded();
  assert(await entry.isVisible());
  assert.match(await d.innerText(), /No usable pressure stretch/);
  if (process.env.BOURDON_SHOTS) await d.screenshot({path:process.env.BOURDON_SHOTS+"/pressure.png"});
  const r = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert(r.cases[1].unmatched.includes("Motion N40"));
  assert.equal(r.replayBasis.pressureStretch.pooledRatio,null);
  assert.equal(r.replayBasis.bourdonEnabled,false);
  assert(r.notes.some(n=>n.includes(note)));
  assert.equal(r.verdict,null);
  const html=await download(p, () => d.locator("[data-html]").click());
  assert(html.includes(note));
  assert.match(html,/No usable pressure stretch/);
});

test("the report distinguishes a surviving motion from a withheld tangent stress", async t => {
  const p = await open(t), d = await start(p);
  const demo = "../docs/examples/commercial-review/DEMO_";
  const input = readFileSync(demo+"INPUT.XML","utf8")
    .replace(/(<PIPINGELEMENT FROM_NODE="20"[^>]*>)/,'$1<BEND RADIUS="381" NODE1="91" ANGLE1="45"/>')
    .replace('DELTA_Y="2000"', 'DELTA_Y="380"');
  const output = readFileSync(demo+"OUTPUT.XML","utf8")
    .replaceAll('<NODE NUMBER="50">','<NODE NUMBER="91">')
    .replace('CODE_STRESS FROM="16" TO="16"', 'CODE_STRESS FROM="1" TO="1"');
  for (const [name,xml] of Object.entries({input,output}))
    await d.locator("[data-"+name+"]").setInputFiles({name:name+".xml",mimeType:"text/xml",buffer:Buffer.from(xml)});
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("1");
  await d.locator("[data-quantity]").selectOption("S_L");
  await d.locator(".cb-notes summary").filter({hasText:"Case notes and unmatched records"}).click();
  const note="near-tangent stress of 20-30 not rebuilt";
  const entry=d.locator(".cb-notes li").filter({hasText:note});
  await entry.scrollIntoViewIfNeeded();
  assert(await entry.isVisible());
  if (process.env.ARC_SHOTS) await d.screenshot({path:process.env.ARC_SHOTS+"/arc.png"});
  const r=JSON.parse(await download(p,()=>d.locator("[data-json]").click()));
  const sus=r.cases[1];
  assert.equal(sus.rows.find(q=>q.quantity==="S_L" && q.node===20 && q.to===30).reference[0],1);
  assert(sus.rows.some(q=>q.node===91 && q.quantity==="Translation"));
  assert(sus.notes.some(n=>n.includes(note)));
  assert.equal(r.verdict,null);
  assert((await download(p,()=>d.locator("[data-html]").click())).includes(note));
});

test("Plain tees isolate the junction change and show the unit-factor diagnostic separately", async t => {
  const p = await open(t), d = await start(p);
  const { input, output, blank, typed } = await import("./commercial-junction-fixture.mjs");
  const linear = xml => xml.replaceAll('FROM_NODE="50" TO_NODE="70"', 'FROM_NODE="60" TO_NODE="70"');
  const source = linear(input).replace(blank, "").replace(typed, "").replace('NUMISECT="2"', 'NUMISECT="0"');
  for (const [file, text] of [["input", source], ["output", linear(output)]]) {
    await d.locator("[data-" + file + "]").setInputFiles({
      name: "SYNTHETIC_" + file + ".XML", mimeType: "application/xml", buffer: Buffer.from(text),
    });
  }
  await d.locator("[data-frictionless]").check();
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-display]").selectOption("stress");
  assert.match(await d.innerText(), /Unit factors · MPa/);
  assert.match(await download(p, () => d.locator("[data-html]").click()), /Unit factors · expansion stress/);
  await d.locator("[data-mode]").selectOption("plain");
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator(".cb-expansion").waitFor();
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.trial.settings.frictionless, true);
  assert.equal(report.trial.settings.plainJunctions, true);
  assert.deepEqual(report.trial.baselineSettings, { ...report.trial.settings, plainJunctions: false });
  assert.equal(report.trial.expansion.baseline.ends, report.trial.expansion.trial.ends);
  assert.equal(report.trial.expansion.verdict, null);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /Baseline retains the original junctions/);
  assert.doesNotMatch(html, /off-table bodies intact/);
});

test("Installation trial keeps the source units, discloses the trial and clears stale results", async t => {
  const p = await open(t), d = await start(p);
  const dir = "../docs/examples/commercial-review/DEMO_";
  const source = readFileSync(dir + "INPUT.XML", "utf8").replace("</PIPINGELEMENT>",
    '<SIF NODE="20" TYPE="3" SIF_NUM="1"/></PIPINGELEMENT>');
  const upload = () => d.locator("[data-input]").setInputFiles({
    name: "DEMO_INPUT.XML", mimeType: "application/xml", buffer: Buffer.from(source),
  });
  await upload();
  await d.locator("[data-output]").setInputFiles(dir + "OUTPUT.XML");
  await d.locator("[data-confirm] input").check();
  const ambient = d.locator("[data-ambient]");
  await ambient.fill("0");
  await d.locator("[data-run]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-display]").selectOption("stress");
  assert.match(await d.innerText(), /Historical tee trial/);
  const json = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(json.trial.settings.installationTemperatureC, 0);
  assert.equal(json.verdict, null);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.match(html, /Installation 0 °C/);
  assert.match(html, /Historical tee trial/);
  await ambient.fill("23.5");
  assert.equal(await d.locator("[data-json]").isVisible(), false);
  await upload();
  assert.equal(await ambient.inputValue(), "");
});
