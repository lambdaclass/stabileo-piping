import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { download, open } from "./workbench.mjs";

test("missing loads identify the skipped case in the workbench, print and JSON while SUS stays available", async t => {
  const p = await open(t);
  await p.setViewportSize({width: 1450, height: 1100});
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  const box = p.locator("#commercial-benchmark");
  const demo = name => new URL("../../docs/examples/commercial-review/DEMO_" + name + ".XML", import.meta.url);
  const output = (await readFile(demo("OUTPUT"), "utf8")).replaceAll("(OPE) W+T1+P1", "(OPE) W+T1+P1+D1+F3");
  await box.locator("[data-input]").setInputFiles({name:"DEMO_INPUT.XML", mimeType:"text/xml", buffer:await readFile(demo("INPUT"))});
  await box.locator("[data-output]").setInputFiles({name:"DEMO_OUTPUT.XML", mimeType:"text/xml", buffer:Buffer.from(output)});
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  const review = box.locator(".cb-load-gaps");
  await review.waitFor();
  const missing = ["D1 absent","F3 absent"];
  for (const term of missing) assert.ok((await review.innerText()).includes(term));
  assert.match(await box.locator("[data-case] option:checked").innerText(), /CASE 2 .*SUS/);
  await review.getByRole("button", {name:/CASE 1/}).click();
  assert.ok(await box.locator("[data-case]").evaluate(el=>el === document.activeElement));
  const message = await box.locator(".cb-results").innerText();
  assert.match(message,/No comparison/);
  for (const term of missing) assert.ok(message.includes(term));
  assert.ok(await box.locator("[data-quantity]").isDisabled());
  const report = JSON.parse(await download(p, ()=>box.locator("[data-json]").click()));
  assert.deepEqual(report.cases[0].loadGaps.toSorted(), missing);
  assert.deepEqual(report.cases.map(c=>c.rows.length), [0,83,0,0]);
  assert.match(report.cases[2].notes.join(" "), /L1 or L2 not compared/);
  assert.equal(report.verdict,null);
  const html = await download(p, ()=>box.locator("[data-html]").click());
  for (const term of missing) assert.ok(html.includes(term));
  assert.match(html,/L1 or L2 not compared/);
  await box.locator("[data-case]").selectOption("1");
  await box.locator(".cb-current").waitFor();

  // Replacing the XML pair changes "absent" to "incomplete" if a declared
  // force is lost, even when a second force in the same vector survives.
  const source=await readFile(demo("INPUT"), "utf8");
  const record=(id,x)=>'<FORCESMOMENTS NODE_NUM="'+id+'"><VECTOR NUMBER="3" FX="'+x+'"/></FORCESMOMENTS>';
  const link=source.match(/<PIPINGELEMENT FROM_NODE="10"[^>]+>/)[0]
    .replace('FROM_NODE="10" TO_NODE="20" DELTA_X="2500"','FROM_NODE="90" TO_NODE="100" DELTA_X="0"');
  const xml=source.replace('NUMELT="7"','NUMELT="8"').replace('</PIPINGELEMENT>',record(20,1250)+'</PIPINGELEMENT>')
    .replace('<UNITS>',link+record(100,200000)+'</PIPINGELEMENT><UNITS>');
  await box.locator("[data-input]").setInputFiles({name:"DEMO_INPUT.XML",mimeType:"text/xml",buffer:Buffer.from(xml)});
  await box.locator("[data-output]").setInputFiles({name:"DEMO_OUTPUT.XML",mimeType:"text/xml",buffer:Buffer.from(output.replaceAll("+D1+F3","+F3"))});
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  await review.waitFor();
  const gap="F3 incomplete or not fully mapped";
  assert.ok((await review.innerText()).includes(gap));
  await review.getByRole("button",{name:/CASE 1/}).click();
  const partial=JSON.parse(await download(p,()=>box.locator("[data-json]").click()));
  assert.deepEqual(partial.cases[0].loadGaps,[gap]);
  assert.deepEqual(partial.cases.map(c=>c.rows.length),[0,83,0,0]);
  assert.ok((await download(p,()=>box.locator("[data-html]").click())).includes(gap));
  if(process.env.CAESAR_LOST_LOAD) await box.screenshot({path:process.env.CAESAR_LOST_LOAD});
});
