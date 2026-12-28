import { withSusReactions } from "./commercial-reaction-fixture.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {compare_caesar_exports,compare_caesar_trial,initSync} from "../src/wasm/piping_wasm.js";

const read=file=>readFileSync(new URL(file,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const [input,output]=["INPUT","OUTPUT"].map(n=>read("../../docs/examples/commercial-review/DEMO_"+n+".XML").toString());
const block=(kind,n)=>output.match(new RegExp("<"+kind+"_REPORT [^>]*CASE "+n+" [^]+?</"+kind+"_REPORT>"))[0];
const first=report=>output.replace("<DISPLACEMENT_REPORT",report+"<DISPLACEMENT_REPORT");
const last=report=>output.replace("</PIPINGMODEL>",report+"</PIPINGMODEL>");
const at=(r,n)=>r.cases.find(c=>c.name.startsWith("CASE "+n+" "));
const y20=r=>at(r,1).rows.find(row=>row.quantity==="Translation" && row.node===20).calculated[1];
const paths={
  benchmark:(a,b)=>compare_caesar_exports(a,b,false),
  trial:(a,b)=>compare_caesar_trial(a,b,JSON.stringify({frictionless:true})),
};

for (const [name,run] of Object.entries(paths)) {
  const compare=(a,b)=>{
    const result=JSON.parse(run(a,b));
    assert.equal(result.status,"ok",result.message);
    return result.data;
  };
  const sameValidCases=(a,b)=>{
    assert.equal(y20(b),y20(a));
    for(const n of [1,2,3]) assert.deepEqual(at(b,n).rows,at(a,n).rows);
  };

  test(name+" · replay records signed sums, pressure samples and bend edition sources",()=>{
    const r=compare(input,output);
    const b=r.replayBasis;
    assert.deepEqual(b.gravityConvention,{axes:"caesarGlobalXYZ",side:"onRestraint",unit:"N"});
    assert.deepEqual(b.gravity,[{caseNumber:2,restraints:2,resultantN:[0,-3400,0],axis:"Y",
      diagnostics:{positiveVertical:false,transverseAxes:[],tiedAxes:[]}}]);
    assert.deepEqual(b.bends,{edition:null,declaredCases:[],undatedCases:[2,3]});
    assert.equal(b.bourdonEnabled,true);
    assert.equal(b.pressureStretch.conflicting,false);
    assert.equal(b.pressureStretch.cases.length,1);
    const [c]=b.pressureStretch.cases;
    assert.equal(c.caseNumber,2);
    assert.equal(c.pressureSlot,1);
    assert.ok(c.samples>0);
    assert.equal(c.medianRatio,b.pressureStretch.pooledRatio);
    assert.equal(c.medianRatio.toFixed(2),"9.21");

    const sus=block("RESTRAINT",2);
    const flipped=sus.replaceAll('FY="-1700" FZ="0"','FY="1700" FZ="-1701"');
    const changed=compare(input,output.replace(sus,flipped));
    assert.deepEqual(changed.replayBasis.gravity[0],{caseNumber:2,restraints:2,resultantN:[0,3400,-3402],axis:"Z",
      diagnostics:{positiveVertical:false,transverseAxes:["Y"],tiedAxes:[]}});
    assert.equal(changed.vertical,"Z");
    const absent=compare(input,output.replace(sus,"").replace(block("DISPLACEMENT",2),"")).replayBasis;
    assert.equal(absent.bourdonEnabled,false);
    assert.deepEqual(absent.pressureStretch,{pooledRatio:null,cases:[],conflicting:false});
    assert.equal(absent.gravity[0].axis,null);
    assert.equal(absent.gravity[0].restraints,0);
    assert.ok(!("diagnostics" in absent.gravity[0]));
    assert.deepEqual(absent.gravityConvention,b.gravityConvention);
  });

  test(name+" · diagnostics preserve the signed sum, exact ties and existing component cutoff",()=>{
    const sus=block("RESTRAINT",2);
    const withSum=([x,y,z])=>output.replace(sus,sus
      .replaceAll('FX="0" FY="-1700" FZ="0"','FX="0" FY="0" FZ="0"')
      .replace('FX="0" FY="0" FZ="0"',`FX="${x}" FY="${y}" FZ="${z}"`));
    for(const [sum,axis,positiveVertical,transverseAxes,tiedAxes] of [
      [[0,3400,0],"Y",true,[],[]],
      [[0,-3400,3400],"Z",true,["Y"],["Y","Z"]],
      [[-3400,3400,-3400],"Z",false,["X","Y"],["X","Y","Z"]],
      [[-3400,3400,0],"Y",true,["X"],["X","Y"]],
      [[0,-3400,3399.999999],"Y",false,["Z"],[]],
      [[1e-8,-3400,-1.1e-8],"Y",false,["Z"],[]],
    ]) {
      const r=compare(input,withSum(sum));
      assert.equal(r.vertical,axis);
      assert.deepEqual(r.replayBasis.gravity,[{caseNumber:2,restraints:2,resultantN:sum,axis,
        diagnostics:{positiveVertical,transverseAxes,tiedAxes}}]);
    }
    for(const sum of [[0,0,0],[1e-8,0,-1e-8]]) {
      const r=compare(input,withSum(sum));
      assert.deepEqual(r.replayBasis.gravity,[{caseNumber:2,restraints:2,resultantN:sum,axis:null}]);
    }
    const error=JSON.parse(run(input,withSum([3400,0,0])));
    assert.equal(error.status,"error");
    assert.match(error.message,/X-up/);
  });

  test(name+" · opposite signs remain separate sources on the same axis after unit conversion",()=>{
    const sus=block("RESTRAINT",2);
    const positive=sus.replace("CASE 2","CASE 5")
      .replaceAll('UNITS="N." FX="0" FY="-1700" FZ="0" CNVCON="4.448222"',
        'UNITS="kN" FX="0" FY="1.7" FZ="0" CNVCON="0.004448222"');
    const expected=compare(input,output);
    for(const add of [first,last]) {
      const r=compare(input,add(positive));
      sameValidCases(expected,r);
      assert.equal(r.vertical,"Y");
      const rows=r.replayBasis.gravity;
      assert.equal(rows.length,2);
      assert.deepEqual(rows.find(g=>g.caseNumber===2),expected.replayBasis.gravity[0]);
      assert.deepEqual(rows.find(g=>g.caseNumber===5),{caseNumber:5,restraints:2,resultantN:[0,3400,0],axis:"Y",
        diagnostics:{positiveVertical:true,transverseAxes:[],tiedAxes:[]}});
    }
  });

  test(name+" · a contradictory pressure case is visible in either order",()=>{
    const row=block("DISPLACEMENT",2).replace("CASE 2","CASE 5")
      .replaceAll(/D([XYZ])="-?[0-9.]+"/g,'D$1="0"');
    for(const add of [first,last]) {
      const r=compare(input,add(row)), b=r.replayBasis;
      assert.equal(b.pressureStretch.conflicting,true);
      assert.equal(b.pressureStretch.cases.length,2);
      assert.equal(b.pressureStretch.cases.find(c=>c.caseNumber===5).medianRatio,0);
      assert.match(r.notes.join(" "), /different Bourdon settings/);
      // Six added zeros and the original negative stretches put the
      // upper median of the twelve spans at zero.
      assert.equal(b.pressureStretch.pooledRatio,0);
      assert.equal(b.bourdonEnabled,false);
    }
  });

  test(name+" · dated code labels preserve the supported edition and its numerical results",()=>{
    for(const [year,date] of [[2018,"Aug 30, 2019"],[2022,"January 31, 2023"]]) {
      const plain=output.replaceAll('CODE="B31.3"',`CODE="B31.3 -${year}"`);
      const dated=plain.replaceAll(`-${year}"`,`-${year}, ${date}"`);
      const r=compare(input,dated);
      assert.equal(r.replayBasis.bends.edition,year);
      sameValidCases(compare(input,plain),r);
      assert.equal(JSON.parse(run(input,dated.replace(date,date+" B31.1"))).status,"error");
    }
  });

  test(name+" · mixed report and element codes retain mechanical rows only, in either order",()=>{
    const baseline=compare(input,output);
    const mechanical=new Set(["Translation","Rotation","Force","Moment","End force","End moment"]);
    for(const [label,element,expected] of [
      ["B31.3 -2018, Aug 30, 2019","B31.3 -2020, June 18, 2021",["B31.3-2020"]],
      ["B31.3 -2020","B31.3 Chapter IX -2018, Aug 30, 2019",["B31.3 Chapter IX-2018","B31.3-2020"]],
      ["B31.3 Chapter IX -2018","B31.3-2018",["B31.3 Chapter IX-2018"]],
    ]) {
      const xml=output.replace('CODE="B31.3"',`CODE="${label}"`).replace(' STRESS_CNVCON=',` CODE="${element}" STRESS_CNVCON=`);
      const r=compare(input,xml);
      assert.equal(r.replayBasis.bends.edition,null);
      assert.deepEqual(r.replayBasis.bends.mechanicalOnlyCodes,expected);
      assert.match(r.notes.join(" "),/Stress comparison withheld/);
      for(const n of [1,2,3]) {
        const retained=at(baseline,n).rows.filter(row=>mechanical.has(row.quantity));
        assert.ok(retained.length);
        assert.deepEqual(at(r,n).rows,retained);
      }
    }
  });

  test(name+" · unsupported standards and editions cannot silently select default bends",()=>{
    for(const code of ["B31.1", "B31.3 -2014", "B31.3 -2024", "EN-13480", "B31.3 -2022-2018"]) {
      const xml=output.replace('CODE="B31.3"','CODE="B31.3-2022"').replace('CODE="B31.3"','CODE="'+code+'"');
      const error=JSON.parse(run(input,xml));
      assert.equal(error.status,"error",code);
      assert.match(error.message,/Case 3.*Unsupported/);
    }
    for(const code of ["B31.3-2022", "B31.3 - 2022", "ASME B31.3 -2022"]) {
      const r=compare(input,output.replace('CODE="B31.3"','CODE="'+code+'"'));
      assert.deepEqual(r.replayBasis.bends,{edition:2022,declaredCases:[2],undatedCases:[3]});
      assert.match(r.notes.join(" "), /index = SIF: true/);
    }
    const base=compare(input,output.replaceAll('CODE="B31.3"','CODE="B31.3-2018"'));
    assert.deepEqual(base.replayBasis.bends,{edition:2018,declaredCases:[2,3],undatedCases:[]});
    sameValidCases(base,compare(input,output));
  });


  test(name+" · excluded pressure and gravity reports cannot configure the replay",()=>{
    const source=input.replaceAll('PRESSURE1="1000"', 'PRESSURE1="1000" PRESSURE2="2000"');
    const sus=block("RESTRAINT",2);
    const extra=sus.replace("CASE 2","CASE 5").replace("W+P1","W+P2");
    const stretch=block("DISPLACEMENT",2).replace("CASE 2","CASE 5").replace("W+P1","W+P2")
      .replaceAll(/D([XYZ])="-?[0-9.]+"/g,'D$1="0"');
    for(const remove of [false,true]) {
      const clean=xml=>remove?xml.replace(sus,""):xml;
      const baseline=compare(source,clean(output));
      for(const add of [first,last]) for(const axis of ["FX","FY","FZ"]) {
        const forces=extra.replaceAll('FX="0" FY="-1700" FZ="0"',
          ['FX','FY','FZ'].map(k=>k+'="'+(axis===k?-1700:0)+'"').join(" "));
        if(axis!=="FY") assert.notEqual(forces,extra);
        const report=compare(source,clean(add(forces+stretch)));
        assert.deepEqual(at(report,5).rows,[]);
        assert.match(at(report,5).notes.join(" "),/Skipped.*same pressure/);
        assert.equal(report.vertical,baseline.vertical);
        assert.deepEqual(report.replayBasis,baseline.replayBasis);
        assert.equal(report.notes.some(s=>/different Bourdon settings/.test(s)),false);
        sameValidCases(baseline,report);
      }
    }
    // With an operating owner at P2 this is genuine contradictory evidence.
    const owner=block("DISPLACEMENT",1).replace("CASE 1","CASE 6").replace("P1","P2");
    const active=compare(source,last(stretch+owner));
    assert.equal(active.replayBasis.pressureStretch.conflicting,true);
    assert.equal(active.replayBasis.bourdonEnabled,false);
  });

  test(name+" · a skipped restraint case cannot rotate gravity by changing report order",()=>{
    const baseline=compare(input,output);
    const held=block("RESTRAINT",2).replace("CASE 2","CASE 5").replace("W+P1","W+P1+D1")
      .replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"');
    for(const text of [last(held),first(held)]) {
      const report=compare(input,text);
      assert.equal(at(report,5).rows.length,0);
      assert.deepEqual(at(report,5).loadGaps,["D1 absent"]);
      sameValidCases(baseline,report);
    }
  });

  test(name+" · compatible gravity reports agree in either order and conflicting ones stop the replay",()=>{
    const baseline=compare(input,output);
    const y=block("RESTRAINT",2).replace("CASE 2","CASE 5");
    const z=y.replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"');
    for(const add of [first,last]) {
      sameValidCases(baseline,compare(input,add(y)));
      const error=JSON.parse(run(input,add(z)));
      assert.equal(error.status,"error");
      assert.match(error.message,/Conflicting sustained gravity directions/);
    }
  });

  test(name+" · without a usable gravity result, reported vectors follow the input restraint axis",()=>{
    const support='<RESTRAINT NUM="2" NODE="20" TYPE="3" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="-1.010100" CNODE="-1.010100"/>';
    const source=input.replace('<RESTRAINT NUM="1" NODE="10"', support+'<RESTRAINT NUM="1" NODE="10"');
    const assumed=compare(source,output.replace(block("RESTRAINT",2),""));
    const sus=block("RESTRAINT",2);
    const rotated=output.replace(sus,sus.replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"'));
    const confirmed=compare(source,withSusReactions(rotated,[[20,"Rigid Z",0,0,-1000]]));
    assert.equal(assumed.vertical,"Z");
    assert.match(assumed.notes.join(" "),/inferred from restraint codes/);
    assert.match(confirmed.notes.join(" "),/inferred from sustained reactions/);
    assert.deepEqual(at(assumed,1).rows,at(confirmed,1).rows);
  });

  test(name+" · only active stress tables can choose bend settings",()=>{
    const note=r=>r.notes.find(s=>s.startsWith("options:"));
    const original=note(compare(input,output));
    assert.match(original,/index = SIF: false/);
    const comment=last('<!-- CODE="B31.3 -2022" -->');
    assert.equal(note(compare(input,comment)),original);
    const ignored=block("STRESS",2).replace("CASE 2","CASE 5").replace("W+P1","W+P1+D1")
      .replace('CODE="B31.3"','CODE="B31.3 -2022"');
    assert.equal(note(compare(input,last(ignored))),original);
    const reported=output.replace('CODE="B31.3"',"CODE = 'B31.3 -2022'");
    assert.match(note(compare(input,reported)),/index = SIF: true/);
    const mixed=reported.replace('CODE="B31.3"','CODE="B31.3 -2018"');
    assert.notEqual(mixed,reported);
    const error=JSON.parse(run(input,mixed));
    assert.equal(error.status,"error");
    assert.match(error.message,/Conflicting B31.3 editions/);
  });

  test(name+" · a skipped pressure case cannot switch the Bourdon option",()=>{
    const partial=input.replace('FROM_NODE="20" TO_NODE="30"','FROM_NODE="20" TO_NODE="30" PRESSURE2="1000"');
    const zeros=block("DISPLACEMENT",2).replace("CASE 2","CASE 5")
      .replaceAll(/D([XYZ])="-?[0-9.]+"/g,'D$1="0"');
    for(const [source,terms,reason] of [[partial,"W+P2",/P2 incomplete/],[input,"W+W+P1",/repeated/]]) {
      const baseline=compare(source,output);
      const report=compare(source,last(zeros.replace("W+P1",terms)));
      assert.equal(at(report,5).rows.length,0);
      assert.match(at(report,5).notes.join(" "),reason);
      sameValidCases(baseline,report);
    }
  });

  test(name+" · a difference must target its declared case number before supplying other ranges",()=>{
    const follow=block("DISPLACEMENT",3).replace("CASE 3","CASE 5").replace("L3=L1-L2","L5=L3-L2");
    const baseline=compare(input,last(follow));
    assert.equal(at(baseline,3).rows.length,83);
    assert.equal(at(baseline,5).rows.length,44);
    for(const assignment of ["L2=L1-L2","W+F1=L1-L2","=L1-L2"]) {
      const report=compare(input,last(follow).replaceAll("L3=L1-L2",assignment));
      for(const n of [1,2]) assert.deepEqual(at(report,n).rows,at(baseline,n).rows);
      assert.match(at(report,3).notes.join(" "),/declared case number/);
      for(const n of [3,5]) assert.equal(at(report,n).rows.length,0,"L"+n+" · "+assignment);
    }
  });
}
