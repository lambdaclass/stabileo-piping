import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { open, download } from "./workbench.mjs";
import { supportHistories, signedReaction, supportHistoryCsv, peakIndex } from "../src/surge-support.ts";

function event() {
  const row={nodeId:5,timesS:[.25,.75,2],forceKn:[[3,-4,0],[0,1,0],[0,-5,0]],momentKnm:[[0,0,1],[0,-8,6],[2,-2,-3]]};
  const peak=i=>({nodeId:5,timeS:row.timesS[i],forceKn:[...row.forceKn[i]],momentKnm:[...row.momentKnm[i]]});
  return {timesS:[0,.5,1,3],supportHistory:[row],supportPeaks:[peak(0)],supportMomentPeaks:[peak(1)],
    reducedModes:1,supportSensitivity:[{nodeId:5,forceSensitive:false,momentSensitive:false,
      reducedForcePeak:peak(0),reducedMomentPeak:{...peak(1),forceKn:[0,-1,0]},
      forceDifference:{timeS:.75,full:[0,1,0],reduced:[0,-1,0],magnitude:2,sensitive:true},
      momentDifference:{timeS:.25,full:[0,0,1],reduced:[0,0,1],magnitude:0,sensitive:false}}],
    supportModeCheck:"review",verificationIssues:["modeSensitive"],verified:false,frequenciesHz:[5,12]};
}

test("first tied maximum and independent moment at exact irregular midpoints, no invented record for other probes",()=>{
  const h=event();
  const rows=supportHistories(h,[5,7,13]),r=rows.get(5);
  assert.equal(rows.size,1);
  assert.equal(supportHistories({},[5]).size,0);
  assert.equal(peakIndex(r.forceKn),0);
  assert.equal(peakIndex(r.momentKnm),1);
  assert.deepEqual(signedReaction(r,1,"onPipe"),[0,1,0,0,-8,6]);
  assert.deepEqual(signedReaction(r,1,"onStructure"),[0,-1,0,0,8,-6]);
});

test("refuse an incomplete, corrupt or inconsistent history even when the scalar peaks agree",()=>{
  for (const change of [
    h=>h.supportHistory.push(h.supportHistory[0]),h=>h.supportHistory[0].timesS[2]=1,
    h=>h.supportHistory[0].forceKn.pop(),h=>h.supportHistory[0].momentKnm[1][0]=NaN,
    h=>h.supportHistory[0].nodeId=13,h=>h.timesS[2]=0,h=>h.supportPeaks.pop(),
    h=>h.supportMomentPeaks[0].forceKn[1]*=-1,h=>h.supportPeaks[0].momentKnm[2]*=-1,
    h=>h.supportPeaks[0].timeS=2,h=>h.supportHistory[0].forceKn[0].push(0),
    h=>h.supportHistory[0].forceKn[0][0]=1e308
  ]) {
    const h=event();
    change(h);
    assert.throws(()=>supportHistories(h,[5]),Error,String(change));
  }
});

