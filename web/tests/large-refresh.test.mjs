import test from "node:test";
import assert from "node:assert/strict";
import {open,save} from "./workbench.mjs";
import {line} from "./pressure-wall-models.mjs";

async function run(p,action) {
  const done=p.waitForEvent("worker",w=>w.url().includes("worksheet-solve.worker-"))
    .then(worker=>worker.waitForEvent("close"));
  await Promise.all([done,action()]);
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
}
const upload=(p,network)=>run(p,()=>p.setInputFiles("#file-upload",{
  name:"synthetic.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))
}));
const solve=p=>run(p,()=>p.click("#btn-solve"));

test("repeat solve keeps unchanged controls and rebuilds results, edited points and undo stay synchronized",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1560,height:970});
  await upload(p,line(200,8));
  const initial=await save(p);
  await p.click("#tab-button-line");
  const runRow=p.locator('#line-table tr[data-select-edge="2"]');
  const point=p.locator('#points-table input[data-point-name="2"]');
  const tree=p.locator('#project-tree [data-edge="2"]');
  const same=await Promise.all([runRow,point,tree].map(el=>el.elementHandle()));
  const original=await point.inputValue();
  await solve(p);
  for (const el of same) assert.ok(await el.evaluate(e=>e.isConnected));
  assert.equal(await p.locator("#project-tree [data-case-group]").count(),1);
  assert.equal(await p.locator("#line-table tbody tr").count(),200);
  assert.equal(await p.locator("#points-table tbody tr").count(),201);
  const repeated=await save(p);
  assert.deepEqual(repeated.network,initial.network);
  // The generated input omits K. Import leaves that output optional, then
  // Solve receives the normalized explicit zero. Check that difference too.
  for (const edge of initial.evaluation.hydraulics.edges) edge.minorLossK ??= 0;
  assert.deepEqual(repeated.evaluation,initial.evaluation);
  await solve(p);
  assert.deepEqual(await save(p),repeated);
  assert.ok(await p.isVisible("#tab-results"));
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="points"]');
  const x=p.locator('#points-table input[data-point="2"][data-axis="0"]');
  const before=await x.inputValue();
  await x.fill("bad");
  await x.press("Enter");
  assert.equal(await x.inputValue(),before);
  await point.fill("NEW TAG");
  await run(p,()=>point.press("Tab"));
  assert.equal(await point.inputValue(),"NEW TAG");
  assert.equal((await save(p)).network.nodes[1].name,"NEW TAG");
  await run(p,()=>p.click("#btn-undo"));
  assert.equal(await point.inputValue(),original);
  assert.deepEqual((await save(p)).network,initial.network);
  await run(p,()=>p.click("#btn-redo"));
  assert.equal(await point.inputValue(),"NEW TAG");
});

test("filters and a second line of the same size invalidate prior project entries",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1560,height:970});
  const net=line(201,8);
  net.edges[9].name="Steam-Feed";
  await upload(p,net);
  const filter=p.locator("#project-filter");
  await filter.fill("Steam-Feed");
  await solve(p);
  const matches=p.locator("#project-tree [data-edge]");
  assert.equal(await matches.count(),1);
  assert.equal(await matches.first().getAttribute("data-edge"),"10");
  await filter.press("Escape");
  assert.equal(await matches.count(),201);
  const next=line(201,8);
  next.edges[9].name="Water return";
  next.nodes[5].name="New point";
  await upload(p,next);
  assert.match(await matches.nth(9).innerText(),/Water return/);
  assert.equal(await p.locator('#points-table [data-point-name="6"]').inputValue(),"New point");
  assert.match(await p.locator('#line-table tr[data-select-edge="10"]').textContent(),/Water return/);
  assert.equal(await p.locator("#project-tree [data-case-group]").count(),1);
});
