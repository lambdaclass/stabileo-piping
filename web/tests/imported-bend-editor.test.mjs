import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { download, open, save } from "./workbench.mjs";
import { engine, toWasmNetwork } from "../src/engine.ts";
import { nodeCells, nodeWorksheet } from "../src/node-sheet.ts";
import { parseSheetPaste, pipeRange } from "../src/pipe-sheet.ts";
import { moveAlongAxis } from "../src/pump-position.ts";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode,"wasm");

// N2 and N3 are physical tangent points. The original virtual corner is
// (1.381,0,0), 381 mm back from N3. One chord stands for a 90° imported arc.
async function example() {
  const {network} = JSON.parse(read("../../docs/examples/pressure-tee.json"));
  network.name="Four-node bend";
  network.conditions.length=1;
  const positions=[[0,0,0],[1,0,0],[1.381,.381,0],[1.381,1.381,0]];
  network.nodes.forEach((n,i)=>{
    n.name="N"+n.id;
    n.position=positions[i];
    n.support={kind:i===0||i===3?"anchor":"free"};
    if (i===2) n.hydraulic=structuredClone(network.nodes[1].hydraulic);
  });
  network.edges.forEach((e,i)=>{ e.name="E"+e.id; e.from=i+1; e.to=i+2; });
  const section={odM:.1683,wallM:.00711,fluidDensityKgM3:998.2};
  network.stressData={
    sections:{1:section,2:{...section,bendArc:{radiusM:.381,normal:[0,0,1],angleRad:Math.PI/2}},3:section},
    ciiBends:[{chords:[2],vertexOffsetM:[0,-.381,0],absorbedTangents:[false,false],stations:{}}],
  };
  const {bundle,solveError}=await engine.importText(JSON.stringify({network}));
  assert.equal(solveError,undefined);
  assert.equal(bundle.evaluation.stress.converged,true);
  return bundle.network;
}
const fixture=await example();
const point=(net,id)=>net.nodes.find(n=>n.id===id);
const edit=(net,id,columns)=>[id,Object.assign(nodeCells(point(net,id)),columns)];
const bend=/imported bend/i;

test("an imported bend cannot be shortened in a point worksheet or through an inline XYZ change",()=>{
  const net=structuredClone(fixture);
  const sheet=nodeWorksheet(net);
  const draft=new Map([edit(net,3,{1:"1.3",2:".3"}),edit(net,1,{0:"Other tag"})]);
  const {failures}=sheet.review(draft);
  assert.deepEqual([...failures.keys()],[3]);
  assert.deepEqual([...failures.get(3).keys()],[1,2]);
  for (const reason of failures.get(3).values()) assert.match(reason,/imported bend.*E2/i);
  assert.throws(()=>sheet.apply(draft),bend);
  for (const [id,axis,v] of [[3,0,1.3],[3,1,.3],[2,2,.1]]) {
    assert.throws(()=>moveAlongAxis(net,axis,new Map([[id,v]])),bend);
    assert.deepEqual(net,fixture);
  }
});

test("protect either source of arc geometry, internal stations and whole downstream translations",()=>{
  for (const source of ["section","chords","station"]) {
    const net=structuredClone(fixture);
    if (source==="section") delete net.stressData.ciiBends;
    else {
      delete net.stressData.sections[2].bendArc;
      if (source==="station") Object.assign(net.stressData.ciiBends[0],{chords:[],stations:{3:90}});
    }
    const original=structuredClone(net);
    const draft=new Map(net.nodes.map(n=>edit(net,n.id,{3:"1"})));
    const sheet=nodeWorksheet(net);
    assert.deepEqual([...sheet.review(draft).failures.keys()],source==="station"?[3]:[2,3]);
    assert.throws(()=>sheet.apply(draft),bend);
    assert.throws(()=>moveAlongAxis(net,2,new Map([[4,1],[3,1],[2,1]]),1),bend);
    assert.deepEqual(net,original);
  }
});

