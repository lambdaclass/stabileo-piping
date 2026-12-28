import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compare_caesar_exports, compare_caesar_trial, initSync } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map(key =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + key + ".XML", import.meta.url), "utf8"));
const paths = {
  base: (a,b) => compare_caesar_exports(a,b,false),
  trial: (a,b) => compare_caesar_trial(a,b,JSON.stringify({ frictionless:true })),
};

// Preserve all four demonstration cases. L5 is the candidate, L6 uses L5 and L7 uses L6.
// Their reference translations are synthetic. Only case availability and solved values matter here.
const motion = n => output.match(new RegExp('<DISPLACEMENT_REPORT [^>]+CASE '+n+' [^]+?</DISPLACEMENT_REPORT>'))[0];
const primary = motion(1), range = motion(3);
function pair(terms, extra="") {
  const cases = [
    primary.replace("CASE 1", "CASE 5").replace("W+T1+P1",terms),
    range.replace("CASE 3","CASE 6").replace("L3=L1-L2","L6=L5-L2"),
    range.replace("CASE 3","CASE 7").replace("L3=L1-L2","L7=L6-L3"),
  ];
  return output.replace("</PIPINGMODEL>",cases.join("\n")+extra+"</PIPINGMODEL>");
}
const section = fields => input.replaceAll('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="85" '+fields);
const insert = (node,record,source=input) => source.replace(new RegExp('<PIPINGELEMENT FROM_NODE="'+node+'"[^>]*>'),tag=>tag+record);
const displacement = '<DISPLACEMENTS DISP_NUM="1" NODE_NUM="20"><VECTOR NUMBER="1" DX="2"/></DISPLACEMENTS>';
const force = '<FORCESMOMENTS FORCMNT_NUM="1" NODE_NUM="20"><VECTOR NUMBER="3" FX="1250"/></FORCESMOMENTS>';
const hanger = '<HANGER NODE="20" NUM_HGR="1" COLD_LOAD="1000" HOT_LOAD="1000"/>';
const design = '<HANGER_REPORT NUM_HANGERS="1"><HANGER NODE="20" NUMREQUIRED="1" VERT_MOVEMENT="-40" '+
  'HOT_LOAD="7000" TH_INSTALL_LOAD="6000" SPRING_RATE="250" LOAD_CNVCON="4.448222" '+
  'MOVEMENT_CNVCON="25.4" SPRING_CNVCON="1.751269"/></HANGER_REPORT>';
const at = (report,n) => report.cases.find(c=>c.name.startsWith("CASE "+n+" "));
const translation = (report,n=5) => at(report,n).rows.find(r=>r.quantity==="Translation" && r.node===20).calculated;
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-8, a+" vs "+b+" mm");

