import test from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";

async function load(t, mixed = false) {
  const p = await open(t);
  await p.setViewportSize({width:1540,height:1000});
  const {network} = await save(p);
  network.name = "Water hammer · Pump trip";
  network.fluid = {name:"Water", densityKgM3:995.695, dynamicViscosityPaS:.000765,
    vaporPressurePa:4759, propertyModel:{kind:"water"}};
  network.conditions[0].temperatureC = 160;
  if (mixed) network.edges.find(e => e.id === 3).hydraulicData = {temperatureC:140};
  await p.setInputFiles("#file-upload", {name:"water.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("Pump trip"));
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await p.locator("#btn-open-surge").evaluate(b => b.click());
  await p.selectOption("#surge-event","pump:4");
  await p.fill("#surge-dlf","0");
  await p.fill("#surge-duration","0.06");
  await p.fill("#surge-reaches","16");
  return p;
}
async function shot(p, name) {
  if (process.env.SURGE_SHOTS) {
    await p.waitForTimeout(1100);
    await p.screenshot({path:process.env.SURGE_SHOTS+"/"+name+".png"});
  }
}

test("a hot pump trip requires a reviewed liquid and explicit compression input before export", async t => {
  const p = await load(t);
  const submit = p.locator(".surge-form button[type=submit]");
  await p.check("#surge-history");
  await p.fill("#surge-modes","12");
  await p.fill("#surge-probes","1");
  await p.check("#surge-record-reactions");
  await submit.click();
  assert.equal(await p.locator("#surge-freeze:invalid").count(),1);
  await p.check("#surge-freeze");
  assert.equal(await p.locator("#surge-bulk:invalid").count(),1);
  await p.fill("#surge-bulk","2.19");
  await p.click('button[data-layout="table"]');
  await p.locator(".surge-form").evaluate(el=>el.scrollIntoView({block:"start"}));
  await shot(p,"01-liquid");
  await submit.click();
  const results = p.locator(".surge-results");
  await results.getByText("Hydraulics · Fail").waitFor();
  assert.match(await results.innerText(),/Fixed at 160 °C.*Density 908\.037.*Vapor pressure 618\.139 kPa abs.*2\.19 GPa/);
  const receipt = p.getByRole("button",{name:"Export run record JSON"});
  await results.evaluate(el=>el.scrollIntoView({block:"start"}));
  await shot(p,"02-trip");
  const r=JSON.parse(await download(p,()=>receipt.click()));
  assert.equal(r.hydraulics.pass,false);
  assert.equal(r.hydraulics.column_separation,true);
  assert.equal(r.settings.hydraulicOptions.useFluidProperties,true);
  assert.equal(r.settings.options.freezeLiquid,true);
  assert.equal(r.frozen_liquid.temperatureC,160);
  assert.equal(r.liquid_basis.densityKgM3,r.frozen_liquid.properties.densityKgM3);
  assert.equal(r.liquid_basis.fluidBulkModulusPa,2.19e9);
  assert.equal(r.liquid_basis.waveSpeedMS,null);
  await p.fill("#surge-speed","1200");
  assert.ok(await p.isDisabled("#surge-bulk"));
  assert.equal(await receipt.count(),0);
  await submit.click();
  const override=JSON.parse(await download(p,()=>receipt.click()));
  assert.equal(override.liquid_basis.waveSpeedMS,1200);
  assert.equal(override.liquid_basis.fluidBulkModulusPa,null);
  assert.equal(override.settings.options.fluidBulkModulusPa,undefined);
  assert.notEqual(override.run_id,r.run_id);
  await p.uncheck("#surge-freeze");
  assert.equal(await results.innerText(),"");
  assert.deepEqual((await save(p)).network.fluid.propertyModel,{kind:"water"});
});

test("a different edge state identifies the pipe and withholds water hammer", async t => {
  const p=await load(t,true);
  await p.check("#surge-freeze");
  await p.fill("#surge-speed","1200");
  await p.click(".surge-form button[type=submit]");
  const issue=p.locator(".surge-results .issue-row.fail");
  await issue.waitFor();
  assert.match(await issue.innerText(),/uniform liquid state.*E3/);
  assert.equal(await p.locator(".surge-results .verdict-badge").count(),0);
  assert.equal(await p.locator(".surge-results button").count(),0);
});
