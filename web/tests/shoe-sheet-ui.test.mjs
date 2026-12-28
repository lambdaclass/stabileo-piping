import { test } from "node:test";
import assert from "node:assert/strict";
import { components,librarySites,libraryAssignment } from "../src/catalog-library.ts";
import { open,save } from "./workbench.mjs";
import { readFile } from "node:fs/promises";

test("review and download the selected shoe from the current catalog, including its revision",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1480,height:1050});
  await p.setInputFiles("#file-upload","../docs/examples/rotation-eight-shoes.json");
  await p.locator("#network-title").filter({hasText:"Heated arm on eight shoes"}).waitFor();
  const {network}=await save(p);
  const shoe=components.find(t=>t.family==="pipeShoe");
  const site=librarySites(network);
  const accessories=network.nodes.filter(n=>n.support.kind==="rest").map(node=>{
    const template=node.id===3?shoe:{...shoe,revision:"B",name:"SH-100 · Sliding shoe",modified:true,
      mm:{...shoe.mm,height:95,length:325}};
    return libraryAssignment(template,node.id,"SH-"+node.id,site(template,node,0));
  });
  const catalog={spec:"SH series",source:"Project",revision:"C",accessories};
  await p.click("#btn-support-legend");
  await p.click('#support-legend [data-kind="rest"]');
  const openSheets=p.locator("#support-legend [data-shoe-drawings]");
  assert.equal(await openSheets.count(),0);
  await p.setInputFiles("#catalog-file",{name:"catalog.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(catalog))});
  await p.getByRole("button",{name:"Next support",exact:true}).click();
  await openSheets.click();
  const dialog=p.locator("#shoe-sheets"),select=dialog.locator("select"),img=dialog.locator("img");
  assert.equal(await select.inputValue(),"4");
  assert.equal(await select.locator("option").count(),8);
  await img.evaluate(el=>el.decode());
  if(process.env.SHOE_SHOTS) {
    await p.locator(".toast:visible").first().waitFor({state:"hidden"});
    await p.screenshot({path:process.env.SHOE_SHOTS+"/sheet.png"});
  }
  const preview=async()=>decodeURIComponent((await img.getAttribute("src")).split(",")[1]);
  const [file]=await Promise.all([p.waitForEvent("download"),dialog.locator("[data-export]").click()]);
  const svg=await readFile(await file.path(),"utf8");
  assert.equal(file.suggestedFilename(),"shoe-N4-sh-4-rev-b.svg");
  assert.equal(svg,await preview());
  for(const label of ["SH-4","N4 · Rev B","FOR REVIEW","DO NOT SCALE","L  325","H  95","N4  ·  S4"])
    assert.ok(svg.includes(label),label);
  await dialog.locator("[data-zoom]").click();
  assert.ok(await img.evaluate(el=>el.width>el.parentElement.clientWidth));
  await dialog.getByRole("button",{name:"Fit sheet"}).click();
  await select.selectOption("3");
  await img.evaluate(el=>el.decode());
  assert.match(await preview(),/N3 · Rev Example A/);
  assert.match(await preview(),/L  300/);
  assert.doesNotMatch(await preview(),/SH-4|L  325/);
  await p.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  assert.deepEqual((await save(p)).network,network);
  await p.click("#view-tools > summary");
  await p.click("#catalog-clear");
  assert.equal(await openSheets.count(),0);
});