function parse(s) {
  const [header,...lines]=s.trim().split(/\r?\n/);
  return lines.map(l=>{
    const cells=l.split(",");
    assert.equal(cells.length,header.split(",").length);
    return Object.fromEntries(header.split(",").map((k,i)=>[k,cells[i]]));
  });
}
const vector=r=>["fx_kn","fy_kn","fz_kn","mx_knm","my_knm","mz_knm"].map(k=>Number(r[k]));
test("a single row carries the exact six loads, warnings, scope, direction and provenance",()=>{
  const h=event();
  const data={structuralHistory:h,pass:false,columnSeparation:{timeS:0.2}};
  const tr={run:"a".repeat(32),revision:"b".repeat(64),condition:"C1",event:"valveClosure",edge:3};
  const csv=i=>supportHistoryCsv(h.supportHistory[0],"onStructure",data,tr,i);
  const rows=parse(csv()),[row]=parse(csv(1));
  assert.deepEqual({...row,export_rows:"3"},rows[1]);
  assert.deepEqual(vector(row),[0,-1,0,0,8,-6]);
  assert.deepEqual([row.time_s,row.sample,row.clock,row.history_rows,row.export_rows,row.full_modes],
    ["0.75","2","midpoint","3","1","2"]);
  assert.deepEqual([row.run_id,row.network_sha256,row.hydraulic_pass,row.stress_verified,row.stress_issues,
    row.load_mode_check,row.separation_time_s,row.review_only,row.load_side,row.scope,row.axes],
    [tr.run,tr.revision,"false","false","modeSensitive","review","0.2","true","onStructure","dynamicOnly","plantXYZ"]);
  const massKeys=["modal_mass_x","modal_mass_y","modal_mass_z","modal_mass_target"];
  assert.deepEqual(massKeys.map(k=>row[k]),["","","",""]);
  h.modalMass={x:0,y:0.8999999999999999,z:1.23e-8,target:.9};
  for(const item of [...parse(csv()),...parse(csv(1))])
    assert.deepEqual(massKeys.map(k=>item[k]),["0","0.8999999999999999","1.23e-8","0.9"]);
  assert.throws(()=>csv(-1));assert.throws(()=>csv(3));
});

