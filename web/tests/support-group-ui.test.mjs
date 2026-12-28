import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, download } from "./workbench.mjs";

test("combined supports use a common point, shared cursor and independently verifiable downloads", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1220, height: 2200 });
  await p.locator("#btn-open-surge").evaluate((b) => b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event", "valve:11");
  await p.check("#surge-history");
  for (const [name, v] of Object.entries({
    duration: 0.2,
    tc: 0.05,
    dlf: 0,
    modes: 8,
    reaches: 4,
    points: 100,
    probes: 13,
  }))
    await p.fill("#surge-" + name, String(v));
  for (const id of [5, 7]) await p.selectOption("#surge-support-pick", String(id));
  await p.click(".surge-form button[type=submit]");
  const area=p.locator(".surge-support");
  const click=(name)=>area.getByRole("button",{name}).click();
  const save=(name)=>download(p,()=>click(name));
  const cursor=area.getByLabel("Support load sample");
  const dir=await mkdtemp(join(tmpdir(),"piping-group-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const shot=async(name)=>{
    if(!process.env.GROUP_SHOTS) return;
    await area.evaluate(c=>c.scrollIntoView({block:"center"}));
    await area.screenshot({path:join(process.env.GROUP_SHOTS,name+".png")});
  };
  await click("Combine supports");
  assert.ok(await area.getByLabel("Load direction").isHidden());
  assert.ok(await area.locator(".ss-flag").first().isVisible());
  await click("Peak |M|");
  await shot("group");
  const files={};
  for (const [name,label] of Object.entries({
    "group.json":"Save group JSON","run.json":"Save run record","network.json":"Save source network",
    "n5.csv":"N5 CSV","n7.csv":"N7 CSV"
  })) {
    files[name]=await save(label);
    await writeFile(join(dir,name),files[name]);
    if (process.env.GROUP_EXPORTS) await writeFile(join(process.env.GROUP_EXPORTS,name),files[name],{flag:"wx"});
  }
  const verifier=fileURLToPath(new URL("../../experimental/transient-review/support_group.py",import.meta.url));
  function verify(origin) {
    return spawnSync("python3",["-B",verifier,"--run","run.json","--network","network.json","--review","group.json",
      "--support","5","--support","7","--history","n7.csv","--history","n5.csv","--origin-m",...origin],{cwd:dir,encoding:"utf8"});
  }
  const result=verify(["0","0","0"]);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).network_matched,true);
  assert.equal(JSON.parse(result.stdout).modal_mass_source,"runAndCsv");
  for (const id of [5,7]) {
    const name="n"+id+".csv";
    // Find the column by name. Later exports append more evidence after it.
    const lines=files[name].split("\r\n"), row=lines.length-2, values=lines[row].split(",");
    const column=lines[0].split(",").indexOf("modal_mass_target");
    assert.equal(values[column],"0.9");
    values[column]="0.85";
    lines[row]=values.join(",");
    await writeFile(join(dir,name),lines.join("\r\n"));
    assert.equal(verify(["0","0","0"]).status,2,"The last row of N"+id+" contradicts this run");
    await writeFile(join(dir,name),files[name]);
  }
  const base=JSON.parse(files["group.json"]);
  assert.equal(base.transferApproved,false);
  assert.equal(base.peaks[1].timeS,base.samples[Number(await cursor.inputValue())][0]);
  const ref=area.getByLabel("Moment reference");
  await ref.selectOption("custom");
  const x=area.getByLabel("X (mm)",{exact:true});
  await x.fill("");
  assert.ok(await area.getByText("Enter all three coordinates",{exact:false}).isVisible());
  assert.equal(await area.locator("table:visible").count(),0);
  assert.equal(await area.getByText("Save group JSON").count(),0);
  await x.fill("1500");
  await area.getByLabel("Y (mm)",{exact:true}).fill("-250");
  await cursor.press("End");
  assert.equal(Number(await cursor.inputValue()),base.samples.length-1);
  await click("Peak |F|");
  await shot("group-point");
  const shifted=await save("Save group JSON");
  await writeFile(join(dir,"group.json"),shifted);
  const next=JSON.parse(shifted);
  assert.deepEqual(next.originM,[1.5,-0.25,0]);
  assert.deepEqual(next.samples.map(v=>v.slice(0,4)),base.samples.map(v=>v.slice(0,4)));
  assert.notDeepEqual(next.peaks[1],base.peaks[1]);
  assert.equal(verify(["0","0","0"]).status,2);
  const check=verify(["1.5","-0.25","0"]);
  assert.equal(check.status,0,check.stderr);
  const box=area.locator(".ss-group input[type=checkbox]").first();
  await box.uncheck();
  assert.equal(await area.locator("table:visible").count(),0);
  assert.equal(await area.getByText("Save group JSON").count(),0);
  await box.check();
  await ref.selectOption("5");
  const atNode=JSON.parse(await save("Save group JSON"));
  assert.deepEqual(atNode.originM,base.supports[0].positionM);
  const step=await cursor.inputValue();
  await click("Combine supports");
  assert.equal(await cursor.inputValue(),step);
  assert.ok(await area.getByLabel("Load direction").isVisible());
  assert.equal(await area.locator(".ss-parts").count(),0);
  assert.equal(await area.getByText("Save group JSON").count(),0);
});
