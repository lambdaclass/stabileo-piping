import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";
import { normalizeBundle } from "../src/types.ts";

function file() {
  const b=normalizeBundle(JSON.parse(readFileSync("../docs/examples/pressure-3d.json","utf8")));
  delete b.network.conditions[1].pressurePa;
  return {name:"riser.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(b))};
}

test("reject an incomplete legacy import and revision without replacing the working model",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1450,height:930});
  const before=await save(p);
  await p.setInputFiles("#file-upload",file());
  const problem=/Condition 2.*gauge pressure in Pa/;
  await p.getByText(problem).last().waitFor();
  if (process.env.PROJECT_SHOTS) await p.screenshot({path:process.env.PROJECT_SHOTS+"/missing-pressure.png"});
  const after=await save(p);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
  await p.click('[data-workspace="model"]');
  await p.click("#btn-compare-revisions");
  await p.getByLabel("Baseline file").setInputFiles(file());
  const status=p.locator('.review-panel strong[role="status"]');
  await status.filter({hasText:problem}).waitFor();
  assert.equal(await p.locator(".revision-table tbody tr").count(),0);
  await p.getByLabel("Revision view").selectOption("results");
  await status.filter({hasText:problem}).waitFor();
  assert.equal(await p.locator(".revision-results").count(),0);
});

test("hydraulic rows stay readable in the console without an Apply action",async t=>{
  const p=await open(t);
  const original=await save(p);
  await p.click("#btn-open-mcp");
  await p.fill("#mcp-input",JSON.stringify({command:"solveHydraulics",network:original.network}));
  await p.click("#btn-mcp-run");
  await p.locator("#mcp-run-meta").filter({hasText:/OK/}).waitFor();
  const data=JSON.parse(await p.innerText("#mcp-output")).data;
  assert.ok(data.nodes.length && data.edges.length);
  assert.ok(!data.conditions && !data.fluid);
  assert.ok(await p.isHidden("#btn-mcp-apply"));
});
