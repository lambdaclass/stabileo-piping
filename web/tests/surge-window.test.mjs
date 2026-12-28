// This public example uses simple unquoted OPE1 CSV fields.
import test from "node:test";
import assert from "node:assert/strict";
import { open, download } from "./workbench.mjs";

function rows(csv) {
  const [header,...body] = csv.trim().split(/\r?\n/);
  const keys = header.split(",");
  return body.map(line=>{
    const cells=line.split(",");
    assert.equal(cells.length,keys.length);
    return Object.fromEntries(keys.map((key,i)=>[key,cells[i]]));
  });
}

test("support midpoints and structural endpoints keep distinct time windows and full exports",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1490,height:1250});
  await p.locator("#btn-open-surge").evaluate(b=>b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event","pump:4");
  await p.uncheck("#surge-wave");
  await p.check("#surge-history");
  await p.check("#surge-record-reactions");
  for(const [key,value] of Object.entries({wr2:1,rpm:1480,dlf:0,modes:2,reaches:4,probes:"5,7,13",points:100}))
    await p.fill("#surge-"+key,String(value));

  const support=p.locator(".surge-support"), motion=p.locator(".surge-timeline");
  const loads=support.getByLabel("Support load sample"), steps=motion.getByLabel("Shared history cursor");
  const file=name=>download(p,()=>p.getByRole("button",{name,exact:true}).click());
  const runIds=new Set();
  async function notice(area,selector,expected) {
    const visible=area.locator(selector+":visible");
    assert.equal((await visible.count())>0,expected,selector+" for "+await p.inputValue("#surge-duration"));
    if(expected) assert.match(await visible.first().innerText(),/\S/);
  }

  async function solve(duration, inside, pastEnd) {
    await p.fill("#surge-duration",String(duration));
    assert.equal(await p.locator(".surge-support,.surge-timeline,.surge-trace").count(),0);
    await p.click(".surge-form button[type=submit]");
    await support.waitFor();
    const run=JSON.parse(await file("Export run record JSON"));
    assert.ok(!runIds.has(run.run_id));
    runIds.add(run.run_id);
    const grid=run.resolved;
    assert.equal(grid.durationS,duration);
    await support.getByLabel("Recorded support").selectOption("5");
    await support.getByLabel("Load direction").selectOption("onStructure");
    const forces=rows(await file("Export support history CSV"));
    const timeline=rows(await file("Export timeline CSV"));
    assert.equal(timeline.length,grid.steps+1);
    assert.equal(forces.length,grid.steps);
    assert.equal(run.support_histories.find(h=>h.node_id===5).rows,forces.length);
    assert.ok([...forces,...timeline].every(row=>row.run_id===run.run_id));
    const clock=timeline.map(row=>Number(row.time_s));
    assert.equal(clock.at(-1),grid.lastSampleS);
    assert.equal(clock.at(-1)>duration,pastEnd);
    const midpoints=clock.slice(1).map((right,i)=>(clock[i]+right)/2);
    assert.deepEqual(forces.map(row=>Number(row.time_s)),midpoints);
    assert.ok(forces.every(row=>row.clock==="midpoint" && row.node_id==="5" && row.load_side==="onStructure"));
    assert.equal(midpoints.filter(time=>time<=duration).length,inside);
    assert.deepEqual(grid.sampleWindow,{
      timelineSamples:clock.filter(t=>t<=duration).length,supportMidpoints:inside,lastMidpointS:midpoints.at(-1)
    });
    const pastMidpoint=midpoints.at(-1)>duration;
    await notice(support,".ss-window",pastMidpoint);
    await notice(motion,".st-window",pastEnd);
    if (grid.steps===1) await notice(support,".ss-outside",pastMidpoint);
    await loads.press("End");
    await steps.press("End");
    await notice(support,".ss-outside",pastMidpoint);
    await notice(motion,".st-outside",pastEnd);
    if (process.env.SURGE_SHOTS && (duration===.001 || !inside)) {
      await support.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      await support.screenshot({path:process.env.SURGE_SHOTS+(inside?"/window.png":"/no-samples.png")});
    }
    const current=rows(await file("Export current row"));
    assert.equal(current.length,1);
    assert.deepEqual({...current[0],export_rows:String(grid.steps)},forces.at(-1));
    const jump=support.getByRole("button",{name:"Last in window"});
    assert.equal(await jump.count(),Number(pastMidpoint && inside>0));
    if (!inside) assert.match(await support.locator(".ss-window").innerText(),/No reaction sample/);
    if(pastMidpoint && inside) {
      await jump.click();
      assert.equal(Number(await loads.inputValue()),inside-1);
      await notice(support,".ss-outside",false);
      await loads.press("End");
    }
    if(grid.steps>1) {
      await loads.press("ArrowLeft");
      await notice(support,".ss-outside",false);
      await notice(support,".ss-window",pastMidpoint);
      await notice(motion,".st-outside",pastEnd);
      await support.getByRole("button",{name:/Peak \|F\|/}).click();
      assert.equal(Number(await loads.inputValue()),forces.length-1);
      await notice(support,".ss-outside",pastMidpoint);
    }
    await steps.press("ArrowLeft");
    await notice(motion,".st-outside",false);
    await notice(motion,".st-window",pastEnd);
    await notice(support,".ss-outside",pastMidpoint);
    return {lastMidpoint:midpoints.at(-1),lastBoundary:clock.at(-1),
      hash:run.support_histories.find(h=>h.node_id===5).on_pipe_sha256,
      amplitudes:forces.map(r=>Math.hypot(Number(r.fx_kn),Number(r.fy_kn),Number(r.fz_kn)))};
  }

  const one=await solve(.001,2,true);
  assert.equal(one.amplitudes.length,3);
  assert.ok(one.amplitudes[2]>one.amplitudes[1] && one.amplitudes[1]>one.amplitudes[0]);
  // The same three complete intervals must keep identical reactions, even when
  // the last midpoint is now within the duration. Equality is inside the window.
  assert.deepEqual(await solve(.0011,3,true),one);
  assert.deepEqual(await solve(one.lastMidpoint,3,true),one);
  assert.deepEqual(await solve(one.lastBoundary,3,false),one);
  // No sampled reaction inside the requested interval. The single solver sample
  // is still exportable and must carry the warning even at the initial cursor.
  const short=await solve(.0001,0,true);
  assert.equal(short.amplitudes.length,1);
  assert.ok(short.amplitudes[0]>0);
});
