import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

for (const [held,hot,label] of [
  [false,false,"can apply and undo a rest on a straight joint"],
  [true,false,"holds both pump checks if the solve ignored a bend"],
  [true,true,"reports overloads alongside an ignored bend"],
]) {
  test("nozzle relief " + label, async t => {
    const page = await open(t);
    page.setDefaultTimeout(20000);
    await page.setViewportSize({width:1560,height:1024});
    const {network} = await save(page);
    network.name = held ? "Short line with rest at bend" : "Short line with straight joint";
    network.conditions[0].temperatureC = hot ? 150 : network.installTemperatureC;
    for (const n of network.nodes) if(n.id>=13) n.position[0] -= n.id===17 ? 4 : 2;
    network.nodes.find(n=>n.id===8).position[0] = 8;
    delete network.edges.find(e=>e.id===7).kind.bend_radius_m;
    if (held) network.edges.find(e=>e.id===14).kind.bend_radius_m = 0.22;
    await page.setInputFiles("#file-upload", {name:"short.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({network}))});
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
    const initial = await save(page);
    assert.equal(initial.network.name,network.name);
    assert.deepEqual(initial.evaluation.stress.ignoredBendNodes ?? [],held?[14]:[]);
    await page.locator('[data-network-command="relievePumpNozzles"]').evaluate(b=>b.click());
    await page.click('button[data-layout="table"]');
    const result = page.locator("#command-result");
    await result.getByLabel("Maximum rest supports to add").fill("1");
    await result.locator('button[type="submit"]').click();
    await result.locator("table").first().waitFor();
    const text = await result.innerText();
    const verdicts = await result.locator("tbody tr td:last-child").allTextContents();
    if (held) {
      assert.match(text,/Ignored bend radii at N14.*No changes can be applied/);
      assert.match(text,/search added no rest supports/);
      assert.deepEqual(verdicts, hot ? ["Fail","Fail"] : ["Incomplete · Purchaser approval required","Incomplete"]);
      assert.doesNotMatch(text,/pump satisfies|\bPass\b/i);
      if (!hot) {
        assert.match(text,/Table 5 exceeded/);
        const pump = initial.evaluation.stress.pumpChecks.find(c=>c.edgeId===4);
        assert.ok(pump.table5 > 1 && pump.ratio < 1 && pump.requiresPurchaserApproval);
        assert.match(text,/Annex F\s+94\.2/);
      }
      assert.ok(await page.isHidden("#command-apply"));
      if (process.env.NOZZLE_SHOTS) await result.screenshot({path:process.env.NOZZLE_SHOTS+(hot?"/overload.png":"/nozzle.png")});
    } else {
      assert.match(text,/Trial rest supports at nodes #8/);
      assert.deepEqual(verdicts,["Pass","Pass"]);
      assert.ok(await page.isVisible("#command-apply"));
    }
    assert.deepEqual((await save(page)).network,initial.network);
    if (!held) {
      await page.click("#command-apply");
      await page.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
      const changed = (await save(page)).network;
      assert.equal(changed.nodes.find(n=>n.id===8).support.kind,"rest");
      assert.deepEqual(changed.edges,initial.network.edges);
      await page.click("#btn-undo");
      await page.waitForSelector("#btn-redo:enabled");
      assert.deepEqual((await save(page)).network,initial.network);
    }
  });
}
