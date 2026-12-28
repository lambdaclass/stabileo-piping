// Local diagnostic for the public pulse fixture. The generated page needs no server.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const root = new URL("../../crates/piping-stress/tests/data/calculix/pulse/",import.meta.url);

const modes = [12,32,64,80], subdivisions = [1,9,25];
const maxIndex = a => a.reduce((best,x,i) => x > a[best] ? i : best,0);

// Python, Rust and JS compute the vector norm with slightly different rounding.
function checkNorm(value,expected) {
  assert(Number.isFinite(value) && Number.isFinite(expected)
    && Math.abs(value-expected)<=16*Number.EPSILON*Math.abs(expected),"Sampling metric mismatch");
}

// Same compensated sum as step_control.py. Cross-check the cumulative
// histories in the JSON too, but never use impulses as projection data.
function impulses(samples,dt,final) {
  const sum=[0,0,0], correction=[0,0,0];
  const result=samples.map(row=>row.map((v,k)=>{
    const increment=dt*v-correction[k], next=sum[k]+increment;
    correction[k]=(next-sum[k])-increment;
    return sum[k]=next;
  }));
  assert.deepEqual(final,sum,"Signed impulse differs");
  return result;
}

const subtract=(a,b)=>a.map((v,k)=>v-b[k]);
function checkImpulseGap(actual,ref,clock,metric) {
  const gaps=actual.map((v,i)=>Math.hypot(...subtract(v,ref[i])));
  const j=maxIndex(gaps);
  assert.equal(metric.endS,clock[j],"Wrong impulse clock");
  checkNorm(metric.maxNorm,gaps[j]);
  assert.deepEqual(metric.vector,subtract(actual[j],ref[j]));
  assert.deepEqual(metric.final,subtract(actual.at(-1),ref.at(-1)));
}

// step_control.py uses math.fsum on the three rounded products. Keep
// Neumaier's correction even when a later term cancels the running sum.
function dot3(a,b) {
  let sum=0, correction=0;
  for(let k=0;k<3;k++) {
    const term=a[k]*b[k], next=sum+term;
    correction+=Math.abs(sum)>=Math.abs(term)?(sum-next)+term:(term-next)+sum;
    sum=next;
  }
  return sum+correction;
}

export function projections(at,timeS,p,m,a,b,peak) {
  assert.equal(at.timeS,timeS,"Wrong original maximum time");
  assert.deepEqual(at.piping,p);
  assert.deepEqual(at.midpoint,m);
  assert.deepEqual(at.fineMean,a);
  assert.deepEqual(at.largerMean,b);
  const original=subtract(p,m), length=Math.hypot(...original);
  assert.deepEqual(at.original,original);
  function point(key,left,right) {
    const v=subtract(left,right);
    assert.deepEqual(at[key].vector,v);
    if(!length) {
      assert.equal(at[key].projectedPoints,null);
      return null;
    }
    const value=100*dot3(v,original)/length/peak;
    checkNorm(at[key].projectedPoints,value);
    return value;
  }
  // At this one sample P−M = (A−M) + (B−A) + (P−B). Project all
  // three terms along P−M, with the instantaneous peak as common scale.
  return [point("sampling",a,m),point("ccxStep",b,a),point("remaining",p,b)];
}

// The last XYZ pulse ends on an interval boundary. Split there and
// integrate the signed X reaction only over the intervals in each phase.
function n8Windows(reference,p,pipeImpulse,midImpulse) {
  const cut=reference.endS.indexOf(.220)+1;
  assert.equal(cut,176);
  const m=reference.series.N8_forceKn;
  const gap=p.map((v,i)=>subtract(v,m[i]));
  const norms=gap.map(v=>Math.hypot(...v));
  const phase=(lo,hi)=>{
    const part=norms.slice(lo,hi), i=lo+maxIndex(part);
    const increment=series=>series[hi-1][0]-(lo?series[lo-1][0]:0);
    return {i,peak:1000*norms[i],x:1000*gap[i][0],yz:1000*Math.hypot(gap[i][1],gap[i][2]),
      rms:1000*Math.hypot(...part)/Math.sqrt(part.length),
      impulse:1000*(increment(pipeImpulse)-increment(midImpulse))};
  };
  return [phase(0,cut),phase(cut,p.length)];
}

