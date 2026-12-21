import {test} from "node:test";
import assert from "node:assert/strict";
import {Box3,Matrix4,Vector3} from "three";
import {parseCatalog} from "../src/catalog.ts";
import {binaryStl,components,libraryAssignment,libraryFormat,librarySites,libraryVolumes,parseLibrary} from "../src/catalog-library.ts";
import {accessory} from "../src/catalog-parts.ts";
import {envelope} from "../src/envelopes.ts";
import {pipingItems,scanPiping,pipingReport} from "../src/piping-scan.ts";
import {open,save,download} from "./workbench.mjs";

const gauge=components[2],bolt=components.find(t=>t.dn===150);
const net={
  nodes:[{id:1,position:[0,0,0],support:{kind:"rest"}},{id:2,position:[0,1,0],support:{kind:"free"}}],
  edges:[{id:1,from:1,to:2,kind:{kind:"pipe",dn:150}}]
};
const parse=(item,network=net)=>parseCatalog(JSON.stringify({spec:"demo",source:"test",revision:"1",accessories:[item]}),network);
const load=templates=>parseLibrary(JSON.stringify({format:libraryFormat,templates}));
function stl() {
  const buffer=new ArrayBuffer(134),v=new DataView(buffer);
  v.setUint32(80,1,true);
  [1,0,0,0,2,0,0,0,3].forEach((x,i)=>v.setFloat32(96+i*4,x,true));
  return buffer;
}
test("traceable manufacturer dimensions, atomic input and placement checks",()=>{
  assert.deepEqual(load(components),components);
  assert.equal(bolt.mm.clear,171.45);
  assert.equal(gauge.mm.diameter,107);
  for(const invalid of [{url:"javascript:void(0)"},{maker:""},{revision:""},{family:"oops"},
    {mm:{...gauge.mm,depth:12}},{mm:{...gauge.mm,diameter:200}},{mm:{...gauge.mm,depth:"48"}}])
    assert.throws(()=>load([bolt,{...gauge,...invalid}]));
  assert.throws(()=>load([gauge,gauge]));
  const angle=librarySites(net)(bolt,net.nodes[0],0);
  assert.equal(angle,90);
  const item=libraryAssignment(bolt,1,"UB-1",angle);
  const catalog=parse(item);
  assert.deepEqual(parseCatalog(JSON.stringify(catalog),net),catalog);
  assert.throws(()=>parse({...item,diameterM:.2}));
  assert.throws(()=>parse({...item,node:2}));
  assert.throws(()=>parse({...item,rotationDeg:0}));
  assert.throws(()=>parse(item,{...net,stressData:{sections:{1:{odM:.18}}}}));
  assert.throws(()=>parse(item,{...net,nodes:[net.nodes[0],{...net.nodes[1],position:[0,1,.01]}]}));
  assert.throws(()=>parse(item,{...net,edges:[{...net.edges[0],kind:{kind:"pipe",dn:100}}]}));
  catalog.envelopes[0].offsetM[0]=1;
  assert.throws(()=>parseCatalog(JSON.stringify(catalog),net));
});
test("STL bounds, finite coordinates and rendered vertices inside screening volumes",()=>{
  const points=binaryStl(stl());
  const mesh={...gauge,family:"transmitter",trianglesMm:points,mm:{}};
  assert.throws(()=>binaryStl(new ArrayBuffer(2)));
  const bad=stl(); new DataView(bad).setFloat32(96,NaN,true);
  assert.throws(()=>binaryStl(bad));
  assert.throws(()=>load([{...mesh,trianglesMm:[0,0,0]}]));
  for(const t of [...components,mesh]) {
    const item=libraryAssignment(t,1,"P-1",33,t.family==="gauge"?150:0);
    const volumes=libraryVolumes(item).map(spec=>envelope(spec,new Matrix4()));
    const box=new Box3();
    accessory({add(_,geo,frame){
      const a=geo.getAttribute("position");
      for(let i=0;i<a.count;i++) {
        const point=new Vector3().fromBufferAttribute(a,i).applyMatrix4(frame);
        box.expandByPoint(point);
        assert.ok(volumes.some(v=>{
          const local=point.clone().applyMatrix4(v.inverse);
          return v.planes.every(p=>p.distanceToPoint(local)<=v.error+1e-7);
        }),t.name+" · "+point.toArray());
      }
      geo.dispose();
    }},item,new Vector3(),0,new Vector3(1,0,0));
    assert.ok(!box.isEmpty());
  }
});
test("generated gauge case hits a neighbouring run, includes source and clears after lifting",async()=>{
  const network={...net,edges:[{...net.edges[0],id:3,from:3,to:4}]};
  for(const height of [150,350]) {
    const catalog=parse(libraryAssignment(gauge,1,"PG-1",90,height));
    const volumes=catalog.envelopes.map(spec=>envelope(spec,new Matrix4()));
    const {items}=pipingItems(network,"all",()=>({
      points:[new Vector3(-1,.04,.237),new Vector3(1,.04,.237)],radius:.01,insulation:0,length:2
    }),new Map(),volumes);
    const result=await scanPiping(network,items,{scope:"all",marginM:0,insulation:false,includeJoints:false},()=>true);
    const report=pipingReport({...result,omittedPipes:[]},network,catalog);
    assert.equal(report.items[0].envelope.templateSource.model,gauge.model);
    assert.equal(result.findings.length,height===150?1:0);
    if(height===150) assert.equal(result.findings[0].state,"Overlap");
  }
});

