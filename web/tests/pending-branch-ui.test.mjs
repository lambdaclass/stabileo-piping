import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {open,save} from "./workbench.mjs";

const storage = p => p.evaluate(()=>localStorage.getItem("stabileo-piping.autosave.v1"));
const ready = p => p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
async function load(p, ids) {
  const file=JSON.parse(await readFile(new URL("../../docs/examples/rack-restraints.json",import.meta.url)));
  file.importFormat="cii";
  file.network.stressData.pendingBranchSifs=Object.fromEntries(ids.map(n=>[n,"weldedOnFitting"]));
  await p.setInputFiles("#file-upload", {
    name:"rack-review.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(file)),
  });
}
async function capture(p, name) {
  if (!process.env.BRANCH_SHOTS) return;
  await p.mouse.move(2,2);
  await p.screenshot({path:process.env.BRANCH_SHOTS+"/"+name+".png"});
}

test("missing fitting references cannot replace the project or survive as an approved autosave", async t => {
  const p=await open(t);
  await p.setViewportSize({width:1500,height:940});
  const original=await save(p);
  const snapshot=await storage(p);
  await p.locator("#toast-stack .toast").evaluateAll(items => items.forEach(item => item.click()));
  await load(p,[999]);
  await p.locator("#toast-stack").getByText(/branch SIF.*N999/).waitFor();
  await capture(p,"06-missing-fitting");
  assert.equal(await storage(p),snapshot);
  assert.deepEqual(await save(p),original);
  await p.reload();
  await ready(p);
  assert.deepEqual((await save(p)).network,original.network);

  await load(p,[2]);
  await p.waitForFunction(()=>document.querySelector("#toast-stack").textContent.includes("rack-review.json"));
  await ready(p);
  await p.locator("#btn-show-results").evaluate(b=>b.click());
  await p.waitForFunction(()=>document.querySelector("#stress-verdict").textContent.includes("Design INCOMPLETE"));
  await p.locator("#toast-stack .toast").evaluateAll(items => items.forEach(item => item.click()));
  await capture(p,"07-pending-fitting");
  const project=await save(p);
  assert.equal(project.evaluation.designVerdict,"incomplete");
  assert.deepEqual(project.network.stressData.pendingBranchSifs,{2:"weldedOnFitting"});
  await p.reload();
  await ready(p);
  assert.equal((await save(p)).evaluation.designVerdict,"incomplete");
});