test("a blocked downstream edit leaves unrelated coordinates and valid pump centre moves untouched",()=>{
  const net=structuredClone(fixture);
  net.nodes.push({...structuredClone(point(net,4)),id:5,position:[1.381,2.381,0]});
  net.edges.push({id:4,from:4,to:5,material:"steel",kind:{kind:"pump"}});
  net.stressData.pumps={4:{centerM:[1.381,1.881,0],shaftAxis:[1,0,0]}};
  const original=structuredClone(net);
  assert.throws(()=>moveAlongAxis(net,2,new Map([[4,1],[5,1],[3,1]]),1),bend);
  assert.deepEqual(net,original);
});

test("changing a tag and support retains the exact bend and the exported virtual corner",async()=>{
  const net=structuredClone(fixture);
  const changes=new Map([edit(net,2,{0:"Bend inlet"}),edit(net,3,{4:"Rest",6:"0.1"})]);
  const next=nodeWorksheet(net).apply(changes);
  assert.equal(point(next,2).name,"Bend inlet");
  assert.deepEqual(point(next,3).support,{kind:"rest",friction:.1});
  assert.deepEqual(next.stressData,net.stressData);
  assert.deepEqual(next.nodes.map(n=>n.position),net.nodes.map(n=>n.position));
  const {bundle}=await engine.evaluate(next);
  assert.equal(bundle.evaluation.stress.converged,true);
  assert.deepEqual(bundle.network.stressData.ciiBends,net.stressData.ciiBends);
  assert.deepEqual(bundle.network.stressData.sections[2].bendArc,net.stressData.sections[2].bendArc);
  const result=JSON.parse(execute_command_json(JSON.stringify({command:"exportCii",network:toWasmNetwork(next)})));
  assert.equal(result.status,"ok",result.message);
  assert.ok(!result.data.warnings.some(w=>/exported straight|virtual corner could not/i.test(w)));
  assert.deepEqual(net,fixture);
});

test("unchanged numeric coordinates retain precision",()=>{
  const net=structuredClone(fixture);
  point(net,2).position=[1.0000000000000002,-0,1.1234567890123457];
  const next=nodeWorksheet(net).apply(new Map([edit(net,2,{0:"Renamed",1:"1.00000000000000020"})]));
  moveAlongAxis(next,1,new Map([[2,0]]));
  assert.deepEqual(point(next,2).position,point(net,2).position);
  assert.equal(point(next,2).name,"Renamed");
});

function splitBend() {
  const net=structuredClone(fixture);
  const a=.381/Math.sqrt(2);
  net.nodes.push({...structuredClone(point(net,2)),id:5,name:"45 degrees",position:[1+a,.381-a,0]});
  const chord=net.edges.find(e=>e.id===2);
  net.edges.unshift({...structuredClone(chord),id:4,from:5,name:"E4"});
  chord.to=5;
  net.stressData.sections[4]=structuredClone(net.stressData.sections[2]);
  Object.assign(net.stressData.ciiBends[0],{chords:[2,4],stations:{5:45}});
  return net;
}

test("a shared interior station stays locked when imported chords are stored out of order",async()=>{
  const net=splitBend();
  const {bundle}=await engine.evaluate(net);
  assert.equal(bundle.evaluation.stress.converged,true);
  const line=bundle.network;
  const sheet=nodeWorksheet(line);
  const draft=new Map([edit(line,5,{0:"Midpoint",1:"1.25"})]);
  assert.deepEqual([...sheet.review(draft).failures.get(5).keys()],[1]);
  assert.throws(()=>moveAlongAxis(line,0,new Map([[5,1.25]])),bend);
  const renamed=sheet.apply(new Map([edit(line,5,{0:"Midpoint"})]));
  assert.equal(point(renamed,5).name,"Midpoint");
  assert.deepEqual(point(renamed,5).position,point(line,5).position);
  assert.deepEqual(renamed.stressData,line.stressData);
});