test("browser edits and persists a reusable template, assigns several nodes and reloads the catalog",async t=>{
  const p=await open(t),before=(await save(p)).network;
  const lib=p.locator("#component-library"),editor=p.locator("#catalog-editor");
  const field=k=>lib.locator("[name="+k+"]");
  const start=async()=>{await p.click("#project-catalog");await editor.locator("[data-library]").click();};
  await start();
  await field("template").selectOption("built:2");
  await field("diameter").fill("110");
  await field("name").fill("Edited PG");
  await lib.locator("[data-save]").click();
  assert.equal(await field("template").inputValue(),"local:0");
  const text=await download(p,()=>lib.locator("[data-export]").click());
  assert.equal(parseLibrary(text)[0].modified,true);
  await field("nodes").selectOption(["11","12"]);
  await lib.locator("[type=submit]").click();
  await lib.waitFor({state:"detached"});
  assert.match(await p.textContent("#catalog-status"),/2 accessories.*4 envelopes/);
  await p.click("#project-catalog");
  const assignment=await download(p,()=>editor.locator("[data-export]").click());
  const data=JSON.parse(assignment);
  assert.equal(data.envelopes.length,0);
  assert.deepEqual(data.accessories.map(a=>a.tag),["PG-11","PG-12"]);
  assert.equal(data.accessories[0].template.mm.diameter,110);
  await editor.locator("[data-cancel]").click();
  assert.deepEqual((await save(p)).network,before);
  await p.reload();
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await p.setInputFiles("#catalog-file",{name:"catalog.json",mimeType:"application/json",buffer:Buffer.from(assignment)});
  await p.locator("#catalog-status").filter({hasText:"4 envelopes"}).waitFor({state:"attached"});
  await start();
  await field("template").selectOption("local:0");
  assert.equal(await field("diameter").inputValue(),"110");
  await lib.locator("[type=file]").setInputFiles({name:"demo.json",mimeType:"application/json",buffer:Buffer.from(text)});
  await field("template").locator('[value="import:0"]').waitFor({state:"attached"});
  await field("nodes").selectOption(["11"]);
  assert.equal(await field("replace").isVisible(),true);
  await lib.locator("[type=file]").setInputFiles({name:"body.stl",mimeType:"application/octet-stream",buffer:Buffer.from(stl())});
  await lib.locator("[data-family]").filter({hasText:"STL"}).waitFor();
  await field("nodes").selectOption(["11"]);
  await field("replace").check();
  await lib.locator("[type=submit]").click();
  await lib.waitFor({state:"detached"});
  assert.match(await p.textContent("#catalog-status"),/2 accessories.*3 envelopes/);
  assert.deepEqual((await save(p)).network,before);
});

test("documented demo reloads, retains generated volumes through other edits and removes them with the accessory",async t=>{
  const p=await open(t);
  await p.setInputFiles("#catalog-file","../docs/examples/library-check.json");
  const status=p.locator("#catalog-status");
  await status.filter({hasText:"5 envelopes"}).waitFor({state:"attached"});
  await p.selectOption("#quick-select","node:12");
  await p.click("#project-catalog");
  const d=p.locator("#catalog-editor");
  await d.locator("[data-section=envelopes]").click();
  assert.ok(await d.locator("[type=submit]").isDisabled());
  assert.ok(await d.locator("[data-remove]").isDisabled());
  await d.locator("[data-section=lines]").click();
  await d.locator('[name="system"]').fill("Revised");
  await d.locator('[name="line"]').fill("P-03");
  await d.locator("[type=submit]").click();
  await d.waitFor({state:"detached"});
  assert.match(await status.textContent(),/1 line assignments.*5 envelopes/);
  await p.selectOption("#quick-select","node:12");
  await p.click("#project-catalog");
  await d.locator("[data-remove]").click();
  await d.waitFor({state:"detached"});
  assert.match(await status.textContent(),/2 accessories.*1 line assignments.*4 envelopes/);
});
