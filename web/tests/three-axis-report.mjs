// Optional end-to-end check. Supply the log from the 12-run release sweep.
import { chromium } from "playwright";
import { readSweep,report } from "../../experimental/transient-review/three-axis-report.mjs";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const text=readFileSync(process.argv[2],"utf8");
const rows=text.split(/\r?\n/).filter(x=>x.startsWith("{"));
const extended=process.argv[3]==="--long";
if(process.argv.length>4) assert(extended && process.argv[4]==="--sampling" &&
  (process.argv.length===6 || (process.argv.length===8 && process.argv[6]==="--step-control")));
const control=process.argv[5]===undefined?undefined:JSON.parse(readFileSync(process.argv[5],"utf8"));
const step=process.argv[7]===undefined?undefined:JSON.parse(readFileSync(process.argv[7],"utf8"));
const read=input=>readSweep(input,extended,control,step);
const sweep=read(text);
const windows=process.env.N8_WINDOWS ? JSON.parse(readFileSync(process.env.N8_WINDOWS,"utf8")) : null;
if(windows) assert(step && windows.format==="pulse-n8-windows/1" && windows.side==="onPipe" && windows.verdict===null);
assert.throws(()=>readSweep(text,!extended));
assert.equal(sweep.reference.endS.length,extended?960:256);
assert.throws(()=>read(rows.slice(1).join("\n")),/12 trace/);
assert.throws(()=>read([rows[1],...rows.slice(1)].join("\n")),/Duplicate combination/);
function damage(change){
  const bad=JSON.parse(rows[0]);
  change(bad);
  assert.throws(()=>read([JSON.stringify(bad),...rows.slice(1)].join("\n")));
}
damage(r=>r.midpointS[77]=r.endS[77]);
damage(r=>r.metrics[1].samples.pop());
damage(r=>r.metrics[3].samples.forEach(x=>x[0]*=-1));
damage(r=>r.metrics[2].quantity=r.metrics[0].quantity);
damage(r=>r.metrics[1].samples[0][0]=null);

