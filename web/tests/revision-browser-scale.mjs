// From web/, provide production dist directories. Compare the same synthetic revisions.
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { line } from "./pressure-wall-models.mjs";

const [control, candidate, size="200"] = process.argv.slice(2);
const runs=Number(size);
assert(control && candidate && [200,640,1800].includes(runs),"Supply two dist directories and 200, 640 or 1800 pipes");
const origin="http://workbench.test/";
const file=(net,name)=>({name:name+".json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network:net}))});
const network=line(runs,8);
const older=structuredClone(network);
older.conditions[0].temperatureC+=5;
let expected, check;
for (const variant of ["control","candidate","candidate","control"]) {
  const browser=await chromium.launch({args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  const page=await browser.newPage({viewport:{width:1350,height:948}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let stage="load";
  // Keep timeout enforcement out of the renderer being measured.
  const watchdog=setTimeout(()=>{
    console.error(JSON.stringify({status:"timeout",variant,runs,stage}));
    process.exitCode=124;
    void browser.close();
  },90000);
  try {
    await page.route("**/*",route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin.slice(0,-1))return route.abort();
      return route.fulfill({path:resolve(variant==="control"?control:candidate,url.pathname.slice(1)||"index.html")});
    });
    await page.goto(origin);
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
    await page.setInputFiles("#file-upload",file(network,"line"));
    await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
    await page.click('[data-workspace="model"]');
    await page.click("#btn-compare-revisions");
    // Avoid a Playwright label scan over every hidden input in the large grids.
    const panel = page.locator(".revision-comparison");
    await panel.locator('select[aria-label="Revision view"]').selectOption("results");
    const input = panel.locator('input[aria-label="Baseline file"]');
    const session=await page.context().newCDPSession(page);
    async function heap(){
      await session.send("HeapProfiler.collectGarbage");
      return (await session.send("Runtime.getHeapUsage")).usedSize;
    }
    const before=await heap();
    await input.evaluate(el=>{
      el.addEventListener("change",()=>{
        const start=performance.now();
        let last=start, longest=0, ticks=0;
        const tick=()=>{const t=performance.now();longest=Math.max(longest,t-last);last=t;};
        const timer=setInterval(()=>{tick();ticks++;},5);
        const observer=new MutationObserver(()=>{
          if(!document.querySelector(".revision-results tbody tr")) return;
          observer.disconnect();
          clearInterval(timer);
          tick();
          window.revisionTimes={elapsedMs:last-start,longestGapMs:longest,ticks};
        });
        observer.observe(document.querySelector(".revision-output"),{childList:true,subtree:true});
      },{once:true,capture:true});
    });
    stage="comparison";
    await input.setInputFiles(file(older,"baseline"),{timeout:0});
    await page.waitForFunction(()=>window.revisionTimes,null,{timeout:0});
    const time=await page.evaluate(()=>window.revisionTimes);
    stage="read table";
    const digest=createHash("sha256").update(await page.locator(".revision-results").innerText()).digest("hex");
    expected??=digest;
    assert.equal(digest,expected,"Displayed result table changed");
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({variant,runs,...time,digest}));
    const afterTable=(await heap())-before;
    console.log(JSON.stringify({variant,runs,afterTable}));
    if(process.env.REVISION_SHOTS && variant==="candidate"){
      await page.mouse.move(1,1);
      await page.screenshot({path:process.env.REVISION_SHOTS+"/comparison-"+runs+".png"});
    }
    stage="check views";
    const pane=page.locator(".revision-results");
    const hash=s=>createHash("sha256").update(s).digest("hex");
    const rows=pane.locator("tbody tr");
    const caps={};
    const durations={};
    const capture=async key=>{caps[key]=hash(await pane.evaluate(e=>e.outerHTML));};
    const count=await rows.count();
    assert.equal(count,Math.min(runs,500));
    await capture("initial");
    // Include rows outside the initial 500-row window, switch components and restore.
    const exercise=await page.evaluate(runs=>{
      const within=q=>document.querySelector(".revision-output "+q);
      const filter=document.querySelector('[placeholder="Filter by ID or name"]');
      const metric=document.querySelector('[aria-label="Revision metric"]');
      const component=document.querySelector('[aria-label="Revision component"]');
      const timings=[];
      const panels={};
      const event=(el,v,name)=>{
        const t=performance.now();
        el.value=v;
        el.dispatchEvent(new Event(el===filter?"input":"change",{bubbles:true}));
        timings.push([name,+(performance.now()-t).toFixed(2)]);
        panels[name]=within("tbody").outerHTML;
      };
      event(filter,"E"+runs,"lastEdge");
      const last=within("tbody button").textContent;
      event(filter,"","allEdges");
      event(metric,"movement","motion");
      event(component,"distance","distance");
      event(metric,"force","forces");
      event(component,"norm","norm");
      event(metric,"ratio","ratio");
      return {timings,last,panels};
    },runs);
    assert.equal(exercise.last,"E"+runs);
    for (const [key,data] of Object.entries(exercise.panels)) caps[key]=hash(data);
    durations.views=exercise.timings;
    await capture("restored");
    assert.equal(caps.initial,caps.restored);
    const report=async name=>{
      const button=page.getByRole("button",{name,exact:true});
      const [event,wait]=await Promise.all([
        page.waitForEvent("download",{timeout:20000}),
        button.evaluate(el=>{const started=performance.now();el.click();return performance.now()-started;}),
      ]);
      durations[name]=+wait.toFixed(1);
      const text=await readFile(await event.path(),"utf8");
      if(name==="Change report"){
        const stamp=/generated \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g;
        assert.equal(text.match(stamp)?.length,1);
        caps.html=hash(text.replace(stamp,"generated DATE"));
      }else{
        caps.csv=hash(text);caps.csvRows=text.split("\n").length-2;
        assert.ok(caps.csvRows>runs);
      }
    };
    stage="reports";
    await report("Change report");
    await report("Report CSV");
    const focus=await rows.first().locator("button").evaluate(btn=>{
      const item=btn.textContent;
      btn.click();
      return {item,selected:btn.closest("tr").classList.contains("selected"),selection:document.querySelector("#quick-select").value};
    });
    assert.ok(focus.selected);
    assert.equal(focus.selection,"edge:"+focus.item.slice(1));
    caps.focus=focus;
    const retained=(await heap())-before;
    console.log(JSON.stringify({variant,runs,caps,durations,retained}));
    check??=caps;
    assert.deepEqual(caps,check);
    assert.deepEqual(errors,[]);
  } finally {
    clearTimeout(watchdog);
    await browser.close();
  }
}
