import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { open, download, save } from "./workbench.mjs";

test("common and operating moments stay distinct in the case table, CSV and print", async t => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1460,height:940});
  const {network} = JSON.parse(await readFile(new URL("../../docs/examples/rotation-bend.json", import.meta.url)));
  network.name = "Cantilever · common and operating moments";
  network.edges[1].kind.bend_radius_m = null;
  network.nodes[2].externalLoadKn = [0,0,0,0,0,2];
  await p.setInputFiles("#file-upload",{name:"actions.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(n=>document.querySelector("#network-title").textContent === n,network.name);
  const before = await save(p);
  const anchor = before.evaluation.stress.reactions.find(r=>r.nodeId===1);
  assert.equal(anchor.opeMomentKnm[2].toFixed(3),"-10.000");
  assert.equal(anchor.susMomentKnm[2].toFixed(3),"-2.000");
  await p.click('[data-workspace="results"]');
  const ope = "W+T1+P1+M1+Mop1", sus = "W+P1+M1";
  const combinations = async selector => p.locator(selector + " tbody tr td:nth-child(2)").allTextContents();
  const cells = p.locator("#load-cases-table tbody tr td:nth-child(2)");
  assert.deepEqual(await cells.evaluateAll(rows => rows.map(td=>td.firstChild.textContent)),[ope,sus,"L1−L2"]);
  assert.match(await p.textContent("#basic-loads"),/Mop1.*OPE1.*CAESAR II vector numbers/);
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","summary");
  assert.deepEqual(await combinations("#report-body"),[ope,sus,"L1−L2"]);
  const csv = await download(p,()=>p.click("#btn-report-csv"));
  assert.ok(csv.includes(ope) && csv.includes(sus));
  assert.match(csv,/M1 common moment, MopN additional moment/);
  assert.equal(csv.split("Mop1").length,2);
  const all = await download(p,()=>p.click("#btn-report-csv-all"));
  const rows = all.split("\n").filter(line=>line.startsWith("1 Base,ANC,")).map(line=>line.split(","));
  assert.deepEqual(rows.filter(r=>r.length===8).map(r=>r[7]),["-10.00","-2.00"]);
  for (const [id,mz] of [["OPE","10.00"],["SUS","2.00"],["Af","8.00"]])
    assert.equal(rows.find(r=>r[2]===id)?.[8],mz,id);
  await p.evaluate(()=>{ window.print = () => { window.printed = true; }; });
  await p.click("#btn-report-print");
  await p.waitForFunction(()=>window.printed===true);
  const summary = p.locator("#print-root .report-block").first();
  assert.deepEqual(await summary.locator("tbody tr td:nth-child(2)").allTextContents(),[ope,sus,"L1−L2"]);
  assert.match(await summary.textContent(),/MopN additional moment.*CAESAR II vector numbers/);
  const tables = p.locator("#print-root .report-block");
  const reactions = tables.filter({hasText:/Restraint loads — L[12] /});
  assert.deepEqual(await reactions.locator("tbody tr td:last-child").allTextContents(),["-10.00","-2.00"]);
  const transfer = tables.filter({hasText:"Support load sheet —"}).locator("tbody tr");
  for (const [id,mz] of [["OPE","10.00"],["SUS","2.00"],["Af","8.00"]])
    assert.equal(await transfer.filter({hasText:id}).locator("td:nth-child(9)").textContent(),mz,id);
  if (process.env.ACTION_PDF) await p.pdf({path:process.env.ACTION_PDF,preferCSSPageSize:true,printBackground:true});
  await p.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
  const after = await save(p);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
});
