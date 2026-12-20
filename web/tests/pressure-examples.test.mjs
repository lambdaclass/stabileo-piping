import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open,download } from "./workbench.mjs";

test("built-in pressure examples calculate live wall and beam results and select the advertised support",async t=>{
  const p=await open(t);
  const shots=process.env.CORE11_SHOTS;
  await p.setViewportSize({width:1440,height:1020});
  const menu=p.locator("#example-menu");
  const study=p.locator(".wall-contact");
  const panel=p.locator("#structural-review");
  for (const [id,node,step] of [["pressure-tee-lift",3,16],["pressure-double-tee",6,18],["pressure-tee",4,1],["pressure-bend",2,1],["pressure-three-rests",5,29]]) {
    const {network}=JSON.parse(await readFile("../docs/examples/"+id+".json","utf8"));
    await p.click("#example-summary");
    if (shots && id==="pressure-tee-lift") await menu.screenshot({path:shots+"/menu.png"});
    await menu.locator('[data-example="'+id+'"]').click();
    await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
    await study.waitFor({timeout:30000});
    assert.equal(await study.getByLabel("Wall comparison").inputValue(),"Adaptive vs beam");
    assert.equal(await study.getByLabel("Wall support").inputValue(),"N"+node);
    assert.equal(await study.getByLabel("Wall step").inputValue(),String(step));
    assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),String(step));
    if (shots) {
      await p.screenshot({path:shots+"/"+id+".png"});
      await p.click('[data-layout="table"]');
      await p.setViewportSize({width:1280,height:1800});
      await study.evaluate(el=>el.scrollIntoView({block:"center"}));
      await study.screenshot({path:shots+"/"+id+"-detail.png"});
      await p.setViewportSize({width:1440,height:1020});
      await p.click('[data-layout="split"]');
    }
    const data=JSON.parse(await download(p,()=>panel.getByText("Export JSON",{exact:true}).click()));
    assert.equal(data.stepsPerLeg,16);
    assert.equal(data.cycles,2);
    if (id.includes("tee")) {
      assert.match(data.warnings.join(" "),/Flexible tees use continuous/);
      assert.match(await study.locator(".wall-assumption").innerText(),/Flexible tee.*N2/);
      assert.equal(await panel.getByLabel("Wall tee model").inputValue(),"flexible");
      assert.doesNotMatch(await study.locator("header").innerText(),/undefined|Fourier/);
      const wall=data.wallContactStudy;
      assert.equal(wall.solidMesh.nodesPerBrick,20);
      assert.deepEqual(wall.rigidTeeNodes,[]);
      if(id==="pressure-tee-lift") {
        const c=wall.adaptive.steps[step].contacts.find(c=>c.nodeId===node);
        assert.equal(c.state,"open");
        assert.ok(c.openingM>.00089 && c.openingM<.00091);
      }
      assert.match(await study.locator(".wall-assumption").innerText(),/Welds, reinforcement/);
      const csv=await download(p,()=>study.getByText("Export adaptive CSV").click());
      assert.match(csv,/flexible tees N2.*continuous solid wall.*no design loads/);
    }
    assert.equal(data.wallContactStudy.adaptive.steps.length,65);
    assert.equal(data.steps[step].pressurePa,data.wallContactStudy.adaptive.steps[step].pressurePa);
    assert.ok(!("passed" in data));
  }
  await p.click("#example-summary");
  await menu.locator('[data-example="loop-network"]').click();
  await study.waitFor({state:"detached"});
  assert.equal(await menu.locator('[aria-pressed=true]').getAttribute("data-example"),"loop-network");
});
