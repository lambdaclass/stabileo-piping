import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { download, open } from "./workbench.mjs";

const demo = name => fileURLToPath(new URL("../../docs/examples/commercial-review/DEMO_" + name, import.meta.url));
const digest = text => createHash("sha256").update(text).digest("hex");

// In Chromium a native file input can emit cancel on same-path reselection,
// even after another application has regenerated the file. Use real paths,
// not an in-memory File payload, and overwrite only a temporary copy.
for (const [field, before, after] of [
  ["output", 'DX="1.8000"', 'DX="1.8001"'],
  ["input", 'WALL_THICK="7.11"', 'WALL_THICK="9.11"'],
  ["fittings", "25.00 21.910", "23.00 21.910"],
]) test("reselecting a revised CAESAR " + field + " at the same path invalidates the previous result", async t => {
  const page = await open(t);
  await page.setViewportSize({width:1500, height:1150});
  const dir = await mkdtemp(join(tmpdir(), "commercial-reselect-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const reducer = field === "fittings";
  const files = {
    input: reducer ? "REDUCER_INPUT.XML" : "INPUT.XML",
    output: "OUTPUT.XML",
    ...(reducer ? {fittings:"REDUCERS.txt"} : {}),
  };
  const path = join(dir,files[field]);
  const original = await readFile(demo(files[field]),"utf8");
  const revised = original.replace(before,after);
  assert.notEqual(revised,original);
  assert.equal(Buffer.byteLength(revised),Buffer.byteLength(original));
  await writeFile(path,original);
  await utimes(path,1700000000,1700000000);

  await page.click('[data-workspace="analysis"]');
  await page.click("#btn-commercial-benchmark");
  const box = page.locator("#commercial-benchmark");
  if (reducer) await box.locator("[data-mode]").selectOption("report");
  for (const [key,name] of Object.entries(files))
    await box.locator("[data-"+key+"]").setInputFiles(key === field ? path : demo(name));
  const confirm = box.locator("[data-confirm] input");
  const run = box.locator("[data-run]");
  const json = box.locator("[data-json]");
  const html = box.locator("[data-html]");
  const compare = async content => {
    await confirm.check();
    await run.click();
    await box.locator("[data-json]:visible, [role=alert]:not(:empty)").first().waitFor();
    assert.equal(await box.locator("[role=alert]").textContent(),"");
    const report = JSON.parse(await download(page,()=>json.click()));
    assert.equal(reducer ? report.trial.reportSha256 : report[field+"Sha256"],digest(content));
    assert.equal(report.verdict,null);
    assert.ok(await box.locator(".cb-current").isVisible());
  };
  await compare(original);
  {
    await box.locator("[data-display]").selectOption("ends");
    assert.ok(await box.getByRole("button",{name:"Case ends CSV"}).isVisible());
  }
  const picker = box.locator("[data-"+field+"]");
  // Dismissing the picker without replacing its File keeps the comparison.
  await picker.dispatchEvent("cancel");
  assert.ok(await confirm.isChecked());
  assert.ok(await json.isVisible());
  await writeFile(path,revised);
  await utimes(path,1700000000,1700000000);
  await picker.setInputFiles(path);
  assert.equal(await picker.evaluate(input=>input.files[0].text()),revised);
  assert.deepEqual({
    confirmed:await confirm.isChecked(), runnable:await run.isEnabled(),
    json:await json.isVisible(), html:await html.isVisible(),
    csv:await box.getByRole("button",{name:"Case ends CSV"}).isVisible(),
    previous:!!(await box.locator("section").innerText()).trim(),
  },{confirmed:false,runnable:false,json:false,html:false,csv:false,previous:false});
  assert.match(await box.locator("output").innerText(),/confirm the pair again/);
  const capture = async name => {
    if (field==="output" && process.env.COMPARE_SHOTS)
      await box.screenshot({path:join(process.env.COMPARE_SHOTS,name+".png")});
  };
  await capture("changed");
  await compare(revised);
  await capture("revised");
});

test("same-path reselection stops an in-flight comparison and discards its queued reply", async t => {
  const page=await open(t);
  await page.click('[data-workspace="analysis"]');
  await page.click("#btn-commercial-benchmark");
  const box=page.locator("#commercial-benchmark");
  const picker=box.locator("[data-output]");
  await box.locator("[data-input]").setInputFiles(demo("INPUT.XML"));
  await picker.setInputFiles(demo("OUTPUT.XML"));
  await box.locator("[data-confirm] input").check();
  // Hold the real reply at the UI boundary until the file event has fired.
  await page.evaluate(()=>{
    window.Worker=class extends Worker {
      constructor(url,options) {
        super(url,options);
        if(!String(url).includes("commercial-benchmark.worker")) return;
        this.addEventListener("message",event=>{
          event.stopImmediatePropagation();
          window.releaseComparison=()=>this.onmessage(event);
        });
        const terminate=this.terminate.bind(this);
        this.terminate=()=>{window.jobStopped=true;terminate();};
      }
    };
  });
  await box.locator("[data-run]").click();
  await page.waitForFunction(()=>window.releaseComparison!==undefined);
  await picker.setInputFiles(demo("OUTPUT.XML"));
  assert.ok(await page.evaluate(()=>window.jobStopped));
  await page.evaluate(()=>window.releaseComparison());
  assert.equal(await box.locator("section").innerText(),"");
  assert.ok(await box.locator("[data-json]").isHidden());
  assert.ok(await box.locator("[data-run]").isDisabled());
  assert.match(await box.locator("output").innerText(),/Output XML selection changed/);
});