async function upload(p,project) {
  const done=p.waitForEvent("worker",w=>w.url().includes("worksheet-solve.worker-"))
    .then(worker=>worker.waitForEvent("close"));
  await p.setInputFiles("#file-upload",{name:"bend.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(project))});
  await done;
  await p.locator("#network-title").filter({hasText:"Four-node bend"}).waitFor({state:"attached"});
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
}

test("imported bend stations keep their original geometry through paste, correction, undo and reopen",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({width:1560,height:1000});
  await upload(p,{network:toWasmNetwork(fixture)});
  const original=(await save(p)).network;
  const third=net=>net.nodes.find(n=>n.id===3);
  assert.equal(original.stressData.ciiBends.length,1);
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="points"]');
  const check=async field=>{
    await p.locator(".toast").evaluateAll(items=>items.forEach(item=>item.click()));
    await field.fill("1.3");
    await field.press("Tab");
    await p.locator(".toast").filter({hasText:/imported bend E2/}).last().waitFor();
    assert.equal(Number(await field.inputValue()),1.381);
    assert.ok(await p.isDisabled("#btn-undo"));
    assert.deepEqual((await save(p)).network,original);
  };
  await check(p.locator('[data-point="3"][data-axis="0"]'));
  await p.selectOption("#quick-select","node:3");
  await check(p.locator("#ed-n-x"));
  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  const sheet=p.locator("#node-sheet");
  const cell=name=>sheet.getByLabel("N3 "+name,{exact:true});
  const apply=sheet.getByRole("button",{name:"Apply & solve"});
  await cell("X · m").focus();
  await cell("X · m").evaluate(el=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData("text/plain","1.3\t0.3");
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,cancelable:true,bubbles:true}));
  });
  await sheet.locator("strong").filter({hasText:/imported bend E2/}).waitFor();
  for(const axis of ["X","Y"]) assert.equal(await cell(axis+" · m").getAttribute("aria-invalid"),"true");
  assert.ok(await apply.isDisabled());
  if(process.env.NODE_SHEET_SHOTS) await sheet.screenshot({path:process.env.NODE_SHEET_SHOTS+"/locked.png"});
  await p.keyboard.press("Control+z");
  for(const [i,a] of ["X","Y"].entries()) assert.equal(Number(await cell(a+" · m").inputValue()),third(original).position[i]);
  await cell("Tag").fill("ELBOW-OUT");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const edited=await save(p);
  const expected=structuredClone(original);
  third(expected).name="ELBOW-OUT";
  assert.deepEqual(edited.network,expected);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.deepEqual((await save(p)).network,original);
  await upload(p,edited);
  await p.waitForFunction(()=>document.querySelector('input[data-point-name="3"]')?.value==="ELBOW-OUT");
  assert.deepEqual((await save(p)).network,expected);
});

function reopenCii(content) {
  const result=JSON.parse(execute_command_json(JSON.stringify({command:"importCii",content})));
  assert.equal(result.status,"ok",result.message);
  return result.data.network;
}

for (const stale of [false,true]) test("CII download and reimport with "+(stale?"a conflicting":"a matching")+" station angle",async t=>{
  const net=splitBend();
  for (const id of [2,5]) point(net,id).support={kind:"rest",friction:0};
  if (stale) net.stressData.ciiBends[0].stations[5]=30;
  const p=await open(t);
  await p.setViewportSize({width:1500,height:950});
  await upload(p,{network:toWasmNetwork(net)});
  const before=await save(p);
  await p.click('[data-workspace="deliverables"]');
  await p.click('#deliverables-toggle');
  await p.click('[data-network-command="exportCii"]');
  await p.waitForSelector('#command-download:visible');
  await p.locator("#inspector-resize").press("End");
  const warnings=p.locator("#command-result .issue-row").filter({hasText:/Imported bend|Bend chord on edge/});
  assert.equal(await warnings.count(),stale?1:0);
  if (stale) {
    assert.match(await warnings.innerText(),/ending at N3.*Intermediate station N5.*straight.*flexibility factor/);
    if (process.env.NODE_SHEET_SHOTS) await p.locator("#command-tool").screenshot({path:process.env.NODE_SHEET_SHOTS+"/cii.png"});
  }
  const text=await download(p,()=>p.click('#command-download'));
  const back=reopenCii(text);
  assert.equal(back.stressData?.ciiBends?.length??0,stale?0:1);
  if (!stale) assert.equal(back.stressData.ciiBends[0].stations[5],45);
  for (const id of [2,5]) {
    const node=point(back,id);
    assert.equal(node.support.kind,"rest");
    assert.ok(node.position.every((value,i)=>Math.abs(value-point(net,id).position[i])<1e-5));
    assert.equal(back.edges.filter(e=>e.from===id||e.to===id).length,2);
  }
  assert.deepEqual((await save(p)).network,before.network);
});

