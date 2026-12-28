import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, render_isometric_svg_json } from "../src/wasm/piping_wasm.js";
import { open, download } from "./workbench.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url))});
function ok(text) {
  const response = JSON.parse(text);
  assert.equal(response.status,"ok",response.message);
  return response.data;
}
const run = request => ok(execute_command_json(JSON.stringify(request)));
const pump = run({command:"loadExample",name:"pump-to-vessel"});
const {network:bend} = JSON.parse(readFileSync(new URL("../../docs/examples/rotation-bend.json", import.meta.url)));
const draw = (network,options={},includeStressRatios=true) =>
  run({command:"renderIsometricSvg",network,options,includeStressRatios});
function both(network, options = {}) {
  const command = draw(network, options);
  const direct = ok(render_isometric_svg_json(JSON.stringify(network), JSON.stringify(options)));
  assert.deepEqual(direct, command);
  return command;
}
function neutral(drawing) {
  assert.deepEqual(drawing.options.nodeRatios, {});
  assert.deepEqual(drawing.options.edgeRatios, {});
  assert.doesNotMatch(drawing.svg, /class="iso-(legend|ratio)"/);
  assert.match(drawing.svg, /class="iso-scope"[^>]*>MODEL ONLY/);
  assert.match(drawing.svg, /class="iso-dim"/);
}

test("an ignored radius leaves a marked model drawing and no stress colors through both APIs", () => {
  const sheet = both(bend, {drawingNumber:"ISO-102",revision:"B"});
  neutral(sheet);
  assert.match(sheet.warnings.join(" "), /ignored bend radii at N3/);
  assert.match(sheet.svg, /IGNORED BEND RADII/);
  assert.match(sheet.svg, /ISO-102/);
  const model = draw(bend,{},false);
  neutral(model);
  assert.deepEqual(model.warnings,[]);
  assert.match(model.svg, /NO STRESS RATIOS/);
});

test("solver errors do not masquerade as requested model drawings", () => {
  const invalid = structuredClone(bend);
  invalid.edges[1].to = 2;
  invalid.edges[1].from = 3;
  const failed = both(invalid);
  neutral(failed);
  assert.match(failed.warnings.join(" "), /stress solve failed/i);
  assert.match(failed.svg, /STRESS SOLVE FAILED/);
});

test("the skew junction holds E2 and keeps real overloads and remote ratios", () => {
  const net = structuredClone(pump);
  net.nodes.find(n=>n.id===3).position[0] += .35;
  net.conditions[0].temperatureC = 200;
  const sheet = both(net);
  assert.match(sheet.warnings.join(" "), /intensification at N3/);
  assert.match(sheet.svg, /UNVERIFIED BRANCH SIF/);
  assert.equal(sheet.options.edgeRatios[2],undefined);
  for (const id of [3,5]) assert.ok(sheet.options.edgeRatios[id] > 1);
  assert.ok(sheet.options.edgeRatios[1] > 0);
  assert.match(sheet.svg,/class="iso-legend"/);
});

test("a caller overlay never mixes node ratios with a new calculation", () => {
  const fresh = both(pump);
  assert.equal(Object.keys(fresh.options.edgeRatios).length,17);
  assert.match(fresh.svg,/CALCULATED RATIOS/);
  assert.deepEqual(fresh.warnings,[]);
  for (const options of [{nodeRatios:{999:.7}}, {edgeRatios:{2:-1},nodeRatios:{3:.7}}]) {
    const invalid = both(pump,options);
    neutral(invalid);
    assert.match(invalid.svg,/INVALID SUPPLIED RATIOS/);
  }
  for (const options of [{nodeRatios:{3:.7}},{edgeRatios:{2:.25}}]) {
    const provided = both(pump,options);
    assert.deepEqual(provided.options.nodeRatios,options.nodeRatios ?? {});
    assert.deepEqual(provided.options.edgeRatios,options.edgeRatios ?? {});
    assert.match(provided.svg,/SUPPLIED RATIOS · UNVERIFIED/);
    assert.match(provided.warnings.join(" "),/caller supplied/);
  }
});

test("isometric warning and scope survive SVG download and the HTML report stays model-only", async t => {
  const page = await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1480,height:1050});
  await page.setInputFiles("#file-upload",{name:"rotation.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network:bend}))});
  await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name,bend.name);
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await page.click('[data-workspace="deliverables"]');
  await page.click('[data-tool-command="renderIsometricSvg"]');
  const tool = page.locator("#command-result");
  await tool.locator(".isometric-preview").waitFor();
  await tool.locator("form select").selectOption("stress");
  await tool.getByRole("button",{name:"Run",exact:true}).click();
  await tool.getByText(/ignored bend radii at N3/).waitFor();
  const svg = await download(page,()=>page.click("#command-download"));
  assert.match(svg, /MODEL ONLY · IGNORED BEND RADII/);
  assert.doesNotMatch(svg, /class="iso-legend"/);
  const image = tool.locator(".isometric-preview");
  await image.evaluate(img=>img.decode());
  if (process.env.ISO_SHOTS) {
    await page.mouse.move(0,0);
    await page.screenshot({path:process.env.ISO_SHOTS+"/review.png"});
    // Render the download separately at its native viewBox aspect ratio.
    const sheet = await page.context().browser().newPage();
    await sheet.setViewportSize({width:1189,height:841});
    await sheet.setContent('<body style="margin:0"><img width="1189" src="data:image/svg+xml;base64,' +
      Buffer.from(svg).toString("base64") + '"></body>');
    await sheet.locator("img").evaluate(el=>el.decode());
    await sheet.screenshot({path:process.env.ISO_SHOTS+"/sheet.png"});
    await sheet.close();
  }
  await page.click("#command-tool [data-close-tool]");
  const html = await download(page,()=>page.click('[data-invoke="btn-export-html"]'));
  assert.match(html,/<h2>Model isometric<\/h2>/);
  assert.match(html,/MODEL ONLY · NO STRESS RATIOS/);
  assert.doesNotMatch(html,/<h2>Stress isometric<\/h2>/);
});
