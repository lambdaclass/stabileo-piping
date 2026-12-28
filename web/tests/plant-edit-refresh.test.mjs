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

// Classes on #app must agree with the state they stand for.
const flags=p=>p.evaluate(()=>{
  const id=n=>document.getElementById(n), app=id("app").classList;
  return {
    context:[app.contains("review-context-open"),!id("review-context").hidden],
    side:[app.contains("review-side-open"),!id("review-side").hidden],
    isolated:[app.contains("isolating"),id("btn-isolate").classList.contains("active")],
  };
});
function agree(state) {
  assert.equal(state.context[0],state.context[1]);
  assert.equal(state.side[0],state.side[1]);
  assert.equal(state.isolated[0],state.isolated[1]);
}

test("no rule restyles the whole workbench from #app or #workspace",async t=>{
  const p=await open(t);
  const wide=await p.evaluate(()=>{
    const found=[];
    const walk=rules=>{ for (const rule of rules) {
      if (rule.selectorText && /#(?:app|workspace)(?![\w-])[^\s,>+~]*:has\(/.test(rule.selectorText)) found.push(rule.selectorText);
      if (rule.cssRules) walk(rule.cssRules);
    } };
    for (const sheet of document.styleSheets) walk(sheet.cssRules);
    return found;
  });
  assert.deepEqual(wide,[]);
});

test("opening and restoring the side review synchronizes the layout before the next action",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1560,height:970});
  await p.setInputFiles("#file-upload","../docs/examples/tee-comparison.json");
  const compare=p.locator("#structural-review").getByRole("button",{name:"Compare tees"});
  await compare.waitFor();
  agree(await flags(p));
  const ribbon=p.locator("#ribbon");
  const before=await ribbon.isVisible();
  await compare.click();
  const side=p.locator("#review-side");
  await side.waitFor();
  const opened=await flags(p);
  agree(opened);
  assert.equal(opened.side[0],true);
  for (const id of ["ribbon","project","inspector-body"])
    assert.equal(await p.locator("#"+id).evaluate(el=>getComputedStyle(el).display),"none");
  await side.getByRole("button",{name:"Full table"}).click();
  await side.waitFor({state:"hidden"});
  agree(await flags(p));
  assert.equal(await ribbon.isVisible(),before);
});

test("a grid edit on a large line recalculates without losing scroll, selection, filter or history",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1560,height:970});
  const net=line(240,8);
  net.edges[9].name="Steam-Feed";
  await upload(p,net);
  const initial=await save(p);
  agree(await flags(p));
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="points"]');
  await p.locator('#line-table tr[data-select-edge="10"]').evaluate(row=>row.click());
  await p.locator("#project-filter").fill("Steam-Feed");
  await p.locator('#points-table tr[data-select-node="120"]').scrollIntoViewIfNeeded();
  const point=p.locator('#points-table input[data-point-name="120"]');
  await point.scrollIntoViewIfNeeded();
  const view=()=>p.evaluate(()=>({
    scroll:(()=>{ // The nearest scrolled ancestor of the points grid.
      for (let el=document.getElementById("points-table");el;el=el.parentElement) if (el.scrollTop>0) return [el.id||el.className,el.scrollTop];
    })(),
    grid:[...document.querySelectorAll("[data-line-grid].active")].map(b=>b.dataset.lineGrid),
    tab:document.querySelector(".dock-bar [aria-selected=true]")?.id,
    selected:[...document.querySelectorAll("#line-table tr.selected,#points-table tr.selected")].map(r=>r.dataset.selectEdge ?? r.dataset.selectNode),
    tree:[...document.querySelectorAll("#project-tree [data-edge]")].map(e=>e.dataset.edge),
    filter:document.getElementById("project-filter").value,
  }));
  const before=await view();
  assert.ok(before.scroll?.[1]>0);
  assert.deepEqual(before.tree,["10"]);
  const original=await point.inputValue();
  await point.fill("NEW TAG");
  await run(p,()=>point.press("Enter"));
  assert.deepEqual(await view(),before);
  agree(await flags(p));
  const edited=await save(p);
  assert.equal(edited.network.nodes[119].name,"NEW TAG");
  assert.equal(await p.isEnabled("#btn-undo"),true);
  await run(p,()=>p.click("#btn-undo"));
  assert.equal(await point.inputValue(),original);
  const undone=await save(p);
  assert.deepEqual(undone.network,initial.network);
  assert.equal(await p.isEnabled("#btn-redo"),true);
  assert.equal((await view()).filter,"Steam-Feed");
  // Isolation drives the same kind of class as the two panels.
  await p.click("#btn-isolate");
  const isolated=await flags(p);
  agree(isolated);
  if (isolated.isolated[1]) assert.equal(await p.locator("#line-isolate").evaluate(e=>getComputedStyle(e).backgroundColor),"rgb(7, 105, 119)");
});

test("switching to Results resets scroll only after hiding the outgoing grid",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1440,height:950});
  const original=await save(p);
  for (const [control,grid] of [["btn-show-results","stress"],["btn-show-hydraulics","hydraulics"],
      ["btn-pump-loads","pump"],["deliverables","reports"]]) {
    await p.locator("#tab-button-line").evaluate(b=>b.click());
    const read=await p.evaluate(({control,grid})=>{
      const node=id=>document.getElementById(id);
      const panel=node("inspector-body");
      const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,"scrollTop");
      const writes=[];
      Object.defineProperty(panel,"scrollTop",{
        configurable:true, get:descriptor.get, set(value){
          writes.push([value,node("tab-line").hidden,node("tab-results").hidden,node(grid+"-result-grid").hidden]);
          descriptor.set.call(this,value);
        }
      });
      try {
        const button=control==="deliverables"?document.querySelector('[data-workspace="deliverables"]'):node(control);
        button.click();
      } finally { delete panel.scrollTop; }
      return {writes,active:node("tab-button-results").getAttribute("aria-selected")};
    },{control,grid});
    assert.equal(read.active,"true");
    assert.deepEqual(read.writes,[[0,true,false,false]],control);
    agree(await flags(p));
  }
  assert.deepEqual(await save(p),original);
});
