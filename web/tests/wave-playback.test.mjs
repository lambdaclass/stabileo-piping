import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { download, open } from "./workbench.mjs";

async function openWave(t, path, equalHeads=false) {
  const page = await open(t);
  const {network, event, options} = JSON.parse(await readFile(path, "utf8"));
  if (equalHeads) {
    for (const node of network.nodes) if (node.hydraulic.kind==="reservoir") node.hydraulic.total_head_m=250;
    await page.setInputFiles("#file-upload",{name:"equal.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network,event,options}))});
  } else await page.setInputFiles("#file-upload", path);
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.locator("#btn-open-surge").evaluate(button => button.click());
  await page.selectOption("#surge-event", "valve:" + event.edgeId);
  await page.selectOption("#surge-demand", options.demandModel);
  for (const [id, value] of Object.entries({
    tc:event.closureTimeS, start:event.startTimeS, exponent:event.exponent,
    speed:options.waveSpeedMS, duration:options.durationS, reaches:60, points:400, dlf:0,
  })) await page.fill("#surge-" + id, String(value));
  await page.click(".surge-form button[type=submit]");
  const toggle = page.getByRole("button", { name:"View wave in 3D" });
  await toggle.click();
  return { page, toggle };
}

const frame = async (input, value) => input.evaluate((el, value) => {
  el.value = String(value);
  el.dispatchEvent(new Event("input", { bubbles:true }));
}, value);

test("two ends at the same junction cannot report travel time between different pipes", async t => {
  const {page} = await openWave(t, "../docs/examples/surge-branch.json");
  await page.getByRole("button",{name:"Compare stations"}).click();
  await page.getByLabel("Wave pipe", {exact:true}).selectOption({label:"E3 · N4 → N2"});
  await page.getByLabel("Wave pipe B").selectOption({label:"E1 · N1 → N4"});
  const a = page.getByLabel("Wave station", {exact:true});
  const b = page.getByLabel("Wave station B");
  const lag = page.locator(".wave-timing strong");
  await frame(a,0);
  await frame(b,Number(await b.getAttribute("max")));
  assert.equal(await lag.innerText(),"Same station");
  assert.equal(await page.getByLabel("Mark A at cursor").isDisabled(),true);
  assert.equal(await page.getByLabel("Mark B at cursor").isDisabled(),true);
  assert.equal(await page.locator(".wave-trace .wave-arrival").count(),0);
  const csv = await download(page, () => page.getByText("Export comparison CSV").click());
  assert.equal(csv.split("\r\n")[1].split(",").at(-1),"");
  await frame(a, Math.round(0.76 * Number(await a.getAttribute("max"))));
  await frame(b, Math.round(0.52 * Number(await b.getAttribute("max"))));
  assert.match(await lag.innerText(),/\+0\.36 s/);
});

test("pressure wave follows recorded stations, reflects and clears with the study", async t => {
  const {page, toggle} = await openWave(t, "../docs/examples/surge-line.json");
  const time = page.getByLabel("Wave time");
  const station = page.getByLabel("Wave station", {exact:true});
  const bar = page.locator(".wave-bar");
  const read = page.locator(".probe-A output");
  const legend = await bar.locator(".wave-scale").textContent();
  assert.equal(await time.getAttribute("max"), "300");
  await bar.locator(".wave-peak").click();
  const peak = Number(await time.inputValue());
  assert.ok(peak>0 && peak<300);
  await bar.locator(".wave-play").click();
  await bar.locator(".wave-play").click();
  assert.ok(Number(await time.inputValue())>=peak);
  assert.equal(await station.getAttribute("max"), "60");
  await frame(station,60);
  await frame(time,0);
  assert.equal(await read.innerText(), "100% · 0 m");
  assert.equal(await station.getAttribute("aria-valuetext"), "N2");
  const start = await page.locator(".wave-cursor").first().getAttribute("x1");

  // 600 m line, a = 1000 m/s. After 0.4 s the pressure rise has reached the
  // valve and not yet the upstream quarter. At t=1.6 s the reflection returns.
  await frame(time,40);
  assert.match(await bar.locator("output").innerText(), /^0\.4 s · 41\/301$/);
  assert.match(await read.innerText(), /· \+/);
  assert.notEqual(await page.locator(".wave-cursor").first().getAttribute("x1"), start);
  await frame(station,15);
  assert.ok(Math.abs(Number((await read.innerText()).split(" ")[2])) < 1e-6);
  await frame(station,60);
  await frame(time,160);
  assert.match(await read.innerText(), /· -/);
  assert.equal(await bar.locator(".wave-scale").textContent(),legend);
  const csv = await download(page, () => page.getByRole("button", {name:"Export station CSV"}).click());
  const rows = csv.split("\r\n");
  assert.equal(rows.length, 302);
  assert.equal(rows[0], "edge,from_node,to_node,fraction_from_start,time_s,delta_head_m");
  assert.deepEqual(rows[1].split(",").map(Number), [1,1,2,1,0,0]);
  assert.ok(Number(rows[41].split(",").at(-1)) > 0);
  assert.ok(Number(rows[161].split(",").at(-1)) < 0);
  // Measure on the same front, using the recorded timestamps. A quarter
  // station on this 600 m line is 450 m upstream of the valve at 1000 m/s.
  await page.getByRole("button", {name:"Compare stations"}).click();
  const second = page.getByLabel("Wave station B");
  await frame(second,15);
  const threshold = page.getByLabel("Head threshold (m)");
  await threshold.fill("10");
  const lag = page.locator(".wave-timing strong");
  assert.match(await lag.innerText(), /\+0\.45 s/);
  assert.equal(await page.locator(".wave-trace .series").count(),2);
  assert.equal(await page.locator(".wave-trace circle.wave-cursor").count(),2);
  assert.equal(await page.locator(".wave-trace .wave-arrival").count(),2);
  const pair = async () => (await download(page, () => page.getByText("Export comparison CSV").click())).split("\r\n");
  const both = await pair();
  assert.equal(both.length,302);
  const keys = both[0].split(",");
  const records = both.slice(1).map(line => Object.fromEntries(line.split(",").map((v,i) => [keys[i],v])));
  for (const tag of ["a","b"]) {
    const crossing = records.find(row => Math.abs(Number(row[tag+"_delta_head_m"])) >= 10);
    assert.equal(records[0][tag+"_mark_s"],crossing.time_s);
    assert.equal(records[0][tag+"_mode"],"first_crossing");
  }
  assert.equal(records[0].b_fraction_from_start,"0.25");
  assert.ok(Math.abs(Number(records[0].lag_b_minus_a_s)-0.45) < 1e-9);
  await frame(station,15);
  assert.equal(await lag.innerText(),"Same station");
  await frame(second,60);
  assert.match(await lag.innerText(), /-0\.45 s/);
  await threshold.fill("100000");
  assert.equal(await lag.innerText(),"Threshold not reached");
  assert.equal((await pair())[1].split(",").at(-1),"");
  await frame(time,120);
  await page.getByLabel("Mark A at cursor").click();
  await frame(time,135);
  await page.getByLabel("Mark B at cursor").click();
  assert.match(await lag.innerText(), /\+0\.15 s/);
  assert.equal((await pair())[1].split(",").filter(x=>x==="manual").length,2);
  await page.getByText("Reset to first crossings").click();
  assert.equal(await lag.innerText(),"Threshold not reached");
  await threshold.fill("0");
  assert.equal(await lag.innerText(),"Enter a positive threshold");
  await frame(time,120);
  await page.getByLabel("Mark A at cursor").click();
  await frame(time,135);
  await page.getByLabel("Mark B at cursor").click();
  assert.match(await lag.innerText(), /\+0\.15 s/);
  const manualRow=(await pair())[1].split(",");
  assert.equal(manualRow.at(-2),"");
  assert.ok(Math.abs(+manualRow.at(-1)-.15)<1e-9);
  await frame(second,15);
  assert.equal(await lag.innerText(),"Same station");
  assert.ok(!(await pair())[1].includes("manual"));
  await frame(second,60);
  await threshold.fill("10");
  await page.locator(".probe-B .wave-extremes button").first().click();
  const valve = records.map(r=>Number(r.a_delta_head_m));
  assert.equal(+await time.inputValue(),valve.indexOf(Math.min(...valve)));
  await page.getByText("Single station", {exact:true}).click();
  assert.equal(await page.locator(".wave-trace .series").count(),1);
  // Use the midpoint of the two outer grid lines, independent of CSS scaling.
  const grid = await page.locator(".wave-trace .grid").first().boundingBox();
  await page.mouse.click(grid.x + grid.width / 2, grid.y + 5);
  assert.equal(await time.inputValue(), "150");
  await frame(time,160);
  await page.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype, fill = proto.fillText;
    window.waveLabels = [];
    proto.fillText = function (text,...args) {
      if (text.includes("ΔH")) window.waveLabels.push(text);
      return fill.call(this,text,...args);
    };
  });
  const [png] = await Promise.all([page.waitForEvent("download"), page.locator("#btn-export-png").evaluate(b => b.click())]);
  assert.match(png.suggestedFilename(), /\.png$/);
  assert.deepEqual(await page.evaluate(() => window.waveLabels), ["Water hammer · ΔH (m) at 1.6 s"]);
  await bar.getByLabel("Next wave sample").click();
  assert.equal(await time.inputValue(),"161");
  await bar.getByRole("button",{name:"Play", exact:true}).click();
  await page.waitForFunction(() => +document.querySelector(".wave-bar input").value > 161);
  await bar.getByRole("button",{name:"Pause"}).click();
  await bar.getByLabel("Close wave playback").click();
  assert.equal(await bar.count(),0);
  await toggle.click();
  await page.uncheck("#surge-wave");
  assert.equal(await bar.count(),0);
  assert.equal(await page.locator(".wave-review").count(),0);
  await page.click(".surge-form button[type=submit]");
  await page.getByRole("button",{name:"Export valve flow CSV"}).waitFor();
  assert.equal(await page.locator(".wave-review").count(),0);
});