if(control) {
  assert.throws(()=>readSweep(text,false,control),/requires --long/);
  const corrupt=edit=>{
    const bad=structuredClone(control);
    edit(bad,bad.channels.N8_forceKn,bad.channels.N8_forceKn.byModes["32"]);
    assert.throws(()=>readSweep(text,true,bad));
  };
  corrupt(d=>d.verdict=true);
  corrupt(d=>d.subdivision=9);
  corrupt(d=>d.supportCheck["32"]="invalid");
  corrupt(d=>delete d.channels.N1_momentKnm);
  corrupt((d,c)=>c.endpointMeans.pop());
  corrupt((d,c)=>c.endpointMeans[0][2]=null);
  corrupt((d,c)=>c.endpointMeans[68][1]=1);
  corrupt((d,c)=>c.ccxMeanMinusMidpoint.computed[0]*=-1);
  corrupt((d,c,r)=>r.midpoint.timeS+=.00125);
  corrupt((d,c,r)=>r.endpointMean.referencePeak*=2);
  corrupt((d,c,r)=>r.endpointMean.computed[1]*=-1);
  corrupt((d,c,r)=>r.changePoints=0);
  const damaged=rows.map(line=>{
    const r=JSON.parse(line);
    if(r.subdivision===1 && r.modes===32) r.metrics.find(m=>m.quantity==="N8_forceKn").maxDifference=0;
    return JSON.stringify(r);
  });
  assert.throws(()=>read(damaged.join("\n")),/Sampling metric mismatch/);
}
if(step) {
  assert.throws(()=>readSweep(text,true,undefined,step),/requires --long --sampling/);
  const corrupt=edit=>{
    const bad=structuredClone(step);
    const channel=bad.channels.N8_forceKn, run=channel.byModes["32"];
    edit(bad,channel,run,run.atOriginalWorst);
    assert.throws(()=>readSweep(text,true,control,bad));
  };
  corrupt(s=>s.verdict=true);
  corrupt(s=>s.subdivision=9);
  corrupt(s=>s.side="onStructure");
  corrupt(s=>s.referenceStepS=s.largerStepS);
  corrupt(s=>s.supportCheck["80"]="invalid");
  corrupt(s=>delete s.channels.N1_momentKnm);
  corrupt((s,c)=>c.unit="N");
  corrupt((s,c)=>c.largerMeans.pop());
  corrupt((s,c)=>c.largerMeans[0][0]=null);
  corrupt((s,c)=>c.largerMeans[0][0]+=1e-6);
  corrupt((s,c)=>c.largerMinusFineMean.referencePeak*=2);
  corrupt((s,c,r)=>r.vsMidpoint.timeS+=.00125);
  corrupt((s,c,r)=>r.vsLargerMean.maxDifference=0);
  corrupt((s,c,r)=>r.vsFineMean.computed[0]*=-1);
  corrupt((s,c,r)=>r.impulses.vsLargerMean.endS+=.00125);
  corrupt((s,c,r,a)=>a.timeS+=.00125);
  corrupt((s,c,r,a)=>a.largerMean[0]*=-1);
  corrupt((s,c,r,a)=>a.ccxStep.vector[1]*=-1);
  corrupt((s,c,r,a)=>a.sampling.projectedPoints=null);
  corrupt((s,c,r,a)=>{a.ccxStep.projectedPoints+=.1; a.remaining.projectedPoints-=.1;});
  for(const [name,ch] of Object.entries(step.channels)) for(const [n,row] of Object.entries(ch.byModes)) {
    const points=sweep.sampling[name].runs[n].points;
    assert(Math.abs(points.reduce((a,b)=>a+b,0)-row.vsMidpoint.pctOfMidpointPeak)<1e-12);
  }
}
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1160,height:1000},offline:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const first=JSON.parse(rows[0]);
  first.warnings.push("</script><script>document.title='Error'</script>");
  await page.setContent(report([JSON.stringify(first),...rows.slice(1)].join("\n"),extended,control,step));
  assert.equal(await page.title(),"Three-axis pulse · DN 100");
  const capture=async name=>{
    if(process.env.XYZ_SHOTS){
      await page.mouse.move(0,0);
      await page.screenshot({path:process.env.XYZ_SHOTS+"/"+name+".png",fullPage:true});
    }
  };
  const selected = sweep.cases["32/1"].series.N8_forceKn;
  const pos = selected.worst;
  const selectedTime = (1000*sweep.reference.midpointS[pos]).toFixed(3)+" ms";
  assert.equal(await page.locator("#largest").innerText(), (100*selected.relative).toFixed(2)+"%");
  assert.equal(await page.locator("#ca").innerText(),(1000*sweep.reference.series.N8_forceKn[pos][0]).toFixed(3)+" N");
  assert.equal(await page.locator("#st").innerText(),(1000*selected.samples[pos][0]).toFixed(3)+" N");
  assert.equal(await page.locator("#instant").innerText(),selectedTime);
  if(control) {
    assert.equal(await page.locator("#chart polyline.mean").count(),1);
    assert.match(await page.locator("#check").innerText(),/review/);
    assert.match(await page.locator("#vectors").innerText(),/CCX mean .*Piping − mean/);
    const mean=1000*control.channels.N8_forceKn.endpointMeans[pos][0];
    assert.equal(await page.innerText("#mean"),mean.toFixed(3)+" N");
    assert.equal(await page.innerText("#meanDelta"),(1000*selected.samples[pos][0]-mean).toFixed(3)+" N");
    assert.equal(await page.innerText("#shift"),(mean-1000*sweep.reference.series.N8_forceKn[pos][0]).toFixed(3)+" N");
  } else assert.equal(await page.locator("#sampling").count(),0);
  if(!step) assert.equal(await page.locator("#stepControl").count(),0);
  await capture("n8");
  await page.locator("#index").focus();
  await page.keyboard.press("End");
  assert.equal(await page.locator("#instant").innerText(),extended?"1199.375 ms":"319.375 ms");
  if(step) {
    assert((await page.innerText("#originalTime")).endsWith(selectedTime));
    await page.click("#jumpOriginal");
    assert.equal(await page.innerText("#instant"),selectedTime);
  }
  await page.click("#peak");
  assert.equal(await page.locator("#instant").innerText(),selectedTime);
  await page.locator("#matrix button").last().click();
  assert.equal(await page.inputValue("#modes"),"80");
  assert.equal(await page.inputValue("#sub"),"25");
  assert.equal(await page.locator("#check").innerText(),"Internal support check · "+sweep.cases["80/25"].check);
  await page.selectOption("#series","N1_momentKnm");
  await page.selectOption("#axis","1");
  await page.click("#reference");
  assert.equal(await page.locator("#instant").innerText(),extended?"665.625 ms":"184.375 ms");
  if (extended) assert.match(await page.locator("#vectors").innerText(),/CalculiX 209\.099 N·m/);
  await capture("moment-n1");
  const momentTime=await page.inputValue("#index");
  await page.selectOption("#axis","0");
  assert.equal(await page.inputValue("#index"),momentTime);
  await page.selectOption("#series","N4_forceKn");
  await page.selectOption("#axis","2");
  await capture("n4");
  await page.selectOption("#series","N4_translationM");
  await page.locator("#index").focus();
  await page.keyboard.press("Home");
  assert.equal(await page.locator("#instant").innerText(),"1.250 ms");
  assert.match(await page.locator("#ca").innerText(),/µm/);
  for (const [key,r] of Object.entries(sweep.cases)) {
    const [m,s]=key.split("/");
    await page.selectOption("#modes",m);
    await page.selectOption("#sub",s);
    for(const [name,data] of Object.entries(r.series)){
      await page.selectOption("#series",name);
      assert.equal(await page.locator("#largest").innerText(),(100*data.relative).toFixed(2)+"%");
      const clock=name.endsWith("translationM")?sweep.reference.endS:sweep.reference.midpointS;
      assert.equal(await page.locator("#instant").innerText(),(1000*clock[data.worst]).toFixed(3)+" ms");
      if(control) {
        const channel=s==="1" && control.channels[name];
        assert.equal(await page.isVisible("#sampling"),!!channel);
        assert.equal(await page.locator("#chart polyline.mean").count(),channel?1:0);
        if(channel) {
          const run=channel.byModes[m];
          const summary=await page.innerText("#comparison");
          for(const number of [run.midpoint.pctOfMidpointPeak,run.endpointMean.pctOfMidpointPeak,run.changePoints])
            assert(summary.includes(number.toFixed(5)));
          for(const [id,metric] of [["meanWorst",run.endpointMean],["shiftWorst",channel.ccxMeanMinusMidpoint]]) {
            await page.locator("#"+id).evaluate(el=>el.click());
            assert.equal(await page.innerText("#instant"),(1000*metric.timeS).toFixed(3)+" ms");
            const i=clock.indexOf(metric.timeS);
            const expected=1000*channel.endpointMeans[i][2];
            const units=name.endsWith("forceKn")?" N":" N·m";
            assert.equal(await page.innerText("#mean"),(Math.abs(expected)<.001 && expected!==0 ?
              expected.toExponential(2):expected.toFixed(3))+units);
          }
        }
      }
      if(step) {
        const n8=name==="N8_forceKn" && s==="1";
        assert.equal(await page.isVisible("#phases"),n8);
        const phaseRows=page.locator("#phaseRows tr");
        assert.equal(await phaseRows.count(),n8?2:0);
        if(n8) {
          const display=sweep.sampling[name].runs[m].windows;
          const ref=sweep.reference.series[name];
          for(const [j,key] of ["forced","free"].entries()) {
            const start=j?176:0, end=j?960:176;
            const differences=data.samples.slice(start,end).map((v,i)=>v.map((x,k)=>x-ref[start+i][k]));
            const lengths=differences.map(v=>Math.hypot(...v));
            const worst=lengths.indexOf(Math.max(...lengths));
            const tr=phaseRows.nth(j);
            const h=display[j];
            assert.equal(h.i,start+worst);
            const values=await tr.locator("td").allTextContents();
            const fixed=x=>x.toFixed(3);
            assert.equal(values[1],fixed(clock[h.i]*1000)+" ms");
            const x=differences[worst][0]*1000;
            const impulse=differences.reduce((sum,v)=>sum+v[0]*1.25,0);
            assert.deepEqual(values.slice(2),[
              fixed(1000*lengths[worst])+" N",(x>0?"+":"")+fixed(x)+" N",
              fixed(1000*Math.hypot(...differences[worst].slice(1)))+" N",
              fixed(1000*Math.sqrt(lengths.reduce((sum,z)=>sum+z*z,0)/lengths.length))+" N",
              (impulse>0?"+":"")+fixed(impulse)+" N·s"
            ]);
            if(windows) {
              const run=windows.byModes[m], w=run[key];
              assert.equal(clock[h.i],w.timeS);
              for(const [value,expected] of [[h.peak,w.worstN],[h.x,w.atWorstN.difference[0]],
                [h.yz,w.transverseAtWorstN],[h.rms,w.rmsN],
                [h.impulse,run[j?"freeOnlyNs":"throughUnloadNs"].difference[0]]])
                assert.equal(value.toFixed(9),expected.toFixed(9));
            }
            await tr.locator("button").click();
            assert.equal(await page.innerText("#instant"),values[1]);
          }
        }
        const channel=s==="1" && step.channels[name];
        assert.equal(await page.isVisible("#stepControl"),!!channel);
        if(channel) {
          const at=channel.byModes[m].atOriginalWorst;
          const time=(at.timeS*1000).toFixed(3)+" ms";
          assert((await page.innerText("#originalTime")).endsWith(m+" modes · "+time));
          assert.equal(await page.innerText("#originalGap"),(100*data.relative).toFixed(5)+"%");
          for(const [id,key] of [["samplePoints","sampling"],["stepPoints","ccxStep"],["remainingPoints","remaining"]]) {
            const v=at[key].projectedPoints;
            assert.equal(await page.innerText("#"+id),(v>0?"+":"")+v.toFixed(5)+" pp");
          }
          await page.locator("#jumpOriginal").evaluate(el=>el.click());
          assert.equal(await page.innerText("#instant"),time);
        } else assert.equal(await page.textContent("#originalTime"),"");
      }
      for (const [id,series] of [["reference",sweep.reference.series[name]],["engine",data.samples]]) {
        const norms=series.map(v=>Math.hypot(...v));
        const expected=norms.indexOf(Math.max(...norms));
        await page.locator("#"+id).evaluate(el=>el.click());
        assert.equal(+(await page.inputValue("#index")),expected);
        assert.equal(await page.locator("#instant").innerText(),(1000*clock[expected]).toFixed(3)+" ms");
      }
    }
  }
  if(control) console.log("20 paired comparisons, sampling exclusions and endpoint readings checked");
  assert.deepEqual(errors,[]);
  console.log("12 runs, 108 trace selections, 2 clocks, keyboard, offline and damaged inputs checked");
} finally {
  await browser.close();
}