test("select supports by tag, read one signed instant, transfer to structure, and check midpoint peaks on three grids",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1290,height:2050});
  await p.locator("#btn-open-surge").evaluate(b=>b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event","valve:11");
  await p.check("#surge-history");
  for(const [name,v] of Object.entries({duration:.2,tc:.05,dlf:0,modes:8,reaches:4,points:100,probes:13}))
    await p.fill("#surge-"+name,String(v));
  await p.check("#surge-record-reactions");
  const valid=()=>p.locator("#surge-probes").evaluate(el=>el.checkValidity());
  assert.equal(await valid(),false);
  await p.uncheck("#surge-record-reactions");
  assert.equal(await valid(),true);
  for(const id of [5,7]) await p.selectOption("#surge-support-pick",String(id));
  assert.equal(await p.isDisabled("#surge-support-pick"),true);
  assert.equal(await p.inputValue("#surge-probes"),"13, 5, 7");
  assert.equal(await p.isChecked("#surge-record-reactions"),true);
  await p.click(".surge-form button[type=submit]");
  const area=p.locator(".surge-support");
  await area.waitFor();
  assert.match(await area.innerText(),/PUMP_A_DIS/);
  assert.match(await area.innerText(),/Column separation/);
  const shot=async (a,name)=>{ if(process.env.REACTION_SHOTS) await a.screenshot({path:process.env.REACTION_SHOTS+"/"+name+".png"}); };
  await shot(area,"reaction");
  const file=name=>download(p,()=>area.getByRole("button",{name}).click());
  const save=async name=>parse(await file(name));
  const full=await save("Export support history CSV");
  assert.equal(full.length,470);
  assert.ok(full.every(r=>r.node_id==="5" && r.load_side==="onPipe" && r.axes==="plantXYZ"));
  const largest=start=>full.reduce((a,b)=>Math.hypot(...vector(a).slice(start,start+3))>=Math.hypot(...vector(b).slice(start,start+3))?a:b);
  const max=largest(0);
  assert.ok(Math.abs(Math.hypot(...vector(max).slice(0,3))-43.238)<.002);
  const current=async()=> (await save("Export current row"))[0];
  assert.deepEqual({...await current(),export_rows:"470"},max);
  await area.getByLabel("Load direction").selectOption("onStructure");
  const clock=area.locator(".receiver-clock");
  await clock.locator("summary").click();
  const clockReport=async()=>JSON.parse(await file("Export time step review JSON"));
  const original=await clockReport();
  assert.equal(original.trace.run,max.run_id);
  assert.equal(original.support.node_id,5);
  assert.equal(original.assumptions.staticLoadsIncluded,false);
  assert.equal(original.steps,470);
  assert.equal(original.checks.hydraulicPass,false);
  assert.equal(original.checks.columnSeparation,true);
  assert.equal(original.transferApproved,false);
  assert.equal(original.metrics.length,8);
  assert.deepEqual(original.metrics[0].source.components,vector(max).map(n=>-n||0));
  assert.ok(original.metrics[0].lossPercent>0);
  await shot(clock,"clock-same");
  const steps=clock.getByRole("spinbutton");
  await steps.fill("0");
  assert.match(await clock.innerText(),/whole steps/);
  assert.equal(await clock.locator("section").isVisible(),false);
  await steps.fill("125");
  assert.equal((await clockReport()).steps,125);
  await shot(clock,"clock-custom");
  await clock.getByText("Match count").click();
  assert.equal((await clockReport()).steps,470);
  await clock.getByText("Double count").click();
  const fine=await clockReport();
  assert.equal(fine.steps,940);
  assert.ok(fine.metrics.every(m=>m.lossPercent===null || Math.abs(m.lossPercent)<1e-8));
  await shot(clock,"clock-double");
  await area.getByLabel("Load direction").selectOption("onPipe");
  assert.equal(await clock.isVisible(),false);
  await area.getByLabel("Load direction").selectOption("onStructure");
  const sample=await file("Export current row");
  const [inv]=parse(sample);
  const receipt=await file("Save run record");
  const history=await file("Export support history CSV");
  await shot(area,"reaction-structure");
  assert.deepEqual(JSON.parse(receipt).support_histories.map(r=>r.rows),[470,470]);
  assert.deepEqual(JSON.parse(receipt).support_histories[0], original.support);
  const dir=await mkdtemp(join(tmpdir(),"support-transfer-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [key,text] of Object.entries({sample,receipt,history})) await writeFile(join(dir,key),text);
  const checker=fileURLToPath(new URL("../../experimental/transient-review/check_support_history.py",import.meta.url));
  const verify=()=>{
    try { execFileSync("python3",["-B",checker,"--expect-run","receipt","--history","history",
      "--node","5","--side","onStructure","--sample","sample"],{cwd:dir,stdio:"pipe"});return 0; }
    catch(e){return e.status;}
  };
  assert.equal(verify(),1,"The hydraulic failure must remain visible at handoff");
  const edited=JSON.parse(receipt);
  assert.equal(edited.modal_mass_columns,true);
  assert.equal(edited.modal_diagnostics_columns,true);
  const d=edited.resolved.modalDiagnostics;
  const changed=structuredClone(edited);
  changed.resolved.modalDiagnostics.nullModeCount++;
  await writeFile(join(dir,"receipt"),JSON.stringify(changed));
  assert.equal(verify(),2,"Run-only change must invalidate the signed series");
  await writeFile(join(dir,"receipt"),receipt);
  const mass=edited.resolved.modalMass;
  for(const row of [...full,...parse(history),inv]) {
    assert.equal(row.modal_null_mode_count,String(d.nullModeCount));
    assert.equal(row.modal_finite_spectrum_reported,String(d.finiteSpectrumReported));
    assert.equal(row.modal_solver_diagnostics,d.solver.map(s=>s.code+":"+s.severity).join("|"));
    for(const key of ["x","y","z","target"])
      assert.equal(row["modal_mass_"+key],String(mass[key]));
  }
  mass.x=mass.x===1?0:1;
  await writeFile(join(dir,"receipt"),JSON.stringify(edited));
  assert.equal(verify(),2,"A changed mass in an otherwise matching run must be detected");
  await writeFile(join(dir,"receipt"),receipt);
  const changeTarget=text=>{
    const rows=text.trimEnd().split("\r\n");
    const cells=rows.at(-1).split(",");
    cells[rows[0].split(",").indexOf("modal_mass_target")]="0.8";
    rows[rows.length-1]=cells.join(",");
    return rows.join("\r\n")+"\r\n";
  };
  for(const [key,text] of [["history",history],["sample",sample]]) {
    await writeFile(join(dir,key),changeTarget(text));
    assert.equal(verify(),2,"Contradictory modal target in "+key);
    await writeFile(join(dir,key),text);
  }
  await writeFile(join(dir,"history"),history.replace(/(\r\n5,1,[^,]+,)[^,]+,/,"$1"+"999,"));
  assert.equal(verify(),2);
  assert.deepEqual(vector(inv),vector(max).map(v=>-v||0));
  assert.equal(inv.load_side,"onStructure");
  assert.equal(inv.time_s,max.time_s);
  await area.getByRole("button",{name:/Peak \|M\|/}).click();
  assert.equal((await current()).time_s,largest(3).time_s);
  const slider=area.getByRole("slider",{name:"Support load sample"});
  await slider.press("Home");await slider.press("ArrowRight");
  assert.equal((await current()).sample,"2");
  await area.locator(".ss-plot").first().click();
  assert.ok(Math.abs(Number((await current()).sample)-235)<=1);
  await area.getByRole("button",{name:/minimum Fx/}).click();
  assert.equal(Number((await current()).fx_kn),-Math.max(...full.map(r=>Number(r.fx_kn))));
  const instant=(await current()).time_s;
  await area.getByLabel("Recorded support").selectOption("7");
  const other=await current();
  assert.equal(other.node_id,"7");
  const nextClock=await clockReport();
  assert.equal(nextClock.support.node_id,7);
  assert.equal(nextClock.steps,940);
  assert.notEqual(nextClock.support.on_pipe_sha256,original.support.on_pipe_sha256);
  assert.equal(other.time_s,instant);
  const grid=p.locator(".surge-grid");
  await grid.getByText("Compare three grids").click();
  await grid.locator("summary").first().click();
  const report=JSON.parse(await download(p,()=>grid.getByText("Export grid JSON").click()));
  assert.equal(report.original.run,max.run_id);
  assert.deepEqual(report.settings,JSON.parse(receipt).settings);
  assert.equal(await file("Save run record"),receipt);
  assert.equal(report.metrics.length,9);
  assert.ok(report.metrics.every(m=>m.peaks.every(q=>q.timeS<report.beforeSeparationS)));
  const metrics=report.includingCavities.metrics;
  const force=metrics.find(m=>m.label==="N5 · |F|");
  assert.equal(force.peaks[0].timeS,Number(max.time_s));
  assert.deepEqual(force.peaks.map(q=>Math.round(q.value*100)/100),[43.24,41.71,45.39]);
  assert.equal(metrics.find(m=>m.label==="N5 · |M|").peaks[0].timeS,Number(largest(3).time_s));
  await shot(grid.locator("details").first(),"reaction-grid");
  await p.fill("#surge-probes","13");
  assert.equal(await area.count(),0);
  assert.equal(await valid(),false);
});

test("the saved settings belong to the submitted solve and disappear with every edit", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(16000);
  await p.setViewportSize({width:1250,height:2000});
  await p.locator("#btn-open-surge").evaluate(b=>b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event","valve:11");
  await p.check("#surge-history");
  const fill=(key,v)=>p.fill("#surge-"+key,String(v));
  for(const [key,v] of Object.entries({duration:.2,tc:.05,dlf:0,modes:8,reaches:4,points:100,probes:13}))
    await fill(key,v);
  const trace=p.locator(".surge-trace");
  const submit=async()=>{
    await p.click(".surge-form button[type=submit]");
    await trace.waitFor();
  };
  const cleared=async()=>{
    assert.equal(await p.locator(".surge-trace,.surge-support,.surge-refine,.surge-grid,.wave-bar").count(),0);
    assert.equal(await p.getByRole("region",{name:"Synchronized surge history"}).count(),0);
  };
  const file=name=>download(p,()=>p.getByRole("button",{name,exact:true}).click());
  const record=async()=>JSON.parse(await file("Export run record JSON"));
  await submit();
  const first=await record();
  assert.deepEqual(first.requested_supports,[]);
  assert.equal(first.support_histories,undefined);
  await p.selectOption("#surge-support-pick","5");
  await cleared();
  await p.selectOption("#surge-support-pick","7");
  await submit();
  assert.match(await trace.innerText(),/Valve closure in 50 ms.*200 ms requested.*3% damping.*N5, N7/);
  assert.match(await trace.innerText(),/470 steps.*Last sample 200.3094 ms.*8 of 8/);
  assert.match(await trace.innerText(),/Hydraulic checks failed.*Column separation.*Review retained modes/);
  if (process.env.RUN_SHOTS) {
    await trace.evaluate(el=>el.scrollIntoView({block:"center"}));
    await trace.screenshot({path:join(process.env.RUN_SHOTS,"transient-record.png")});
  }
  const before=await record();
  assert.notEqual(before.run_id,first.run_id);
  assert.equal(before.network_sha256,first.network_sha256);
  assert.deepEqual(before.requested_supports,[5,7]);
  assert.deepEqual(before.settings.event,{kind:"valveClosure",edgeId:11,closureTimeS:.05,startTimeS:0,exponent:1});
  assert.deepEqual(before.settings.options.historyNodes,[13,5,7]);
  assert.equal(before.settings.stress.damping,.03);
  assert.equal(before.resolved.lastSampleS,before.resolved.timeStepS*470);
  assert.equal(before.resolved.durationS,.2);
  assert.equal(before.timeline_samples,471);
  const basis=before.resolved.modalDiagnostics;
  assert.equal(basis.nullModeCount,0);
  assert.equal(typeof basis.finiteSpectrumReported,"boolean");
  assert.ok(Array.isArray(basis.solver));
  assert.match(await trace.innerText(),/Modal basis/);
  for(const diagnostic of basis.solver)
    assert.ok((await trace.innerText()).includes(diagnostic.code));
  assert.deepEqual(await record(),before);
  await p.click("#surge-add-device");
  await cleared();
  await p.selectOption(".surge-device select","13");
  for(const [i,v] of [[2,"1"],[3,"10000"],[4,"2.5"]]) await p.locator(".surge-device input").nth(i).fill(v);
  await fill("damping",4);
  await fill("tc",.06);
  await submit();
  const changed=await record();
  assert.notEqual(changed.run_id,before.run_id);
  assert.equal(changed.settings.event.closureTimeS,.06);
  assert.equal(changed.settings.stress.damping,.04);
  assert.deepEqual(changed.settings.stress.dampers,[{axis:[1,0,1],deadbandMS:.0025,nodeId:13,dampingNsM:10000}]);
  const dir=await mkdtemp(join(tmpdir(),"transient-record-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,"run.json"),JSON.stringify(changed));
  for(const [name,button] of [["timeline","Export timeline CSV"],["support","Export reaction differences CSV"],
    ["damper","Export damper loads CSV"]]) await writeFile(join(dir,name),await file(button));
  const checker=fileURLToPath(new URL("../../experimental/transient-review/check_loads.py",import.meta.url));
  for(const args of [[],["--timeline","timeline"]]){
    const result=spawnSync("python3",["-B",checker,"--expect-run","run.json","support","damper",...args],{cwd:dir,encoding:"utf8"});
    assert.equal(result.status,1,result.stderr+result.stdout);
    assert.equal(JSON.parse(result.stdout).expected_run_matched,true);
  }
  await p.click(".surge-device button");
  await cleared();
  await submit();
  await p.uncheck("#surge-record-reactions");
  await cleared();
  await submit();
  await fill("modes",12);
  await cleared();
  // Submit and invalidate in the same task, before either promise can render.
  await p.locator(".surge-form").evaluate(form=>{
    form.requestSubmit();
    form.querySelector("#surge-damping").dispatchEvent(new Event("input",{bubbles:true}));
  });
  await p.waitForFunction(()=>!document.querySelector(".surge-results").textContent);
  await cleared();
  await submit();
  assert.equal((await record()).settings.stress.modes,12);
  await p.selectOption("#surge-event","pump:4");
  await cleared();
  await fill("wr2",1.2);
  await submit();
  const trip=await record();
  assert.deepEqual(trip.settings.event,{kind:"pumpTrip",edgeId:4,inertia:{inertiaKgM2:1.2,speedRpm:1480}});
  assert.match(await trace.innerText(),/Pump trip at 1480 rpm/);
});
