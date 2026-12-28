import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Vector3 } from "three";
import { open, download, save } from "./workbench.mjs";
import { parseCatalog } from "../src/catalog.ts";
import { components, libraryAssignment, librarySites, validateComponent } from "../src/catalog-library.ts";
import { accessory } from "../src/catalog-parts.ts";

const shoe = components.find(t=>t.family==="pipeShoe");
const line = {
  nodes:[-1,0,1].map((y,i)=>({id:i+1,position:[0,y,0],support:{kind:i===1?"rest":"free"}})),
  edges:[1,2].map(id=>({id,from:id,to:id+1,kind:{kind:"pipe",dn:100}}))
};
const site = (net, t=shoe)=>librarySites(net)(t,net.nodes[1],0);
const item = libraryAssignment(shoe,2,"SH-2",site(line));
const file = a=>JSON.stringify({spec:"Test",source:"Project",revision:"B",accessories:[a]});

test("a catalog shoe needs a rest, exact OD, clear straight lengths and a matching axis",()=>{
  assert.equal(site(line),90);
  const catalog=parseCatalog(file(item),line);
  assert.equal(catalog.envelopes.length,2);
  assert.deepEqual(parseCatalog(JSON.stringify(catalog),line),catalog);
  assert.throws(()=>parseCatalog(file({...item,template:undefined}),line));
  assert.throws(()=>parseCatalog(file({...item,rotationDeg:0}),line));
  for (const change of [
    n=>n.nodes[1].support.kind="anchor", n=>n.edges.pop(), n=>n.edges.push({...n.edges[0],id:8}),
    n=>n.edges[1].kind.dn=150, n=>n.edges[0].kind.bendRadiusM=.05,
    n=>n.nodes[0].position[2]=.05, n=>n.nodes[0].position[0]=.5,
    n=>n.edges[1].kind.insulationThicknessM=.025, n=>n.edges[0].strainer={},
    n=>n.stressData={sections:{1:{odM:.1144}}}, n=>n.nodes[0].position[1]=-.149
  ]) {
    const net=structuredClone(line);
    change(net);
    assert.throws(()=>site(net));
    assert.throws(()=>parseCatalog(file(item),net));
  }
  const near=structuredClone(line);
  near.nodes[0].position[1]=-.15;
  assert.equal(site(near),90);
});
test("two shoes can fit individually yet overlap on their common run",()=>{
  const net=structuredClone(line);
  net.nodes[2].position[1]=.29;
  net.nodes[2].support.kind="rest";
  net.nodes.push({id:4,position:[0,1,0],support:{kind:"free"}});
  net.edges.push({...net.edges[1],id:3,from:3,to:4});
  const second=libraryAssignment(shoe,3,"SH-3",librarySites(net)(shoe,net.nodes[2],0));
  const text=JSON.stringify({...JSON.parse(file(item)),accessories:[item,second]});
  assert.throws(()=>parseCatalog(text,net),/adjacent mounts overlap/);
  net.nodes[2].position[1]=.3;
  assert.equal(parseCatalog(text,net).accessories.length,2);
});

test("plate, web, pad and four welds fit the declared section in either direction",()=>{
  for (const bad of [{weld:0},{web:83},{width:12},{pad:88},{base:90},{height:28},{length:-1}])
    assert.throws(()=>validateComponent({...shoe,mm:{...shoe.mm,...bad}}));
  for(const angle of [0,90,180,-90]) {
    const boxes=[];
    accessory({add(layer,g,frame){
      assert.equal(layer,"support");
      const b=new Box3().setFromBufferAttribute(g.getAttribute("position"));
      boxes.push(b.applyMatrix4(frame));
      g.dispose();
    }},libraryAssignment(shoe,2,"SH-2",angle),new Vector3(),0,new Vector3(0,1,0));
    assert.equal(boxes.length,7);
    const bounds=boxes.reduce((acc,b)=>acc.union(b),new Box3());
    const size=bounds.getSize(new Vector3());
    assert.ok(Math.abs(bounds.min.z+0.15715)<1e-7);
    assert.ok(Math.abs(bounds.max.z+0.05715*Math.SQRT1_2)<1e-7);
    assert.ok(Math.abs(size.x-(angle % 180 ? .17 : .3))<1e-7);
    assert.ok(Math.abs(size.y-(angle % 180 ? .3 : .17))<1e-7);
  }
});
async function capture(p,name) {
  if(!process.env.SHOE_SHOTS) return;
  await p.locator(".toast:visible").first().waitFor({state:"hidden"});
  await p.evaluate(async()=>{for(let i=0;i<7;i++) await new Promise(requestAnimationFrame);});
  await p.screenshot({path:process.env.SHOE_SHOTS+"/"+name+".png"});
}
test("reuse a revised shoe on eight public rests without changing the network or reactions",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1480,height:990});
  await p.setInputFiles("#file-upload","../docs/examples/rotation-eight-shoes.json");
  await p.locator("#network-title").filter({hasText:"Heated arm on eight shoes"}).waitFor();
  const before=await save(p);
  const editor=p.locator("#catalog-editor"),lib=p.locator("#component-library");
  const field=k=>lib.locator("[name="+k+"]");
  await p.click("#project-catalog");
  await editor.locator("[data-library]").click();
  await field("template").selectOption("built:"+components.indexOf(shoe));
  await field("height").fill("20");
  assert.ok(await lib.locator("[type=submit]").isDisabled());
  await field("height").fill("95");
  await field("length").fill("325");
  await field("revision").fill("B");
  await field("name").fill("SH-100 · Sliding shoe");
  await lib.locator("[data-save]").click();
  assert.equal(await field("template").inputValue(),"local:0");
  await lib.locator("[data-all]").click();
  assert.equal(await field("nodes").locator("option:checked").count(),8);
  await capture(p,"library");
  await lib.locator("[type=submit]").click();
  await lib.waitFor({state:"detached"});
  await p.click("#project-catalog");
  const text=await download(p,()=>editor.locator("[data-export]").click());
  await editor.locator("[data-cancel]").click();
  const catalog=JSON.parse(text);
  assert.equal(catalog.accessories.length,8);
  for (const row of catalog.accessories) {
    assert.equal(row.tag,"SH-"+row.node);
    assert.equal(row.template.mm.height,95);
    assert.equal(row.template.mm.length,325);
    assert.equal(row.template.revision,"B");
  }
  await p.click("#view-tools > summary");
  await p.click("#catalog-clear");
  await p.setInputFiles("#catalog-file",{name:"shoes.json",mimeType:"application/json",buffer:Buffer.from(text)});
  await p.locator("#catalog-status").filter({hasText:"8 accessories"}).waitFor();
  await p.click("#view-tools-close");
  await p.click("#btn-support-legend");
  await p.click('#support-legend [data-kind="rest"]');
  await p.click('#support-legend [data-view="detail"]');
  await capture(p,"detail");
  const after=await save(p);
  assert.deepEqual(after.network,before.network);
  assert.ok(before.evaluation.stress.reactions.length>=8);
  assert.deepEqual(after.evaluation.stress.reactions,before.evaluation.stress.reactions);
});