function checkSampling(input,reference,cases,step) {
  const clock=reference.midpointS;
  const names=Object.keys(reference.series).filter(k=>!k.endsWith("translationM"));
  assert(input?.format==="pulse-sampling/1" && input.verdict===null && input.subdivision===1
    && input.stepS===.00125 && input.samples===960 && clock.length===960,"Expected the long ÷1 control");
  assert.deepEqual(Object.keys(input.channels).sort(),names.sort());
  assert.deepEqual(input.supportCheck,Object.fromEntries(modes.map(n=>[n,cases[n+"/1"].check])));
  if(step!==undefined) {
    assert(step?.format==="pulse-step-control/1" && step.side==="onPipe" && step.verdict===null
      && step.samples===clock.length && step.subdivision===1 && step.stepS===input.stepS
      && step.referenceStepS===input.stepS/2 && step.largerStepS===input.stepS,"Wrong step control");
    assert.deepEqual(step.supportCheck,input.supportCheck);
    assert.deepEqual(Object.keys(step.channels).sort(),names);
  }
  return Object.fromEntries(names.map(name=>{
    const {endpointMeans:means,ccxMeanMinusMidpoint,byModes}=input.channels[name];
    const mid=reference.series[name];
    const valid=rows=>Array.isArray(rows) && rows.length===clock.length &&
      rows.every(v=>Array.isArray(v) && v.length===3 && v.every(Number.isFinite));
    assert(valid(means),"Invalid endpoint means");
    assert.deepEqual(Object.keys(byModes).sort(),modes.map(String));
    const peak=v=>Math.max(...v.map(x=>Math.hypot(...x)));
    const base=peak(mid);
    function compare(actual,ref,m) {
      const delta=actual.map((v,i)=>Math.hypot(...v.map((x,k)=>x-ref[i][k])));
      const worst=maxIndex(delta), norm=peak(ref);
      assert.equal(m.timeS,clock[worst],"Sampling clock mismatch");
      assert.deepEqual(m.reference,ref[worst]);
      assert.deepEqual(m.computed,actual[worst]);
      checkNorm(m.maxDifference,delta[worst]);
      checkNorm(m.referencePeak,norm);
      checkNorm(m.pctOfMidpointPeak,100*delta[worst]/base);
      checkNorm(m.pctOfOwnReferencePeak,100*delta[worst]/norm);
      return {worst,relative:delta[worst]/base};
    }
    const shift=compare(means,mid,ccxMeanMinusMidpoint);
    const channel=step?.channels[name];
    let midImpulse,fineImpulse,largeImpulse;
    if(step) {
      assert(channel && valid(channel.largerMeans),"Invalid larger-step means");
      assert.equal(channel.unit,name.endsWith("forceKn")?"kN":"kN m");
      assert.equal(channel.impulseUnit,channel.unit+" s");
      checkNorm(channel.midpointPeak,base);
      assert.deepEqual(channel.fineMeanMinusMidpoint,ccxMeanMinusMidpoint);
      assert.deepEqual(Object.keys(channel.byModes).sort(),modes.map(String));
      compare(channel.largerMeans,means,channel.largerMinusFineMean);
      const f=channel.impulses;
      midImpulse=impulses(mid,step.stepS,f.midpointFinal);
      fineImpulse=impulses(means,step.stepS,f.fineMeanFinal);
      largeImpulse=impulses(channel.largerMeans,step.stepS,f.largerMeanFinal);
      checkImpulseGap(fineImpulse,midImpulse,reference.endS,f.fineMeanMinusMidpoint);
      checkImpulseGap(largeImpulse,fineImpulse,reference.endS,f.largerMinusFineMean);
    }
    const runs={};
    for(const n of modes) {
      const row=cases[n+"/1"];
      assert.equal(row.retained,n);
      const values=row.series[name].samples;
      const {midpoint,endpointMean,changePoints}=byModes[n];
      compare(values,mid,midpoint);
      runs[n]=compare(values,means,endpointMean);
      assert.equal(changePoints,endpointMean.pctOfMidpointPeak-midpoint.pctOfMidpointPeak);
      if(channel) {
        const r=channel.byModes[n], i=row.series[name].worst;
        assert.deepEqual(r.vsMidpoint,midpoint);
        assert.deepEqual(r.vsFineMean,endpointMean);
        assert.equal(r.samplingChangePoints,changePoints);
        compare(values,channel.largerMeans,r.vsLargerMean);
        assert.equal(r.stepChangePoints,r.vsLargerMean.pctOfMidpointPeak-endpointMean.pctOfMidpointPeak);
        const pipe=impulses(values,step.stepS,r.impulses.pipingFinal);
        if(name==="N8_forceKn") runs[n].windows=n8Windows(reference,values,pipe,midImpulse);
        checkImpulseGap(pipe,fineImpulse,reference.endS,r.impulses.vsFineMean);
        checkImpulseGap(pipe,largeImpulse,reference.endS,r.impulses.vsLargerMean);
        runs[n].points=projections(r.atOriginalWorst,clock[i],values[i],mid[i],means[i],channel.largerMeans[i],base);
      }
    }
    return [name,{means,shift,runs}];
  }));
}