// Use the actual paste path with just the edited point visible. The fixed
// tangent point and every imported station are outside the filtered rows.
function pasteXYZ(net,id,xyz) {
  const {range,data}=parseSheetPaste(pipeRange(0,1),xyz.join("\t"));
  return nodeWorksheet(net).write([point(net,id)],new Map(),range,data);
}

function tangentDiagnostic(message,edge,id,station) {
  assert.match(message,new RegExp("\\b(?:E|edge|run)\\s*"+edge+"\\b","i"));
  assert.match(message,new RegExp("\\b(?:N|node|point)\\s*(?:"+id+"|"+station+")\\b","i"));
}

function rejectsTangentPaste(net,id,station,edge,xyz) {
  const before=structuredClone(net), sheet=nodeWorksheet(net);
  const draft=pasteXYZ(net,id,xyz);
  const {failures}=sheet.review(draft);
  assert.deepEqual([...failures.keys()],[id]);
  const errors=failures.get(id);
  assert.ok(errors.size);
  for (const [column,message] of errors) {
    assert.ok(column>=1 && column<=3);
    assert.notEqual(xyz[column-1],point(net,id).position[column-1]);
    assert.match(message,new RegExp("\\b(?:E|edge|run)\\s*"+edge+"\\b","i"));
  }
  assert.throws(()=>sheet.apply(draft),error=>{
    tangentDiagnostic(error.message,edge,id,station);
    return true;
  });
  assert.deepEqual(net,before);
}

function rejectsTangentMove(net,id,station,edge,axis,value,also=[]) {
  const before=structuredClone(net), moves=new Map([...also,[id,value]]);
  const shift=also.length ? value-point(net,id).position[axis] : undefined;
  assert.throws(()=>moveAlongAxis(net,axis,moves,shift),error=>{
    tangentDiagnostic(error.message,edge,id,station);
    return true;
  });
  assert.deepEqual(net,before);
}

const ends=[
  {id:1,station:2,edge:1,axis:0,reverse:1.25,shorter:.25,longer:-.5},
  {id:4,station:3,edge:3,axis:1,reverse:.125,shorter:.75,longer:1.6},
];
for (const {id,station,edge,axis,reverse,shorter,longer} of ends) {
  for (const [kind,j,value] of [
    ["0.5 mm sideways",1-axis,point(fixture,id).position[1-axis]+.0005],
    ["0.5 mm out of plane",2,.0005],
    ["past the tangent point",axis,reverse],
  ]) {
    test("tangent paste N"+id+" rejects "+kind,()=>{
      const net=structuredClone(fixture), xyz=[...point(net,id).position];
      xyz[j]=value;
      rejectsTangentPaste(net,id,station,edge,xyz);
    });
    test("tangent axis move N"+id+" rejects "+kind,()=>{
      rejectsTangentMove(structuredClone(fixture),id,station,edge,j,value);
    });
  }
  test("tangent E"+edge+" allows both shorter and longer axial runs",()=>{
    for (const value of [shorter,longer]) {
      const net=structuredClone(fixture), expected=structuredClone(fixture);
      point(expected,id).position[axis]=value;
      assert.deepEqual(nodeWorksheet(net).apply(pasteXYZ(net,id,point(expected,id).position)),expected);
      moveAlongAxis(net,axis,new Map([[id,value]]));
      assert.deepEqual(net,expected);
    }
  });
}

test("tangent guard rejects a whole translation before moving the valid endpoint",()=>{
  // +Y is axial at N4 but lateral at N1. Submit the valid point first.
  rejectsTangentMove(splitBend(),1,2,1,1,.0005,[[4,1.381+.0005]]);
});

function obliqueBend() {
  const net=splitBend();
  // Orthonormal plant directions. Neither straight run follows a global axis.
  const u=[.6,.64,.48], v=[-.8,.48,.36], normal=[0,-.6,.8];
  for (const n of net.nodes) {
    const [x,y]=n.position;
    n.position=[4,-3,2].map((offset,k)=>offset+x*u[k]+y*v[k]);
  }
  net.stressData.ciiBends[0].vertexOffsetM=v.map(d=>-.381*d);
  for (const e of [2,4]) net.stressData.sections[e].bendArc.normal=[...normal];
  return {net,normal};
}

