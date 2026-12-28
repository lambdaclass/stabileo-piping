// Run from web/ with a fresh build. Simulated signals are real solver exports.
// The independent values below are synthetic controls, never field evidence.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { download, open } from "../../web/tests/workbench.mjs";

const cli = fileURLToPath(new URL("./compare_measurements.py", import.meta.url));

test("compare synthetic observations against a real transient and remove stale overlays", async t => {
  const dir = await mkdtemp(join(tmpdir(), "probe-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const page = await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1540,height:1040});
  await page.locator("#btn-open-surge").evaluate(b => b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event", "valve:11");
  await page.check("#surge-history");
  for (const [name,v] of Object.entries({duration:0.2,tc:0.05,dlf:0,modes:8,reaches:4,points:100,probes:"10,11,13"}))
    await page.fill("#surge-"+name, String(v));
  await page.click(".surge-form button[type=submit]");
  const panel = page.locator(".surge-timeline");
  const sensor = panel.locator(".st-field");
  const probe = panel.getByLabel("Timeline head probe");
  const axis = panel.getByLabel("Timeline motion component");
  await probe.selectOption("13");
  await axis.selectOption("X");
  await sensor.locator("summary").click();
  const count = sensor.getByLabel("Measurement samples");
  const readout = sensor.getByRole("status");
  const timeline = () => download(page, () => panel.getByRole("button",{name:"Export timeline CSV"}).click());
  const csv = await timeline();
  const receipt = await download(page, () => page.getByRole("button",{name:"Export run record JSON"}).click());
  await writeFile(join(dir,"run.json"),receipt);
  const [header, ...data] = csv.trim().split("\r\n");
  const keys = header.split(",");
  const rows = data.map(line => Object.fromEntries(line.split(",").map((v,i) => [keys[i], v])));
  assert.equal(await count.inputValue(), String(rows.length));
  const load = async obj => {
    await sensor.locator("input[type=file]").setInputFiles({name:"pairs.json",
      mimeType:"application/json", buffer:Buffer.from(JSON.stringify(obj))});
  };
  async function compare(name, channel, pairs) {
    await count.fill(String(pairs.length));
    const contract = await download(page, () => sensor.getByRole("button",{name:"Export contract JSON"}).click());
    const settings = JSON.parse(contract);
    assert.equal(settings.source,"synthetic");
    assert.equal(settings.channel,channel);
    assert.equal(settings.probe_point,channel==="head_m" ? "node" : rows[0].probe_point);
    const input = join(dir, "measurement.csv"), cfg = join(dir, "contract.json");
    const path = join(dir, name + ".json");
    await writeFile(join(dir,"timeline.csv"),csv);
    await writeFile(cfg,contract);
    await writeFile(input,["time_s,value", ...pairs.map(pair=>pair.join(","))].join("\n")+"\n");
    const result = spawnSync("python3", ["-B", cli, "--measurement", input,"--contract",cfg,
      "--timeline",join(dir,"timeline.csv"),"--overlay",path,"--expect-run",join(dir,"run.json")],{encoding:"utf8"});
    assert.equal(result.status,1,result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.modal_mass,JSON.parse(receipt).resolved.modalMass);
    assert.equal(report.industrial_validation,false);
    assert.equal(report.coverage.matched_samples,pairs.length);
    assert.equal(report.evidence,"syntheticOnly");
    const changed = JSON.parse(receipt);
    changed.resolved.recordingOmissions = [{nodeId:13,quantity:"probeMotion",reason:"stationUnavailable"}];
    const stale = join(dir,"changed.json");
    await writeFile(stale,JSON.stringify(changed));
    const rejected = spawnSync("python3", ["-B",cli,"--measurement",input,"--contract",cfg,
      "--timeline",join(dir,"timeline.csv"),"--expect-run",stale],{encoding:"utf8"});
    assert.equal(rejected.status,2);
    assert.match(rejected.stdout+rejected.stderr,/timeline motion/);
    const obj = JSON.parse(await readFile(path,"utf8"));
    await load(obj);
    await sensor.locator(".st-pairs").waitFor();
    assert.match(await sensor.innerText(),/Synthetic test/);
    assert.ok((await sensor.innerText()).includes(String(Number((report.residual.rms *
      (channel==="head_m"?1:1000)).toPrecision(5)))));
    assert.equal(Number((await panel.locator("output").getAttribute("title")).split(" ")[0]),report.residual.peak_abs.time_s);
    return obj;
  }
  const stride = Math.max(2, Math.floor(rows.length / 54));
  const motion = rows.filter((_,i)=>i%stride===0).map((r,i) =>
    [r.time_s, Number(r.probe_ux_m)+(i===23 ? -0.0005 : Math.sin(i*1.7)*0.00012)]);
  const obj = await compare("x","probe_ux_m",motion);
  assert.equal(await panel.locator(".st-motion .st-observations").count(),1);
  assert.equal(await panel.locator(".st-motion td small").textContent(),"Δ -0.5");
  if (process.env.PROBE_SHOT) {
    await page.setViewportSize({width:1500,height:1500});
    await panel.evaluate(el=>el.scrollIntoView({block:"center"}));
    await page.mouse.move(1,1);
    await panel.screenshot({path:process.env.PROBE_SHOT});
  }
  await panel.getByLabel("Shared history cursor").press("ArrowRight");
  assert.equal(await panel.locator(".st-motion td small").textContent(),"Δ —");
  assert.equal(await timeline(),csv,"measurements must stay out of the simulated timeline");
  await load({...obj,run_id:"bad"});
  await readout.filter({hasText:"another solve"}).waitFor();
  assert.equal(await panel.locator(".st-observations").count(),0);
  await sensor.getByLabel("Measurement channel").selectOption("Head");
  const heads = rows.filter(r=>r.head_recorded==="true");
  assert.equal(await count.inputValue(),String(heads.length));
  await compare("head","head_m",heads.filter((_,i)=>i%2===0).map((r,i)=>[r.time_s,Number(r.head_m)+i/10]));
  assert.equal(await panel.locator(".st-head .st-observations").count(),1);
  await probe.selectOption("11");
  assert.equal(await panel.locator(".st-observations").count(),0);
  await load(obj);
  await readout.filter({hasText:"Select the probe"}).waitFor();
});