// Re-read each signed channel, recompute simultaneous differences and keep
// the earliest maximum. Neither a reported percentage nor a mode count
// establishes agreement with the solid model.
export function readSweep(text, extended=false, control, step) {
  if(step!==undefined) assert(extended && control,"Step control requires --long --sampling");
  if(control!==undefined) assert(extended,"Sampling requires --long");
  const reference = JSON.parse(readFileSync(new URL(extended?"three-axis-long.json":"three-axis.json",root)));
  const names = Object.keys(reference.series);
  const lines = text.split(/\r?\n/).filter(x=>x.startsWith("{"));
  assert.equal(lines.length,modes.length*subdivisions.length,"Need all 12 trace rows");
  const cases = {};
  for(const line of lines) {
    const r = JSON.parse(line);
    assert.equal(r.format,extended?"piping-three-axis-long/1":"piping-three-axis/1");
    assert.equal(r.verdict,null);
    assert(modes.includes(r.modes) && subdivisions.includes(r.subdivision));
    const key = r.modes+"/"+r.subdivision;
    assert(!Object.hasOwn(cases,key),"Duplicate combination "+key);
    assert.deepEqual(r.endS,reference.endS,"Wrong translation clock");
    assert.deepEqual(r.midpointS,reference.midpointS,"Wrong support clock");
    assert.deepEqual(r.metrics.map(m=>m.quantity).sort(),[...names].sort());
    assert(Number.isInteger(r.retained) && r.retained>0 && r.retained<=r.modes);
    assert(["review","withinThreshold","notCompared"].includes(r.supportCheck));
    assert(["x","y","z","target"].every(k=>Number.isFinite(r.modalMass[k]) && r.modalMass[k]>=0));
    assert(Array.isArray(r.warnings) && r.warnings.every(w=>typeof w==="string"));
    assert(Array.isArray(r.stressIssues) && r.stressIssues.every(w=>typeof w==="string"));
    assert.equal(r.stressVerified,r.stressIssues.length===0);
    const series = {};
    for(const m of r.metrics) {
      const ccx = reference.series[m.quantity];
      const clock = m.quantity.endsWith("translationM") ? r.endS : r.midpointS;
      assert.equal(m.samples.length,clock.length);
      const diff = m.samples.map((v,i)=>{
        assert(Array.isArray(v) && v.length===3 && v.every(Number.isFinite));
        return Math.hypot(...v.map((x,k)=>x-ccx[i][k]));
      });
      const worst = maxIndex(diff);
      const peak = Math.max(...ccx.map(v=>Math.hypot(...v)));
      if(control!==undefined && r.subdivision===1 && clock===r.midpointS) {
        checkNorm(m.maxDifference,diff[worst]);
        checkNorm(m.referencePeak,peak);
        checkNorm(m.relativeToReferencePeak,diff[worst]/peak);
        checkNorm(m.computedPeak,Math.max(...m.samples.map(v=>Math.hypot(...v))));
      }
      assert.equal(m.timeS,clock[worst],"Peak clock mismatch");
      assert.deepEqual(m.reference,ccx[worst]);
      assert.deepEqual(m.computed,m.samples[worst]);
      for(let k=0;k<3;k++) {
        const product = ccx.reduce((s,v,i)=>s+v[k]*m.samples[i][k],0);
        assert.equal(product,m.signedProducts[k],"Signed products differ");
        assert(product>0 && Number.isFinite(product));
      }
      series[m.quantity] = {samples:m.samples,worst,
        ccxPeak:maxIndex(ccx.map(v=>Math.hypot(...v))),
        enginePeak:maxIndex(m.samples.map(v=>Math.hypot(...v))),
        relative:diff[worst]/peak};
    }
    cases[key] = {series,retained:r.retained,check:r.supportCheck,mass:r.modalMass,
      warnings:r.warnings,issues:r.stressIssues};
  }
  const sweep={reference,cases,modes,subdivisions};
  if(control!==undefined) sweep.sampling=checkSampling(control,reference,cases,step);
  return sweep;
}

