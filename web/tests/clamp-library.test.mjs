import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { open,download,save } from "./workbench.mjs";
import { parseCatalog } from "../src/catalog.ts";
import { components,librarySites,libraryAssignment } from "../src/catalog-library.ts";

// Adapt the public line explicitly. None of the original sliding rests are clamped.
const {network}=JSON.parse(readFileSync("../docs/examples/rotation-eight-shoes.json","utf8"));
const anchor=network.nodes.find(n=>n.id===3);
anchor.support={kind:"anchor"};
network.name="Heated arm · anchor at N3";
const clamps=components.filter(t=>t.family==="splitClamp" || t.family==="fourBoltClamp");
const site=librarySites(network);
const assignment=template=>libraryAssignment(template,anchor.id,"CL-3",site(template,anchor,0));
const parse=(item,net=network)=>parseCatalog(JSON.stringify({
  spec:"Clamp",source:"Project",revision:"A",accessories:[item]
}),net);

test("a split clamp needs its template, exact diameter and bare pipe on both sides of an anchor",()=>{
  assert.equal(clamps.length,2);
  for(const template of clamps) {
    const item=assignment(template);
    const catalog=parse(item);
    assert.equal(catalog.envelopes.length,1);
    assert.equal(catalog.envelopes[0].sizeM[0],template.mm.width/1000);
    assert.deepEqual(parseCatalog(JSON.stringify(catalog),network),catalog);
    assert.throws(()=>parse({...item,template:undefined}));
    assert.throws(()=>parse({...item,rotationDeg:90}));
    for(const kind of ["free","guide","spring","rest","lineStop"]) {
      const net=structuredClone(network);
      net.nodes.find(n=>n.id===3).support={kind};
      assert.throws(()=>parse(item,net));
    }
    for(const patch of [{dn:80},{insulationThicknessM:.012},{bendRadiusM:.12}]) {
      const net=structuredClone(network);
      Object.assign(net.edges.find(e=>e.to===3).kind,patch);
      assert.throws(()=>parse(item,net));
    }
  }
});

test("choose a four-bolt attachment, reject conflicting holes and keep reactions on round trip",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1480,height:990});
  const upload=(name,obj)=>({name,mimeType:"application/json",buffer:Buffer.from(JSON.stringify(obj))});
  await p.setInputFiles("#file-upload",upload("anchor.json",{network}));
  await p.locator("#network-title").filter({hasText:network.name}).waitFor();
  const before=await save(p);
  const editor=p.locator("#catalog-editor"), lib=p.locator("#component-library");
  await p.click("#project-catalog");
  await editor.locator("[data-library]").click();
  await lib.locator("[name=template]").selectOption("built:"+components.indexOf(clamps[1]));
  const pitch=lib.locator("[name=pitch]");
  await pitch.fill("20");
  assert.ok(await lib.locator("[type=submit]").isDisabled());
  await pitch.fill("46");
  assert.equal(await lib.locator("[name=nodes] option").count(),1);
  await lib.locator("[data-all]").click();
  const capture=async name=>{
    if(!process.env.CLAMP_SHOTS) return;
    await p.locator(".toast:visible").first().waitFor({state:"hidden"});
    await p.evaluate(async()=>{for(let i=0;i<8;i++) await new Promise(requestAnimationFrame);});
    await p.screenshot({path:process.env.CLAMP_SHOTS+"/"+name+".png"});
  };
  await capture("clamp");
  await lib.locator("[type=submit]").click();
  await lib.waitFor({state:"detached"});
  await p.click("#project-catalog");
  const catalog=JSON.parse(await download(p,()=>editor.locator("[data-export]").click()));
  await editor.locator("[data-cancel]").click();
  assert.equal(catalog.accessories[0].node,3);
  assert.equal(catalog.accessories[0].template.mm.pitch,46);
  await p.click("#view-tools > summary");
  await p.click("#catalog-clear");
  await p.setInputFiles("#catalog-file",upload("clamp.json",catalog));
  await p.locator("#catalog-status").filter({hasText:"1 accessories"}).waitFor();
  await p.click("#view-tools-close");
  await p.click("#btn-support-legend");
  await p.click('#support-legend [data-kind="anchor"]');
  await p.click('#support-legend [data-view="detail"]');
  await capture("anchor");
  const after=await save(p);
  assert.deepEqual(after.network,before.network);
  assert.ok(before.evaluation.stress.reactions.length);
  assert.deepEqual(after.evaluation.stress.reactions,before.evaluation.stress.reactions);
});