for (const {id,station,edge} of ends) {
  test("oblique tangent E"+edge+" accepts a collinear XYZ paste",()=>{
    const {net}=obliqueBend(), fixed=point(net,station).position;
    for (const factor of [.5,1.25]) {
      const expected=structuredClone(net);
      const xyz=point(net,id).position.map((v,k)=>fixed[k]+factor*(v-fixed[k]));
      point(expected,id).position=xyz;
      assert.deepEqual(nodeWorksheet(net).apply(pasteXYZ(net,id,xyz)),expected);
    }
  });
  test("oblique tangent E"+edge+" rejects a 0.5 mm normal paste",()=>{
    const {net,normal}=obliqueBend();
    const xyz=point(net,id).position.map((v,k)=>v+.0005*normal[k]);
    rejectsTangentPaste(net,id,station,edge,xyz);
  });
  test("oblique tangent E"+edge+" rejects a single-axis Z change",()=>{
    const {net}=obliqueBend();
    rejectsTangentMove(net,id,station,edge,2,point(net,id).position[2]+.0005);
  });
}

function sharedPoint(collinear) {
  const net=structuredClone(fixture);
  point(net,4).support={kind:"free"};
  // N4 is the far end of E3 after one bend and the start of E4 before another.
  const positions=collinear ? [[1.381,2.381,0],[1,2.762,0],[0,2.762,0]]
    : [[2.381,1.381,0],[2.762,1.762,0],[2.762,2.762,0]];
  for (const [i,position] of positions.entries()) {
    const id=5+i;
    net.nodes.push({...structuredClone(point(net,2)),id,name:"N"+id,position});
    net.edges.push({...structuredClone(net.edges[i]),id:id-1,name:"E"+(id-1),from:id-1,to:id});
    net.stressData.sections[id-1]=structuredClone(net.stressData.sections[i+1]);
  }
  net.stressData.ciiBends.push({chords:[5],vertexOffsetM:collinear?[.381,0,0]:[0,-.381,0],
    absorbedTangents:[false,false],stations:{}});
  return net;
}

for (const [axis,station,edge] of [[0,3,3],[1,5,4]]) {
  test("shared tangent point N4 must respect E"+edge+" even when the other direction is preserved",()=>{
    const net=sharedPoint(false), xyz=[...point(net,4).position];
    xyz[axis]+=.125;
    rejectsTangentPaste(net,4,station,edge,xyz);
    rejectsTangentMove(net,4,station,edge,axis,xyz[axis]);
  });
}

test("shared tangent point can slide between collinear bends",()=>{
  const net=sharedPoint(true), expected=structuredClone(net);
  const xyz=[1.381,1.6,0];
  point(expected,4).position=xyz;
  assert.deepEqual(nodeWorksheet(net).apply(pasteXYZ(net,4,xyz)),expected);
  moveAlongAxis(net,1,new Map([[4,1.6]]));
  assert.deepEqual(net,expected);
});