function show({reference,cases,modes,subdivisions,sampling}) {
  const $ = id=>document.getElementById(id);
  const fmt = n=>Math.abs(n)>0 && Math.abs(n)<.001 ? n.toExponential(2) : n.toFixed(3);
  const percent = x=>(x*100).toFixed(2)+"%";
  const describe = name=>{
    const [node,quantity]=name.split("_");
    return node+" · "+({forceKn:"Force",momentKnm:"Moment",translationM:"Translation"})[quantity];
  };
  for(const name of Object.keys(reference.series)) $("series").add(new Option(describe(name),name));
  for(const n of modes) $("modes").add(new Option(n,n));
  for(const s of subdivisions) $("sub").add(new Option((1.25/s).toPrecision(4)+" ms  (÷"+s+")",s));
  $("series").value="N8_forceKn";
  $("modes").value="32";
  const duration=reference.endS.at(-1), count=reference.endS.length;
  $("index").max=count-1;
  $("duration").textContent=Math.round(duration*1000)+" ms";
  $("free").textContent=Math.round(duration*1000-220)+" ms";
  function render(event) {
    const name=$("series").value, axis=Number($("axis").value);
    const motion=name.endsWith("translationM");
    const units=motion?"µm":name.endsWith("forceKn")?"N":"N·m";
    const clock=motion?reference.endS:reference.midpointS;
    const row=cases[$("modes").value+"/"+$("sub").value];
    const data=row.series[name];
    const ccx=reference.series[name];
    const component=v=>v[axis]*(motion?1e6:1e3);
    const a=ccx.map(component), b=data.samples.map(component);
    const extra=$("sub").value==="1" && sampling?.[name];
    const c=extra ? extra.means.map(component) : [];
    if(sampling) {
      $("sampling").hidden=!extra;
      $("caLabel").textContent=extra?"CCX midpoint":"CalculiX 2.24";
      $("deltaLabel").textContent=extra?"Piping − midpoint":"Piping − CalculiX";
      $("reference").textContent=extra?"Midpoint peak |XYZ|":"CalculiX peak |XYZ|";
      $("peak").textContent=extra?"Max |Piping − midpoint|":"Max vector difference";
      if(extra) {
        const run=extra.runs[$("modes").value];
        const pct=x=>(100*x).toFixed(5)+"%";
        $("comparison").textContent="Max |Piping − CCX| · midpoint "+pct(data.relative)
          +" · endpoint mean "+pct(run.relative)+" · change "+(100*(run.relative-data.relative)).toFixed(5)
          +" pp · Max |mean − midpoint| "+pct(extra.shift.relative)+". All use the CCX midpoint peak.";
        $("meanWorst").onclick=()=>locate(run.worst);
        $("shiftWorst").onclick=()=>locate(extra.shift.worst);
      }
    }
    const phases=extra && extra.runs[$("modes").value].windows;
    if($("phases")) {
      $("phases").hidden=!phases;
      $("phaseRows").replaceChildren();
      $("phaseModes").textContent=phases?row.retained+" modes · 1.25 ms":"";
      if(phases) phases.forEach(({i,peak,x,yz,rms,impulse},j)=>{
        const tr=$("phaseRows").insertRow();
        tr.insertCell().textContent=j?"Free · 220–1200 ms":"Loaded · 0–220 ms";
        const go=document.createElement("button");
        go.textContent=fmt(clock[i]*1000)+" ms";
        go.onclick=()=>locate(i);
        tr.insertCell().append(go);
        const signed=value=>(value>0?"+":"")+fmt(value);
        for(const text of [fmt(peak)+" N",signed(x)+" N",fmt(yz)+" N",fmt(rms)+" N",signed(impulse)+" N·s"])
          tr.insertCell().textContent=text;
      });
    }
    const panel=$("stepControl");
    if(panel) {
      const points=extra && extra.runs[$("modes").value].points;
      panel.hidden=!points;
      $("originalTime").textContent=points?describe(name)+" · "+row.retained+" modes · "+fmt(clock[data.worst]*1000)+" ms":"";
      $("originalGap").textContent=points?(100*data.relative).toFixed(5)+"%":"";
      $("jumpOriginal").onclick=points?()=>locate(data.worst):null;
      for(const [i,id] of ["samplePoints","stepPoints","remainingPoints"].entries()) {
        const value=points && points[i];
        $(id).textContent=!points?"":value===null?"Undefined":(value>0?"+":"")+value.toFixed(5)+" pp";
      }
    }
    $("basis").textContent=motion?"Plant translation · step ends":"Support on pipe · interval average vs instantaneous midpoint";
    if(extra) $("basis").textContent="Support on pipe · signed readings at interval centres";
    $("check").textContent="Internal support check · "+row.check;
    $("issue").textContent="Stress issues · "+(row.issues.join(", ")||"none reported");
    $("mass").textContent="Retained "+row.retained+" modes · Mass XYZ "+["x","y","z"].map(k=>percent(row.mass[k])).join(" / ")+" · Target "+percent(row.mass.target);
    $("warnings").textContent=row.warnings.join("\n");
    $("largest").textContent=percent(data.relative);
    $("component").textContent=describe(name)+" "+$("axis").selectedOptions[0].text+" ("+units+")";
    const x=i=>65+873*clock[i]/duration;
    const top=Math.max(...a,...b,...c,0), low=Math.min(...a,...b,...c,0);
    const pad=.075*(top-low), y=v=>24+222*(top+pad-v)/(top-low+2*pad);
    const line=(v,cls)=>'<polyline class="'+cls+'" points="'+v.map((z,i)=>x(i)+','+y(z)).join(" ")+'"/>';
    let grid="";
    for(let j=0;j<=4;j++){
      const v=low+(top-low)*j/4;
      grid+='<path d="M65 '+y(v)+'h873"/><text x="56" y="'+(y(v)+4)+'" text-anchor="end">'+Number(v.toPrecision(4))+'</text>';
    }
    for(let i=0;i<=8;i++) grid+='<text text-anchor="middle" x="'+(65+873*i/8)+'" y="266">' + Math.round(1000*duration*i/8) + '</text>';
    $("chart").innerHTML=grid+'<path class="zero" d="M65 '+y(0)+'h873"/>'+line(a,"ccx")+line(b,"pipe")+(extra?line(c,"mean"):"")+'<g id="cursor"></g>';
    function locate(i){
      const X=x(i);
      $("index").value=i;
      if(phases) phases.forEach((phase,j)=>{
        $("phaseRows").rows[j].setAttribute("aria-current",String(phase.i===i));
      });
      $("cursor").innerHTML='<path d="M'+X+' 12v235" stroke-dasharray="4,3"/>'+
        '<circle cx="'+X+'" cy="'+y(a[i])+'" r="5" fill="#136495"/><circle cx="'+X+'" cy="'+y(b[i])+'" r="4" fill="#c44817"/>';
      if(extra) {
        $("cursor").innerHTML+='<circle cx="'+X+'" cy="'+y(c[i])+'" r="7" fill="none" class="mean"/>';
        $("mean").textContent=fmt(c[i])+" "+units;
        $("meanDelta").textContent=fmt(b[i]-c[i])+" "+units;
        $("shift").textContent=fmt(c[i]-a[i])+" "+units;
      }
      $("instant").textContent=fmt(clock[i]*1000)+" ms";
      $("ca").textContent=fmt(a[i])+" "+units;
      $("st").textContent=fmt(b[i])+" "+units;
      $("delta").textContent=fmt(b[i]-a[i])+" "+units;
      const size=v=>fmt(Math.hypot(...v)*(motion?1e6:1e3))+" "+units;
      const v=data.samples[i], w=ccx[i];
      $("vectors").textContent="Vector norms at cursor · CalculiX "+size(w)+"  ·  Piping "+size(v)
        +"  ·  |Piping − CalculiX| "+size(v.map((a,j)=>a-w[j]));
      if(extra) {
        const u=extra.means[i];
        $("vectors").textContent+="  ·  CCX mean "+size(u)+"  ·  |Piping − mean| "+size(v.map((a,j)=>a-u[j]));
      }
    }
    $("index").oninput=()=>locate(+$("index").value);
    $("peak").onclick=()=>locate(data.worst);
    $("reference").onclick=()=>locate(data.ccxPeak);
    $("engine").onclick=()=>locate(data.enginePeak);
    $("chart").onclick=event=>{
      const pt=new DOMPoint(event.clientX,event.clientY).matrixTransform($("chart").getScreenCTM().inverse());
      locate(Math.min(count-1,Math.max(0,Math.round((pt.x-65)*count/873-(motion?1:.5)))));
    };
    locate(event?.target === $("axis") ? +$("index").value : data.worst);
    $("matrix").replaceChildren(...modes.map(n=>{
      const tr=document.createElement("tr");
      tr.insertCell().textContent=n+" modes";
      for(const s of subdivisions) {
        const btn=document.createElement("button");
        const target=cases[n+"/"+s];
        btn.textContent=percent(target.series[name].relative);
        btn.setAttribute("aria-pressed",String(row===target));
        btn.onclick=()=>{$("modes").value=n; $("sub").value=s; render();};
        tr.insertCell().append(btn);
      }
      return tr;
    }));
  }
  for(const input of document.querySelectorAll("select")) input.onchange=render;
  render();
}