for (const [path,run] of Object.entries(paths)) {
  function compare(a,b) {
    const r = JSON.parse(run(a,b));
    assert.equal(r.status,"ok",r.message);
    return r.data;
  }
  for (const [label,a,terms,missing] of [
    ["all", input, "W+T2+P2+D1+F3+H", /T2|P2|D1|F3|\bH\b|hanger/i],
    ["D1", input, "W+T1+P1+D1", /D1/],
    ["F3", input, "W+T1+P1+F3", /F3/],
    ["T2 despite P2", section('PRESSURE2="1200"'), "W+T2+P2", /T2/],
    ["P2 despite T2", section('TEMP_EXP_C2="99"'), "W+T2+P2", /P2/],
    ["P2 blank sentinel", section('TEMP_EXP_C2="99" PRESSURE2="-1.010100"'), "W+T2+P2", /P2/],
  ]) test(path+" · missing "+label+" withholds only the affected primary and its dependants",()=>{
    const original = compare(a,output);
    const actual = compare(a,pair(terms));
    assert.equal(actual.cases.length,7);
    for (const n of [1,2,3,4]) assert.deepEqual(at(actual,n),at(original,n));
    assert.deepEqual([1,2,3,4].map(n=>at(actual,n).rows.length),[48,83,83,0]);
    for (const [n,reason] of [[5,missing],[6,/L5/],[7,/L6/]]) {
      const c = at(actual,n);
      assert.equal(c.rows.length,0,"L"+n+" silently used missing loads");
      assert.match(c.notes.join(" "),/skipped/i);
      assert.match(c.notes.join(" "),reason);
    }
  });

  test(path+" · H in a standard label without any hangers is an explicit empty term",()=>{
    const report = compare(input,pair("W+T1+P1+H"));
    assert.deepEqual(at(report,5).rows,at(compare(input,pair("W+T1+P1")),5).rows);
    assert.match(at(report,5).notes.join(" "),/H named.*no spring hangers/i);
  });

  test(path+" · an unsized hanger needs the design report even for stiffness-only cases",()=>{
    const r = JSON.parse(run(insert(10,hanger),pair("W+T1+P1+H")));
    assert.notEqual(r.status,"ok");
    assert.match(r.message,/HANGER_REPORT/);
  });

  test(path+" · supplied displacements, loads and a sized hanger affect the operating solution",()=>{
    for (const [record,term,extra] of [[displacement,"D1",""],[force,"F3",""],[hanger,"H",design]]) {
      const result = compare(insert(10,record),pair("W+T1+P1+"+term,extra));
      for (const n of [5,6,7]) assert.equal(at(result,n).rows.length,16);
      const [x,y] = translation(result);
      const [baseX,baseY] = translation(result,1);
      if (term==="D1") close(x,2);
      if (term==="F3") assert.ok(Math.abs(x-baseX)>.001);
      if (term==="H") assert.ok(Math.abs(y-baseY)>1);
    }
  });

  test(path+" · the same combination solves with all terms supplied and inherited T2/P2",()=>{
    const fields = 'TEMP_EXP_C2="99" PRESSURE2="1200"';
    const build = xml => {
      xml = insert(10,displacement,xml);
      xml = insert(30,force.replace('NODE_NUM="20"','NODE_NUM="40"'),xml);
      return insert(50,hanger.replace('NODE="20"','NODE="60"'),xml);
    };
    const cases = pair("W+T2+P2+D1+F3+H",design.replace('NODE="20"','NODE="60"'));
    const inherited = compare(build(input.replace('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="85" '+fields)),cases);
    const explicit = compare(build(section(fields)),cases);
    for (const n of [5,6,7]) {
      assert.equal(at(inherited,n).rows.length,16);
      assert.deepEqual(at(inherited,n).rows,at(explicit,n).rows);
    }
    close(translation(inherited)[0],2);
  });

  test(path+" · explicit P2 = 0 does not borrow P1 when T2 exists",()=>{
    const xml = section('TEMP_EXP_C2="99" PRESSURE2="0"');
    const zero = translation(compare(xml,pair("W+T2+P2")));
    const noPressure = translation(compare(xml,pair("W+T2")));
    const p1 = translation(compare(xml,pair("W+T2+P1")));
    assert.ok(Math.abs(noPressure[0]-p1[0])>.01);
    zero.forEach((v,i)=>close(v,noPressure[i]));
  });

  test(path+" · explicit T2 = 0 °C is distinct from installation temperature",()=>{
    // With this straight-section elastic fixture the zero-degree response is
    // midway between the two neighbouring temperatures at the same pressure.
    const solve = t => translation(compare(section('TEMP_EXP_C2="'+t+'" PRESSURE2="1200"'),pair("W+T2+P2")));
    const [lo,zero,hi,installation] = [-1,0,1,21].map(solve);
    assert.ok(Math.abs(lo[0]-hi[0])>.01);
    zero.forEach((v,i)=>close(v,(lo[i]+hi[i])/2));
    assert.ok(Math.abs(zero[0]-installation[0])>.1);
  });
  test(path+" · the independent sustained case keeps its pressure when the sole OPE is unavailable",()=>{
    const original = compare(input,output);
    const changed = compare(input,output.replaceAll("(OPE) W+T1+P1","(OPE) W+T1+P1+D1"));
    assert.equal(at(changed,1).rows.length,0);
    assert.match(at(changed,1).notes.join(" "),/D1 absent/);
    assert.equal(at(changed,3).rows.length,0);
    const sustained = r => at(r,2).rows.filter(row=>["Translation","Support force","S_L"].includes(row.quantity));
    assert.ok(sustained(original).length>=8);
    assert.deepEqual(sustained(changed),sustained(original));
  });

  test(path+" · explicit zero force or movement is a declared vector",()=>{
    for (const [record,term] of [[force.replace('FX="1250"','FX="0"'),"F3"],
                                [displacement.replace('DX="2"','DX="0"'),"D1"]]) {
      const r = compare(insert(10,record),pair("W+T1+P1+"+term));
      assert.equal(at(r,5).rows.length,16);
      assert.deepEqual(translation(r),translation(r,1));
    }
  });

  test(path+" · rejected, partial and repeated vectors cannot fill a comparison",()=>{
    const partial = input.replace(/(<PIPINGELEMENT FROM_NODE="20")/, '$1 TEMP_EXP_C2="99"');
    for (const [model,term,reason] of [
      [partial,"T2",/T2 incomplete/],
      [insert(10,force.replace('FX="1250"', 'FX="-1.010100"')),"F3",/F3 absent/],
      [insert(10,force.replace('NODE_NUM="20"', 'NODE_NUM="98765"')),"F3",/F3 incomplete/],
      [insert(10,displacement.replace('NODE_NUM="20"', 'NODE_NUM="98765"')),"D1",/D1 incomplete/],
      [insert(10,force),"F3+F3",/repeated/],
      [insert(10,force+force+force),"F3",/F3 incomplete/],
    ]) {
      const r = compare(model,pair("W+P1+"+term));
      assert.equal(at(r,5).rows.length,0,term);
      assert.match(at(r,5).notes.join(" "),reason);
      assert.equal(at(r,6).rows.length,0);
    }
  });

  test(path+" · each named load needs a destination after geometry cleanup",()=>{
    const first = input.match(/<PIPINGELEMENT FROM_NODE="10"[^>]+>/)[0];
    function link(xml,from,record) {
      const tag=first.replace('FROM_NODE="10" TO_NODE="20" DELTA_X="2500"',
        'FROM_NODE="'+from+'" TO_NODE="100" DELTA_X="0"');
      assert.notEqual(tag,first);
      return xml.replace('NUMELT="7"','NUMELT="8"').replace("<UNITS>",
        tag+record.replace('NODE_NUM="20"','NODE_NUM="100"')+"</PIPINGELEMENT><UNITS>");
    }
    const baseline=compare(input,output);
    for(const [term,record] of [["F3",force],["D1",displacement]]) {
      const cases=output.replaceAll("W+T1+P1","W+T1+P1+"+term);
      const active=compare(insert(10,record),cases);
      // 20→100 merges onto a live node. An isolated 90→100 has no survivor.
      const joined=compare(link(input,20,record),cases);
      assert.notDeepEqual(translation(active,1),translation(baseline,1));
      assert.deepEqual(translation(active,1),translation(joined,1));
      const zero=record.replace(/(FX|DX)="[0-9]+"/,'$1="0"');
      for(const xml of [
        link(input,90,record),link(input,90,zero),
        link(insert(10,record),90,record.replace('FX="1250"','FX="200000"')),
        insert(10,zero.replace('NODE_NUM="20"','NODE_NUM="98765"')),
      ]) {
        const report=compare(xml,cases);
        assert.deepEqual(report.cases.map(c=>c.rows.length),[0,83,0,0]);
        assert.deepEqual(at(report,1).loadGaps,[term+" incomplete or not fully mapped"]);
        assert.match(at(report,3).notes.join(" "),/L1 or L2 not compared/);
        assert.doesNotMatch(report.notes.join(" "),/Displacement at node 100 applied/);
      }
    }
    // A held zero of another slot on the deleted node must not hide D1 at N20.
    const d2=displacement.replace('NUMBER="1"','NUMBER="2"');
    const unrelated=compare(link(insert(10,displacement),90,d2),pair("W+T1+P1+D1"));
    close(translation(unrelated)[0],2);
  });

  test(path+" · a literal XML movement cannot become the neutral file's free marker",()=>{
    const lost=insert(10,displacement.replace('DX="2"','DX="9999.99"'));
    const r=JSON.parse(run(lost,pair("W+T1+P1+D1")));
    assert.notEqual(r.status,"ok");
    assert.match(r.message,/DX conflicts with the neutral free-DOF marker/);
  });
}