test("straight approach keeps its direction through the worksheet, Move, undo and CII reimport",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(16000);
  await p.setViewportSize({width:1560,height:1000});
  await upload(p,{network:toWasmNetwork(fixture)});
  const before=(await save(p)).network;
  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  const sheet=p.locator("#node-sheet");
  const input=sheet.getByLabel("N4 X · m",{exact:true});
  await input.fill("1.3815");
  await sheet.locator("strong").filter({hasText:/E3.*N3.*imported bend/}).waitFor();
  assert.equal(await input.getAttribute("aria-invalid"),"true");
  assert.ok(await sheet.getByRole("button",{name:"Apply & solve"}).isDisabled());
  if(process.env.NODE_SHEET_SHOTS) await sheet.screenshot({path:process.env.NODE_SHEET_SHOTS+"/tangent.png"});
  await p.keyboard.press("Control+z");
  assert.equal(Number(await input.inputValue()),1.381);
  await sheet.getByRole("button",{name:"Cancel",exact:true}).click();
  await p.click("#tab-button-line");
  await p.selectOption("#quick-select","node:4");
  await p.click("#btn-move-node");
  const panel=p.locator(".move-draft");
  const submit=panel.locator('[type="submit"]');
  const coord=axis=>panel.getByLabel("Move "+axis+" (m)",{exact:true});
  await coord("Z").fill("0.0005");
  assert.match(await panel.locator(".move-note").innerText(),/E3.*N3.*imported bend/);
  assert.ok(await submit.isDisabled());
  if (process.env.NODE_SHEET_SHOTS) await panel.screenshot({path:process.env.NODE_SHEET_SHOTS+"/tangent-move.png"});
  await coord("Z").fill("0");
  await coord("Y").fill("0.125");
  assert.ok(await submit.isDisabled());
  await coord("Y").fill("1.6");
  assert.ok(await submit.isEnabled());
  await submit.click();
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const extended=(await save(p)).network;
  const expected=structuredClone(before);
  point(expected,4).position[1]=1.6;
  assert.deepEqual(extended,expected);
  await p.click('[data-workspace="deliverables"]');
  await p.click('#deliverables-toggle');
  await p.click('[data-network-command="exportCii"]');
  await p.waitForSelector('#command-download:visible');
  const back=reopenCii(await download(p,()=>p.click('#command-download')));
  // With no physical station to retain, CII reopens as two perpendicular
  // runs meeting at the virtual corner with a radius on the incoming one.
  assert.deepEqual(back.edges.map(e=>[e.from,e.to]),[[1,3],[3,4]]);
  assert.equal(back.edges[0].kind.bend_radius_m,.381);
  assert.deepEqual([1,3,4].map(id=>point(back,id).position),[[0,0,0],[1.381,0,0],[1.381,1.6,0]]);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.deepEqual((await save(p)).network,before);
});

test("an axial approach edit keeps the supported 45 degree station on CII reimport",()=>{
  const net=splitBend();
  point(net,5).support={kind:"rest",friction:0};
  const adjusted=nodeWorksheet(net).apply(pasteXYZ(net,4,[1.381,1.6,0]));
  const result=JSON.parse(execute_command_json(JSON.stringify({command:"exportCii",network:toWasmNetwork(adjusted)})));
  assert.equal(result.status,"ok",result.message);
  const back=reopenCii(result.data.cii);
  assert.equal(back.stressData.ciiBends.length,1);
  const bend=back.stressData.ciiBends[0];
  assert.equal(bend.stations[5],45);
  const arc=back.stressData.sections[bend.chords[0]].bendArc;
  assert.ok(Math.abs(arc.angleRad-Math.PI/2)<1e-6);
  assert.ok(Math.abs(arc.radiusM-.381)<1e-6);
  assert.equal(point(back,5).support.kind,"rest");
  for (const id of [4,5]) assert.ok(point(back,id).position.every((v,i)=>Math.abs(v-point(adjusted,id).position[i])<1e-5));
});

test("an interior station branch stays editable and reversing edge numbering cannot bypass a tangent",()=>{
  const net=splitBend();
  net.nodes.push({...structuredClone(point(net,5)),id:6,name:"Branch",position:[1,0,1]});
  net.edges.push({...structuredClone(net.edges.find(e=>e.id===1)),id:5,from:5,to:6});
  const upstream=net.edges.find(e=>e.id===1);
  [upstream.from,upstream.to]=[upstream.to,upstream.from];
  rejectsTangentPaste(net,1,2,1,[0,.001,0]);
  const moved=nodeWorksheet(net).apply(pasteXYZ(net,6,[1,.001,1]));
  assert.deepEqual(point(moved,6).position,[1,.001,1]);
  assert.deepEqual(point(moved,5),point(net,5));
});