// Only the checked fields are embedded. Keep text out of executable markup.
export function report(text,extended=false,control,step) {
  const payload=JSON.stringify(readSweep(text,extended,control,step)).replaceAll("<","\\u003c");
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Three-axis pulse · DN 100</title>
<style>
*{box-sizing:border-box}
section[hidden]{display:none}
#phases td,#phases th{padding:4px 5px;white-space:nowrap}
#phases td:first-child,#phases th:first-child{text-align:left}
#phases tr[aria-current=true]{background:#e3f4f2}
body{font:15px/1.45 system-ui;margin:0 auto;padding:22px;color:#1b3646;background:#f4f7fa;max-width:1160px}
header,nav,.strip,.readouts,.slide,section{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
header,.strip{justify-content:space-between}
h1{font-size:25px;letter-spacing:-.6px;margin:4px 0}
h2{font-size:16px;margin:0}
small,label{font-size:12px;font-weight:600;color:#526777}
aside{background:#fff2d7;color:#844210;padding:7px 14px;border-radius:6px;font-weight:650}
main,section{margin-top:12px;background:white;border:1px solid #dae1e7;border-radius:10px;padding:15px 20px}
label{flex:auto}
select,button{font:inherit;color:inherit;border:1px solid #b8c8d1;border-radius:5px;background:#fff;cursor:pointer;padding:6px 10px}
button:hover{background:#eff8fb}
select{display:block;font-size:15px;width:100%;font-weight:500;color:#153546;margin-top:3px}
nav{margin-top:12px}
.ccx,#ca{color:#136495;stroke:#136495}
.pipe,#st{color:#c44817;stroke:#c44817}
.mean{color:#693d9e;stroke:#693d9e}polyline.mean{stroke-dasharray:5 5;stroke-width:2.3}
polyline{fill:none;stroke-width:2.5}
svg{display:block;width:100%;cursor:crosshair;touch-action:pan-y}
svg path{stroke:#d6e1e7}svg .zero,#cursor path{stroke:#657c8b}
svg text{font-size:12px;fill:#415e70}
.readouts{font-variant-numeric:tabular-nums;border-block:1px solid #dce6ec;padding:8px 0;justify-content:space-around}
.readouts b{display:block;font-size:19px}
.slide{margin-top:10px;font-size:13px}
input{flex:1;accent-color:#0e6971}
table{font-size:13px;flex:1;text-align:center;font-variant-numeric:tabular-nums}
td button{width:100%;font-size:13px;padding:2px 9px}
button[aria-pressed=true]{background:#0b5963;color:white;border-color:#0b5963}
section>div{flex:1;min-width:265px}
p{margin:.4em 0;font-size:13px}
details{margin-top:14px;font-size:13px}summary{cursor:pointer;font-weight:600}#warnings{white-space:pre-line}
@media print{body{padding:0;background:white}section,main{break-inside:avoid} .slide{display:none}}
</style>
<header><div><small>STABILEO PIPING &nbsp; / &nbsp; INDEPENDENT CHECK &nbsp; / &nbsp; DN 100</small>
<h1>Three-axis pulse on a flexible support</h1></div><aside>Diagnostic only · No acceptance verdict</aside></header>
<nav><label>Node and quantity<select id="series"></select></label><label>Plant axis<select id="axis"><option value="0">X</option><option value="1">Y</option><option value="2">Z</option></select></label>
<label>Requested modes<select id="modes"></select></label><label>Piping time step<select id="sub"></select></label></nav>
<main>
<div class="strip"><h2 id="component"></h2><small id="basis"></small></div>
<svg id="chart" viewBox="0 0 960 280" role="img" aria-label="Signed time histories in milliseconds. Use the slider to read a sample."></svg>
<div class="readouts" aria-live="polite">
<div>Time<b id="instant"></b></div><div class="ccx"><span id="caLabel">CalculiX 2.24</span><b id="ca"></b></div><div class="pipe">Piping<b id="st"></b></div>
<div><span id="deltaLabel">Piping − CalculiX</span><b id="delta"></b></div><div>Max vector difference<b id="largest"></b></div>
</div>
<p id="vectors"></p>
${control===undefined?"":`<p><b>CCX sampling · supports at 1.25 ms (÷1) only.</b> The dashed curve shows the average of the two signed endpoint readings at each interval centre. Finer Piping steps cover a narrower interval. Translations use step ends.</p>
<div id="sampling" hidden>
<div class="readouts" aria-live="polite">
<div class="mean">CCX endpoint mean<b id="mean"></b></div><div>Piping − mean<b id="meanDelta"></b></div><div>Mean − midpoint<b id="shift"></b></div>
</div>
<p id="comparison"></p>
<div class="slide"><button id="meanWorst">Max |Piping − mean|</button><button id="shiftWorst">Max |mean − midpoint|</button></div>
</div>`}
<div class="slide">0 ms<input id="index" type="range" min="0" aria-label="Sample"><span id="duration"></span><button id="reference">CalculiX peak |XYZ|</button><button id="engine">Piping peak |XYZ|</button><button id="peak">Max vector difference</button></div>
</main>
${step===undefined?"":`<section id="phases" hidden><div>
<div class="strip"><h2>N8 · Force difference during and after loading</h2><small id="phaseModes"></small></div>
<p>Support on pipe · Piping − instantaneous CCX midpoint. Select a peak time to inspect its signed readings.</p>
<div style="overflow-x:auto"><table style="width:100%"><thead><tr>
<th>Interval</th><th>Peak time</th><th>Max |ΔF|</th><th>ΔFx at peak</th><th>|ΔFyz| at peak</th><th>RMS |ΔF|</th><th>ΔJx over interval</th>
</tr></thead><tbody id="phaseRows"></tbody></table></div>
<p>Plant X runs along N7 → N8. ΔJx sums signed X differences times 1.25 ms, starting again at unloading. This estimate uses each CCX midpoint throughout its interval. Neither window establishes convergence.</p>
</div></section>
<div id="stepControl" hidden>
<section><div>
<div class="strip"><h2>Signed projections at the original maximum</h2><button id="jumpOriginal">Show this sample</button></div>
<p><b id="originalTime"></b> · Fixed at the largest XYZ gap between Piping and the instantaneous CCX midpoint.</p>
<div class="readouts">
<div>Sampling · fine mean − midpoint<b id="samplePoints"></b></div>
<div>CCX step · larger mean − fine mean<b id="stepPoints"></b></div>
<div>Residual · Piping − larger mean<b id="remainingPoints"></b></div>
<div>Original gap<b id="originalGap"></b></div>
</div>
<p>Each term projects onto the original gap vector in percentage points of the peak CCX midpoint norm. Positive terms add to the gap. Negative terms offset it. The residual has no assigned cause.</p>
<p>Both means use the same 1.25 ms interval endpoints. CCX integration steps are 0.625 ms and 1.25 ms. The projections stay fixed as the cursor moves.</p>
</div></section></div>`}
<section><div><h2>Maximum vector difference</h2>
<p>Largest simultaneous XYZ difference divided by the peak CalculiX vector norm. Select a value to inspect that run. Changing the axis keeps the vector comparison.</p>
<p id="mass"></p><b id="check"></b><p id="issue"></p></div>
<table><thead><tr><th>Step</th><th>1.25 ms</th><th>1.25 / 9 ms</th><th>0.05 ms</th></tr></thead><tbody id="matrix"></tbody></table></section>
<details><summary>Engine warnings and model limits</summary><p id="warnings"></p>
<p>Public synthetic frame with a 30 / 40 / 50 kN/m translational support at N4. Pulses on N6 (+X), N3 (−Y) and N5 (+Z) overlap. The window ends <span id="free"></span> after unloading. Mesh, inertia and reaction recovery differ between the models. The recorded maximum need not be the maximum over a longer event.</p></details>
<script>(${show.toString()})(${payload})</script></html>`;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [log,dest,...opts]=process.argv.slice(2);
  assert(!opts.length || (opts[0]==="--long" && (opts.length===1 ||
    (opts[1]==="--sampling" && opts[2] && (opts.length===3 ||
      (opts.length===5 && opts[3]==="--step-control" && opts[4]))))),
    "Use --long [--sampling sampling.json [--step-control step.json]]");
  assert(log && dest?.endsWith(".html"),"Supply the trace log and a new .html path");
  const control=opts[2]?JSON.parse(readFileSync(opts[2],"utf8")):undefined;
  const step=opts[4]?JSON.parse(readFileSync(opts[4],"utf8")):undefined;
  writeFileSync(dest,report(readFileSync(log,"utf8"),opts[0]==="--long",control,step),{flag:"wx"});
}
