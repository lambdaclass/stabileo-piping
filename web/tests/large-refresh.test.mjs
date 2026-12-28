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
  const next=line(201,8,false,2);
  next.edges[9].name="Water return";
  next.nodes[5].name="New point";
  await upload(p,next);
  assert.match(await matches.nth(9).innerText(),/Water return/);
  await p.click("#tab-button-line");
  const point = p.locator('#points-table [data-point="6"][data-axis="0"]');
  assert.notEqual(next.nodes[5].position[0],net.nodes[5].position[0]);
  assert.equal(Number(await point.inputValue()),next.nodes[5].position[0]);
  assert.equal(await p.locator('#points-table [data-point-name="6"]').inputValue(),"New point");
  assert.match(await p.locator('#line-table tr[data-select-edge="10"]').textContent(),/Water return/);
  assert.equal(await p.locator("#project-tree [data-case-group]").count(),1);
});

test("selection updates only affected accessible buttons, including reused inputs and new result rows",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1560,height:970});
  await upload(p,line(200,8));
  await p.click("#tab-button-line");
  const mark=async (where="")=>{
    const audit=await p.evaluate(where=>{
      const rows=[...document.querySelectorAll("tr.clickable")];
      const selected=rows.filter(r=>r.matches(".selected"));
      return {total:rows.length,active:selected.length,errors:rows.flatMap(r=>{
        const on=!!where&&r.matches(where);
        const btn=r.querySelector(".row-select");
        return r.classList.contains("selected")===on && btn?.getAttribute("aria-pressed")===String(on)
          ? [] : [r.outerHTML.slice(0,200)];
      })};
    },where);
    assert.ok(audit.total>=401);
    assert.deepEqual(audit.errors,[]);
    if(where) assert.ok(audit.active>0); else assert.equal(audit.active,0);
  };
  const edge=p.locator('#line-table [data-select-edge="180"] .row-select');
  const handle=await edge.elementHandle();
  await mark();
  await p.evaluate(()=>{
    window.writes=[];
    new MutationObserver(changes=>{
      for(const c of changes) if(c.target.matches(".row-select")) {
        const row=c.target.closest("tr");
        window.writes.push(row.dataset.selectEdge ? "E"+row.dataset.selectEdge : "N"+row.dataset.selectNode);
      }
    }).observe(document.body,{subtree:true,attributes:true,attributeFilter:["aria-pressed"]});
  });
  await edge.focus();
  await edge.press("Enter");
  await mark('[data-select-edge="180"]');
  assert.ok(await edge.evaluate(e=>e===document.activeElement));
  assert.deepEqual(await p.evaluate(()=>[...new Set(window.writes)]),["E180"]);
  await solve(p);
  assert.ok(await handle.evaluate(e=>e.isConnected));
  await mark('[data-select-edge="180"]');
  await p.evaluate(()=>{window.writes=[]});
  await p.selectOption("#quick-select","node:3");
  await mark('[data-select-node="3"]');
  assert.deepEqual(await p.evaluate(()=>[...new Set(window.writes)].sort()),["E180","N3"]);
  await p.selectOption("#quick-select","");
  await mark();
  await p.selectOption("#quick-select","edge:2");
  await mark('[data-select-edge="2"]');
  await upload(p,line(201,8));
  await mark();
});

test("hidden rows are synchronized without layout reads and the selected row scrolls into view", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1560,height:970});
  await upload(p,line(200,8));
  await p.click("#tab-button-line");
  await p.evaluate(()=>{
    const get=Object.getOwnPropertyDescriptor(HTMLElement.prototype,"offsetParent").get;
    window.hiddenReads=[];
    for(const row of document.querySelectorAll("tr.clickable")) {
      Object.defineProperty(row,"offsetParent",{get(){
        if(row.closest("[hidden]")) window.hiddenReads.push(row.closest("table").id);
        return get.call(row);
      }});
    }
  });
  for(const [choice,selector] of [
    ["node:201",'#points-table [data-select-node="201"]'],
    ["edge:200",'#line-table [data-select-edge="200"]'],
    ["node:2",'#points-table [data-select-node="2"]'],
    ["edge:1",'#line-table [data-select-edge="1"]'],
  ]) {
    const row=p.locator(selector);
    assert.ok(await row.evaluate(r=>!!r.closest("[hidden]")));
    await p.selectOption("#quick-select",choice);
    await row.locator('.row-select[aria-pressed="true"]').waitFor({state:"visible"});
    const visible=await row.evaluate(r=>new Promise(resolve=>{
      const observer=new IntersectionObserver(([e])=>{observer.disconnect();resolve(e.intersectionRatio)});
      observer.observe(r);
    }));
    assert.ok(visible>0,choice+" should scroll into view");
    assert.deepEqual(await p.evaluate(()=>window.hiddenReads),[]);
  }
});

test("640 pipes keep a single interior collision through save, repeat solve and reopening", async t=>{
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width:1560,height:970});
  const net = line(640,8);
  // Shorten E320 between E319 and E321. Only the latter two capsules
  // overlap. The two adjoining pairs share a node and are excluded.
  net.nodes[320].position[0] -= .1;
  await upload(p,net);
  const original = await save(p);
  const report = original.evaluation.clearance;
  assert.equal(report.collisionCount,1);
  assert.ok(report.minClearanceM < 0);
  assert.equal(report.collidingEdges[0][0],319);
  assert.match(report.collidingEdges[0][1],/pipe edge 321 /);
  await solve(p);
  assert.deepEqual((await save(p)).evaluation.clearance,report);
  await run(p,()=>p.setInputFiles("#file-upload",{
    name:"straight-dn150.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(original))
  }));
  assert.deepEqual((await save(p)).evaluation.clearance,report);
  await p.click("#tab-button-results");
  await p.getByText("Evaluation details",{exact:true}).click();
  const grid = p.locator("#cert-grid");
  await grid.scrollIntoViewIfNeeded();
  assert.match(await grid.innerText(),/1 Clash/);
  assert.match(await grid.innerText(),/640 segs/);
  if (process.env.CLEARANCE_SHOTS) {
    await p.locator("#toast-stack .toast").evaluateAll(items=>items.forEach(el=>el.click()));
    await p.screenshot({path:process.env.CLEARANCE_SHOTS+"/collision.png"});
  }
});
