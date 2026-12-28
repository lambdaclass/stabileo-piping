// Run after contrast.py. Check the offline view against Python's signed vectors.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const dir = process.argv[2];
assert.ok(dir, "Supply the directory containing the generated mesh review");
const { channels } = JSON.parse(readFileSync(resolve(dir,"summary.json"),"utf8"));
assert.equal(Object.keys(channels).length, 9);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 925 }, offline: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => { if (!req.url().startsWith("file:")) errors.push("External dependency"); });
  await page.goto(pathToFileURL(resolve(dir, "mesh-review.html")).href);
  assert.equal(await page.locator("svg path").count(), 3);
  const capture = async name => {
    if (process.env.MESH_SHOTS) await page.screenshot({path:resolve(process.env.MESH_SHOTS,name+".png"), fullPage:true});
  };
  await capture("difference");
  const fmt = (n,d=5) => n.toLocaleString("es-AR", { minimumFractionDigits:d, maximumFractionDigits:d, useGrouping:false });
  const ms = t => fmt(1000*t,3)+" ms";
  let count = 0;
  for (const [name, row] of Object.entries(channels)) {
    for (const pair of ["AD","AC","BD","AB","CD"]) for (const axis of "XYZ") {
      const actual = await page.evaluate(({name,pair,axis}) => {
        const id = key => document.getElementById(key);
        id("quantity").value = name;
        id("pair").value = pair;
        id("axis").value = axis;
        id("axis").dispatchEvent(new Event("change"));
        id("component").click();
        const component = [id("time").textContent, id("reading").textContent];
        id("peak").click();
        const values = ["max","relative","peakTime","time","reading","basis"].map(k=>id(k).textContent);
        return {values,component};
      },{name,pair,axis});
      const [peak,relative,peakTime,time,reading,basis] = actual.values;
      const data = row.pairs[pair];
      const unit = row.unit === "Nm" ? "N·m" : row.unit;
      assert.equal(peak, fmt(data.maxNorm)+" "+unit);
      assert.equal(relative, fmt(data.maxPctD)+" %");
      assert.equal(peakTime, ms(data.timeS));
      assert.ok(time.startsWith(peakTime));
      assert.ok(reading.endsWith("("+data.vector.map(n=>fmt(n)).join(" · ")+") "+unit),reading);
      assert.ok(basis.includes(unit==="mm"?"al final":"a mitad"));
      const target = data.axis[axis];
      assert.ok(actual.component[0].startsWith(ms(target.timeS)));
      const coords = actual.component[1].split(" = (").at(-1).split(")")[0].split(" · ");
      assert.equal(coords["XYZ".indexOf(axis)],fmt(target.signed));
      if (pair==="AC" && name==="N1_forceKn" && axis==="Y") await capture("fixed-tips");
      count++;
    }
  }
  await page.locator("#sample").press("End");
  assert.match(await page.innerText("#time"), /960 \/ 960/);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  assert.deepEqual(errors,[]);
  console.log(count, "selections, component and vector times, and signed readings checked");
} finally {
  await browser.close();
}