test("CII preview flags an existing kink at the outlet before download without moving the pipe",async t=>{
  const net=splitBend();
  point(net,5).support={kind:"rest",friction:0};
  point(net,4).position[2]=.015;
  const p=await open(t);
  await p.setViewportSize({width:1500,height:950});
  await upload(p,{network:toWasmNetwork(net)});
  const original=await save(p);
  await p.click('[data-workspace="deliverables"]');
  await p.click('#deliverables-toggle');
  await p.click('[data-network-command="exportCii"]');
  await p.waitForSelector('#command-download:visible');
  await p.locator("#inspector-resize").press("End");
  const warning=p.locator("#command-result .issue-row").filter({hasText:/Imported bend.*pipe E3.*not tangent at N3/});
  assert.equal(await warning.count(),1);
  assert.ok(await warning.isVisible());
  assert.doesNotMatch(await warning.innerText(),/exported straight|not reconstructed/i);
  if (process.env.NODE_SHEET_SHOTS) await p.locator("#command-tool").screenshot({path:process.env.NODE_SHEET_SHOTS+"/tangent-export.png"});
  const back=reopenCii(await download(p,()=>p.click("#command-download")));
  assert.equal(back.stressData.ciiBends.length,1);
  assert.equal(back.stressData.ciiBends[0].stations[5],45);
  assert.equal(point(back,5).support.kind,"rest");
  assert.ok(point(back,4).position.every((v,i)=>Math.abs(v-point(net,4).position[i])<1e-5));
  assert.deepEqual((await save(p)).network,original.network);
});

test("Remove point cannot rotate the tangent of a supported imported bend after a split",async t=>{
  const net=splitBend();
  point(net,5).support={kind:"rest",friction:0};
  const p=await open(t);
  p.setDefaultTimeout(16000);
  await p.setViewportSize({width:1560,height:1000});
  const ready=()=>p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await upload(p,{network:toWasmNetwork(net)});
  await p.click("#tab-button-line");
  await p.selectOption("#quick-select","edge:3");
  await p.fill("#ed-e-at","0.5");
  await p.click("#btn-ed-split");
  await p.locator('#quick-select option[value="node:6"]').waitFor({state:"attached"});
  await ready();
  const split=(await save(p)).network;
  for (const [id,from,to] of [[3,3,6],[5,6,4]]) {
    const edge=split.edges.find(e=>e.id===id);
    assert.deepEqual([edge.from,edge.to],[from,to]);
  }
  assert.equal(split.stressData.ciiBends[0].stations[5],45);
  assert.equal(point(split,5).support.kind,"rest");

  // N4 may now move because N6 keeps E3 tangent. Commit with Tab before
  // changing the selection so that the change event belongs to N4.
  await p.selectOption("#quick-select","node:4");
  const x=p.locator("#ed-n-x");
  await x.fill("1.3815");
  await x.press("Tab");
  await ready();
  const moved=(await save(p)).network;
  const expected=structuredClone(split);
  point(expected,4).position[0]=1.3815;
  assert.deepEqual(moved,expected);

  await p.selectOption("#quick-select","node:6");
  await p.click("#btn-ed-merge");
  const notice=(await p.locator("#toast-stack .toast").filter({hasText:"Point kept"}).allInnerTexts()).join("\n");
  if (process.env.NODE_SHEET_SHOTS) await p.screenshot({path:process.env.NODE_SHEET_SHOTS+"/join.png"});
  await ready();
  assert.deepEqual((await save(p)).network,moved,notice);
  assert.match(notice,/Point kept/);
  for (const identifier of [/\bN6\b/,/\bE3\b/,/\bN3\b/,/imported bend/i]) assert.match(notice,identifier);

  await p.click("#deliverables-toggle");
  await p.click('[data-network-command="exportCii"]');
  await p.waitForSelector("#command-download:visible");
  const back=reopenCii(await download(p,()=>p.click("#command-download")));
  assert.equal(back.stressData.ciiBends.length,1);
  assert.equal(back.stressData.ciiBends[0].stations[5],45);
  assert.equal(point(back,5).support.kind,"rest");
  for (const id of [3,4,5,6])
    assert.ok(point(back,id).position.every((v,i)=>Math.abs(v-point(moved,id).position[i])<1e-5),"N"+id);
  // Refusal must not add an undo step. The first undo restores N4 alone.
  await p.click("#btn-undo");
  await ready();
  assert.deepEqual((await save(p)).network,split);

  // The very same point can be removed once both halves are aligned.
  await p.selectOption("#quick-select","node:6");
  await p.click("#btn-ed-merge");
  await p.locator('#quick-select option[value="node:6"]').waitFor({state:"detached"});
  await ready();
  const joined=(await save(p)).network;
  assert.equal(joined.edges.length,net.edges.length);
  assert.equal(joined.stressData.ciiBends[0].stations[5],45);
  assert.equal(point(joined,5).support.kind,"rest");
});
