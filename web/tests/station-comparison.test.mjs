import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine } from "../src/engine.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { Units } from "../src/units.ts";
import { buildReport, tablesToCsv, tableToHtml } from "../src/reports.ts";
import { stationComparison, stations } from "../src/station-comparison.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
assert.equal((await engine.init()).mode, "wasm");
const solve = async name => {
  const file = readFileSync(new URL("../../docs/examples/" + name + ".json", import.meta.url), "utf8");
  const { bundle } = await engine.importText(file);
  return { bundle, set: buildLoadCases(bundle), preview: false, units: new Units("SI") };
};

const read = (source,id,point) => stationComparison(source, stations(source).find(s => s.id===id && s.point===point));
const motion = row => row.slice(2,8).map(c => c.text);

test("All six signed components and physical targets agree with every displacement table", async () => {
  for (const file of ["pressure-elbow","rack-restraints","pressure-rests"]) {
    const source = await solve(file);
    const { bundle, set } = source;
    for (const units of [new Units("SI"), new Units("English")]) {
      const ref = buildReport("displacements",bundle,set,units,set.cases.map(c=>c.key));
      for (const station of stations(source)) {
        const t = stationComparison({...source,units},station);
        assert.deepEqual(t.columns.slice(2,8),ref[0].columns.slice(2,8));
        assert.equal(t.rows.length,ref.length);
        assert.ok(t.caption.includes(units.head("Station XYZ","length")));
        for (const [i,r] of t.rows.entries()) {
          const lc = set.cases[i];
          const original = ref[i].rows.find(([c]) =>
            c.caseTarget?.id===station.id && c.caseTarget.point===station.point);
          assert.equal(r[1].text,lc.displacementCombo ?? lc.combo);
          assert.deepEqual(r[0].caseTarget,original?.[0].caseTarget);
          assert.deepEqual(motion(r),original ? motion(original) : Array(6).fill("—"));
        }
      }
    }
  }
});

test("L14 is L3 minus L1 on the physical arc, before conversion or rounding", async () => {
  const source = await solve("pressure-elbow");
  const choices = stations(source).filter(s=>s.id===2);
  assert.deepEqual(choices.map(s=>s.point),["near","mid","far"]);
  const offset = 0.2286 * (1-Math.SQRT1_2);
  for (const [point,x,y] of [["near",2.7714,0],["mid",3-offset,offset],["far",3,0.2286]]) {
    const t = read(source,2,point);
    const value = i=>source.set.cases[i-1].displacements.find(d=>d.nodeId===2 && d.bendPoint===point);
    const r = value(14);
    assert.ok(Math.hypot(r.positionM[0]-x,r.positionM[1]-y,r.positionM[2])<1e-12);
    for(const k of ["translationM","rotationRad"]) {
      assert.deepEqual(r.disp[k],value(3).disp[k].map((v,i)=>v-value(1).disp[k][i]));
    }
    assert.equal(t.rows[13][1].text,"L3−L1");
    assert.notEqual(t.rows[13][1].text, source.set.cases[13].combo);
    assert.match(t.title,new RegExp("N2 · bend "+point));
    assert.match(tablesToCsv([t]),/L14 EXP,L3−L1,/);
  }
});

test("Installed and held seats retain signed motion, without inventing readings in missing cases", async () => {
  const source = await solve("rack-restraints");
  source.set.cases.push({name:"L5",type:"OCC",combo:"WIN1",key:"test",displacementsNA:"Wind motion unavailable."});
  const t = read(source,3);
  assert.equal(motion(t.rows[1])[2],"-1.27");
  assert.equal(motion(t.rows[2])[2],"-3.39");
  assert.equal(motion(t.rows[3])[1],"-1.18");
  assert.match(t.rows[2].at(-1).text,/held/);
  assert.match(t.rows[4].at(-1).text,/Wind motion unavailable/);
  assert.equal(t.rows[4][0].caseTarget,undefined);
  assert.deepEqual(motion(t.rows[4]),Array(6).fill("—"));
});

test("Do not pair different positions at one bend label or link a stale ordinary station",async () => {
  for (const [file,id,point] of [["pressure-elbow",2,"near"],["rack-restraints",3,undefined]]) {
    const source = await solve(file);
    const d = source.set.cases[0].displacements.find(p=>p.nodeId===id && p.bendPoint===point);
    d.positionM = [d.positionM[0]+0.0001,...d.positionM.slice(1)];
    const t=read(source,id,point);
    assert.match(t.caption,/coordinates differ/);
    assert.doesNotMatch(tableToHtml(t,String),/data-locate-case/);
    assert.ok(t.rows.every(r=>motion(r).every(v=>v==="—")));
    if(point) assert.ok(read(source,2,"mid").rows[0][0].caseTarget);
  }
});

test("Partial vectors, duplicate cases and duplicate stations are withheld individually",async () => {
  const source = await solve("pressure-elbow");
  const rows=source.set.cases[0].displacements;
  const mid=rows.find(r=>r.nodeId===2 && r.bendPoint==="mid");
  rows.push(structuredClone(mid));
  source.set.cases[1].displacements.find(r=>r.nodeId===2 && r.bendPoint==="mid").disp.rotationRad=[0,NaN,0];
  source.set.cases.push(structuredClone(source.set.cases[2]));
  const t=read(source,2,"mid");
  assert.match(t.rows[0].at(-1).text,/Duplicate station/);
  assert.match(t.rows[1].at(-1).text,/Incomplete motion/);
  assert.match(t.rows[2].at(-1).text,/Ambiguous load/);
  assert.ok(t.rows.slice(0,3).every(r=>!r[0].caseTarget));
  assert.ok(t.rows[3][0].caseTarget);
  source.bundle.evaluation.unlinkedPreview=true;
  assert.doesNotMatch(tableToHtml(read(source,2,"mid"),String),/data-locate-case/);
});