test("direct picks stay on the wave and leave selection and playback intact", async t => {
  const {page} = await openWave(t,"../docs/examples/surge-line.json");
  const bar = page.locator(".wave-bar"), stage = page.locator("#viewport-stage");
  const arm = id => bar.getByRole("button",{name:"Pick "+id}).click();
  const station = page.getByLabel("Wave station",{exact:true});
  const initial = await station.inputValue(), selection = await page.inputValue("#quick-select");
  await page.click('[data-preset="top"]');
  await page.locator('[data-preset="top"].active').waitFor();
  await arm("B");
  const {x,y,width,height} = await stage.boundingBox();
  const middle = [x + width/2, y + height/2];
  await page.mouse.click(x+width/2,y+height*.2);
  assert.equal(await stage.locator(".wave-prompt").isVisible(),true);
  await page.keyboard.press("Escape");
  assert.equal(await stage.locator(".wave-prompt").isVisible(),false);
  assert.equal(await page.locator(".probe-B").isVisible(),false);
  await arm("B");
  await page.mouse.move(...middle);
  await page.waitForFunction(() => !document.querySelector(".wave-snap").hidden);
  assert.match(await stage.locator(".wave-prompt").innerText(), /Pick B · E1 · .*% · ΔH/);
  await page.mouse.click(...middle);
  assert.equal(await station.inputValue(),initial);
  const b = Number(await page.getByLabel("Wave station B").inputValue());
  assert.ok(Math.abs(b-30) <= 1);
  await arm("A");
  await page.mouse.click(x+width*.4,y+height/2);
  assert.ok(Number(await station.inputValue()) < b);
  assert.equal(await page.inputValue("#quick-select"),selection);
  await arm("A");
  await bar.getByLabel("Close wave playback").click();
  assert.equal(await page.locator(".wave-placing,.wave-snap,.wave-prompt").count(),0);
});

test("sub-millimetre head noise does not saturate the wave colours", async t => {
  const {page} = await openWave(t,"../docs/examples/surge-line.json",true);
  const scale = page.locator(".wave-scale span");
  assert.deepEqual(await scale.allTextContents(),["-0.001","+0.001"]);
  assert.match(await page.locator(".wave-overview span").innerText(),/minimum ±0.001 m/);
});
