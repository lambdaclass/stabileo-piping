import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

async function laptop(t) {
  const p = await open(t);
  await p.setViewportSize({width:1356,height:691});
  return p;
}

async function tutorial(p) {
  const panel = p.locator("#structural-review");
  await p.setInputFiles("#file-upload","../docs/examples/tee-comparison.json");
  await panel.getByRole("button",{name:"Compare tees"}).waitFor();
  return panel;
}

test("Side review keeps the drawing usable and restores the full tee report",async t=>{
  const p = await laptop(t);
  const panel = await tutorial(p);
  const before = await save(p);
  const canvas = p.locator("#viewport-stage canvas").first();
  await panel.getByRole("button",{name:"Compare tees"}).click();
  const side = p.locator("#review-side");
  await side.waitFor();
  const end = await canvas.boundingBox();
  assert.ok(end.height > 460);
  await side.getByLabel("Side stress units").selectOption("English");
  assert.match(await side.innerText(),/11,514.9 psi/);
  await p.locator(".review-overlay .mark-open[data-node='35']").waitFor({state:"attached"});
  await side.locator(".review-row").nth(2).click();
  assert.match(await side.innerText(),/run ends only/);
  await side.getByRole("button",{name:"Full table"}).click();
  const full = await canvas.boundingBox();
  assert.ok(end.width*end.height > full.width*full.height*1.5);
  assert.ok(await panel.getByText("Export tee CSV").isVisible());
  assert.equal(await p.locator(".review-overlay g").count(),0);
  assert.deepEqual((await save(p)).network,before.network);
  await panel.getByText("Side review").click();
  await p.setViewportSize({width:970,height:700});
  await side.waitFor({state:"hidden"});
  assert.ok(await panel.getByText("Export tee CSV").isVisible());
});

test("Reaction overlay compares two cases and clears on view and solve changes",async t=>{
  const p = await laptop(t);
  const side = p.locator("#review-side");
  await p.click("#btn-vectors");
  const a = side.getByLabel("Reaction case A"), b = side.getByLabel("Reaction case B");
  const key = await a.inputValue(), other = await b.inputValue();
  assert.ok(other && key !== other);
  await p.locator(".review-overlay .mark-b[data-node]").first().waitFor({state:"attached"});
  const overlaps = await p.locator(".review-overlay").evaluate(svg => {
    const rect = svg.querySelector("rect").getBoundingClientRect();
    const station = svg.querySelector("g[data-node]:has(> circle[r='10'])").dataset.node;
    return [...svg.querySelectorAll(`g[data-node="${station}"] polygon`)].some(head => {
      const tip = head.getBoundingClientRect();
      return tip.bottom >= rect.top && tip.top <= rect.bottom && tip.right >= rect.left && tip.left <= rect.right;
    });
  });
  assert.equal(overlaps,false);
  const grid = side.locator("section .reaction-grid");
  for (const row of (await grid.all()).slice(1)) {
    const [x,y,d] = (await row.locator("span").allTextContents()).map(Number);
    assert.ok(Math.abs(y-x-d)<0.0016);
  }
  await a.selectOption(other);
  assert.equal(await p.inputValue("#case-select"),other);
  assert.equal(await b.inputValue(),key);
  await side.getByLabel("Reaction quantity").selectOption("moment");
  assert.match(await side.innerText(),/kN·m/i);
  await p.selectOption("#case-select",key);
  assert.ok(await side.isVisible());
  assert.equal(await a.inputValue(),key);
  assert.equal(await b.inputValue(),other);
  assert.equal(await side.getByLabel("Reaction quantity").inputValue(),"moment");
  await side.locator(".review-row").nth(1).click();
  await b.selectOption("");
  await p.waitForFunction(()=> !document.querySelector(".review-overlay .mark-b"));
  await p.click("#btn-deformed");
  assert.equal(await side.isVisible(),false);
  assert.equal(await p.locator(".review-overlay g").count(),0);
  await p.click("#btn-vectors");
  assert.equal(await p.getAttribute("#btn-deformed","aria-pressed"),"false");
  await p.keyboard.press("F5");
  await side.waitFor({state:"hidden"});
  assert.equal(await p.locator(".review-overlay g").count(),0);
});

test("Contact playback follows the actual history and leaves the plot at the selected step",async t=>{
  const p = await laptop(t);
  const panel = await tutorial(p);
  await panel.getByLabel("Structural analysis mode").selectOption("history");
  await panel.getByRole("button",{name:"Run cycles"}).click();
  await panel.getByText("View contacts").click();
  const side = p.locator("#review-side");
  await side.getByText("Initial SUS",{exact:true}).click();
  assert.match(await side.locator(".contact-row").innerText(),/Closed/);
  const face = side.locator(".gap-section span").first();
  const initial = await face.evaluate(el=>el.style.bottom);
  await side.getByRole("button",{name:"Play",exact:true}).click();
  await p.waitForFunction(()=>Number(document.querySelector("#review-side input").value)>0);
  await side.getByText("OPE 1",{exact:true}).click();
  assert.match(await side.locator(".contact-row").innerText(),/Lift-off.*3\.418/s);
  await p.locator(".review-overlay .mark-open[data-node='35']").waitFor({state:"attached"});
  assert.notEqual(await face.evaluate(el=>el.style.bottom),initial);
  assert.match(await side.locator(".contact-section").innerText(),/3.418 mm/);
  await side.getByText("Load plot").click();
  assert.equal(await panel.getByLabel("Load step").inputValue(),"4");
  assert.equal(await p.locator(".review-overlay g").count(),0);
});
